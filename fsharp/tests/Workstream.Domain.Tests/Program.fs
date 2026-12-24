module Workstream.Domain.Tests.Program

open System
open System.IO
open System.Text
open System.Text.Json.Nodes
open Expecto
open FsCheck
open Workstream.Domain.Canonical
open Workstream.Domain.Machine
open Workstream.Domain.Model
open Workstream.Cli.Program

let private evidence text = evidenceBytes text |> evidenceOfBytes

let private work state = state.Work.Value

let private start profile policy =
    appendMany
        LedgerState.empty
        [ human, WorkCreated("work-1", "Test work", profile, policy, demoCandidate)
          human, MandateIssued(evidence "mandate")
          architect, WorkClaimed ]

let private add state actor body = appendMany state [actor, body]

let private expectError fragment result =
    match result with
    | Error message -> Expect.stringContains message fragment "expected domain rejection"
    | Ok _ -> failtest $"Expected rejection containing {fragment}."

let private independentPolicy =
    { ReviewRequirement = IndependentReviewRequired
      RequiredAttachments = [Verification] }

let private activeChange policy =
    start Change policy
    |> fun state -> add state architect (EvidenceAttached(Verification, evidence "verification"))
    |> fun state -> add state tester (TestRecorded(PASS, evidence "test"))

let private fullDefectState () =
    start Defect WorkflowPolicy.empty
    |> fun state -> add state architect (DefectSymptomRecorded(evidence "symptom"))
    |> fun state -> add state architect (DefectRedReproRecorded("dotnet test --filter original", evidence "red"))
    |> fun state -> add state architect (DefectMinimized(evidence "minimized"))
    |> fun state -> add state architect (DefectCauseIdentified("stale candidate evidence", evidence "cause"))
    |> fun state -> add state architect (DefectRegressionVerified("original CLI scenario", evidence "regression"))

let private fullRuleState () =
    start RuleAdmission WorkflowPolicy.empty
    |> fun state -> add state architect (RuleScopeEvidenceRecorded(evidence "scope"))
    |> fun state -> add state architect (RuleSpecimensEvidenceRecorded(evidence "specimens"))
    |> fun state ->
        add state architect (
            RuleBiteProofRecorded(
                evidence "clean-pass",
                evidence "mutated-fail",
                evidence "restored-pass",
                evidence "consumer-pass"
            )
        )

let private withTempDirectory action =
    let path = Path.Combine(Path.GetTempPath(), $"workstream-fsharp-test-{Guid.NewGuid():N}")
    try
        action path
    finally
        if Directory.Exists(path) then Directory.Delete(path, true)

let domainTests =
    testList
        "F# deterministic workflow kernel"
        [ testCase "Change demo accepts with independent evidence and no LLM unlock"
          <| fun () ->
              let state, _ = createChangeState ()
              Expect.equal (work state).Status Accepted "accepted"
              Expect.equal (work state).Review.Value.Actor reviewer "independent reviewer"

          testCase "Change accepts without review when policy does not require one"
          <| fun () ->
              let state = activeChange WorkflowPolicy.empty |> fun current -> add current human (GateDecided Accept)
              Expect.equal (work state).Status Accepted "human test-backed acceptance"

          testCase "LLM review cannot satisfy independent review policy"
          <| fun () ->
              let active = activeChange { independentPolicy with RequiredAttachments = [] }
              let reviewed =
                  add active
                      { Kind = LlmJudge; Id = "judge" }
                      (ReviewRecorded(Pass, evidence "llm-standards", Pass, evidence "llm-spec"))
              Expect.equal (work reviewed).Review.Value.Actor.Kind LlmJudge "review retained"
              let rejected = append human "2026-12-24T00:10:00Z" (GateDecided Accept) reviewed
              expectError "Acceptance requires" rejected

          testCase "Candidate update clears current test and review while retaining attachment history"
          <| fun () ->
              let active =
                  activeChange independentPolicy
                  |> fun state -> add state reviewer (ReviewRecorded(Pass, evidence "standards", Pass, evidence "spec"))
              let updated =
                  append architect
                      "2026-12-24T00:10:00Z"
                      (CandidateUpdated { demoCandidate with Commit = "fedcba9876543210fedcba9876543210fedcba98" })
                      active
                  |> unwrap
              Expect.isNone (work updated).Test "test cleared"
              Expect.isNone (work updated).Review "review cleared"
              Expect.equal (work updated).Attachments.Length 1 "history retained"
              Expect.equal (work updated).Attachments.Head.Candidate demoCandidate "old candidate explicit"
              Expect.equal (work updated).Candidate.Commit "fedcba9876543210fedcba9876543210fedcba98" "new candidate"

          testCase "Stale required attachment cannot approve a new candidate"
          <| fun () ->
              let updated =
                  activeChange independentPolicy
                  |> fun state -> add state reviewer (ReviewRecorded(Pass, evidence "standards", Pass, evidence "spec"))
                  |> fun state ->
                      append architect
                          "2026-12-24T00:10:00Z"
                          (CandidateUpdated { demoCandidate with Commit = "fedcba9876543210fedcba9876543210fedcba98" })
                          state
                      |> unwrap
                  |> fun state -> add state tester (TestRecorded(PASS, evidence "new-test"))
                  |> fun state -> add state reviewer (ReviewRecorded(Pass, evidence "new-standards", Pass, evidence "new-spec"))
              expectError "Acceptance requires" (append human "2026-12-24T00:11:00Z" (GateDecided Accept) updated)

          testCase "Updating to a previous candidate never reactivates old attachments"
          <| fun () ->
              let other = { demoCandidate with Commit = String('b', 40) }
              let policy = { WorkflowPolicy.empty with RequiredAttachments = [Verification] }
              let rec histories length =
                  if length = 0 then [[]]
                  else
                      [ for prefix in histories (length - 1) do
                            for candidate in [demoCandidate; other] do
                                yield candidate :: prefix ]
              for changes in [1..3] |> List.collect histories do
                  let current =
                      changes
                      |> List.fold (fun state next -> add state architect (CandidateUpdated next)) (activeChange policy)
                      |> fun state -> add state tester (TestRecorded(PASS, evidence "fresh-test"))
                  Expect.equal (work current).Attachments.Length 1 "keep history"
                  expectError "Acceptance requires" (append human "now" (GateDecided Accept) current)
                  let gate = add (activeChange policy) human (GateDecided Accept) |> fun item -> List.last item.Events
                  let pending =
                      { gate with Sequence = current.Events.Length + 1
                                  PreviousSha256 = (List.last current.Events).Sha256 }
                  let attempted = { pending with Sha256 = hashEvent pending }
                  expectError "Acceptance requires" (foldEvents (current.Events @ [attempted]))
                  let renewed = add current architect (EvidenceAttached(Verification, evidence "fresh-verification"))
                  let accepted = add renewed human (GateDecided Accept)
                  Expect.equal (foldEvents accepted.Events) (Ok accepted) "renewed evidence replays"

          testCase "Every completed Defect stage stays reserved through review"
          <| fun () ->
              let stages =
                  [ (fun item -> DefectSymptomRecorded item)
                    (fun item -> DefectRedReproRecorded("test", item))
                    (fun item -> DefectMinimized item)
                    (fun item -> DefectCauseIdentified("cause", item))
                    (fun item -> DefectRegressionVerified("seam", item))
                    (fun item -> TestRecorded(PASS, item))
                    (fun item -> ReviewRecorded(Pass, item, Pass, evidence "spec")) ]
              let mutable current = start Defect WorkflowPolicy.empty
              for index, stage in List.indexed stages do
                  let actor = if index = 6 then reviewer elif index = 5 then tester else architect
                  for earlier in 0 .. index - 1 do
                      expectError "distinct" (append actor "now" (stage (evidence (string earlier))) current)
                  current <- add current actor (stage (evidence (string index)))
              Expect.equal (foldEvents current.Events) (Ok current) "all unique transitions replay"

          testCase "Rule scope evidence cannot serve as a later proof, attachment or test"
          <| fun () ->
              let current =
                  start RuleAdmission WorkflowPolicy.empty
                  |> fun state -> add state architect (RuleScopeEvidenceRecorded(evidence "scope"))
                  |> fun state -> add state architect (RuleSpecimensEvidenceRecorded(evidence "specimens"))
              let proof = RuleBiteProofRecorded(evidence "a", evidence "scope", evidence "c", evidence "d")
              expectError "distinct" (append architect "now" proof current)
              let complete = fullRuleState ()
              for label in ["scope"; "specimens"; "clean-pass"; "mutated-fail"; "restored-pass"; "consumer-pass"] do
                  expectError "distinct" (append architect "now" (EvidenceAttached(Other, evidence label)) complete)
                  expectError "distinct" (append tester "now" (TestRecorded(PASS, evidence label)) complete)

          testCase "Replay rejects a well-formed chain that reuses nonadjacent evidence"
          <| fun () ->
              let current = fullDefectState ()
              let valid = add current tester (TestRecorded(PASS, evidence "test"))
              let duplicate = { List.last valid.Events with Body = TestRecorded(PASS, evidence "symptom") }
              let altered = { duplicate with Sha256 = hashEvent duplicate }
              let history = current.Events @ [altered]
              Expect.equal (verifyEventChain history) (Ok ()) "hash integrity alone is insufficient"
              expectError "distinct" (foldEvents history)

          testCase "Live append rejects records the offline decoder would refuse"
          <| fun () ->
              let current = start Change WorkflowPolicy.empty
              let bad = { demoCandidate with Commit = "invalid" }
              expectError "commit" (append architect "now" (CandidateUpdated bad) current)
              expectError "commit" (append human "now" (WorkCreated("demo", "Demo", Change, WorkflowPolicy.empty, bad)) LedgerState.empty)
              expectError "Actor" (append { tester with Id = " " } "now" (TestRecorded(PASS, evidence "test")) current)
              expectError "timestamp" (append tester " " (TestRecorded(PASS, evidence "test")) current)
              expectError "non-negative" (append tester "now" (TestRecorded(PASS, { evidence "test" with Bytes = -1 })) current)

          testCase "A single supplied event must extend the chain"
          <| fun () ->
              let current = start Change WorkflowPolicy.empty
              let valid = add current tester (TestRecorded(PASS, evidence "test"))
              let last = List.last valid.Events
              expectError "hash" (applyEvent { last with Sha256 = zeroHash } current)
              Expect.equal (applyEvent last current) (Ok valid) "valid extension"

          testCase "Receipt construction rejects an inconsistent projection"
          <| fun () ->
              let state, _ = createChangeState ()
              let altered = { state with Work = Some { work state with Id = "other" } }
              expectError "replay" (Workstream.Domain.Receipt.buildReceipt altered)

          testCase "Receipt export checks all bytes before creating output"
          <| fun () ->
              withTempDirectory (fun path ->
                  let state, contents = createChangeState ()
                  let bad = contents |> Map.map (fun _ _ -> evidenceBytes "wrong")
                  Expect.throws (fun () -> exportReceipt path state bad |> ignore) "bad bytes"
                  Expect.isFalse (Directory.Exists path) "no partial receipt")

          testCase "Defect profile rejects red reproduction before symptom"
          <| fun () ->
              let state = start Defect WorkflowPolicy.empty
              expectError "recorded symptom" (append architect "2026-12-24T00:10:00Z" (DefectRedReproRecorded("test", evidence "red")) state)

          testCase "Defect full evidence path accepts"
          <| fun () ->
              let state =
                  fullDefectState ()
                  |> fun current -> add current tester (TestRecorded(PASS, evidence "test"))
                  |> fun current -> add current human (GateDecided Accept)
              Expect.equal (work state).Status Accepted "defect accepted"

          testCase "Defect passing test without completed diagnosis cannot accept"
          <| fun () ->
              let state = start Defect WorkflowPolicy.empty |> fun current -> add current tester (TestRecorded(PASS, evidence "test"))
              Expect.equal (work state).Status InProgress "profile incomplete"
              expectError "Acceptance requires" (append human "2026-12-24T00:10:00Z" (GateDecided Accept) state)

          testCase "Candidate update resets defect profile progress"
          <| fun () ->
              let state =
                  fullDefectState ()
                  |> fun current ->
                      append human
                          "2026-12-24T00:10:00Z"
                          (CandidateUpdated { demoCandidate with Commit = "fedcba9876543210fedcba9876543210fedcba98" })
                          current
                      |> unwrap
              Expect.equal (work state).Progress (DefectProgress DefectNotStarted) "defect reset"

          testCase "Rule admission rejects proof before specimens"
          <| fun () ->
              let state =
                  start RuleAdmission WorkflowPolicy.empty
                  |> fun current -> add current architect (RuleScopeEvidenceRecorded(evidence "scope"))
              let body = RuleBiteProofRecorded(evidence "a", evidence "b", evidence "c", evidence "d")
              expectError "requires recorded specimens" (append architect "2026-12-24T00:10:00Z" body state)

          testCase "Rule admission rejects reused proof evidence"
          <| fun () ->
              let state =
                  start RuleAdmission WorkflowPolicy.empty
                  |> fun current -> add current architect (RuleScopeEvidenceRecorded(evidence "scope"))
                  |> fun current -> add current architect (RuleSpecimensEvidenceRecorded(evidence "specimens"))
              let body = RuleBiteProofRecorded(evidence "same", evidence "same", evidence "c", evidence "d")
              expectError "distinct evidence" (append architect "2026-12-24T00:10:00Z" body state)

          testCase "Rule admission complete pass-fail-pass and consumer proof accepts"
          <| fun () ->
              let state =
                  fullRuleState ()
                  |> fun current -> add current tester (TestRecorded(PASS, evidence "test"))
                  |> fun current -> add current human (GateDecided Accept)
              Expect.equal (work state).Status Accepted "rule admitted by human"

          testCase "Rule admission without complete bite proof cannot accept"
          <| fun () ->
              let state =
                  start RuleAdmission WorkflowPolicy.empty
                  |> fun current -> add current architect (RuleScopeEvidenceRecorded(evidence "scope"))
                  |> fun current -> add current architect (RuleSpecimensEvidenceRecorded(evidence "specimens"))
                  |> fun current -> add current tester (TestRecorded(PASS, evidence "test"))
              Expect.equal (work state).Status InProgress "rule incomplete"
              expectError "Acceptance requires" (append human "2026-12-24T00:10:00Z" (GateDecided Accept) state)

          testCase "Review axes remain separate and advisory"
          <| fun () ->
              let state =
                  activeChange { independentPolicy with RequiredAttachments = [] }
                  |> fun current -> add current reviewer (ReviewRecorded(Pass, evidence "standards", Fail, evidence "spec"))
                  |> fun current -> add current human (GateDecided Accept)
              Expect.equal (work state).Review.Value.StandardsVerdict Pass "standards pass"
              Expect.equal (work state).Review.Value.SpecVerdict Fail "spec fail retained"
              Expect.equal (work state).Status Accepted "human decides with findings visible"

          testCase "Review evidence cannot be reused across axes"
          <| fun () ->
              let state = activeChange independentPolicy
              expectError "distinct" (append reviewer "2026-12-24T00:10:00Z" (ReviewRecorded(Pass, evidence "same", Fail, evidence "same")) state)

          testCase "Mandate bytes cannot serve as test evidence"
          <| fun () ->
              let state = start Change WorkflowPolicy.empty
              expectError "differ from mandate" (append tester "2026-12-24T00:10:00Z" (TestRecorded(PASS, evidence "mandate")) state)

          testCase "Terminal work rejects candidate updates"
          <| fun () ->
              let state, _ = createChangeState ()
              let body = CandidateUpdated { demoCandidate with Commit = "fedcba9876543210fedcba9876543210fedcba98" }
              expectError "final" (append human "2026-12-24T00:10:00Z" body state)

          testCase "Human can reject without test evidence"
          <| fun () ->
              let state = start Change WorkflowPolicy.empty |> fun current -> add current human (GateDecided Reject)
              Expect.equal (work state).Status Rejected "rejected"

          testCase "Human can stop active work"
          <| fun () ->
              let state = start Change WorkflowPolicy.empty |> fun current -> add current human (GateDecided Stop)
              Expect.equal (work state).Status Stopped "stopped"

          testCase "Agent cannot record a human gate"
          <| fun () ->
              let state = start Change WorkflowPolicy.empty
              expectError "human actor" (append architect "2026-12-24T00:10:00Z" (GateDecided Reject) state)

          testCase "Review regression: Defect tester cannot bypass mandate and claim"
          <| fun () ->
              let state =
                  appendMany
                      LedgerState.empty
                      [ human, WorkCreated("defect-ready", "Defect without claim", Defect, WorkflowPolicy.empty, demoCandidate) ]
              expectError "mandated and claimed" (append tester "2026-12-24T00:10:00Z" (DefectSymptomRecorded(evidence "symptom")) state)

          testCase "Review regression: Rule tester cannot bypass mandate and claim"
          <| fun () ->
              let state =
                  appendMany
                      LedgerState.empty
                      [ human, WorkCreated("rule-ready", "Rule without claim", RuleAdmission, WorkflowPolicy.empty, demoCandidate)
                        human, MandateIssued(evidence "mandate") ]
              expectError "mandated and claimed" (append tester "2026-12-24T00:10:00Z" (RuleScopeEvidenceRecorded(evidence "scope")) state)

          testCase "Review regression: nested event fields fail closed"
          <| fun () ->
              let state, _ = createChangeState ()
              let json = eventJson state.Events.Head
              let actor = json["actor"] :?> JsonObject
              actor["verified"] <- JsonValue.Create(true)
              expectError "fields" (parseEvent json)

          testCase "Review regression: invalid artifact digest type fails closed"
          <| fun () ->
              let json = candidateJson demoCandidate :?> JsonObject
              json["artifactSha256"] <- JsonValue.Create(123)
              expectError "artifact" (parseCandidate json)

          testCase "Review regression: mandate evidence cannot satisfy an attachment"
          <| fun () ->
              let state = start Change WorkflowPolicy.empty
              expectError "distinct" (append architect "2026-12-24T00:10:00Z" (EvidenceAttached(Verification, evidence "mandate")) state)

          testCase "Review regression: Defect stages require distinct evidence"
          <| fun () ->
              let state = start Defect WorkflowPolicy.empty |> fun current -> add current architect (DefectSymptomRecorded(evidence "same"))
              expectError "distinct" (append architect "2026-12-24T00:10:00Z" (DefectRedReproRecorded("test", evidence "same")) state)

          testCase "Review regression: duplicate digest with different byte count is rejected"
          <| fun () ->
              let state = start Change WorkflowPolicy.empty
              let duplicate = { Sha256 = (evidence "mandate").Sha256; Bytes = 999999 }
              expectError "byte count" (append architect "2026-12-24T00:10:00Z" (EvidenceAttached(Other, duplicate)) state)

          testCase "Review regression: SHA and commit validators accept ASCII hex only"
          <| fun () ->
              let unicodeDigits = String('\u0660', 64)
              expectError "hex" (Candidate.create "canonflow/sample" unicodeDigits None)
              expectError "SHA-256" (Evidence.create unicodeDigits 1)

          testCase "Review regression: work id rejects trailing newline"
          <| fun () ->
              let body = WorkCreated("work-1\n", "Invalid id", Change, WorkflowPolicy.empty, demoCandidate)
              expectError "identifier" (append human "2026-12-24T00:10:00Z" body LedgerState.empty)

          testCase "Second review regression: non-adjacent Defect evidence cannot be reused"
          <| fun () ->
              let state =
                  start Defect WorkflowPolicy.empty
                  |> fun current -> add current architect (DefectSymptomRecorded(evidence "e1"))
                  |> fun current -> add current architect (DefectRedReproRecorded("cmd", evidence "e2"))
              expectError "distinct" (append architect "2026-12-24T00:10:00Z" (DefectMinimized(evidence "e1")) state)

          testCase "Second review regression: test cannot reuse any current-candidate profile evidence"
          <| fun () ->
              let state = fullDefectState ()
              expectError "distinct" (append tester "2026-12-24T00:10:00Z" (TestRecorded(PASS, evidence "symptom")) state)

          testCase "Second review regression: Rule proof cannot reuse scope evidence"
          <| fun () ->
              let state =
                  start RuleAdmission WorkflowPolicy.empty
                  |> fun current -> add current architect (RuleScopeEvidenceRecorded(evidence "scope"))
                  |> fun current -> add current architect (RuleSpecimensEvidenceRecorded(evidence "specimens"))
              let body = RuleBiteProofRecorded(evidence "scope", evidence "e3", evidence "e4", evidence "e5")
              expectError "distinct" (append architect "2026-12-24T00:10:00Z" body state)

          testCase "Second review regression: review cannot reuse a replaced test's evidence"
          <| fun () ->
              let state =
                  start Change WorkflowPolicy.empty
                  |> fun current -> add current tester (TestRecorded(FAIL, evidence "failed-test"))
                  |> fun current -> add current tester (TestRecorded(PASS, evidence "passing-test"))
              let body = ReviewRecorded(Pass, evidence "failed-test", Pass, evidence "spec")
              expectError "distinct" (append reviewer "2026-12-24T00:10:00Z" body state)

          testCase "Epoch regression: same-candidate update makes old required attachment stale"
          <| fun () ->
              let active =
                  activeChange independentPolicy
                  |> fun state -> add state reviewer (ReviewRecorded(Pass, evidence "standards", Pass, evidence "spec"))
              let updated =
                  append architect "2026-12-24T00:10:00Z" (CandidateUpdated demoCandidate) active |> unwrap
                  |> fun state -> add state tester (TestRecorded(PASS, evidence "verification"))
                  |> fun state -> add state reviewer (ReviewRecorded(Pass, evidence "standards", Pass, evidence "spec"))
              expectError "Acceptance requires" (append human "2026-12-24T00:11:00Z" (GateDecided Accept) updated)

          testCase "Epoch regression: candidate revert makes earlier Defect attachment stale"
          <| fun () ->
              let policy = { ReviewRequirement = ReviewNotRequired; RequiredAttachments = [Diagnosis] }
              let secondCandidate = { demoCandidate with Commit = "fedcba9876543210fedcba9876543210fedcba98" }
              let state =
                  start Defect policy
                  |> fun current -> add current architect (EvidenceAttached(Diagnosis, evidence "diagnosis-attachment"))
                  |> fun current -> (append architect "2026-12-24T00:10:00Z" (CandidateUpdated secondCandidate) current |> unwrap)
                  |> fun current -> (append architect "2026-12-24T00:11:00Z" (CandidateUpdated demoCandidate) current |> unwrap)
                  |> fun current -> add current architect (DefectSymptomRecorded(evidence "diagnosis-attachment"))
                  |> fun current -> add current architect (DefectRedReproRecorded("cmd", evidence "red"))
                  |> fun current -> add current architect (DefectMinimized(evidence "minimized"))
                  |> fun current -> add current architect (DefectCauseIdentified("cause", evidence "cause"))
                  |> fun current -> add current architect (DefectRegressionVerified("seam", evidence "regression"))
                  |> fun current -> add current tester (TestRecorded(PASS, evidence "test"))
              expectError "Acceptance requires" (append human "2026-12-24T00:12:00Z" (GateDecided Accept) state)

          testCase "Canonical JSON sorts keys and preserves Unicode"
          <| fun () ->
              let node =
                  objectOf
                      [ "unicode", JsonValue.Create("λ")
                        "a", JsonValue.Create(1)
                        "array", arrayOf [JsonValue.Create(true) :> JsonNode; null] ]
              Expect.equal (canonical node) "{\"a\":1,\"array\":[true,null],\"unicode\":\"λ\"}" "canonical bytes"

          testCase "Every event survives JSON decode and replay"
          <| fun () ->
              let state, _ = createChangeState ()
              let decoded = state.Events |> List.map (eventJson >> parseEvent >> unwrap)
              Expect.equal decoded state.Events "event roundtrip"
              let replayed = foldEvents decoded |> unwrap
              Expect.equal (workSummaryJson (work replayed) |> canonical) (workSummaryJson (work state) |> canonical) "same replay summary"

          testCase "Portable profile examples match accepted F# event histories"
          <| fun () ->
              let path = Path.Combine(AppContext.BaseDirectory, "workflows.json")
              let catalog = File.ReadAllText(path) |> JsonNode.Parse
              let profiles = catalog["profiles"].AsArray()
              let schema = catalog["receiptSchema"].GetValue<string>()
              Expect.equal schema Workstream.Domain.Receipt.schemaVersion "receipt identity"
              let cases = [start Change WorkflowPolicy.empty; fullDefectState (); fullRuleState ()]
              Expect.equal profiles.Count cases.Length "one example per profile"
              for current in cases do
                  let accepted =
                      appendMany current
                          [ tester, TestRecorded(PASS, evidence "test")
                            reviewer, ReviewRecorded(Pass, evidence "standards", Pass, evidence "spec")
                            human, GateDecided Accept ]
                  let identity = profileText (work accepted).Profile + "/1"
                  let profile = profiles |> Seq.find (fun item -> item["id"].GetValue<string>() = identity)
                  Expect.isTrue (profile["humanGate"].GetValue<bool>()) "human gate required"
                  let declared = profile["events"].AsArray() |> Seq.map (fun item -> item.GetValue<string>()) |> Seq.toList
                  let actual = accepted.Events |> List.map (fun event -> ((eventJson event)["type"]).GetValue<string>())
                  Expect.equal declared actual identity
                  let decoded = accepted.Events |> List.map (eventJson >> parseEvent >> unwrap)
                  Expect.equal (foldEvents decoded) (Ok accepted) "profile replay"

          testCase "Verdict combination preserves precedence laws"
          <| fun () ->
              let values = [Pass; Fail; Inconclusive; ToolFailure]
              for left in values do
                  for right in values do
                      Expect.equal (Verdict.combine left right) (Verdict.combine right left) "commutative"
                      Expect.equal (Verdict.combine Pass right) right "Pass identity"
                      Expect.equal (Verdict.combine ToolFailure right) ToolFailure "ToolFailure dominates"

          testCase "FsCheck: generated UTF-8 evidence always has a valid digest and byte count"
          <| fun () ->
              let property (input: string) =
                  let bytes = if isNull input then [||] else Encoding.UTF8.GetBytes(input)
                  let item = evidenceOfBytes bytes
                  Validation.isSha256 item.Sha256 && item.Bytes = bytes.Length
              Check.QuickThrowOnFailure property ]

let receiptTests =
    testList
        "Offline Decision Receipt"
        [ testCase "Exported Change receipt verifies independently"
          <| fun () ->
              withTempDirectory (fun path ->
                  let state, contents = createChangeState ()
                  exportReceipt path state contents |> ignore
                  let verified = verifyReceiptDirectory path
                  Expect.equal verified.Status Accepted "offline accepted"
                  Expect.equal verified.Candidate demoCandidate "candidate bound"
                  let raw = File.ReadAllBytes(Path.Combine(path, "receipt.json"))
                  Expect.isTrue (raw.Length > 0 && raw[0] <> 0xEFuy) "canonical JSON has no UTF-8 BOM")

          testCase "Evidence byte tampering is rejected"
          <| fun () ->
              withTempDirectory (fun path ->
                  let state, contents = createChangeState ()
                  exportReceipt path state contents |> ignore
                  let file = Directory.EnumerateFiles(Path.Combine(path, "evidence", "sha256")) |> Seq.head
                  let bytes = File.ReadAllBytes(file)
                  bytes[0] <- bytes[0] ^^^ 1uy
                  File.WriteAllBytes(file, bytes)
                  Expect.throws (fun () -> verifyReceiptDirectory path |> ignore) "tamper rejected")

          testCase "Event tampering is rejected"
          <| fun () ->
              withTempDirectory (fun path ->
                  let state, contents = createChangeState ()
                  exportReceipt path state contents |> ignore
                  let receiptPath = Path.Combine(path, "receipt.json")
                  let altered = File.ReadAllText(receiptPath).Replace("2026-12-24T00:00:01Z", "2026-12-24T00:00:09Z")
                  File.WriteAllText(receiptPath, altered)
                  Expect.throws (fun () -> verifyReceiptDirectory path |> ignore) "event tamper rejected")

          testCase "Review regression: unexpected evidence subdirectory is rejected"
          <| fun () ->
              withTempDirectory (fun path ->
                  let state, contents = createChangeState ()
                  exportReceipt path state contents |> ignore
                  Directory.CreateDirectory(Path.Combine(path, "evidence", "sha256", "unexpected")) |> ignore
                  Expect.throws (fun () -> verifyReceiptDirectory path |> ignore) "unexpected directory rejected" |> ignore)

          testCase "Unexpected evidence bytes are rejected"
          <| fun () ->
              withTempDirectory (fun path ->
                  let state, contents = createChangeState ()
                  exportReceipt path state contents |> ignore
                  File.WriteAllText(Path.Combine(path, "evidence", "sha256", String('0', 64)), "extra")
                  Expect.throws (fun () -> verifyReceiptDirectory path |> ignore) "extra evidence rejected" |> ignore) ]

[<Tests>]
let allTests =
    testList "Workstream F#" [domainTests; receiptTests]
