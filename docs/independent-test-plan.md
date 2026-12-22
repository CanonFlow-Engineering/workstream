# Independent test plan

The Independent Tester verifies the packed npm tarball in a new temporary consumer directory. The suite (`verification/independent/installed-package.test.mjs`) imports no candidate `src/`, private helper, or candidate hash function. It implements its own canonical JSON and SHA-256 check using Node `crypto`.

Run through the repository script after `npm ci`:

```sh
npm run build
npm run test:independent
```

The runner packs the tarball with the pinned toolchain, runs the independent suite under the pinned Node 24 binary (`node_modules/node/bin/node`), and deletes its temporary workspace afterward.

The independent suite checks:

1. Tarball metadata: package name, Apache-2.0 license, zero runtime dependencies, absence of `src/`, `tests/`, and `verification/` in the installed tree, and exact public export names.
2. Offline installation: `npm install --offline --ignore-scripts` from the tarball into a fresh consumer directory.
3. Core loop on installed package API: claim without mandate denied, mandate bytes rejected as test evidence, test bytes rejected as Judge evidence, human gate required, accepted terminal, persistence after close and reopen.
4. Independent chain verification: direct read of SQLite `events` rows and independent recomputation of each canonical event hash and `previousSha256` link. Evidence byte mutation makes installed CLI `verify` exit `1` and package `verify()` report invalid; restoring original bytes restores `valid`.
5. CLI bundle round-trip and manifest digest tamper rejection on import.
6. Decision Receipt export and `receipt verify` after deleting the source `.workstream` directory entirely, with receipt tamper rejection and no database creation in an unrelated `--root`.
7. Installed `serve` subprocess: loopback readiness, Content Security Policy and `nosniff` headers, non-GET `405`, foreign `Origin` `403`, spoofed `Host` `403`, and unchanged event count and work status after write attempts.

Separately, source-level tests (`tests/workstream.test.ts`) cover pure reducer BFS exploration across 560 reachable states, forged bundle construction with valid recomputed hashes, SQL projection tamper, candidate reset, and cross-origin HTTP header combinations. They complement but never replace the installed-tarball checks.
