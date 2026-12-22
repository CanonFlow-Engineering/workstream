# CLI reference

`src/cli-help.md` is the canonical help source. The CLI reads that file at runtime, and the build copies it into `dist/`. A regression test asserts `workstream --help` matches the file byte for byte.

## General flags

- `--root <path>` selects the directory containing `.workstream` (default `.`).
- `--actor <kind:id>` supplies a ledger role label (`human`, `architect-agent`, `independent-tester`, `llm-judge`).
- `--port <n>` selects the loopback HTTP port for `serve` (default `3210`).
- `--artifact <sha256>` attaches an artifact digest to a candidate on `work create` or `candidate update`.
- `--project <id>` filters `work list` and `audit`.
- `--status <status>` filters `work list`.

## Ledger setup and mandate loop

- `init` records `workstream.initialized` on an empty store. Human only.
- `project create` adds a human-owned project.
- `work create <project-id> <work-id> <title> <repository> <commit>` adds `ready` work bound to a candidate. `--artifact` is optional.
- `mandate issue <work-id> <file>` stores mandate bytes as content-addressed evidence on `ready` work.
- `work claim <work-id>` lets an `architect-agent` claim mandated `ready` work.
- `candidate update <work-id> <repository> <commit>` updates the candidate on non-terminal work and clears current test and Judge observations. Allowed for a human or the claiming architect.

## Evidence and gate commands

- `evidence attach <work-id> <kind> <file>` attaches supporting evidence bytes to non-terminal work. Architects can attach only to work they claimed.
- `test record <work-id> <PASS|FAIL|BLOCKED> <evidence-file>` reads bytes from the file and records an `independent-tester` observation. File content must not equal mandate bytes.
- `judge record <work-id> <Pass|Fail|Inconclusive|ToolFailure> <evidence-file>` records an `llm-judge` observation after a current `PASS`. File content must differ from mandate and test evidence.
- `gate decide <work-id> <accept|reject|stop>` lets a human record a terminal decision. `accept` requires full matching evidence; `reject` and `stop` work from any non-terminal status.

## Inspection and integrity

- `work show <work-id>` prints one work item and its evidence references.
- `work list` and `work queue` list work items (`queue` lists `ready` items).
- `activity [work-id]` prints ledger events, optionally filtered to one `workId` payload field.
- `audit` prints deterministic `WSG-01` to `WSG-05` findings.
- `verify` prints a `VerificationReport` and exits `0` only when chain, domain fold, projection comparison, and evidence files all pass; otherwise it exits `1`.

## Bundles and receipts

- `export <dir>` writes a full `workstream-bundle/0.2` directory into a new or empty target.
- `import <dir>` validates and imports a full bundle into an empty `--root` store.
- `receipt export <work-id> <dir>` writes a standalone `workstream-decision/0.1` bundle for terminal work into a new or empty directory. No `--actor` is required because export only reads state and adds no ledger event.
- `receipt verify <dir>` verifies a receipt bundle offline without opening `--root` state.

## Read-only server

`serve` starts the loopback HTTP server on `127.0.0.1`. It serves static assets and read-only JSON GET endpoints only. It supports no browser form submission or API writes. Press Ctrl+C (SIGINT) to stop it cleanly.
