# Agent operating rules

This repository records a local human gate loop. Agents work only within an explicit human mandate and a work item scope.

## Required sequence

1. A human initializes the store, creates the project and work item (with a candidate commit), and issues a mandate file.
2. An `architect-agent` claims `ready` work that already has a mandate. An architect cannot claim work without a mandate or another architect's work.
3. An `independent-tester` records package or change test evidence. Mandate bytes cannot serve as test evidence.
4. An `llm-judge` records a Judge verdict after a `PASS` on the current candidate. Judge evidence must differ from mandate and test evidence.
5. A human records `accept`, `reject`, or `stop` with `gate decide`. Terminal states (`accepted`, `rejected`, `stopped`) never change again.

A candidate update clears current test and Judge observations and returns the item to rework. Re-run tests and the Judge for the new candidate before asking for acceptance.

## Prohibited actions

An agent must not self-approve work, record a human gate, or issue a mandate. Agents must not add merge, tag, publish, release, deploy, GitHub write, credential, permission, command-execution, or network-sync features to the runtime. The browser server is read-only (`GET` on loopback) and must stay read-only.

Actor IDs are ledger role labels, not authentication. An event is not proof beyond its attached evidence bytes and candidate binding. Preserve evidence bytes and run `workstream verify` before handoff. Use `workstream receipt verify` to check an exported Decision Receipt offline.

## Scope boundary

The human owner narrowed Workstream to the human gate ledger. Do not reintroduce Compass, `VISION.md`, Shape, Launch Readiness, Outcome Review, or an M3 milestone without a new explicit human mandate. See `docs/scope-decision.md`.

The 2026-12-24 command-center direction authorizes the tracked F# evidence kernel and portable curated skill catalog. It does not authorize a generic YAML orchestrator, production cutover, merge, release, deployment, or GitHub publication. The TypeScript v0.2 package remains the production reference until complete parity and independent review support a separate human decision.

## F# kernel and portable catalog

Keep F# domain decisions in `fsharp/src/Workstream.Domain`; file and console effects belong in `fsharp/src/Workstream.Cli`. Live append and offline replay must share the same reducer. Run the native F# build and tests and retain FsAssay separately. The preview does not provide SQLite persistence or complete production CLI coverage.

The `command-center/` distribution must remain self-contained in a fresh clone. Validate its manifest and file hashes, install only into an explicit workspace destination, reject symlink/path escape and collisions, and keep Forgejo Action verification separate from deployment. Do not silently modify global agent skill directories.

## Policy and workflow changes

Review changes to `.workstream` policy, bundle schemas, the domain transition function, and CI workflows with the same care as a continuous-integration workflow. Live commands and bundle import must both validate through the pure `applyEvent` reducer in `src/domain/work-machine.ts`. Never bypass the reducer during replay.
