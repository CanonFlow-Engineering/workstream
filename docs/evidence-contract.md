# Evidence contract

## Domain schemas

- Ledger schema identifier: `workstream/0.2` (stored in the `workstream.initialized` payload).
- Full bundle schema identifier: `workstream-bundle/0.2`.
- Decision Receipt schema identifier: `workstream-decision/0.1`.

Pre-0.2 bundles and receipts use incompatible event types and schemas. v0.2 `import` rejects them with an unsupported-schema or unsupported-event error.

## Canonical JSON and event hash

Canonical JSON sorts object keys with code-unit `<` ordering and emits no whitespace. Event hashes cover SHA-256 of canonical JSON for this exact object:

- `actor` (`{ kind, id }`)
- `payload`
- `previousSha256`
- `sequence`
- `timestamp`
- `type`

The first event uses 64 zero characters as `previousSha256`. Sequence numbers start at 1 and must be contiguous.

`LedgerEvent` records carry their stored `sha256` and `previousSha256` fields. In full bundles, every event also links to the preceding event hash. In a Decision Receipt (which selects only one work item's events), original sequence numbers and hash links are preserved for traceability, and verification checks each event's self-hash plus strictly increasing sequence numbers.

## Evidence references and payloads

Evidence bytes are addressed by SHA-256. Stored relative path form is always `evidence/sha256/<digest>`. Evidence-bearing events carry `evidenceHash` and `evidenceBytes` in the payload. Live commands compute both fields from the input bytes inside the store; callers cannot submit a hash without matching bytes.

Rules enforced by `applyEvent` on every path (live and import):

- `mandate.issued`: human actor, work in `ready` state. Registers evidence bytes metadata.
- `work.claimed`: `architect-agent` actor, work in `ready` state with a non-null mandate hash.
- `test.recorded`: `independent-tester` actor, work in `claimed` or `testing` state, `verdict` in `PASS | FAIL | BLOCKED`, `evidenceHash` distinct from the mandate hash.
- `judge.recorded`: `llm-judge` actor, work in `testing` state with current `PASS` test observation, `verdict` in `Pass | Fail | Inconclusive | ToolFailure`, `evidenceHash` distinct from both mandate and test hashes.
- `candidate.updated`: human or claiming architect on non-terminal work. Clears `testObservation` and `judgeObservation`.
- `gate.decided`: human actor on non-terminal work. `accept` requires `awaiting-gate` and matching mandate, `PASS` test, and `Pass` Judge on the current candidate. All three decisions write a `gateDecision` record and a terminal status.

Observation records store the candidate snapshot (`repository`, `commit`, `artifactSha256`) captured at recording time. Acceptance checks that snapshots equal the work item's current candidate.

## Full export bundle

A bundle directory contains exactly:

- `manifest.json`
- `events.ndjson`
- `evidence/sha256/<digest>` files

`manifest.json` has exact keys `schemaVersion`, `createdAt`, `eventsSha256`, `evidence`. `eventsSha256` hashes the exact UTF-8 bytes of `events.ndjson` including its final newline. Evidence entries are sorted by `sha256` with unique digests and exact relative `path` strings.

Import rejects symlinks on the root, files, and evidence directory; unexpected root or evidence directory entries; non-regular files; missing or extra evidence files; altered manifest or event bytes; unsorted or duplicate evidence entries; and any manifest evidence list that differs from the folded event state. Export and receipt export refuse non-empty destination directories so stale files cannot mix into a new bundle.

## Decision Receipt

A receipt directory contains exactly `receipt.json` and `evidence/sha256/`. `receipt.json` has exact keys:

- `schemaVersion` (`workstream-decision/0.1`)
- `project` (full project record)
- `work` (full terminal `WorkItem`, including observations and `gateDecision`)
- `evidence` (sorted evidence references for all evidence produced by the included events)
- `events` (ledger initialization, this project's creation, and all events for this work item in ascending sequence order)
- `limitations` (the three fixed limitation strings)
- `receiptSha256` (SHA-256 of canonical JSON of the other six fields)

Offline verification (`verifyDecisionReceiptDirectory` and `workstream receipt verify`) checks all of these without opening a `.workstream` database:

1. Exact directory/file set and regular non-symlink files.
2. Exact field keys, schema identifier, fixed limitations list, and canonical `receiptSha256`.
3. Each included event's self-hash and strictly increasing sequence order.
4. Pure `foldEvents` replay through `applyEvent` succeeds and reproduces `project` and `work` byte-identically under canonical JSON.
5. The declared evidence list equals the evidence derived from those events, the evidence file count matches, and every file's bytes match its length and SHA-256.

These checks establish self-consistency of a local record. They do not authenticate the human or agent actor labels.
