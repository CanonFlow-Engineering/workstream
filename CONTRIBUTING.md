# Contributing

Use Node 24.19.0 and run `npm run verify` before proposing a change. `npm run verify` runs format, lint, typecheck, unit tests, build, and the independent installed-tarball tests.

Keep these invariants intact:

- The event log is append-only, and terminal gate states (`accepted`, `rejected`, `stopped`) never change.
- Live commands and `importBundle` both validate through pure `applyEvent` in `src/domain/work-machine.ts`. Do not write projections from unvalidated payload fields during replay.
- Domain modules in `src/domain/` contain no `node:*` imports, no adapter imports, no `throw` statements, and return `Result<T>` errors.
- Do not use type assertions (`as`, `as const`, non-null `!`) or suppression directives in TypeScript source.
- The browser server stays read-only (`GET` only on `127.0.0.1`).
- Do not add external-action commands, network clients, credentials, or a runtime npm dependency without an explicit human mandate.

Assay gates run separately on Node 20.20.2 with `npm run assay:typescript` and `npm run assay:ste`. Keep policy files and `.tsassay.json` changes explicit and reviewed.
