# workstream — local human gate ledger

Workstream records mandates, candidate evidence, and human gate decisions in a local append-only SQLite ledger. It performs no merge, release, publish, tag, deploy, command execution, or GitHub write. Actor IDs are ledger labels, not authentication.

## General options

- Use `--root <path>` to select the directory that holds `.workstream` (default `.`).
- Use `--actor <kind:id>` to supply a ledger actor. Supported kinds: `human`, `architect-agent`, `independent-tester`, `llm-judge`.
- Use `--help` to print this text.

## Commands

- `workstream init --root <path> --actor human:<id>`.
- `workstream project create <project-id> <name> [description] --actor human:<id>`.
- `workstream work create <project-id> <work-id> <title> <repository> <commit> [--artifact <sha256>]` with `--actor human:<id>`.
- `workstream mandate issue <work-id> <mandate-file> --actor human:<id>`.
- `workstream work claim <work-id> --actor architect-agent:<id>`.
- `workstream candidate update <work-id> <repository> <commit> [--artifact <sha256>]` with `--actor human:<id>` or the claiming architect.
- `workstream evidence attach <work-id> <kind> <file> --actor <kind>:<id>`.
- `workstream test record <work-id> <PASS|FAIL|BLOCKED> <evidence-file> --actor independent-tester:<id>`.
- `workstream judge record <work-id> <Pass|Fail|Inconclusive|ToolFailure> <evidence-file> --actor llm-judge:<id>`.
- `workstream gate decide <work-id> <accept|reject|stop> --actor human:<id>`.
- `workstream work show <work-id> [--root <path>]`.
- `workstream work list [--project <id>] [--status <status>] [--root <path>]`.
- `workstream work queue [--root <path>]`.
- `workstream activity [work-id] [--root <path>]`.
- `workstream audit [--project <id>] [--root <path>]`.
- `workstream verify [--root <path>]` (exits 0 when valid, 1 when invalid).
- `workstream export <bundle-directory> [--root <path>]` (target directory must be new or empty).
- `workstream import <bundle-directory> [--root <empty-target-path>]`.
- `workstream receipt export <work-id> <directory>` (exports a terminal gate decision with its evidence bytes).
- `workstream receipt verify <directory>` (verifies offline without a source ledger and exits 0 only when valid).
- `workstream serve [--root <path>] [--port 3210]` (starts the read-only loopback browser view on `127.0.0.1`).

## Candidate and gate rules

A work item binds to one candidate (`repository`, 40- or 64-hex `commit`, optional artifact SHA-256). An architect can claim work only after a human issues a mandate. Test and Judge evidence files must be distinct from each other and from the mandate file. A candidate update clears current test and Judge observations. Only matching passing evidence permits `accept`. Terminal gate states (`accepted`, `rejected`, `stopped`) do not change again.
