# @canonflow/workstream

`@canonflow/workstream` is a local-first human gate ledger for one controlled loop:

```text
Human issues mandate
→ Architect claims ready work
→ Independent Tester records result
→ LLM Judge records verdict
→ Human accepts, rejects, or stops
```

The governing rule is:

```text
authority ≤ evidence ≤ observed scope
```

Workstream stores an append-only SQLite event log and content-addressed evidence files under `.workstream/`. It has no account system, network sync, credential input, command runner, GitHub client, or release capability. An accepted gate records a human decision in the ledger. It never proves correctness, security, merge, release, or publication.

Package version `0.0.0` is an unpublished pre-release candidate. The repository pins Node 24.19.0 for authoring and requires Node `>=24 <25` for `node:sqlite`. Do not install from a registry or treat a record as release authority without a separate human release decision.

## Scope reset

A human owner recorded the scope decision **Change: narrow to the human gate ledger** (see [Scope decision](docs/scope-decision.md)). Compass, `VISION.md`, ideas, assumptions, trade-offs, product decisions, milestones, Shape briefs, Launch Readiness, and Outcome Reviews were removed from the core. The pre-reset implementation remains available on local tag `archive/m2c-75c6614`. Workstream does not build an M3 milestone.

## Quick local loop

Create a mandate file, a test evidence file, and a Judge evidence file with distinct contents. Workstream stores bytes directly and rejects reused mandate, test, or Judge evidence hashes.

```sh
workstream init --actor human:owner
workstream project create sample "Sample project" "Local approval ledger." --actor human:owner
workstream work create sample task-1 "Document gate loop" canonflow/sample 0123456789abcdef0123456789abcdef01234567 --actor human:owner
workstream mandate issue task-1 mandate.md --actor human:owner
workstream work claim task-1 --actor architect-agent:builder
workstream test record task-1 PASS test-result.json --actor independent-tester:tester
workstream judge record task-1 Pass judge-result.json --actor llm-judge:judge
workstream gate decide task-1 accept --actor human:owner
workstream verify
```

The examples above run in an initialized working directory using the default `--root .`. Pass `--root <path>` on any state command to select a different directory. Run `workstream --help` for the exact positional and option contract; `src/cli-help.md` is the source of truth.

Work item lifecycle rules:

- A human creates work with a `candidate` (`repository`, 40- or 64-hex git `commit`, optional artifact SHA-256).
- An `architect-agent` can claim only `ready` work that has an issued mandate. Work without a mandate cannot be claimed.
- An `independent-tester` records tests on claimed work. `PASS` moves to `testing`; `FAIL` or `BLOCKED` returns work to `claimed` for rework.
- An `llm-judge` records a verdict only after a `PASS` on the current candidate. `Pass` moves to `awaiting-gate`; other verdicts return work to `claimed`.
- Only a human gate can accept, and acceptance requires a mandate plus matching test and Judge evidence on the current candidate. A human can reject or stop non-terminal work at any time.
- Changing the candidate resets test and Judge observations and returns work to `claimed` (or `ready` before claim). Stale checks cannot approve a new commit.
- `accepted`, `rejected`, and `stopped` are terminal. Follow-up work requires a new work item.

## Decision Receipt (offline proof bundle)

Export a Decision Receipt for a work item that has reached a terminal gate:

```sh
workstream receipt export task-1 ./task-1-receipt
workstream receipt verify ./task-1-receipt
```

`receipt verify` runs without opening any `.workstream` database. It checks the canonical `receiptSha256`, each included event's SHA-256 self-hash and sequence order, evidence file hashes and byte counts, and replays the events through the domain transition function. It requires the replayed project and work item to equal the receipt content exactly.

A Decision Receipt bundle contains evidence bytes (mandate, attachments, test, and Judge files). Inspect these files before sharing externally because logs can contain sensitive data. To share a redacted reference instead, share the `receiptSha256` and candidate digest printed by `receipt export` and link the verified result in Forgejo. See [Decision Receipt](docs/decision-receipt.md).

## Portable full-ledger bundles

`export` writes a complete verified ledger (`manifest.json`, `events.ndjson`, `evidence/sha256/`). `import` loads a bundle only into an empty target store and applies every event through the same domain transition function used by live commands. Import rejects altered hashes, altered manifest bytes, symlinks, missing or extra evidence files, invalid verdict strings, out-of-order transitions, and non-owner approvals encoded as events.

## Read-only local browser

Start the loopback board:

```sh
workstream serve . --port 3210
```

Open `http://127.0.0.1:3210`. The board shows ledger status, filterable work items, candidate and evidence detail, and audit findings.

The server is strictly read-only:

- It binds only to `127.0.0.1` and accepts `GET` only. Non-GET requests receive `405` and never open the store for mutation.
- It rejects requests with a non-loopback `Host` header, foreign `Origin`, or `Sec-Fetch-Site: cross-site` with `403`.
- It sends a restrictive Content Security Policy, `X-Content-Type-Options: nosniff`, and no CORS allow headers. It never reads request bodies.

Human decisions are recorded through the CLI. Actor labels in CLI output are ledger labels, not browser sessions.

## What verification and audit mean

`workstream verify` checks:

1. Event sequence numbers, previous-hash links, and canonical SHA-256 event hashes.
2. Every event through the domain transition rules (roles, state order, mandate, distinct evidence, candidate match, terminal gates).
3. That stored SQLite projections equal the projections rebuilt by folding the events.
4. That every registered evidence file exists, is a regular non-symlink file, and matches its byte count and SHA-256.

Exit status is `0` when all four pass and `1` otherwise.

The SHA-256 chain is unkeyed. Someone with write access to the local database and filesystem can rewrite the whole chain and matching projections and recompute valid hashes. `verify` therefore proves local self-consistency of domain rules and bytes, never authorship or non-repudiation. Actor IDs are typed strings (`human:owner`) and do not authenticate a person.

`audit` returns deterministic local integrity and queue findings (`WSG-01` to `WSG-05`): missing mandate on active work, incomplete gate evidence, incomplete evidence on accepted work, missing or invalid evidence bytes, and work awaiting a human decision. It makes no product-value judgment.

## Guardrails and limits

Workstream has no commands or routes that merge, tag, publish, release, deploy, invite users, run shell commands, or call GitHub. Its only network socket is the optional `127.0.0.1` read-only HTTP server.

## Development and verification

Use Node 24.19.0. Run:

```sh
npm ci
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npm run test:independent
```

`npm run verify` runs all of the above. `npm run test:independent` packs the npm tarball, installs it offline into a temporary consumer directory, and exercises only the installed package and CLI without importing candidate source code.

Assay gates use a separate pinned Node 20.20.2 runner:

```sh
npm run assay:typescript
node scripts/require-authoritative-receipt.mjs artifacts/typescript-assay/receipt.json Pass
npm run assay:ste
node scripts/require-authoritative-receipt.mjs .ste-assay/receipt.json Pass
```

See [architecture](docs/architecture.md), [evidence contract](docs/evidence-contract.md), [CLI reference](docs/cli-reference.md), [independent test plan](docs/independent-test-plan.md), [Judge protocol](docs/judge-protocol.md), and [Assay boundary](docs/assay-boundary.md).

Workstream is licensed under [Apache-2.0](LICENSE).

## Workflow pilot

The [workflow plan](docs/workflow-plan.md) covers profile selection, a human-led defect pilot and the scope of a review request.

## F# command-center preview

The `fsharp/` solution contains the WP1 deterministic Change, Defect, and Rule-Admission evidence kernel with candidate-bound observations and offline Decision Receipts. It builds and runs separately from the TypeScript production reference. See [F# kernel](docs/fsharp-kernel.md) for its scope and current limits.

```sh
dotnet build fsharp/Workstream.FSharp.slnx
cd fsharp
dotnet test --project tests/Workstream.Domain.Tests/Workstream.Domain.Tests.fsproj
```

The portable curated skill catalog and Forgejo Action are tracked as WP2. A fresh command-center clone must carry its skill files, manifest hashes, installer, workflow identities, and Action without requiring the host CanonFlow skills checkout.

## Portable command center

The `command-center/` directory carries eight curated skills, explicit Change/Defect/Rule-Admission identities, a standard-library installer, and a composite Forgejo Action. Install into a dedicated explicit workspace path:

```sh
npm run command-center -- validate
npm run command-center -- install --all --dest /tmp/workstream-workspace/skills
npm run command-center -- verify --all --dest /tmp/workstream-workspace/skills
npm run test:command-center
```

See [Command center](command-center/README.md) for offline installation, upstream synchronization, and Action behavior. Installation does not modify a global agent directory by default.
