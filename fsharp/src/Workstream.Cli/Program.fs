module Workstream.Cli.Program

open System
open System.IO
open System.Text
open System.Text.Json.Nodes
open Workstream.Domain.Canonical
open Workstream.Domain.Machine
open Workstream.Domain.Model
open Workstream.Domain.Receipt

let human = { Kind = Human; Id = "owner" }
let architect = { Kind = ArchitectAgent; Id = "builder" }
let tester = { Kind = IndependentTester; Id = "tester" }
let reviewer = { Kind = IndependentReviewer; Id = "reviewer" }

let unwrap value =
    match value with
    | Ok result -> result
    | Error message -> failwith message

let evidenceBytes (text: string) : byte[] = Encoding.UTF8.GetBytes(text)

let evidenceOfBytes bytes =
    { Sha256 = sha256Bytes bytes
      Bytes = bytes.Length }

let appendMany state entries =
    entries
    |> List.fold (fun current (actor, body) ->
        let sequence = current.Events.Length + 1
        append actor $"2026-12-24T00:00:{sequence:D2}Z" body current |> unwrap) state

let demoCandidate =
    { Repository = "canonflow/sample"
      Commit = "0123456789abcdef0123456789abcdef01234567"
      ArtifactSha256 = None }

let createChangeState () =
    let namedContents =
        [ "mandate", evidenceBytes "human mandate"
          "verification", evidenceBytes "assay verification"
          "test", evidenceBytes "native tests passed"
          "standards", evidenceBytes "standards review passed"
          "spec", evidenceBytes "spec review passed" ]
        |> Map.ofList
    let evidence name = namedContents |> Map.find name |> evidenceOfBytes
    let policy =
        { ReviewRequirement = IndependentReviewRequired
          RequiredAttachments = [Verification] }
    let state =
        appendMany
            LedgerState.empty
            [ human, WorkCreated("change-demo", "Demonstrate the F# evidence kernel", Change, policy, demoCandidate)
              human, MandateIssued(evidence "mandate")
              architect, WorkClaimed
              architect, EvidenceAttached(Verification, evidence "verification")
              tester, TestRecorded(PASS, evidence "test")
              reviewer, ReviewRecorded(Pass, evidence "standards", Pass, evidence "spec")
              human, GateDecided Accept ]
    let contents =
        namedContents
        |> Map.toSeq
        |> Seq.map (fun (_, bytes) -> sha256Bytes bytes, bytes)
        |> Map.ofSeq
    state, contents

let private requireEmptyDirectory path =
    let full = Path.GetFullPath(path)
    if Directory.Exists(full) then
        let info = DirectoryInfo(full)
        if not (isNull info.LinkTarget) || Directory.EnumerateFileSystemEntries(full) |> Seq.isEmpty |> not then
            failwith "Receipt output directory must be new, empty, and not a symlink."
    elif File.Exists(full) then
        failwith "Receipt output path must be a directory."
    Directory.CreateDirectory(full) |> ignore
    full

let exportReceipt directory state (contents: Map<string, byte[]>) =
    let receipt, evidence = buildReceipt state |> unwrap
    verifyEvidenceBytes evidence contents |> unwrap
    let target = requireEmptyDirectory directory
    let evidenceDirectory = Path.Combine(target, "evidence", "sha256")
    Directory.CreateDirectory(evidenceDirectory) |> ignore
    for item in evidence do
        let bytes = contents[item.Sha256]
        File.WriteAllBytes(Path.Combine(evidenceDirectory, item.Sha256), bytes)
    File.WriteAllText(Path.Combine(target, "receipt.json"), canonical receipt)
    receipt["receiptSha256"].GetValue<string>()

let private isReparsePoint (path: string) =
    File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)

let private regularFile path =
    File.Exists(path) && not (isReparsePoint path)

let readEvidenceContents receiptDirectory =
    let evidenceRoot = Path.Combine(receiptDirectory, "evidence")
    let shaDirectory = Path.Combine(evidenceRoot, "sha256")
    if not (Directory.Exists(shaDirectory)) || isReparsePoint evidenceRoot || isReparsePoint shaDirectory then
        failwith "Receipt evidence directory is missing or not a real directory."
    if Directory.EnumerateFileSystemEntries(evidenceRoot) |> Seq.map Path.GetFileName |> Seq.toList <> ["sha256"] then
        failwith "Receipt evidence directory has unexpected entries."
    Directory.EnumerateFileSystemEntries(shaDirectory)
    |> Seq.map (fun path ->
        if not (regularFile path) then failwith "Receipt evidence entries must be regular non-symlink files."
        Path.GetFileName(path), File.ReadAllBytes(path))
    |> Map.ofSeq

let verifyReceiptDirectory directory =
    let root = Path.GetFullPath(directory)
    if not (Directory.Exists(root)) || isReparsePoint root then
        failwith "Receipt path must be a real directory."
    let expectedEntries = ["evidence"; "receipt.json"]
    let actualEntries = Directory.EnumerateFileSystemEntries(root) |> Seq.map Path.GetFileName |> Seq.sort |> Seq.toList
    if actualEntries <> expectedEntries then
        failwith "Receipt root entries are unexpected."
    let receiptPath = Path.Combine(root, "receipt.json")
    if not (regularFile receiptPath) then
        failwith "Receipt manifest must be a regular non-symlink file."
    let contents = readEvidenceContents root
    let node = JsonNode.Parse(File.ReadAllText(receiptPath))
    verifyReceipt node contents |> unwrap

let private gateDecisionText (work: WorkItem) =
    match work.Gate with
    | Some gate ->
        match gate.Decision with
        | Accept -> "accept"
        | Reject -> "reject"
        | Stop -> "stop"
    | None -> ""

let demo outputDirectory =
    let state, contents = createChangeState ()
    let digest = exportReceipt outputDirectory state contents
    let work = verifyReceiptDirectory outputDirectory
    objectOf
        [ "candidate", candidateJson work.Candidate
          "decision", JsonValue.Create("accept")
          "offlineVerification", JsonValue.Create("valid")
          "receiptSha256", JsonValue.Create(digest)
          "status", JsonValue.Create(statusText work.Status)
          "workId", JsonValue.Create(work.Id) ]
    |> canonical

let usage = "workstream-fsharp demo <new-receipt-directory> | workstream-fsharp verify <receipt-directory>"

[<EntryPoint>]
let main args =
    try
        match args |> Array.toList with
        | ["demo"; directory] -> printfn "%s" (demo directory); 0
        | ["verify"; directory] ->
            let work = verifyReceiptDirectory directory
            objectOf
                [ "candidate", candidateJson work.Candidate
                  "decision", JsonValue.Create(gateDecisionText work)
                  "status", JsonValue.Create(statusText work.Status)
                  "valid", JsonValue.Create(true)
                  "workId", JsonValue.Create(work.Id) ]
            |> canonical
            |> printfn "%s"
            0
        | _ ->
            eprintfn "%s" usage
            2
    with error ->
        eprintfn "error: %s" error.Message
        1
