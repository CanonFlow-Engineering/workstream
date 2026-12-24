module Workstream.Domain.Model

open System

type ActorKind =
    | Human
    | ArchitectAgent
    | IndependentTester
    | IndependentReviewer
    | LlmJudge

type Actor =
    { Kind: ActorKind
      Id: string }

module Actor =
    let create kind id =
        if String.IsNullOrWhiteSpace id then
            Error "Actor id must be non-empty."
        else
            Ok { Kind = kind; Id = id }

type Candidate =
    { Repository: string
      Commit: string
      ArtifactSha256: string option }

module Validation =
    let private isAsciiHex character =
        (character >= '0' && character <= '9') || (character >= 'a' && character <= 'f')

    let isSha256 (value: string) =
        not (isNull value) && value.Length = 64 && value |> Seq.forall isAsciiHex

    let isValidCommit (value: string) =
        not (isNull value)
        && (value.Length = 40 || value.Length = 64)
        && value |> Seq.forall isAsciiHex

module Candidate =
    let create repository commit artifactSha256 =
        if String.IsNullOrWhiteSpace repository then
            Error "Candidate repository must be non-empty."
        elif not (Validation.isValidCommit commit) then
            Error "Candidate commit must be a 40- or 64-character lowercase hex id."
        elif artifactSha256 |> Option.exists (fun value -> not (Validation.isSha256 value)) then
            Error "Candidate artifact digest must be a lowercase SHA-256 digest."
        else
            Ok
                { Repository = repository
                  Commit = commit
                  ArtifactSha256 = artifactSha256 }

type Evidence =
    { Sha256: string
      Bytes: int }

module Evidence =
    let create sha256 bytes =
        if not (Validation.isSha256 sha256) then
            Error "Evidence digest must be a lowercase SHA-256 digest."
        elif bytes < 0 then
            Error "Evidence byte count must be non-negative."
        else
            Ok { Sha256 = sha256; Bytes = bytes }

type WorkflowProfile =
    | Change
    | Defect
    | RuleAdmission

type ReviewRequirement =
    | ReviewNotRequired
    | AnyReviewRequired
    | IndependentReviewRequired

type EvidenceKind =
    | Specification
    | Diagnosis
    | Verification
    | ReviewNote
    | Other

type WorkflowPolicy =
    { ReviewRequirement: ReviewRequirement
      RequiredAttachments: EvidenceKind list }

module WorkflowPolicy =
    let empty =
        { ReviewRequirement = ReviewNotRequired
          RequiredAttachments = [] }

type TestVerdict =
    | PASS
    | FAIL
    | BLOCKED

type Verdict =
    | Pass
    | Fail
    | Inconclusive
    | ToolFailure

module Verdict =
    let combine left right =
        match left, right with
        | ToolFailure, _ | _, ToolFailure -> ToolFailure
        | Fail, _ | _, Fail -> Fail
        | Inconclusive, _ | _, Inconclusive -> Inconclusive
        | Pass, Pass -> Pass

type Observation =
    { Evidence: Evidence
      Candidate: Candidate
      Actor: Actor
      Sequence: int }

type ReviewObservation =
    { StandardsVerdict: Verdict
      StandardsEvidence: Evidence
      SpecVerdict: Verdict
      SpecEvidence: Evidence
      Candidate: Candidate
      Actor: Actor
      Sequence: int }

type Attachment =
    { Kind: EvidenceKind
      Evidence: Evidence
      Candidate: Candidate
      Actor: Actor
      Sequence: int }

type DefectRepro =
    { Observation: Observation
      ReproCommand: string }

type DefectCause =
    { Observation: Observation
      Hypothesis: string }

type DefectRegression =
    { Observation: Observation
      RegressionSeam: string }

type DefectProgress =
    | DefectNotStarted
    | SymptomRecorded of Observation
    | RedReproRecorded of DefectRepro
    | Minimized of DefectRepro
    | CauseIdentified of DefectCause
    | RegressionVerified of DefectRegression

type RuleBiteProof =
    { CleanPass: Observation
      MutatedFail: Observation
      RestoredPass: Observation
      PackagedConsumerPass: Observation }

type RuleProgress =
    | RuleNotStarted
    | RuleScopeDefined of Observation
    | RuleSpecimensRecorded of Observation
    | RuleBiteRecorded of RuleBiteProof

type ProfileProgress =
    | ChangeProgress
    | DefectProgress of DefectProgress
    | RuleProgress of RuleProgress

type WorkStatus =
    | Ready
    | Claimed
    | InProgress
    | AwaitingGate
    | Accepted
    | Rejected
    | Stopped

type GateDecision =
    | Accept
    | Reject
    | Stop

type GateRecord =
    { Decision: GateDecision
      Actor: Actor
      Sequence: int }

type WorkItem =
    { Id: string
      Title: string
      Profile: WorkflowProfile
      Policy: WorkflowPolicy
      Candidate: Candidate
      EvidenceEpoch: int
      Status: WorkStatus
      Claimant: Actor option
      Mandate: Observation option
      Test: (TestVerdict * Observation) option
      Review: ReviewObservation option
      Attachments: Attachment list
      Progress: ProfileProgress
      Gate: GateRecord option
      CreatedAt: string
      UpdatedAt: string }

module WorkItem =
    let isTerminal work =
        match work.Status with
        | Accepted | Rejected | Stopped -> true
        | Ready | Claimed | InProgress | AwaitingGate -> false

type EventBody =
    | WorkCreated of workId: string * title: string * profile: WorkflowProfile * policy: WorkflowPolicy * candidate: Candidate
    | MandateIssued of Evidence
    | WorkClaimed
    | CandidateUpdated of Candidate
    | EvidenceAttached of EvidenceKind * Evidence
    | TestRecorded of TestVerdict * Evidence
    | ReviewRecorded of standardsVerdict: Verdict * standardsEvidence: Evidence * specVerdict: Verdict * specEvidence: Evidence
    | DefectSymptomRecorded of Evidence
    | DefectRedReproRecorded of reproCommand: string * Evidence
    | DefectMinimized of Evidence
    | DefectCauseIdentified of hypothesis: string * Evidence
    | DefectRegressionVerified of regressionSeam: string * Evidence
    | RuleScopeEvidenceRecorded of Evidence
    | RuleSpecimensEvidenceRecorded of Evidence
    | RuleBiteProofRecorded of cleanPass: Evidence * mutatedFail: Evidence * restoredPass: Evidence * packagedConsumerPass: Evidence
    | GateDecided of GateDecision

type LedgerEvent =
    { Sequence: int
      Actor: Actor
      Timestamp: string
      Body: EventBody
      PreviousSha256: string
      Sha256: string }

type LedgerState =
    { Work: WorkItem option
      Events: LedgerEvent list }

module LedgerState =
    let empty = { Work = None; Events = [] }
