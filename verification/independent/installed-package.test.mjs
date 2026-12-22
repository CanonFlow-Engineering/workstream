import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";

const tarball = process.env.WORKSTREAM_TARBALL;
const nodeBin = process.env.WORKSTREAM_NODE;
if (!tarball || !nodeBin || !existsSync(tarball) || !existsSync(nodeBin)) {
  throw new Error(
    "WORKSTREAM_TARBALL and WORKSTREAM_NODE must point to the packed tarball and pinned Node 24 binary.",
  );
}

const nodeBinDir = dirname(nodeBin);
const npmCli = process.env.WORKSTREAM_NPM_CLI ?? "";
if (!npmCli) throw new Error("WORKSTREAM_NPM_CLI is required.");
const childEnv = {
  ...process.env,
  PATH: `${nodeBinDir}${delimiter}${process.env.PATH ?? ""}`,
};

const workRoot = mkdtempSync(
  join(tmpdir(), "workstream-independent-consumer-"),
);
const consumerDir = join(workRoot, "consumer");
mkdirSync(consumerDir, { recursive: true });
const installedDir = join(consumerDir, "node_modules", "@canonflow/workstream");
const cliPath = join(installedDir, "dist", "cli.js");

const canonical = (value) => {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
};
const digest = (input) => createHash("sha256").update(input).digest("hex");

const runCli = (args, expectedStatus = 0) => {
  const result = spawnSync(nodeBin, [cliPath, ...args], {
    cwd: consumerDir,
    encoding: "utf8",
    env: childEnv,
  });
  assert.equal(
    result.status,
    expectedStatus,
    `${args.join(" ")} -> exit ${result.status}\n${result.stderr}\n${result.stdout}`,
  );
  return result.stdout;
};

let api;
const ledgerDir = join(workRoot, "ledger");

before(async () => {
  const install = spawnSync(
    nodeBin,
    [
      npmCli,
      "install",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      tarball,
    ],
    { cwd: consumerDir, encoding: "utf8", env: childEnv },
  );
  assert.equal(
    install.status,
    0,
    `Offline npm install failed:\n${install.stderr}\n${install.stdout}`,
  );
  api = await import(
    pathToFileURL(join(installedDir, "dist", "index.js")).href
  );
});

after(() => {
  rmSync(workRoot, { recursive: true, force: true });
});

test("installed tarball has minimal public surface and no source or test files", async () => {
  const pkg = JSON.parse(
    readFileSync(join(installedDir, "package.json"), "utf8"),
  );
  assert.equal(pkg.name, "@canonflow/workstream");
  assert.equal(pkg.license, "Apache-2.0");
  assert.equal(pkg.dependencies, undefined);
  assert.ok(!existsSync(join(installedDir, "tests")));
  assert.ok(!existsSync(join(installedDir, "src")));
  assert.ok(!existsSync(join(installedDir, "verification")));

  const expected = [
    "WorkstreamStore",
    "applyEvent",
    "buildDecisionReceipt",
    "canonicalJson",
    "createLocalServer",
    "emptyLedgerState",
    "foldEvents",
    "hasValidGateEvidence",
    "parseActor",
    "sha256",
    "startLocalServer",
    "validateDecisionReceipt",
    "verifyDecisionReceiptDirectory",
    "verifyEventChain",
  ];
  assert.deepEqual(Object.keys(api).sort(), expected);
});

test("installed package enforces mandate, distinct evidence, candidate binding, and terminal gates", () => {
  const human = api.parseActor("human:owner");
  const builder = api.parseActor("architect-agent:builder");
  const tester = api.parseActor("independent-tester:qa");
  const judge = api.parseActor("llm-judge:judge");
  const candidate = {
    repository: "org/pkg",
    commit: "1".repeat(40),
    artifactSha256: null,
  };

  const store = new api.WorkstreamStore(
    ledgerDir,
    () => "2026-08-17T00:00:00.000Z",
  );
  store.initialize(human);
  store.createProject(human, "p1", "Installed", "Black box consumer ledger");
  store.createWork(human, "w1", "p1", "Ship change", candidate);
  assert.throws(() => store.claimWork(builder, "w1"));
  store.issueMandate(human, "w1", Buffer.from("signed human mandate text"));
  store.claimWork(builder, "w1");
  assert.throws(() =>
    store.recordTest(
      tester,
      "w1",
      "PASS",
      Buffer.from("signed human mandate text"),
    ),
  );
  store.recordTest(
    tester,
    "w1",
    "PASS",
    Buffer.from("independent test output"),
  );
  assert.throws(() =>
    store.recordJudge(
      judge,
      "w1",
      "Pass",
      Buffer.from("independent test output"),
    ),
  );
  store.recordJudge(
    judge,
    "w1",
    "Pass",
    Buffer.from("independent judge output"),
  );
  assert.throws(() => store.decideGate(builder, "w1", "accept"));
  store.decideGate(human, "w1", "accept");
  assert.throws(() => store.decideGate(human, "w1", "reject"));
  assert.equal(store.verify().valid, true);
  store.close();

  const reopened = new api.WorkstreamStore(
    ledgerDir,
    () => "2026-08-17T00:00:00.000Z",
  );
  assert.equal(reopened.work("w1").status, "accepted");
  reopened.close();
});

test("independently recomputes event hashes and detects evidence and projection mutation", () => {
  const db = new DatabaseSync(join(ledgerDir, ".workstream", "workstream.db"), {
    readOnly: true,
  });
  const rows = db
    .prepare(
      "SELECT sequence, actor, occurred_at, event_type, payload_json, previous_sha256, event_sha256 FROM events ORDER BY sequence",
    )
    .all();
  assert.ok(rows.length >= 8);
  let previous = "0".repeat(64);
  for (const row of rows) {
    const index = row.actor.indexOf(":");
    const eventMaterial = {
      actor: {
        kind: row.actor.slice(0, index),
        id: row.actor.slice(index + 1),
      },
      payload: JSON.parse(row.payload_json),
      previousSha256: row.previous_sha256,
      sequence: row.sequence,
      timestamp: row.occurred_at,
      type: row.event_type,
    };
    assert.equal(row.previous_sha256, previous);
    assert.equal(digest(canonical(eventMaterial)), row.event_sha256);
    previous = row.event_sha256;
  }
  db.close();

  const evidenceDir = join(ledgerDir, ".workstream", "evidence", "sha256");
  const firstHash = readdirSync(evidenceDir).sort()[0];
  const originalBytes = readFileSync(join(evidenceDir, firstHash));
  writeFileSync(join(evidenceDir, firstHash), Buffer.from("mutated"));
  runCli(["verify", "--root", ledgerDir], 1);

  const store = new api.WorkstreamStore(ledgerDir);
  assert.equal(store.verify().valid, false);
  store.close();
  writeFileSync(join(evidenceDir, firstHash), originalBytes);
  runCli(["verify", "--root", ledgerDir], 0);
});

test("installed CLI exports verified bundles and rejects tampered imports", () => {
  const bundleDir = join(workRoot, "exported-bundle");
  runCli(["export", bundleDir, "--root", ledgerDir]);

  const goodImport = join(workRoot, "good-import");
  runCli(["import", bundleDir, "--root", goodImport]);
  runCli(["verify", "--root", goodImport]);

  const tampered = join(workRoot, "tampered-bundle");
  cpSync(bundleDir, tampered, { recursive: true });
  const manifestPath = join(tampered, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.eventsSha256 = "0".repeat(64);
  writeFileSync(manifestPath, canonical(manifest));
  const rejectedTarget = join(workRoot, "rejected-import");
  runCli(["import", tampered, "--root", rejectedTarget], 1);
  runCli(["verify", "--root", rejectedTarget], 0);
});

test("standalone Decision Receipt verifies after source ledger is removed and rejects edits", () => {
  const receiptDir = join(workRoot, "decision-receipt");
  runCli(["receipt", "export", "w1", receiptDir, "--root", ledgerDir]);

  const moved = join(workRoot, "moved-receipt");
  cpSync(receiptDir, moved, { recursive: true });
  rmSync(join(ledgerDir, ".workstream"), { recursive: true, force: true });
  runCli([
    "receipt",
    "verify",
    moved,
    "--root",
    join(workRoot, "empty-unrelated-root"),
  ]);
  assert.ok(!existsSync(join(workRoot, "empty-unrelated-root", ".workstream")));

  writeFileSync(join(moved, "receipt.json"), "{}");
  runCli(["receipt", "verify", moved], 1);
});

const httpCall = (port, path, method = "GET", headers = {}, body) =>
  new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      { hostname: "127.0.0.1", port, path, method, headers },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () =>
          resolvePromise({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", rejectPromise);
    if (body !== undefined) req.write(body);
    req.end();
  });

test("installed loopback server is read-only and rejects cross-origin and spoofed-host traffic", async () => {
  const serverLedger = join(workRoot, "server-ledger");
  const human = api.parseActor("human:owner");
  const store = new api.WorkstreamStore(serverLedger);
  store.initialize(human);
  store.createProject(human, "p1", "Board", "Board ledger");
  store.createWork(human, "w1", "p1", "Open item", {
    repository: "org/pkg",
    commit: "2".repeat(40),
    artifactSha256: null,
  });
  store.close();

  const probe = new api.WorkstreamStore(serverLedger);
  const eventsBefore = probe.events().length;
  probe.close();

  const port = 41000 + Math.floor(Math.random() * 10000);
  const child = spawn(
    nodeBin,
    [cliPath, "serve", "--root", serverLedger, "--port", String(port)],
    {
      cwd: consumerDir,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        const response = await httpCall(port, "/api/status");
        if (response.status === 200) {
          ready = true;
          break;
        }
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    assert.ok(ready, "Loopback server did not become ready");
    const page = await httpCall(port, "/");
    assert.equal(page.status, 200);
    assert.match(page.headers["content-security-policy"], /default-src 'self'/);

    assert.equal(
      (
        await httpCall(
          port,
          "/api/work/w1/claim",
          "POST",
          { "content-type": "application/json" },
          "{}",
        )
      ).status,
      405,
    );
    assert.equal(
      (
        await httpCall(
          port,
          "/api/work/w1/gate",
          "POST",
          { origin: "https://evil.example", "content-type": "text/plain" },
          "{}",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await httpCall(port, "/api/status", "GET", {
          origin: "https://evil.example",
        })
      ).status,
      403,
    );
    assert.equal(
      (await httpCall(port, "/api/status", "GET", { host: "evil.example" }))
        .status,
      403,
    );

    const check = new api.WorkstreamStore(serverLedger);
    assert.equal(check.events().length, eventsBefore);
    assert.equal(check.work("w1").status, "ready");
    check.close();
  } finally {
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
  }
});
