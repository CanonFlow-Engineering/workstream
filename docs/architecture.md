# Local-first architecture

Workstream stores one local ledger per root directory in `.workstream/workstream.db` using Node 24 `node:sqlite` (`DatabaseSync`). Evidence files live in `.workstream/evidence/sha256/<digest>`. The package has no runtime npm dependencies.

## Pure domain core

`src/domain/` holds pure, side-effect-free TypeScript modules. They never import `node:*` modules or adapter code, never throw for expected domain failures, and return `Result<T>` unions instead.

- `model.ts`: immutable types (`readonly` fields and `readonly T[]` arrays), schema constants, and the fixed limitations list.
- `canonical.ts`: canonical JSON with code-unit key ordering (`<` comparison, not locale-dependent collation) and SHA-256 hex validation.
- `decode.ts`: runtime decoders from `unknown` for payloads, events, projects, candidates, observations, and receipts.
- `work-machine.ts`: the single transition function `applyEvent(state, event)` plus `foldEvents`, `verifyEventChain`, and `hasValidGateEvidence`.
- `audit.ts`: pure deterministic audit rules (`WSG-01` through `WSG-05`).
- `receipt.ts`: pure Decision Receipt construction and offline validation.

## One reducer for live commands and import

`WorkstreamStore` (`src/adapters/workstream-store.ts`) wraps `LedgerDatabase` (`src/adapters/sqlite-ledger.ts`). Every live command executes inside a `BEGIN IMMEDIATE` transaction:

1. Read current events from SQLite and fold them through `applyEvent` to obtain the authoritative current state.
2. Build the candidate `LedgerEvent` from `actor`, `clock()` timestamp, sequence `last + 1`, previous hash, and payload. For evidence-bearing commands, the store computes `sha256(content)` and `content.length` itself; callers never pass an unverified hash.
3. Call `applyEvent(currentState, event)`. If it returns an error, throw before writing evidence files or rows. SQLite rolls back and no file or event is added.
4. Write new evidence bytes atomically (temporary file with `wx` flag, then `renameSync`). Hash and byte count are computed from the exact bytes.
5. Insert the event row and rebuild all projection tables from the new `LedgerState` inside the same transaction.

`importBundle` validates manifest, exact file set, non-symlink files, `eventsSha256`, event chain hashes, and evidence byte hashes before opening a transaction. It then inserts all events and projections from the pre-folded state inside one transaction and runs `verify()` before commit. `applyEvent` enforces the same actor roles, prior statuses, strict verdict enums, mandate requirements, evidence distinctness, candidate bindings, and terminal gate rules on imported events that it enforces on live commands.

## Integrity verification

`WorkstreamStore.verify()` checks four things independently:

1. `verifyEventChain` checks contiguous sequence numbers, `previousSha256` links, and recomputed event hashes.
2. `foldEvents` runs every event through `applyEvent`. Any domain-impossible state transition in the event table fails verification even if hashes were recomputed.
3. `readProjectedState()` reads SQLite projection tables and compares their canonical JSON against the folded state. Direct SQL edits to `work_items`, `projects`, `evidence`, or `work_attachments` therefore fail `verify`.
4. Every registered evidence file is checked for regular-file status (no symlinks), byte length, and SHA-256 digest.

The hash chain is unkeyed. A local writer with filesystem and SQLite write access can rewrite events, recomputed hashes, and matching projections for domain-valid alternative histories. Workstream documents this boundary and never claims signatures or non-repudiation.

## Read-only HTTP and browser boundary

`src/server.ts` serves fixed bundled assets (`index.html`, `app.js`, `styles.css`) and JSON GET endpoints over `127.0.0.1` only. The server has no mutation route at all:

- Only `GET` is accepted. Other methods return `405` with `Allow: GET` before touching the store.
- `Host` must equal `127.0.0.1:<localPort>` or `localhost:<localPort>`. Mismatches return `403`, which blocks DNS-rebinding requests.
- A present `Origin` header must be `http://127.0.0.1:<localPort>` or `http://localhost:<localPort>`, and `Sec-Fetch-Site: cross-site` is rejected with `403`.
- The server never reads request bodies and emits no `Access-Control-Allow-Origin` header.
- Every response carries `Content-Security-Policy` (`default-src 'self'`, `form-action 'none'`, `frame-ancestors 'none'`, `script-src 'self'`, `style-src 'self'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store`.

The browser UI (`src/ui/`) renders only via DOM `textContent` and node creation (no `innerHTML`). It provides project/status filters, work detail, and audit views. Human writes go through the CLI.
