# Judge protocol

The LLM Judge is read-only with respect to candidate source. It evaluates one exact candidate commit and writes its receipt outside the candidate source tree (or into ignored artifact directories only when the harness specifies them).

## Candidate identity and native checks

The Judge records the exact commit ID, tree ID, lockfile digest, `.tsassay.json` digest, Node version, and producer versions. It verifies package metadata, Apache-2.0 license, README claims against runtime behavior, and absence of runtime dependencies.

It runs on the pinned toolchains and records commands, exit codes, and output digests:

1. Under Node 24.19.0: `npm ci`, `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run test:independent`.
2. Under Node 20.20.2: `npm run assay:typescript` and `npm run assay:ste`, plus `scripts/require-authoritative-receipt.mjs` requiring `authoritative === true` and verdict `Pass`.

## Static and browser checks

The Judge runs estate TypeScriptAssay `doctor` and `verify --json` on the candidate `.tsassay.json` under pinned Node 20.20.2 and retains that raw receipt separately from the repo-pinned `typescript-assay` gate.

Because `src/ui/` contains HTML, CSS, and JavaScript, the Judge runs the HTML5Assay chain with the pinned HTML5Assay CLI and Node 24.19.0 against `src/ui` using policy `cff-web-balanced`. The Judge records per-stage and aggregate verdicts and all `cantTell` and `untested` observations. It does not convert `Inconclusive` into `Pass` and does not treat static analysis as WCAG conformance.

## Boundary review and verdict

The Judge confirms:

- Live commands and `importBundle` share `applyEvent` for domain validation.
- No browser write route or command-execution route exists in `src/server.ts`.
- No network client, credential field, GitHub write, release command, or external-effect adapter exists in `src/` (apart from `fetch` in the local board script pointing only to same-origin relative `/api/` paths).
- No assertions (`as`, non-null `!`) or suppression directives appear in scanned TypeScript scope.
- Removed M2A–M2C features are absent from runtime CLI, API, and help text.

The Judge returns only `Pass`, `Fail`, `Inconclusive`, or `ToolFailure`. A receipt with `authoritative: false` from an authoritative gate fails the Judge gate. The Judge does not modify the candidate to make checks pass.
