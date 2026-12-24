module Workstream.Domain.Machine

open System
open System.Text.RegularExpressions
open Workstream.Domain.Canonical
open Workstream.Domain.Model

let private ensure condition message =
    if condition then Ok() else Error message

let private requireHuman (actor: Actor) =
    ensure (actor.Kind = Human) "This action requires a human actor."

let private observation (work: WorkItem) (actor: Actor) sequence evidence =
    { Evidence = evidence
      Candidate = work.Candidate
      Actor = actor
      Sequence = sequence }

let private sameCandidate left right = left = right

let private profileComplete work =
    match work.Profile, work.Progress with
    | Change, ChangeProgress -> true
    | Defect, DefectProgress(RegressionVerified _) -> true
    | RuleAdmission, RuleProgress(RuleBiteRecorded _) -> true
    | _ -> false

let private reviewSatisfiesPolicy work =
    match work.Policy.ReviewRequirement with
    | ReviewNotRequired -> true
    | AnyReviewRequired ->
        work.Review
        |> Option.exists (fun review -> sameCandidate review.Candidate work.Candidate)
    | IndependentReviewRequired ->
        work.Review
        |> Option.exists (fun review ->
            review.Actor.Kind = IndependentReviewer
            && sameCandidate review.Candidate work.Candidate)

let private requiredAttachmentsSatisfied work =
    work.Policy.RequiredAttachments
    |> List.forall (fun requiredKind ->
        work.Attachments
        |> List.exists (fun attachment ->
            attachment.Kind = requiredKind
            && attachment.Sequence > work.EvidenceEpoch
            && sameCandidate attachment.Candidate work.Candidate))

let hasValidGateEvidence work =
    match work.Mandate, work.Test with
    | Some mandate, Some(PASS, test) ->
        work.Claimant.IsSome
        && mandate.Evidence.Sha256 <> test.Evidence.Sha256
        && sameCandidate test.Candidate work.Candidate
        && profileComplete work
        && reviewSatisfiesPolicy work
        && requiredAttachmentsSatisfied work
    | _ -> false

let private resetCandidateObservations (work: WorkItem) (candidate: Candidate) sequence timestamp =
    let progress =
        match work.Profile with
        | Change -> ChangeProgress
        | Defect -> DefectProgress DefectNotStarted
        | RuleAdmission -> RuleProgress RuleNotStarted
    { work with
        Candidate = candidate
        EvidenceEpoch = sequence
        Status = if work.Claimant.IsSome then Claimed else Ready
        Test = None
        Review = None
        Progress = progress
        UpdatedAt = timestamp }

let internal eventEvidence (body: EventBody) =
    match body with
    | WorkCreated _ | WorkClaimed | CandidateUpdated _ | GateDecided _ -> []
    | MandateIssued evidence
    | EvidenceAttached(_, evidence)
    | TestRecorded(_, evidence)
    | DefectSymptomRecorded evidence
    | DefectRedReproRecorded(_, evidence)
    | DefectMinimized evidence
    | DefectCauseIdentified(_, evidence)
    | DefectRegressionVerified(_, evidence)
    | RuleScopeEvidenceRecorded evidence
    | RuleSpecimensEvidenceRecorded evidence -> [evidence]
    | ReviewRecorded(_, standardsEvidence, _, specEvidence) -> [standardsEvidence; specEvidence]
    | RuleBiteProofRecorded(cleanPass, mutatedFail, restoredPass, packagedConsumerPass) ->
        [cleanPass; mutatedFail; restoredPass; packagedConsumerPass]

let private candidateEvidence (events: LedgerEvent list) (work: WorkItem) =
    let currentEpoch = events |> List.filter (fun event -> event.Sequence > work.EvidenceEpoch)
    let mandate =
        work.Mandate
        |> Option.map (fun observation -> [observation.Evidence])
        |> Option.defaultValue []
    (mandate @ (currentEpoch |> List.collect (fun event -> eventEvidence event.Body)))
    |> List.distinctBy (fun evidence -> evidence.Sha256)

let private ensureNewEvidence events (work: WorkItem) (evidence: Evidence) =
    let digest = evidence.Sha256
    ensure
        (candidateEvidence events work |> List.forall (fun current -> current.Sha256 <> digest))
        "Evidence must be distinct from existing work evidence."

let private applyBody (event: LedgerEvent) (state: LedgerState) =
    let sequence = event.Sequence
    let actor = event.Actor
    let timestamp = event.Timestamp
    let withWork work = { state with Work = Some work }
    let requireWork () =
        match state.Work with
        | Some work -> Ok work
        | None -> Error "Work item has not been created."
    let requireActive () = result {
        let! work = requireWork ()
        do! ensure (not (WorkItem.isTerminal work)) "Work gate is final."
        return work
    }
    let requireProfile expected = result {
        let! work = requireActive ()
        do! ensure (work.Profile = expected) "Event does not belong to the work item's workflow profile."
        return work
    }
    let requireImplementationActor work = result {
        do! ensure (work.Mandate.IsSome && work.Claimant.IsSome) "Profile evidence requires mandated and claimed work."
        do! ensure (work.Status = Claimed || work.Status = InProgress) "Profile evidence requires claimed active work."
        do!
            ensure
                ((actor.Kind = ArchitectAgent && work.Claimant = Some actor) || actor.Kind = IndependentTester)
                "Profile evidence requires the claiming architect or an independent tester."
    }
    let addObservation progress (work: WorkItem) evidence = result {
        do! ensureNewEvidence state.Events work evidence
        return
            withWork
                { work with
                    Status = InProgress
                    Progress = progress
                    UpdatedAt = timestamp }
    }

    match event.Body with
    | WorkCreated(workId, title, profile, policy, candidate) -> result {
        do! requireHuman actor
        do! ensure state.Work.IsNone "Work item has already been created."
        do! ensure (not (String.IsNullOrWhiteSpace workId)) "Work id must be a lowercase identifier."
        do! ensure (Regex.IsMatch(workId, "\\A[a-z][a-z0-9-]{0,63}\\z", RegexOptions.CultureInvariant)) "Work id must be a lowercase identifier."
        do! ensure (not (String.IsNullOrWhiteSpace title)) "Work title must be non-empty."
        let progress =
            match profile with
            | Change -> ChangeProgress
            | Defect -> DefectProgress DefectNotStarted
            | RuleAdmission -> RuleProgress RuleNotStarted
        return
            withWork
                { Id = workId
                  Title = title
                  Profile = profile
                  Policy = policy
                  Candidate = candidate
                  EvidenceEpoch = 0
                  Status = Ready
                  Claimant = None
                  Mandate = None
                  Test = None
                  Review = None
                  Attachments = []
                  Progress = progress
                  Gate = None
                  CreatedAt = timestamp
                  UpdatedAt = timestamp }
      }
    | MandateIssued evidence -> result {
        do! requireHuman actor
        let! work = requireWork ()
        do! ensure (work.Status = Ready) "A mandate can be issued only for ready work."
        return withWork { work with Mandate = Some(observation work actor sequence evidence); UpdatedAt = timestamp }
      }
    | WorkClaimed -> result {
        do! ensure (actor.Kind = ArchitectAgent) "Only an architect agent can claim work."
        let! work = requireWork ()
        do! ensure work.Mandate.IsSome "Work requires a mandate before it can be claimed."
        do! ensure (work.Status = Ready) "Only ready work can be claimed."
        return withWork { work with Status = Claimed; Claimant = Some actor; UpdatedAt = timestamp }
      }
    | CandidateUpdated candidate -> result {
        let! work = requireActive ()
        do!
            ensure
                (actor.Kind = Human || (actor.Kind = ArchitectAgent && work.Claimant = Some actor))
                "Only a human or the claiming architect can update the candidate."
        return withWork (resetCandidateObservations work candidate sequence timestamp)
      }
    | EvidenceAttached(kind, evidence) -> result {
        let! work = requireActive ()
        do! ensure (work.Mandate.IsSome && work.Claimant.IsSome) "Attachments require mandated and claimed work."
        do! ensureNewEvidence state.Events work evidence
        do!
            ensure
                (actor.Kind <> ArchitectAgent || work.Claimant = Some actor)
                "An architect can attach evidence only to claimed work."
        let attachment =
            { Kind = kind
              Evidence = evidence
              Candidate = work.Candidate
              Actor = actor
              Sequence = sequence }
        return withWork { work with Attachments = work.Attachments @ [attachment]; UpdatedAt = timestamp }
      }
    | TestRecorded(verdict, evidence) -> result {
        do! ensure (actor.Kind = IndependentTester) "Test recording requires an independent tester."
        let! work = requireActive ()
        do! ensure work.Mandate.IsSome "Tests require a mandate."
        do! ensure work.Claimant.IsSome "Tests require claimed work."
        do!
            ensure
                (work.Status = Claimed || work.Status = InProgress || work.Status = AwaitingGate)
                "Tests can be recorded only for claimed active work."
        do!
            ensure
                (work.Mandate.Value.Evidence.Sha256 <> evidence.Sha256)
                "Test evidence must differ from mandate evidence."
        do! ensureNewEvidence state.Events work evidence
        let test = observation work actor sequence evidence
        let status =
            match verdict with
            | PASS when profileComplete work -> AwaitingGate
            | PASS -> InProgress
            | FAIL | BLOCKED -> Claimed
        return
            withWork
                { work with
                    Status = status
                    Test = Some(verdict, test)
                    Review = None
                    UpdatedAt = timestamp }
      }
    | ReviewRecorded(standardsVerdict, standardsEvidence, specVerdict, specEvidence) -> result {
        do!
            ensure
                (actor.Kind = IndependentReviewer || actor.Kind = LlmJudge)
                "Review recording requires an independent reviewer or LLM judge."
        let! work = requireActive ()
        do! ensure (work.Status = AwaitingGate && profileComplete work) "Review requires completed profile evidence."
        let! mandate = match work.Mandate with Some value -> Ok value | None -> Error "Review requires a mandate."
        let! testVerdict, test = match work.Test with Some value -> Ok value | None -> Error "Review requires a test."
        do! ensure (testVerdict = PASS && sameCandidate test.Candidate work.Candidate) "Review requires a current passing test."
        let hashes =
            (candidateEvidence state.Events work |> List.map (fun item -> item.Sha256))
            @ [ standardsEvidence.Sha256; specEvidence.Sha256 ]
        do! ensure (hashes.Length = (hashes |> List.distinct).Length) "Review evidence must be distinct from mandate, test, and the other axis."
        let review =
            { StandardsVerdict = standardsVerdict
              StandardsEvidence = standardsEvidence
              SpecVerdict = specVerdict
              SpecEvidence = specEvidence
              Candidate = work.Candidate
              Actor = actor
              Sequence = sequence }
        return withWork { work with Review = Some review; UpdatedAt = timestamp }
      }
    | DefectSymptomRecorded evidence -> result {
        let! work = requireProfile Defect
        do! requireImplementationActor work
        let! progress = match work.Progress with DefectProgress value -> Ok value | _ -> Error "Invalid defect progress."
        do! ensure (progress = DefectNotStarted) "Defect symptom is already recorded."
        return! addObservation (DefectProgress(SymptomRecorded(observation work actor sequence evidence))) work evidence
      }
    | DefectRedReproRecorded(command, evidence) -> result {
        let! work = requireProfile Defect
        do! requireImplementationActor work
        do! ensure (not (String.IsNullOrWhiteSpace command)) "Defect reproduction command must be non-empty."
        let! progress = match work.Progress with DefectProgress value -> Ok value | _ -> Error "Invalid defect progress."
        do! ensure (match progress with SymptomRecorded _ -> true | _ -> false) "Red reproduction requires a recorded symptom."
        let repro = { Observation = observation work actor sequence evidence; ReproCommand = command }
        return! addObservation (DefectProgress(RedReproRecorded repro)) work evidence
      }
    | DefectMinimized evidence -> result {
        let! work = requireProfile Defect
        do! requireImplementationActor work
        let! progress = match work.Progress with DefectProgress value -> Ok value | _ -> Error "Invalid defect progress."
        let! repro =
            match progress with
            | RedReproRecorded value -> Ok value
            | _ -> Error "Minimization requires a red reproduction."
        return! addObservation (DefectProgress(Minimized { repro with Observation = observation work actor sequence evidence })) work evidence
      }
    | DefectCauseIdentified(hypothesis, evidence) -> result {
        let! work = requireProfile Defect
        do! requireImplementationActor work
        do! ensure (not (String.IsNullOrWhiteSpace hypothesis)) "Defect cause must be non-empty."
        let! progress = match work.Progress with DefectProgress value -> Ok value | _ -> Error "Invalid defect progress."
        do! ensure (match progress with Minimized _ -> true | _ -> false) "Cause identification requires minimized reproduction evidence."
        let cause = { Observation = observation work actor sequence evidence; Hypothesis = hypothesis }
        return! addObservation (DefectProgress(CauseIdentified cause)) work evidence
      }
    | DefectRegressionVerified(seam, evidence) -> result {
        let! work = requireProfile Defect
        do! requireImplementationActor work
        do! ensure (not (String.IsNullOrWhiteSpace seam)) "Regression seam must be non-empty."
        let! progress = match work.Progress with DefectProgress value -> Ok value | _ -> Error "Invalid defect progress."
        do! ensure (match progress with CauseIdentified _ -> true | _ -> false) "Regression verification requires a demonstrated cause."
        let regression = { Observation = observation work actor sequence evidence; RegressionSeam = seam }
        return! addObservation (DefectProgress(RegressionVerified regression)) work evidence
      }
    | RuleScopeEvidenceRecorded evidence -> result {
        let! work = requireProfile RuleAdmission
        do! requireImplementationActor work
        let! progress = match work.Progress with RuleProgress value -> Ok value | _ -> Error "Invalid rule progress."
        do! ensure (progress = RuleNotStarted) "Rule scope is already recorded."
        return! addObservation (RuleProgress(RuleScopeDefined(observation work actor sequence evidence))) work evidence
      }
    | RuleSpecimensEvidenceRecorded evidence -> result {
        let! work = requireProfile RuleAdmission
        do! requireImplementationActor work
        let! progress = match work.Progress with RuleProgress value -> Ok value | _ -> Error "Invalid rule progress."
        do! ensure (match progress with RuleScopeDefined _ -> true | _ -> false) "Rule specimens require a defined scope."
        return! addObservation (RuleProgress(RuleSpecimensRecorded(observation work actor sequence evidence))) work evidence
      }
    | RuleBiteProofRecorded(cleanPass, mutatedFail, restoredPass, packagedConsumerPass) -> result {
        let! work = requireProfile RuleAdmission
        do! requireImplementationActor work
        let! progress = match work.Progress with RuleProgress value -> Ok value | _ -> Error "Invalid rule progress."
        do! ensure (match progress with RuleSpecimensRecorded _ -> true | _ -> false) "Rule-bite proof requires recorded specimens."
        let hashes =
            (candidateEvidence state.Events work |> List.map (fun item -> item.Sha256))
            @ [ cleanPass.Sha256; mutatedFail.Sha256; restoredPass.Sha256; packagedConsumerPass.Sha256 ]

        do! ensure (hashes.Length = (hashes |> List.distinct).Length) "Each rule-bite stage needs distinct evidence."
        let proof =
            { CleanPass = observation work actor sequence cleanPass
              MutatedFail = observation work actor sequence mutatedFail
              RestoredPass = observation work actor sequence restoredPass
              PackagedConsumerPass = observation work actor sequence packagedConsumerPass }
        return! addObservation (RuleProgress(RuleBiteRecorded proof)) work packagedConsumerPass
      }
    | GateDecided decision -> result {
        do! requireHuman actor
        let! work = requireActive ()
        match decision with
        | Accept ->
            do! ensure (work.Status = AwaitingGate && hasValidGateEvidence work) "Acceptance requires complete current evidence and a human gate."
            return
                withWork
                    { work with
                        Status = Accepted
                        Gate = Some { Decision = Accept; Actor = actor; Sequence = sequence }
                        UpdatedAt = timestamp }
        | Reject ->
            return
                withWork
                    { work with
                        Status = Rejected
                        Gate = Some { Decision = Reject; Actor = actor; Sequence = sequence }
                        UpdatedAt = timestamp }
        | Stop ->
            return
                withWork
                    { work with
                        Status = Stopped
                        Gate = Some { Decision = Stop; Actor = actor; Sequence = sequence }
                        UpdatedAt = timestamp }
      }

let private validateInputs (event: LedgerEvent) = result {
    let! _ = Actor.create event.Actor.Kind event.Actor.Id
    do! ensure (not (String.IsNullOrWhiteSpace event.Timestamp)) "Event timestamp must be non-empty."
    match event.Body with
    | WorkCreated(_, _, _, _, candidate)
    | CandidateUpdated candidate ->
        let! _ = Candidate.create candidate.Repository candidate.Commit candidate.ArtifactSha256
        return ()
    | body ->
        for evidence in eventEvidence body do
            let! _ = Evidence.create evidence.Sha256 evidence.Bytes
            return ()
}

let private checkLink sequence previousHash event = result {
    do! ensure (event.Sequence = sequence) "Event sequence is not contiguous."
    do! ensure (event.PreviousSha256 = previousHash) "Event previous hash is invalid."
    do! ensure (hashEvent event = event.Sha256) "Event hash is invalid."
}

let private lastHash state =
    state.Events |> List.tryLast |> Option.map (fun event -> event.Sha256) |> Option.defaultValue zeroHash

let private transition event state = result {
    do! validateInputs event
    let prior = state.Events |> List.collect (fun item -> eventEvidence item.Body)
    for evidence in eventEvidence event.Body do
        do! ensure
                (prior |> List.forall (fun existing -> existing.Sha256 <> evidence.Sha256 || existing.Bytes = evidence.Bytes))
                "Evidence byte count differs for an existing digest."
    let! next = applyBody event state
    return { next with Events = state.Events @ [event] }
}

let applyEvent event state = result {
    do! checkLink (state.Events.Length + 1) (lastHash state) event
    return! transition event state
}

let verifyEventChain (events: LedgerEvent list) =
    events
    |> List.fold (fun previous event -> result {
        let! sequence, previousHash = previous
        do! checkLink sequence previousHash event
        return sequence + 1, event.Sha256
    }) (Ok(1, zeroHash))
    |> Result.map ignore

let foldEvents events =
    events
    |> List.fold (fun state event -> state |> Result.bind (applyEvent event)) (Ok LedgerState.empty)

let append actor timestamp body state =
    let unsigned =
        { Sequence = state.Events.Length + 1
          Actor = actor
          Timestamp = timestamp
          Body = body
          PreviousSha256 = lastHash state
          Sha256 = zeroHash }
    transition { unsigned with Sha256 = hashEvent unsigned } state
