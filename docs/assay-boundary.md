# Assay boundary

## Pinned repository gates

Workstream pins `typescript-assay` 0.1.1 and `ste-assay` 0.2.0 in `package-lock.json` as devDependencies. `package.json` has no runtime dependencies.

The pinned TypeScriptAssay and STEAssay packages declare Node 20.20.2 engines. Workstream itself runs on Node 24.19.0 (`node:sqlite` requires Node 24). `scripts/run-typescript-assay.mjs` and `scripts/run-ste-assay.mjs` refuse to run when their own runtime is not `v20.20.2`. CI uses a separate Node 20.20.2 job for both gates.

Both scripts pass deterministic clocks (`2026-08-17T00:00:00.000Z` and `STE_ASSAY_CLOCK=2026-08-17T00:00:00.000Z`). CI additionally requires each receipt to have `authoritative: true` and `Pass` through `scripts/require-authoritative-receipt.mjs`.

## TypeScriptAssay scope

`.tsassay.json` uses profile `new`:

- `domainGlobs`: `src/domain/**/*.ts` (pure model, canonical JSON, decoders, transition reducer, audit, receipt validator).
- `boundaryGlobs`: `src/adapters/**/*.ts`, `src/cli.ts`, `src/index.ts`, `src/server.ts`.
- Excluded from Assay scan: `dist`, `node_modules`, `tests`, `verification`.

`escapeHatches` forbids assertions, non-null assertions, and directives. `discriminantFields` are `kind` and `type`.

`requiredCommands` run build, format, lint, typecheck, unit tests, and `npm run test:independent`. Inside those commands, tests and independent package checks explicitly invoke `node_modules/node/bin/node` (Node 24.19.0) so they exercise `node:sqlite` even when TypeScriptAssay itself runs under Node 20.20.2.

## STEAssay and UI boundary

STEAssay scans Markdown only: `README.md`, `AGENTS.md`, `src/cli-help.md`, `docs/**/*.md`, `command-center/**/*.md`, and `templates/**/*.md`. It does not scan TypeScript source, F# source, Python installer behavior, or HTML page text. STEAssay `Pass` is bounded by its pinned policy, glossary, and observed Markdown scope. Advisory findings remain in the receipt and are reported.

The browser board in `src/ui/` is outside those two repository gates. Because HTML, CSS, and JS change there, verification also runs the external HTML5Assay `chain` with pinned Node 24.19.0 and policy `cff-web-balanced` and retains per-stage verdicts. Static HTML5Assay rules currently return `Inconclusive` on source-only `cantTell` checks for ordinary HTML elements and linked assets; that result is preserved and never reported as `Pass` or full WCAG conformance.

Estate TypeScriptAssay (worktree CLI `0.1.0`) is also run externally with `doctor` and `verify --json` using the same `.tsassay.json` under pinned Node 20.20.2, with its raw receipt retained outside the committed tree.
