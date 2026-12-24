# F# Workstream evidence kernel

## Status

The F# solution is a WP1 command-center preview. It implements the domain and receipt vertical slice. The TypeScript v0.2 package remains the production reference and the F# preview does not yet provide SQLite persistence or complete production CLI coverage.

Forgejo tracks WP1 at `kimi/workstream` issue 1 and the portable command-center catalog at issue 2.

## Reuse boundary

The design does not introduce a generic YAML agent orchestrator. Archon and Bernstein already provide workflow execution, DAG scheduling, worktrees, and approvals. Workstream owns the CanonFlow-specific evidence and authority kernel. Tracekit can provide signed action provenance, cockpitctl can aggregate sensor receipts, Runcap contributes verifier-protection acceptance cases, and in-toto/Witness fits signed release attestation through Hallmark.

The three initial profiles are explicit F# alternatives: Change, Defect, and Rule Admission. A generic workflow DSL is outside WP1.

## Domain contract

`src/Workstream.Domain/Machine.fs` is the only transition function used by live append and replay.

Actor and candidate rules:

- human work creation, mandate, and gate decisions;
- architect claim ownership;
- independent test and review actor roles;
- candidate snapshots on test, review, attachments, defect progress, and rule proof;
- invalidation of current observations after a candidate update, including attachments from every earlier evidence epoch;
- closed evidence kinds and policy-required current attachments.

Profile and review rules:

- separate Standards and Spec review evidence;
- independent review policy that an LLM judge cannot satisfy;
- distinct evidence across the complete current-candidate event history, including replaced tests/reviews and non-adjacent profile stages;
- consistent byte counts for every repeated digest across the complete event history;
- strict event and nested payload schemas during offline decoding;
- defect symptom, red reproduction, minimization, cause, and regression order;
- rule scope, specimens, clean pass, mutated fail, restored pass, and packaged-consumer proof;
- terminal accept, reject, and stop decisions.

An LLM review is non-authoritative. Human acceptance does not require an LLM verdict. Review findings remain visible even when a human accepts work with an adverse advisory axis. `AnyReviewRequired` accepts the presence of a current review, including an LLM review, without making that review authoritative. `IndependentReviewRequired` accepts only the independent-reviewer role. The work projection contains the latest review; earlier review events remain in the replayed history.

`foldEvents` validates sequence continuity, previous hashes, and event hashes before replay. Defect and Rule-Admission evidence requires a mandate and an architect claim. Repeated digests with conflicting byte counts are rejected before receipt construction or verification. Every candidate update advances `EvidenceEpoch`. A required attachment must match the current candidate and have a later sequence. A repeated revision or a revert cannot revive old attachments. The receipt schema stays the same.

Live input and replay check the actor, candidate, evidence and timestamp. A supplied event must extend the chain. Receipt construction replays the events and checks the work projection. Export checks the evidence set, lengths and digests before it creates the output directory.

The [pilot plan](workflow-plan.md) describes the production ledger and the preview. The profile test compares each complete reviewed example in `command-center/workflows.json` with the events that the F# reducer accepts.

## Offline receipt

Schema `workstream-fsharp-decision/0.1` contains the terminal work summary, exact candidate, canonical hash-linked events, sorted evidence references, fixed limitations, and `receiptSha256`.

Verification decodes every event, checks the complete event chain, replays the shared reducer, compares the terminal work summary, and verifies every evidence byte. It does not authenticate actor labels, claim signatures, or authorize merge, release, or deployment.

## Run

From the repository root:

```sh
dotnet build fsharp/Workstream.FSharp.slnx
cd fsharp
dotnet test --project tests/Workstream.Domain.Tests/Workstream.Domain.Tests.fsproj
cd ..
dotnet run --project fsharp/src/Workstream.Cli/Workstream.Cli.fsproj -- demo /tmp/workstream-fsharp-receipt
dotnet run --project fsharp/src/Workstream.Cli/Workstream.Cli.fsproj -- verify /tmp/workstream-fsharp-receipt
```

Use a new or empty receipt directory. The demo is deterministic and uses a synthetic candidate and evidence. The verifier opens no Workstream database.

## WP1 boundary and next work

WP1 stores one work item in memory for the domain demonstration. Defect and Rule-Admission payloads bind opaque evidence bytes and caller text; they do not yet validate structured producer-specific exit codes or verdict payloads. SQLite persistence, complete existing command coverage, production schema migration, and TypeScript cutover require later work packages and independent review. WP2 adds the portable curated skill catalog and Forgejo Action. A production decision must compare the complete candidate against the TypeScript behavior and retain build, behavioral, Assay, and independent-review results separately.
