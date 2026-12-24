module Workstream.Domain.Canonical

open System
open System.Collections.Generic
open System.Security.Cryptography
open System.Text
open System.Text.Json.Nodes
open Workstream.Domain.Model

let zeroHash = String('0', 64)

let private jsonString (value: string) : JsonNode = JsonValue.Create(value)
let private jsonInt (value: int) : JsonNode = JsonValue.Create(value)

let objectOf (values: (string * JsonNode) seq) =
    let result = JsonObject()
    for key, value in values do
        result[key] <- value
    result

let arrayOf<'T when 'T :> JsonNode> (values: seq<'T>) : JsonNode =
    let result = JsonArray()
    for value in values do
        result.Add(value :> JsonNode)
    result :> JsonNode

let actorKindText kind =
    match kind with
    | Human -> "human"
    | ArchitectAgent -> "architect-agent"
    | IndependentTester -> "independent-tester"
    | IndependentReviewer -> "independent-reviewer"
    | LlmJudge -> "llm-judge"

let profileText profile =
    match profile with
    | Change -> "change"
    | Defect -> "defect"
    | RuleAdmission -> "rule-admission"

let evidenceKindText kind =
    match kind with
    | Specification -> "specification"
    | Diagnosis -> "diagnosis"
    | Verification -> "verification"
    | ReviewNote -> "review-note"
    | Other -> "other"

let verdictText verdict =
    match verdict with
    | Pass -> "Pass"
    | Fail -> "Fail"
    | Inconclusive -> "Inconclusive"
    | ToolFailure -> "ToolFailure"

let statusText status =
    match status with
    | Ready -> "ready"
    | Claimed -> "claimed"
    | InProgress -> "in-progress"
    | AwaitingGate -> "awaiting-gate"
    | Accepted -> "accepted"
    | Rejected -> "rejected"
    | Stopped -> "stopped"

let actorJson (actor: Actor) : JsonNode =
    objectOf
        [ "id", jsonString actor.Id
          "kind", jsonString (actorKindText actor.Kind) ]

let candidateJson (candidate: Candidate) : JsonNode =
    objectOf
        [ "artifactSha256", (match candidate.ArtifactSha256 with Some value -> jsonString value | None -> null)
          "commit", jsonString candidate.Commit
          "repository", jsonString candidate.Repository ]

let evidenceJson (evidence: Evidence) : JsonNode =
    objectOf
        [ "bytes", jsonInt evidence.Bytes
          "sha256", jsonString evidence.Sha256 ]

let policyJson (policy: WorkflowPolicy) : JsonNode =
    let requirement =
        match policy.ReviewRequirement with
        | ReviewNotRequired -> "not-required"
        | AnyReviewRequired -> "any-review"
        | IndependentReviewRequired -> "independent-review"
    objectOf
        [ "requiredAttachments", arrayOf (policy.RequiredAttachments |> Seq.map (evidenceKindText >> jsonString))
          "reviewRequirement", jsonString requirement ]

let private testVerdictText verdict =
    match verdict with
    | PASS -> "PASS"
    | FAIL -> "FAIL"
    | BLOCKED -> "BLOCKED"

let eventTypeAndPayload body =
    match body with
    | WorkCreated(workId, title, profile, policy, candidate) ->
        "work.created",
        objectOf
            [ "candidate", candidateJson candidate
              "policy", policyJson policy
              "profile", jsonString (profileText profile)
              "title", jsonString title
              "workId", jsonString workId ]
    | MandateIssued evidence -> "mandate.issued", objectOf [ "evidence", evidenceJson evidence ]
    | WorkClaimed -> "work.claimed", objectOf []
    | CandidateUpdated candidate -> "candidate.updated", objectOf [ "candidate", candidateJson candidate ]
    | EvidenceAttached(kind, evidence) ->
        "evidence.attached", objectOf [ "evidence", evidenceJson evidence; "kind", jsonString (evidenceKindText kind) ]
    | TestRecorded(verdict, evidence) ->
        "test.recorded", objectOf [ "evidence", evidenceJson evidence; "verdict", jsonString (testVerdictText verdict) ]
    | ReviewRecorded(standardsVerdict, standardsEvidence, specVerdict, specEvidence) ->
        "review.recorded",
        objectOf
            [ "specEvidence", evidenceJson specEvidence
              "specVerdict", jsonString (verdictText specVerdict)
              "standardsEvidence", evidenceJson standardsEvidence
              "standardsVerdict", jsonString (verdictText standardsVerdict) ]
    | DefectSymptomRecorded evidence -> "defect.symptom-recorded", objectOf [ "evidence", evidenceJson evidence ]
    | DefectRedReproRecorded(command, evidence) ->
        "defect.red-repro-recorded", objectOf [ "evidence", evidenceJson evidence; "reproCommand", jsonString command ]
    | DefectMinimized evidence -> "defect.minimized", objectOf [ "evidence", evidenceJson evidence ]
    | DefectCauseIdentified(hypothesis, evidence) ->
        "defect.cause-identified", objectOf [ "evidence", evidenceJson evidence; "hypothesis", jsonString hypothesis ]
    | DefectRegressionVerified(seam, evidence) ->
        "defect.regression-verified", objectOf [ "evidence", evidenceJson evidence; "regressionSeam", jsonString seam ]
    | RuleScopeEvidenceRecorded evidence -> "rule.scope-defined", objectOf [ "evidence", evidenceJson evidence ]
    | RuleSpecimensEvidenceRecorded evidence -> "rule.specimens-recorded", objectOf [ "evidence", evidenceJson evidence ]
    | RuleBiteProofRecorded(cleanPass, mutatedFail, restoredPass, packagedConsumerPass) ->
        "rule.bite-recorded",
        objectOf
            [ "cleanPass", evidenceJson cleanPass
              "mutatedFail", evidenceJson mutatedFail
              "packagedConsumerPass", evidenceJson packagedConsumerPass
              "restoredPass", evidenceJson restoredPass ]
    | GateDecided decision ->
        let text = match decision with Accept -> "accept" | Reject -> "reject" | Stop -> "stop"
        "gate.decided", objectOf [ "decision", jsonString text ]

let eventMaterial (event: LedgerEvent) =
    let eventType, payload = eventTypeAndPayload event.Body
    objectOf
        [ "actor", actorJson event.Actor
          "payload", payload
          "previousSha256", jsonString event.PreviousSha256
          "sequence", jsonInt event.Sequence
          "timestamp", jsonString event.Timestamp
          "type", jsonString eventType ]

let eventJson (event: LedgerEvent) =
    let result = eventMaterial event
    result["sha256"] <- jsonString event.Sha256
    result

let workSummaryJson (work: WorkItem) : JsonNode =
    objectOf
        [ "candidate", candidateJson work.Candidate
          "decision", (match work.Gate with Some gate -> jsonString (match gate.Decision with Accept -> "accept" | Reject -> "reject" | Stop -> "stop") | None -> null)
          "id", jsonString work.Id
          "profile", jsonString (profileText work.Profile)
          "status", jsonString (statusText work.Status) ]

let private appendEscapedString (builder: StringBuilder) (value: string) =
    builder.Append('"') |> ignore
    for character in value do
        match character with
        | '"' -> builder.Append("\\\"") |> ignore
        | '\\' -> builder.Append("\\\\") |> ignore
        | '\b' -> builder.Append("\\b") |> ignore
        | '\f' -> builder.Append("\\f") |> ignore
        | '\n' -> builder.Append("\\n") |> ignore
        | '\r' -> builder.Append("\\r") |> ignore
        | '\t' -> builder.Append("\\t") |> ignore
        | c when int c < 0x20 -> builder.Append($"\\u{int c:x4}") |> ignore
        | c -> builder.Append(c) |> ignore
    builder.Append('"') |> ignore

let canonical (node: JsonNode) =
    let builder = StringBuilder()
    let rec append (current: JsonNode) =
        if isNull current then
            builder.Append("null") |> ignore
        else
            match current with
            | :? JsonObject as objectNode ->
                builder.Append('{') |> ignore
                let mutable first = true
                for pair in objectNode |> Seq.sortWith (fun left right -> StringComparer.Ordinal.Compare(left.Key, right.Key)) do
                    if not first then builder.Append(',') |> ignore
                    first <- false
                    appendEscapedString builder pair.Key
                    builder.Append(':') |> ignore
                    append pair.Value
                builder.Append('}') |> ignore
            | :? JsonArray as arrayNode ->
                builder.Append('[') |> ignore
                let mutable first = true
                for item in arrayNode do
                    if not first then builder.Append(',') |> ignore
                    first <- false
                    append item
                builder.Append(']') |> ignore
            | :? JsonValue as valueNode ->
                let mutable text = ""
                let mutable integer = 0
                let mutable boolean = false
                if valueNode.TryGetValue<string>(&text) then
                    appendEscapedString builder text
                elif valueNode.TryGetValue<int>(&integer) then
                    builder.Append(integer.ToString(Globalization.CultureInfo.InvariantCulture)) |> ignore
                elif valueNode.TryGetValue<bool>(&boolean) then
                    builder.Append(if boolean then "true" else "false") |> ignore
                else
                    builder.Append(valueNode.ToJsonString()) |> ignore
            | _ -> invalidOp "Unsupported JSON node."
    append node
    builder.ToString()

let sha256Bytes (bytes: byte[]) =
    SHA256.HashData(bytes) |> Convert.ToHexString |> fun value -> value.ToLowerInvariant()

let sha256Text (value: string) =
    sha256Bytes (Encoding.UTF8.GetBytes(value))

let hashEvent event =
    eventMaterial event |> canonical |> sha256Text

type ResultBuilder() =
    member _.Bind(value, binder) = Result.bind binder value
    member _.Return(value) = Ok value
    member _.ReturnFrom(value: Result<_, _>) = value
    member _.Delay(generator: unit -> Result<'T, 'E>) = generator()
    member _.Combine(first: Result<unit, 'E>, second: Result<'T, 'E>) =
        match first with
        | Ok() -> second
        | Error message -> Error message
    member _.Zero() = Ok()
    member _.For(values: seq<'T>, body: 'T -> Result<unit, 'E>) =
        let mutable outcome = Ok()
        for value in values do
            match outcome with
            | Ok() ->
                match body value with
                | Ok() -> ()
                | Error message -> outcome <- Error message
            | Error _ -> ()
        outcome

let result = ResultBuilder()

let private asObject (node: JsonNode) =
    match node with
    | :? JsonObject as value -> Ok value
    | _ -> Error "Expected a JSON object."

let private asArray (node: JsonNode) =
    match node with
    | :? JsonArray as value -> Ok value
    | _ -> Error "Expected a JSON array."

let private property (objectNode: JsonObject) (key: string) =
    if objectNode.ContainsKey(key) && not (isNull objectNode[key]) then
        Ok objectNode[key]
    else
        Error $"Missing or null JSON property {key}."

let private stringProperty (objectNode: JsonObject) key = result {
    let! node = property objectNode key
    match node with
    | :? JsonValue as value ->
        let mutable text = ""
        if value.TryGetValue<string>(&text) && not (String.IsNullOrWhiteSpace text) then
            return text
        else
            return! Error $"JSON property {key} must be non-empty text."
    | _ -> return! Error $"JSON property {key} must be text."
}

let private intProperty (objectNode: JsonObject) key = result {
    let! node = property objectNode key
    match node with
    | :? JsonValue as value ->
        let mutable number = 0
        if value.TryGetValue<int>(&number) then return number
        else return! Error $"JSON property {key} must be an integer."
    | _ -> return! Error $"JSON property {key} must be an integer."
}

let requireExactKeys (objectNode: JsonObject) (keys: string list) =
    let actual = objectNode |> Seq.map (fun pair -> pair.Key) |> Set.ofSeq
    let expected = Set.ofList keys
    if actual = expected then Ok() else Error "JSON fields do not match the schema."

let parseEvidence (node: JsonNode) = result {
    let! objectNode = asObject node
    do! requireExactKeys objectNode ["sha256"; "bytes"]
    let! sha256 = stringProperty objectNode "sha256"
    let! bytes = intProperty objectNode "bytes"
    return! Evidence.create sha256 bytes
}

let parseCandidate (node: JsonNode) = result {
    let! objectNode = asObject node
    do! requireExactKeys objectNode ["repository"; "commit"; "artifactSha256"]
    let! repository = stringProperty objectNode "repository"
    let! commit = stringProperty objectNode "commit"
    let! artifact = result {
        if isNull objectNode["artifactSha256"] then
            return None
        else
            match objectNode["artifactSha256"] with
            | :? JsonValue as value ->
                let mutable text = ""
                if value.TryGetValue<string>(&text) then return Some text
                else return! Error "Candidate artifactSha256 must be null or a digest string."
            | _ -> return! Error "Candidate artifactSha256 must be null or a digest string."
    }
    return! Candidate.create repository commit artifact
}

let private parseActor (node: JsonNode) = result {
    let! objectNode = asObject node
    do! requireExactKeys objectNode ["kind"; "id"]
    let! kindText = stringProperty objectNode "kind"
    let! id = stringProperty objectNode "id"
    let! kind =
        match kindText with
        | "human" -> Ok Human
        | "architect-agent" -> Ok ArchitectAgent
        | "independent-tester" -> Ok IndependentTester
        | "independent-reviewer" -> Ok IndependentReviewer
        | "llm-judge" -> Ok LlmJudge
        | _ -> Error "Unknown actor kind."
    return! Actor.create kind id
}

let private parseVerdict text =
    match text with
    | "Pass" -> Ok Pass
    | "Fail" -> Ok Fail
    | "Inconclusive" -> Ok Inconclusive
    | "ToolFailure" -> Ok ToolFailure
    | _ -> Error "Unknown review verdict."

let private parseTestVerdict text =
    match text with
    | "PASS" -> Ok PASS
    | "FAIL" -> Ok FAIL
    | "BLOCKED" -> Ok BLOCKED
    | _ -> Error "Unknown test verdict."

let private parseEvidenceKind text =
    match text with
    | "specification" -> Ok Specification
    | "diagnosis" -> Ok Diagnosis
    | "verification" -> Ok Verification
    | "review-note" -> Ok ReviewNote
    | "other" -> Ok Other
    | _ -> Error "Unknown evidence kind."

let private parsePolicy (node: JsonNode) = result {
    let! objectNode = asObject node
    do! requireExactKeys objectNode ["reviewRequirement"; "requiredAttachments"]
    let! requirementText = stringProperty objectNode "reviewRequirement"
    let! requirement =
        match requirementText with
        | "not-required" -> Ok ReviewNotRequired
        | "any-review" -> Ok AnyReviewRequired
        | "independent-review" -> Ok IndependentReviewRequired
        | _ -> Error "Unknown review requirement."
    let! attachmentsNode = property objectNode "requiredAttachments"
    let! attachmentsArray = asArray attachmentsNode
    let! attachments =
        attachmentsArray
        |> Seq.fold (fun parsed item -> result {
            let! current = parsed
            match item with
            | :? JsonValue as value ->
                let mutable text = ""
                if value.TryGetValue<string>(&text) then
                    let! kind = parseEvidenceKind text
                    return current @ [kind]
                else
                    return! Error "Required attachment must be text."
            | _ -> return! Error "Required attachment must be text."
        }) (Ok [])
    return { ReviewRequirement = requirement; RequiredAttachments = attachments }
}

let private payloadKeys eventType =
    match eventType with
    | "work.created" -> Ok ["candidate"; "policy"; "profile"; "title"; "workId"]
    | "mandate.issued" -> Ok ["evidence"]
    | "work.claimed" -> Ok []
    | "candidate.updated" -> Ok ["candidate"]
    | "evidence.attached" -> Ok ["evidence"; "kind"]
    | "test.recorded" -> Ok ["evidence"; "verdict"]
    | "review.recorded" -> Ok ["specEvidence"; "specVerdict"; "standardsEvidence"; "standardsVerdict"]
    | "defect.symptom-recorded" | "defect.minimized" | "rule.scope-defined" | "rule.specimens-recorded" -> Ok ["evidence"]
    | "defect.red-repro-recorded" -> Ok ["evidence"; "reproCommand"]
    | "defect.cause-identified" -> Ok ["evidence"; "hypothesis"]
    | "defect.regression-verified" -> Ok ["evidence"; "regressionSeam"]
    | "rule.bite-recorded" -> Ok ["cleanPass"; "mutatedFail"; "packagedConsumerPass"; "restoredPass"]
    | "gate.decided" -> Ok ["decision"]
    | _ -> Error "Unsupported event type."

let private parseBody eventType (payload: JsonNode) = result {
    let! payloadObject = asObject payload
    let! expectedKeys = payloadKeys eventType
    do! requireExactKeys payloadObject expectedKeys
    let evidence key = property payloadObject key |> Result.bind parseEvidence
    match eventType with
    | "work.created" ->
        let! workId = stringProperty payloadObject "workId"
        let! title = stringProperty payloadObject "title"
        let! profileNode = stringProperty payloadObject "profile"
        let! profile =
            match profileNode with
            | "change" -> Ok Change
            | "defect" -> Ok Defect
            | "rule-admission" -> Ok RuleAdmission
            | _ -> Error "Unknown workflow profile."
        let! policyNode = property payloadObject "policy"
        let! policy = parsePolicy policyNode
        let! candidateNode = property payloadObject "candidate"
        let! candidate = parseCandidate candidateNode
        return WorkCreated(workId, title, profile, policy, candidate)
    | "mandate.issued" ->
        let! value = evidence "evidence"
        return MandateIssued value
    | "work.claimed" -> return WorkClaimed
    | "candidate.updated" ->
        let! node = property payloadObject "candidate"
        let! candidate = parseCandidate node
        return CandidateUpdated candidate
    | "evidence.attached" ->
        let! kindText = stringProperty payloadObject "kind"
        let! kind = parseEvidenceKind kindText
        let! value = evidence "evidence"
        return EvidenceAttached(kind, value)
    | "test.recorded" ->
        let! verdictText = stringProperty payloadObject "verdict"
        let! verdict = parseTestVerdict verdictText
        let! value = evidence "evidence"
        return TestRecorded(verdict, value)
    | "review.recorded" ->
        let! standardsText = stringProperty payloadObject "standardsVerdict"
        let! standardsVerdict = parseVerdict standardsText
        let! standardsEvidence = evidence "standardsEvidence"
        let! specText = stringProperty payloadObject "specVerdict"
        let! specVerdict = parseVerdict specText
        let! specEvidence = evidence "specEvidence"
        return ReviewRecorded(standardsVerdict, standardsEvidence, specVerdict, specEvidence)
    | "defect.symptom-recorded" ->
        let! value = evidence "evidence"
        return DefectSymptomRecorded value
    | "defect.red-repro-recorded" ->
        let! command = stringProperty payloadObject "reproCommand"
        let! value = evidence "evidence"
        return DefectRedReproRecorded(command, value)
    | "defect.minimized" ->
        let! value = evidence "evidence"
        return DefectMinimized value
    | "defect.cause-identified" ->
        let! hypothesis = stringProperty payloadObject "hypothesis"
        let! value = evidence "evidence"
        return DefectCauseIdentified(hypothesis, value)
    | "defect.regression-verified" ->
        let! seam = stringProperty payloadObject "regressionSeam"
        let! value = evidence "evidence"
        return DefectRegressionVerified(seam, value)
    | "rule.scope-defined" ->
        let! value = evidence "evidence"
        return RuleScopeEvidenceRecorded value
    | "rule.specimens-recorded" ->
        let! value = evidence "evidence"
        return RuleSpecimensEvidenceRecorded value
    | "rule.bite-recorded" ->
        let! cleanPass = evidence "cleanPass"
        let! mutatedFail = evidence "mutatedFail"
        let! restoredPass = evidence "restoredPass"
        let! packagedConsumerPass = evidence "packagedConsumerPass"
        return RuleBiteProofRecorded(cleanPass, mutatedFail, restoredPass, packagedConsumerPass)
    | "gate.decided" ->
        let! decisionText = stringProperty payloadObject "decision"
        match decisionText with
        | "accept" -> return GateDecided Accept
        | "reject" -> return GateDecided Reject
        | "stop" -> return GateDecided Stop
        | _ -> return! Error "Unknown gate decision."
    | _ -> return! Error "Unsupported event type."
}

let parseEvent node = result {
    let! objectNode = asObject node
    do! requireExactKeys objectNode ["sequence"; "actor"; "timestamp"; "type"; "payload"; "previousSha256"; "sha256"]
    let! sequence = intProperty objectNode "sequence"
    let! timestamp = stringProperty objectNode "timestamp"
    let! previousSha256 = stringProperty objectNode "previousSha256"
    let! sha256 = stringProperty objectNode "sha256"
    let! eventType = stringProperty objectNode "type"
    let! actorNode = property objectNode "actor"
    let! actor = parseActor actorNode
    let! payloadNode = property objectNode "payload"
    let! body = parseBody eventType payloadNode
    return
        { Sequence = sequence
          Actor = actor
          Timestamp = timestamp
          Body = body
          PreviousSha256 = previousSha256
          Sha256 = sha256 }
}
