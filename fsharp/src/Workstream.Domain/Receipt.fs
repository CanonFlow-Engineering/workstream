module Workstream.Domain.Receipt

open System
open System.Text.Json.Nodes
open Workstream.Domain.Canonical
open Workstream.Domain.Machine
open Workstream.Domain.Model

let schemaVersion = "workstream-fsharp-decision/0.1"

let private ensure condition message =
    if condition then Ok() else Error message

let limitations =
    [ "Actor labels are ledger labels and do not authenticate a person."
      "Event hashes are unkeyed and prove self-consistency, not authorship."
      "LLM review is non-authoritative and never substitutes for a human gate."
      "A local gate decision does not authorize merge, release, or deployment." ]

let private evidenceReferences events =
    events
    |> List.collect (fun event -> eventEvidence event.Body)
    |> List.distinctBy (fun evidence -> evidence.Sha256)
    |> List.sortBy (fun evidence -> evidence.Sha256)

let private evidenceReferenceJson evidence : JsonNode =
    objectOf
        [ "bytes", JsonValue.Create(evidence.Bytes)
          "path", JsonValue.Create($"evidence/sha256/{evidence.Sha256}")
          "sha256", JsonValue.Create(evidence.Sha256) ]

let private limitationsJson () : JsonNode =
    limitations |> Seq.map (fun value -> JsonValue.Create(value) :> JsonNode) |> arrayOf

let private coreJson work events evidence =
    objectOf
        [ "evidence", evidence |> Seq.map evidenceReferenceJson |> arrayOf
          "events", events |> Seq.map eventJson |> arrayOf
          "limitations", limitationsJson ()
          "schemaVersion", JsonValue.Create(schemaVersion)
          "work", workSummaryJson work ]

let buildReceipt state = result {
    let! replay = foldEvents state.Events
    do! ensure (replay.Work = state.Work) "Decision Receipt projection differs from replay."
    let! work =
        match state.Work with
        | Some value -> Ok value
        | None -> Error "Decision Receipt requires a work item."
    do! ensure (WorkItem.isTerminal work && work.Gate.IsSome) "Decision Receipt requires a terminal human gate."
    let evidence = evidenceReferences state.Events
    let core = coreJson work state.Events evidence
    let receipt = coreJson work state.Events evidence
    receipt["receiptSha256"] <- JsonValue.Create(core |> canonical |> sha256Text)
    return receipt, evidence
}

let private parseEvidenceReference (node: JsonNode) = result {
    match node with
    | :? JsonObject as objectNode -> do! requireExactKeys objectNode ["sha256"; "bytes"; "path"]
    | _ -> return! Error "Evidence reference must be an object."
    let evidenceNode =
        match node with
        | :? JsonObject as objectNode ->
            objectOf
                [ "sha256", objectNode["sha256"].DeepClone()
                  "bytes", objectNode["bytes"].DeepClone() ]
            :> JsonNode
        | _ -> null
    let! evidence = parseEvidence evidenceNode
    match node with
    | :? JsonObject as objectNode ->
        let! path =
            if objectNode.ContainsKey("path") then
                match objectNode["path"] with
                | :? JsonValue as value ->
                    let mutable text = ""
                    if value.TryGetValue<string>(&text) then Ok text else Error "Evidence path must be text."
                | _ -> Error "Evidence path must be text."
            else
                Error "Evidence path is missing."
        do! ensure (path = $"evidence/sha256/{evidence.Sha256}") "Evidence path does not match its digest."
        return evidence
    | _ -> return! Error "Evidence reference must be an object."
}

let verifyEvidenceBytes (evidenceList: Evidence list) (contents: Map<string, byte[]>) = result {
    do! ensure (contents.Count = evidenceList.Length) "Decision Receipt evidence file count differs from its manifest."
    for evidence in evidenceList do
        let! bytes =
            match contents |> Map.tryFind evidence.Sha256 with
            | Some value -> Ok value
            | None -> Error $"Decision Receipt evidence {evidence.Sha256} is missing."
        do! ensure (bytes.Length = evidence.Bytes && sha256Bytes bytes = evidence.Sha256) $"Decision Receipt evidence {evidence.Sha256} fails byte verification."
}

let verifyReceipt (node: JsonNode) (contents: Map<string, byte[]>) = result {
    let! objectNode =
        match node with
        | :? JsonObject as value -> Ok value
        | _ -> Error "Decision Receipt must be a JSON object."
    do! requireExactKeys objectNode ["evidence"; "events"; "limitations"; "receiptSha256"; "schemaVersion"; "work"]
    let! schemaNode =
        if objectNode.ContainsKey("schemaVersion") then Ok objectNode["schemaVersion"] else Error "Decision Receipt schema is missing."
    do! ensure (canonical schemaNode = canonical (JsonValue.Create(schemaVersion))) "Decision Receipt schema is unsupported."
    let! limitationsNode =
        if objectNode.ContainsKey("limitations") then Ok objectNode["limitations"] else Error "Decision Receipt limitations are missing."
    do! ensure (canonical limitationsNode = canonical (limitationsJson ())) "Decision Receipt limitations are altered."
    let! eventsNode =
        if objectNode.ContainsKey("events") then
            match objectNode["events"] with
            | :? JsonArray as value -> Ok value
            | _ -> Error "Decision Receipt events must be an array."
        else
            Error "Decision Receipt events are missing."
    let! events =
        eventsNode
        |> Seq.fold (fun parsed node -> result {
            let! current = parsed
            let! event = parseEvent node
            return current @ [event]
        }) (Ok [])
    do! ensure (not events.IsEmpty) "Decision Receipt events are empty."
    let! folded = foldEvents events
    let! work =
        match folded.Work with
        | Some value -> Ok value
        | None -> Error "Decision Receipt has no replayed work item."
    do! ensure (WorkItem.isTerminal work && work.Gate.IsSome) "Decision Receipt replay is not terminal."
    let! declaredWork =
        if objectNode.ContainsKey("work") then Ok objectNode["work"] else Error "Decision Receipt work summary is missing."
    do! ensure (canonical declaredWork = canonical (workSummaryJson work)) "Decision Receipt work summary differs from replay."
    let expectedEvidence = evidenceReferences events
    let expectedEvidenceJson = expectedEvidence |> Seq.map evidenceReferenceJson |> arrayOf |> canonical
    let! declaredEvidenceNode =
        if objectNode.ContainsKey("evidence") then Ok objectNode["evidence"] else Error "Decision Receipt evidence list is missing."
    do! ensure (canonical declaredEvidenceNode = expectedEvidenceJson) "Decision Receipt evidence list differs from events."
    let! declaredEvidence =
        match declaredEvidenceNode with
        | :? JsonArray as values ->
            values
            |> Seq.fold (fun parsed item -> result {
                let! current = parsed
                let! evidence = parseEvidenceReference item
                return current @ [evidence]
            }) (Ok [])
        | _ -> Error "Decision Receipt evidence list must be an array."
    do! verifyEvidenceBytes declaredEvidence contents
    let core = objectNode |> Seq.filter (fun pair -> pair.Key <> "receiptSha256") |> Seq.map (fun pair -> pair.Key, pair.Value.DeepClone()) |> objectOf
    let expectedHash = core |> canonical |> sha256Text
    let! declaredHashNode =
        if objectNode.ContainsKey("receiptSha256") then Ok objectNode["receiptSha256"] else Error "Decision Receipt hash is missing."
    do! ensure (canonical declaredHashNode = canonical (JsonValue.Create(expectedHash))) "Decision Receipt hash does not match its content."
    return work
}
