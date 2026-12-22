import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import {
  WorkstreamStore,
  applyEvent,
  canonicalJson,
  foldEvents,
  parseActor,
  sha256,
  verifyDecisionReceiptDirectory,
} from "../src/index.js";
import { eventMaterial } from "../src/domain/work-machine.js";
import type {
  Actor,
  Candidate,
  EventType,
  LedgerEvent,
  LedgerState,
  WorkItem,
} from "../src/domain/model.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixedClock = (): string => "2026-08-17T12:00:00.000Z";

const human = parseActor("human:owner");
const builder = parseActor("architect-agent:builder");
const otherBuilder = parseActor("architect-agent:other");
const tester = parseActor("independent-tester:tester");
const judge = parseActor("llm-judge:judge");

const candidateA: Candidate = {
  repository: "canonflow/sample",
  commit: "a".repeat(40),
  artifactSha256: "b".repeat(64),
};
const candidateB: Candidate = {
  repository: "canonflow/sample",
  commit: "c".repeat(40),
  artifactSha256: "d".repeat(64),
};

const mandateBytes = Buffer.from("Mandate: implement task one within scope.");
const testBytes = Buffer.from('{"suite":"independent","result":"pass"}');
const judgeBytes = Buffer.from('{"judge":"verdict-pass"}');

const tempDir = (t: TestContext, name: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `workstream-${name}-`));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
};

const closeQuietly = (store: WorkstreamStore): void => {
  try {
    store.close();
  } catch {
    return;
  }
};

const openStore = (t: TestContext, root: string): WorkstreamStore => {
  const store = new WorkstreamStore(root, fixedClock);
  t.after(() => closeQuietly(store));
  return store;
};

const setupWork = (t: TestContext) => {
  const root = tempDir(t, "core");
  const store = openStore(t, root);
  store.initialize(human);
  store.createProject(human, "p1", "Project One", "Local gate ledger project.");
  store.createWork(human, "w1", "p1", "First task", candidateA);
  return { root, store };
};

const reachAwaitingGate = (store: WorkstreamStore): void => {
  store.issueMandate(human, "w1", mandateBytes);
  store.claimWork(builder, "w1");
  store.recordTest(tester, "w1", "PASS", testBytes);
  store.recordJudge(judge, "w1", "Pass", judgeBytes);
};

const reachAccepted = (store: WorkstreamStore): void => {
  reachAwaitingGate(store);
  store.decideGate(human, "w1", "accept");
};

const canonicalEventLine = (
  event: Omit<LedgerEvent, "sha256">,
): LedgerEvent => ({
  ...event,
  sha256: sha256(canonicalJson(eventMaterial(event))),
});

const writeRawBundle = (
  dir: string,
  specs: readonly {
    actor: Actor;
    type: EventType;
    payload: Record<string, unknown>;
  }[],
  evidenceFiles: readonly { hash: string; content: Uint8Array }[],
): void => {
  mkdirSync(join(dir, "evidence", "sha256"), { recursive: true });
  const events: LedgerEvent[] = [];
  let previous = "0".repeat(64);
  specs.forEach((spec, index) => {
    const event = canonicalEventLine({
      sequence: index + 1,
      actor: spec.actor,
      timestamp: fixedClock(),
      type: spec.type,
      payload: spec.payload,
      previousSha256: previous,
    });
    events.push(event);
    previous = event.sha256;
  });
  const eventText = `${events.map((event) => canonicalJson(event)).join("\n")}\n`;
  writeFileSync(join(dir, "events.ndjson"), eventText);
  const refs = evidenceFiles
    .map(({ hash, content }) => ({
      sha256: hash,
      bytes: content.length,
      path: `evidence/sha256/${hash}`,
    }))
    .sort((a, b) => (a.sha256 < b.sha256 ? -1 : 1));
  for (const entry of evidenceFiles) {
    writeFileSync(join(dir, "evidence", "sha256", entry.hash), entry.content);
  }
  writeFileSync(
    join(dir, "manifest.json"),
    canonicalJson({
      schemaVersion: "workstream-bundle/0.2",
      createdAt: fixedClock(),
      eventsSha256: sha256(eventText),
      evidence: refs,
    }),
  );
};

test("persists a complete human gate loop and verifies matching projections", (t) => {
  const { root, store } = setupWork(t);
  reachAccepted(store);
  const work = store.work("w1");
  assert.ok(work !== null);
  assert.equal(work.status, "accepted");
  assert.equal(work.claimant, builder.id);
  assert.equal(work.gateDecision?.decision, "accept");
  assert.equal(work.gateDecision?.actor.id, human.id);
  assert.equal(store.events().length, 8);
  const report = store.verify();
  assert.deepEqual(report.errors, []);
  assert.equal(report.valid, true);
  assert.equal(report.projectionsMatch, true);
  assert.deepEqual(store.audit("p1"), []);
  closeQuietly(store);

  const reopened = openStore(t, root);
  assert.equal(reopened.work("w1")?.status, "accepted");
  assert.equal(reopened.verify().valid, true);
});

test("requires a human mandate before claim and never allows late mandate", (t) => {
  const { store } = setupWork(t);
  const beforeEvents = store.events().length;
  assert.throws(
    () => store.claimWork(builder, "w1"),
    /requires an issued mandate/u,
  );
  assert.equal(store.events().length, beforeEvents);
  assert.equal(store.work("w1")?.status, "ready");

  const mandate = store.issueMandate(human, "w1", mandateBytes);
  assert.equal(mandate.bytes, mandateBytes.length);
  assert.equal(store.claimWork(builder, "w1").status, "claimed");
  assert.throws(
    () => store.issueMandate(human, "w1", mandateBytes),
    /only for ready work/u,
  );
  assert.throws(() => store.claimWork(builder, "w1"), /cannot be claimed/u);
  assert.equal(store.work("w1")?.mandateEvidenceHash, mandate.sha256);
});

test("enforces actor roles across every privileged command", (t) => {
  const fresh = openStore(t, tempDir(t, "roles-fresh"));
  assert.throws(() => fresh.initialize(builder), /human actor/u);
  assert.equal(fresh.events().length, 0);
  closeQuietly(fresh);

  const { store } = setupWork(t);
  assert.throws(
    () => store.createProject(builder, "p2", "P2", "x"),
    /human actor/u,
  );
  assert.throws(
    () => store.createWork(tester, "w2", "p1", "T2", candidateA),
    /human actor/u,
  );
  assert.throws(
    () => store.issueMandate(builder, "w1", mandateBytes),
    /human actor/u,
  );
  store.issueMandate(human, "w1", mandateBytes);
  assert.throws(() => store.claimWork(human, "w1"), /architect agent/u);
  assert.throws(() => store.claimWork(tester, "w1"), /architect agent/u);
  store.claimWork(builder, "w1");
  assert.throws(
    () => store.recordTest(builder, "w1", "PASS", testBytes),
    /independent-tester/u,
  );
  assert.throws(
    () => store.recordTest(human, "w1", "PASS", testBytes),
    /independent-tester/u,
  );
  store.recordTest(tester, "w1", "PASS", testBytes);
  assert.throws(
    () => store.recordJudge(tester, "w1", "Pass", judgeBytes),
    /llm-judge/u,
  );
  assert.throws(
    () => store.recordJudge(builder, "w1", "Pass", judgeBytes),
    /llm-judge/u,
  );
  store.recordJudge(judge, "w1", "Pass", judgeBytes);
  assert.throws(() => store.decideGate(judge, "w1", "accept"), /human actor/u);
  assert.throws(
    () => store.decideGate(builder, "w1", "accept"),
    /human actor/u,
  );
});

test("rejects mandate or test bytes reused as test and Judge evidence", (t) => {
  const { store } = setupWork(t);
  store.issueMandate(human, "w1", mandateBytes);
  store.claimWork(builder, "w1");

  assert.throws(
    () => store.recordTest(tester, "w1", "PASS", mandateBytes),
    /differ from the mandate/u,
  );
  assert.equal(store.work("w1")?.status, "claimed");
  assert.equal(store.work("w1")?.testObservation, null);
  assert.equal(store.verify().valid, true);

  store.recordTest(tester, "w1", "PASS", testBytes);
  assert.throws(
    () => store.recordJudge(judge, "w1", "Pass", testBytes),
    /differ from mandate and test/u,
  );
  assert.throws(
    () => store.recordJudge(judge, "w1", "Pass", mandateBytes),
    /differ from mandate and test/u,
  );
  assert.equal(store.work("w1")?.status, "testing");
  store.recordJudge(judge, "w1", "Pass", judgeBytes);
  assert.equal(store.work("w1")?.status, "awaiting-gate");
});

test("resets observations on candidate change and enforces claimant isolation", (t) => {
  const { store } = setupWork(t);
  store.issueMandate(human, "w1", mandateBytes);
  store.claimWork(builder, "w1");

  assert.throws(
    () => store.recordJudge(judge, "w1", "Pass", judgeBytes),
    /passing test/u,
  );
  assert.throws(
    () =>
      store.attachEvidence(otherBuilder, "w1", "note", Buffer.from("other")),
    /only to its claimed/u,
  );
  assert.throws(
    () => store.updateCandidate(otherBuilder, "w1", candidateB),
    /claiming architect/u,
  );
  assert.throws(
    () => store.updateCandidate(tester, "w1", candidateB),
    /claiming architect/u,
  );

  store.recordTest(tester, "w1", "PASS", testBytes);
  store.recordJudge(judge, "w1", "Pass", judgeBytes);
  assert.equal(store.work("w1")?.status, "awaiting-gate");

  const updated = store.updateCandidate(human, "w1", candidateB);
  assert.equal(updated.status, "claimed");
  assert.equal(updated.testObservation, null);
  assert.equal(updated.judgeObservation, null);
  assert.deepEqual(updated.candidate, candidateB);
  assert.throws(
    () => store.decideGate(human, "w1", "accept"),
    /Acceptance requires/u,
  );

  store.recordTest(tester, "w1", "PASS", Buffer.from("test candidate B"));
  store.recordJudge(judge, "w1", "Pass", Buffer.from("judge candidate B"));
  assert.equal(
    store.decideGate(human, "w1", "accept").candidate.commit,
    candidateB.commit,
  );
});

test("returns failed tests and non-Pass Judge verdicts to rework", (t) => {
  const { store } = setupWork(t);
  store.issueMandate(human, "w1", mandateBytes);
  store.claimWork(builder, "w1");

  assert.equal(
    store.recordTest(tester, "w1", "FAIL", Buffer.from("fail log")).status,
    "claimed",
  );
  assert.throws(() => store.recordJudge(judge, "w1", "Pass", judgeBytes));
  assert.throws(
    () => store.decideGate(human, "w1", "accept"),
    /Acceptance requires/u,
  );

  for (const verdict of ["Fail", "Inconclusive", "ToolFailure"] as const) {
    store.recordTest(tester, "w1", "PASS", Buffer.from(`test-${verdict}`));
    const judged = store.recordJudge(
      judge,
      "w1",
      verdict,
      Buffer.from(`judge-${verdict}`),
    );
    assert.equal(judged.status, "claimed");
    assert.throws(
      () => store.decideGate(human, "w1", "accept"),
      /Acceptance requires/u,
    );
  }
  store.recordTest(tester, "w1", "PASS", Buffer.from("final test pass"));
  store.recordJudge(judge, "w1", "Pass", Buffer.from("final judge pass"));
  assert.equal(store.decideGate(human, "w1", "reject").status, "rejected");
});

test("keeps terminal gate decisions final and permits human stop from non-terminal states", (t) => {
  const { store } = setupWork(t);
  reachAccepted(store);
  const before = store.events().length;
  assert.throws(() => store.decideGate(human, "w1", "reject"), /final/u);
  assert.throws(() => store.decideGate(human, "w1", "stop"), /final/u);
  assert.throws(() => store.decideGate(human, "w1", "accept"), /final/u);
  assert.throws(
    () => store.recordTest(tester, "w1", "FAIL", Buffer.from("late")),
    /claimed/u,
  );
  assert.throws(() => store.updateCandidate(human, "w1", candidateB), /final/u);
  assert.equal(store.events().length, before);
  assert.equal(store.work("w1")?.status, "accepted");

  store.createWork(human, "w2", "p1", "Second", candidateA);
  assert.equal(store.decideGate(human, "w2", "stop").status, "stopped");
  assert.throws(
    () => store.issueMandate(human, "w2", mandateBytes),
    /only for ready work/u,
  );
});

test("denied commands append no events and leave no orphan evidence", (t) => {
  const { root, store } = setupWork(t);
  assert.throws(
    () => store.issueMandate(builder, "w1", mandateBytes),
    /human actor/u,
  );
  assert.throws(() => store.claimWork(builder, "w1"), /issued mandate/u);
  assert.throws(
    () => store.recordTest(tester, "w1", "PASS", testBytes),
    /claimed/u,
  );
  assert.equal(store.evidenceReferences().length, 0);
  assert.equal(
    existsSync(
      join(root, ".workstream", "evidence", "sha256", sha256(mandateBytes)),
    ),
    false,
  );
  assert.equal(
    existsSync(
      join(root, ".workstream", "evidence", "sha256", sha256(testBytes)),
    ),
    false,
  );
  assert.equal(store.verify().valid, true);
});

test("rejects forged bundles with valid hashes but impossible roles or transitions", (t) => {
  const baseSpecs = [
    {
      actor: human,
      type: "workstream.initialized" as const,
      payload: { schemaVersion: "workstream/0.2" },
    },
    {
      actor: human,
      type: "project.created" as const,
      payload: { id: "p1", name: "P1", description: "D" },
    },
    {
      actor: human,
      type: "work.created" as const,
      payload: {
        id: "w1",
        projectId: "p1",
        title: "Forged",
        candidate: candidateA,
      },
    },
  ];
  const evidenceContent = Buffer.from("forged shared evidence");
  const otherEvidence = Buffer.from("other evidence bytes");
  const hashA = sha256(evidenceContent);
  const hashB = sha256(otherEvidence);

  const scenarios = [
    [
      ...baseSpecs,
      {
        actor: judge,
        type: "judge.recorded" as const,
        payload: {
          workId: "w1",
          verdict: "Pass",
          evidenceHash: hashB,
          evidenceBytes: otherEvidence.length,
        },
      },
      {
        actor: human,
        type: "gate.decided" as const,
        payload: { workId: "w1", decision: "accept" },
      },
    ],
    [
      ...baseSpecs,
      {
        actor: human,
        type: "judge.recorded" as const,
        payload: {
          workId: "w1",
          verdict: "Pass",
          evidenceHash: hashB,
          evidenceBytes: otherEvidence.length,
        },
      },
      {
        actor: human,
        type: "gate.decided" as const,
        payload: { workId: "w1", decision: "accept" },
      },
    ],
    [
      ...baseSpecs,
      {
        actor: human,
        type: "work.claimed" as const,
        payload: { workId: "w1" },
      },
      {
        actor: human,
        type: "mandate.issued" as const,
        payload: {
          workId: "w1",
          evidenceHash: hashA,
          evidenceBytes: evidenceContent.length,
        },
      },
    ],
    [
      ...baseSpecs,
      {
        actor: human,
        type: "mandate.issued" as const,
        payload: {
          workId: "w1",
          evidenceHash: hashA,
          evidenceBytes: evidenceContent.length,
        },
      },
      {
        actor: human,
        type: "work.claimed" as const,
        payload: { workId: "w1" },
      },
      {
        actor: tester,
        type: "test.recorded" as const,
        payload: {
          workId: "w1",
          verdict: "MAYBE",
          evidenceHash: hashB,
          evidenceBytes: otherEvidence.length,
        },
      },
    ],
  ];

  scenarios.forEach((specs, index) => {
    const bundleDir = join(tempDir(t, `forged-${index}`), "bundle");
    writeRawBundle(bundleDir, specs, [
      { hash: hashA, content: evidenceContent },
      { hash: hashB, content: otherEvidence },
    ]);
    const target = openStore(t, tempDir(t, `forged-target-${index}`));
    assert.throws(() => target.importBundle(bundleDir));
    assert.equal(target.events().length, 0);
    assert.equal(target.workItems().length, 0);
    assert.equal(target.verify().valid, true);
  });
});

test("detects SQL projection edits and domain-invalid inserted chain events", (t) => {
  const { store } = setupWork(t);
  store.database
    .prepare("UPDATE work_items SET status = 'accepted' WHERE id = ?")
    .run("w1");
  const report = store.verify();
  assert.equal(report.valid, false);
  assert.equal(report.projectionsMatch, false);
  assert.ok(report.errors.some((line) => line.includes("projections")));

  const second = openStore(t, tempDir(t, "chain-rewrite"));
  second.initialize(human);
  second.createProject(human, "p1", "P1", "D");
  second.createWork(human, "w1", "p1", "Task", candidateA);
  const fakeEvent = canonicalEventLine({
    sequence: 4,
    actor: judge,
    timestamp: fixedClock(),
    type: "judge.recorded",
    payload: {
      workId: "w1",
      verdict: "Pass",
      evidenceHash: sha256(judgeBytes),
      evidenceBytes: judgeBytes.length,
    },
    previousSha256: second.events().at(-1)?.sha256 ?? "0".repeat(64),
  });
  second.database
    .prepare(
      "INSERT INTO events (sequence, actor, occurred_at, event_type, payload_json, previous_sha256, event_sha256) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      4,
      `${judge.kind}:${judge.id}`,
      fakeEvent.timestamp,
      fakeEvent.type,
      canonicalJson(fakeEvent.payload),
      fakeEvent.previousSha256,
      fakeEvent.sha256,
    );
  const rewritten = second.verify();
  assert.equal(rewritten.valid, false);
  assert.ok(
    rewritten.errors.some((line) => line.includes("Domain fold failed")),
  );
});

test("round-trips full bundles and rejects non-empty targets", (t) => {
  const { store } = setupWork(t);
  reachAccepted(store);
  store.createWork(human, "w2", "p1", "Open task", candidateB);
  const bundleDir = join(tempDir(t, "export-src"), "bundle");
  const manifest = store.exportBundle(bundleDir);
  assert.equal(manifest.schemaVersion, "workstream-bundle/0.2");
  assert.throws(() => store.exportBundle(bundleDir), /empty/u);

  const target = openStore(t, tempDir(t, "import-target"));
  target.importBundle(bundleDir);
  assert.equal(target.verify().valid, true);
  assert.equal(
    canonicalJson(target.workItems()),
    canonicalJson(store.workItems()),
  );
  assert.equal(
    readFileSync(join(bundleDir, "events.ndjson"), "utf8"),
    `${store
      .events()
      .map((event) => canonicalJson(event))
      .join("\n")}\n`,
  );
  assert.throws(() => target.importBundle(bundleDir));
});

test("rejects every portable bundle tamper category", (t) => {
  const { store } = setupWork(t);
  reachAccepted(store);
  const baseBundle = join(tempDir(t, "base-bundle"), "bundle");
  store.exportBundle(baseBundle);
  const firstRef = store.evidenceReferences()[0];
  assert.ok(firstRef !== undefined);

  for (const variant of [
    "event-byte",
    "manifest-schema",
    "evidence-byte",
    "extra-file",
    "missing-file",
    "symlink",
  ]) {
    const dir = join(tempDir(t, `tamper-${variant}`), "bundle");
    cpSync(baseBundle, dir, { recursive: true });
    const evidencePath = join(dir, "evidence", "sha256", firstRef.sha256);
    if (variant === "event-byte") {
      const file = join(dir, "events.ndjson");
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace("First task", "Changed task"),
      );
    } else if (variant === "manifest-schema") {
      const file = join(dir, "manifest.json");
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace(
          "workstream-bundle/0.2",
          "workstream-bundle/0.1",
        ),
      );
    } else if (variant === "evidence-byte") {
      writeFileSync(evidencePath, Buffer.from("tampered bytes"));
    } else if (variant === "extra-file") {
      writeFileSync(
        join(dir, "evidence", "sha256", "f".repeat(64)),
        Buffer.from("extra"),
      );
    } else if (variant === "missing-file") {
      rmSync(evidencePath);
    } else {
      const outside = join(tempDir(t, "symlink-outside"), "payload");
      writeFileSync(outside, readFileSync(evidencePath));
      rmSync(evidencePath);
      symlinkSync(outside, evidencePath);
    }
    const target = openStore(t, tempDir(t, `target-${variant}`));
    assert.throws(() => target.importBundle(dir));
    assert.equal(target.events().length, 0);
    assert.equal(target.verify().valid, true);
  }

  const nonEmpty = openStore(t, tempDir(t, "nonempty-target"));
  nonEmpty.initialize(human);
  assert.throws(
    () => nonEmpty.importBundle(baseBundle),
    /empty workstream store/u,
  );
  assert.equal(nonEmpty.events().length, 1);
});

test("detects evidence byte tampering in verify and audit", (t) => {
  const { root, store } = setupWork(t);
  reachAccepted(store);
  const mandateHash = store.work("w1")?.mandateEvidenceHash;
  assert.ok(mandateHash);
  writeFileSync(
    join(root, ".workstream", "evidence", "sha256", mandateHash),
    "changed",
  );
  assert.equal(store.verify().valid, false);
  assert.ok(
    store
      .audit("p1")
      .some((item) => item.ruleId === "WSG-04" && item.severity === "Blocker"),
  );
});

test("exports a standalone Decision Receipt verifiable offline without source DB", (t) => {
  const { root, store } = setupWork(t);
  reachAccepted(store);
  const exportParent = tempDir(t, "receipt-parent");
  const receiptDir = join(exportParent, "receipt");
  const receipt = store.exportDecisionReceipt("w1", receiptDir);
  assert.equal(receipt.receiptSha256.length, 64);
  assert.throws(() => store.exportDecisionReceipt("w1", receiptDir), /empty/u);

  closeQuietly(store);
  rmSync(join(root, ".workstream"), { recursive: true, force: true });

  const verified = verifyDecisionReceiptDirectory(receiptDir);
  assert.equal(verified.kind, "ok");
  if (verified.kind === "ok") {
    assert.equal(verified.value.work.id, "w1");
    assert.equal(verified.value.work.gateDecision?.decision, "accept");
    assert.deepEqual(verified.value.work.candidate, candidateA);
  }

  for (const mode of [
    "evidence-byte",
    "work-title-hash",
    "remove-test-rehash",
    "remove-gate-rehash",
    "extra-file",
  ]) {
    const copyDir = join(tempDir(t, `rcpt-${mode}`), "receipt");
    cpSync(receiptDir, copyDir, { recursive: true });
    const receiptPath = join(copyDir, "receipt.json");
    if (mode === "evidence-byte") {
      const ref = receipt.evidence[0];
      assert.ok(ref !== undefined);
      writeFileSync(
        join(copyDir, "evidence", "sha256", ref.sha256),
        Buffer.from("corrupt"),
      );
    } else if (mode === "work-title-hash") {
      writeFileSync(
        receiptPath,
        readFileSync(receiptPath, "utf8").replace(
          "First task",
          "Altered title",
        ),
      );
    } else if (mode === "remove-test-rehash" || mode === "remove-gate-rehash") {
      const parsed: unknown = JSON.parse(readFileSync(receiptPath, "utf8"));
      assert.ok(
        parsed !== null && typeof parsed === "object" && !Array.isArray(parsed),
      );
      const record = parsed as Record<string, unknown>;
      const events = record.events as readonly Record<string, unknown>[];
      const targetType =
        mode === "remove-test-rehash" ? "test.recorded" : "gate.decided";
      record.events = events.filter((event) => event.type !== targetType);
      const { receiptSha256: ignored, ...core } = record;
      void ignored;
      record.receiptSha256 = sha256(canonicalJson(core));
      writeFileSync(receiptPath, canonicalJson(record));
    } else {
      writeFileSync(join(copyDir, "extra.txt"), "unexpected");
    }
    const result = verifyDecisionReceiptDirectory(copyDir);
    assert.equal(result.kind, "error", `mode ${mode}`);
  }
});

test("exports rejected work receipts honestly and refuses open work", (t) => {
  const { store } = setupWork(t);
  const openDir = join(tempDir(t, "open-rcpt"), "receipt");
  assert.throws(
    () => store.exportDecisionReceipt("w1", openDir),
    /terminal work gate/u,
  );
  store.decideGate(human, "w1", "reject");
  store.exportDecisionReceipt("w1", openDir);
  const result = verifyDecisionReceiptDirectory(openDir);
  assert.equal(result.kind, "ok");
  if (result.kind === "ok")
    assert.equal(result.value.work.gateDecision?.decision, "reject");
});

test("explores pure transition sequences exhaustively and checks independent gate invariants", (t) => {
  const makePureEvent = (
    sequence: number,
    actor: Actor,
    type: EventType,
    payload: Record<string, unknown>,
  ): LedgerEvent => ({
    sequence,
    actor,
    timestamp: fixedClock(),
    type,
    payload,
    previousSha256: "0".repeat(64),
    sha256: "0".repeat(64),
  });

  const seedEvents: LedgerEvent[] = [
    makePureEvent(1, human, "workstream.initialized", {
      schemaVersion: "workstream/0.2",
    }),
    makePureEvent(2, human, "project.created", {
      id: "p1",
      name: "P1",
      description: "D",
    }),
    makePureEvent(3, human, "work.created", {
      id: "w1",
      projectId: "p1",
      title: "T",
      candidate: candidateA,
    }),
  ];
  const seedResult = foldEvents(seedEvents);
  assert.equal(seedResult.kind, "ok");
  if (seedResult.kind !== "ok") return;

  const actions = [
    {
      actor: human,
      type: "mandate.issued" as const,
      payload: () => ({
        workId: "w1",
        evidenceHash: sha256(mandateBytes),
        evidenceBytes: mandateBytes.length,
      }),
    },
    {
      actor: builder,
      type: "work.claimed" as const,
      payload: () => ({ workId: "w1" }),
    },
    {
      actor: otherBuilder,
      type: "work.claimed" as const,
      payload: () => ({ workId: "w1" }),
    },
    {
      actor: tester,
      type: "test.recorded" as const,
      payload: () => ({
        workId: "w1",
        verdict: "PASS",
        evidenceHash: sha256(testBytes),
        evidenceBytes: testBytes.length,
      }),
    },
    {
      actor: tester,
      type: "test.recorded" as const,
      payload: () => ({
        workId: "w1",
        verdict: "FAIL",
        evidenceHash: sha256(Buffer.from("bf")),
        evidenceBytes: 3,
      }),
    },
    {
      actor: judge,
      type: "judge.recorded" as const,
      payload: () => ({
        workId: "w1",
        verdict: "Pass",
        evidenceHash: sha256(judgeBytes),
        evidenceBytes: judgeBytes.length,
      }),
    },
    {
      actor: judge,
      type: "judge.recorded" as const,
      payload: () => ({
        workId: "w1",
        verdict: "Fail",
        evidenceHash: sha256(Buffer.from("jf")),
        evidenceBytes: 2,
      }),
    },
    {
      actor: human,
      type: "candidate.updated" as const,
      payload: () => ({ workId: "w1", candidate: candidateB }),
    },
    {
      actor: human,
      type: "gate.decided" as const,
      payload: () => ({ workId: "w1", decision: "accept" }),
    },
    {
      actor: human,
      type: "gate.decided" as const,
      payload: () => ({ workId: "w1", decision: "reject" }),
    },
    {
      actor: human,
      type: "gate.decided" as const,
      payload: () => ({ workId: "w1", decision: "stop" }),
    },
  ];

  const checkInvariants = (state: LedgerState): void => {
    for (const item of state.workItems) {
      const test = item.testObservation;
      const judgeObs = item.judgeObservation;
      if (item.status === "accepted") {
        assert.ok(
          item.mandateEvidenceHash !== null,
          "accepted work must have mandate",
        );
        assert.ok(
          test !== null && test.verdict === "PASS",
          "accepted work must have PASS test",
        );
        assert.ok(
          judgeObs !== null && judgeObs.verdict === "Pass",
          "accepted work must have Pass judge",
        );
        assert.ok(
          item.gateDecision?.decision === "accept" &&
            item.gateDecision.actor.kind === "human",
        );
        if (test && judgeObs) {
          assert.equal(test.candidate.commit, item.candidate.commit);
          assert.equal(judgeObs.candidate.commit, item.candidate.commit);
          assert.notEqual(test.evidenceHash, item.mandateEvidenceHash);
          assert.notEqual(judgeObs.evidenceHash, item.mandateEvidenceHash);
          assert.notEqual(judgeObs.evidenceHash, test.evidenceHash);
        }
      }
      if (item.status === "awaiting-gate") {
        assert.ok(
          test !== null &&
            test.verdict === "PASS" &&
            judgeObs !== null &&
            judgeObs.verdict === "Pass",
        );
      }
    }
  };

  checkInvariants(seedResult.value);
  const visited = new Set<string>([canonicalJson(seedResult.value)]);
  let frontier = [seedResult.value];
  for (let depth = 0; depth < 7 && frontier.length > 0; depth += 1) {
    const nextMap = new Map<string, LedgerState>();
    for (const state of frontier) {
      for (const action of actions) {
        const event = makePureEvent(
          4 + depth,
          action.actor,
          action.type,
          action.payload(),
        );
        const next = applyEvent(state, event);
        if (next.kind !== "ok") continue;
        checkInvariants(next.value);
        for (const prevItem of state.workItems) {
          if (
            prevItem.status === "accepted" ||
            prevItem.status === "rejected" ||
            prevItem.status === "stopped"
          ) {
            const nextItem: WorkItem | undefined = next.value.workItems.find(
              (item) => item.id === prevItem.id,
            );
            assert.equal(
              canonicalJson(nextItem),
              canonicalJson(prevItem),
              "terminal work must not change",
            );
          }
        }
        const key = canonicalJson(next.value);
        if (!visited.has(key)) {
          visited.add(key);
          nextMap.set(key, next.value);
        }
      }
    }
    frontier = [...nextMap.values()];
  }
  t.diagnostic(`Explored ${visited.size} distinct reachable ledger states.`);
  assert.ok(visited.size > 100);
});

interface RawResponse {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

const rawHttp = (
  port: number,
  path: string,
  options: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
  } = {},
): Promise<RawResponse> =>
  new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: options.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", rejectPromise);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });

const startTestServer = async (
  t: TestContext,
  root: string,
): Promise<{ server: Server; port: number }> => {
  const { createLocalServer } = await import("../src/server.js");
  const server = createLocalServer(root);
  await new Promise<void>((resolveListen) =>
    server.listen(0, "127.0.0.1", resolveListen),
  );
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  return { server, port: address.port };
};

test("serves a read-only loopback board that refuses CSRF, foreign origins, and bad hosts", async (t) => {
  const { root, store } = setupWork(t);
  reachAwaitingGate(store);
  closeQuietly(store);
  const { port } = await startTestServer(t, root);

  const status = await rawHttp(port, "/api/status");
  assert.equal(status.status, 200);
  assert.match(
    String(status.headers["content-security-policy"]),
    /default-src 'self'/u,
  );
  assert.equal(status.headers["x-content-type-options"], "nosniff");
  const parsedStatus: unknown = JSON.parse(status.body);
  assert.ok(parsedStatus !== null && typeof parsedStatus === "object");

  assert.equal((await rawHttp(port, "/")).status, 200);
  assert.equal((await rawHttp(port, "/app.js")).status, 200);
  assert.equal((await rawHttp(port, "/styles.css")).status, 200);
  assert.equal((await rawHttp(port, "/api/work/w1")).status, 200);
  assert.equal((await rawHttp(port, "/api/work/missing")).status, 404);
  assert.equal((await rawHttp(port, "/api/nope")).status, 404);

  const crossPost = await rawHttp(port, "/api/work/w1/gate", {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "text/plain" },
    body: JSON.stringify({ actor: "human:owner", decision: "accept" }),
  });
  assert.equal(crossPost.status, 403);

  const sameOriginPost = await rawHttp(port, "/api/work/w1/gate", {
    method: "POST",
    headers: {
      origin: `http://127.0.0.1:${port}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ actor: "human:owner", decision: "accept" }),
  });
  assert.equal(sameOriginPost.status, 405);

  assert.equal(
    (
      await rawHttp(port, "/api/status", {
        headers: { origin: "https://evil.example" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await rawHttp(port, "/api/status", {
        headers: { "sec-fetch-site": "cross-site" },
      })
    ).status,
    403,
  );
  assert.equal(
    (await rawHttp(port, "/api/status", { headers: { host: "evil.example" } }))
      .status,
    403,
  );
  assert.equal(
    (
      await rawHttp(port, "/api/status", {
        headers: { origin: `http://127.0.0.1:${port}` },
      })
    ).status,
    200,
  );

  const check = openStore(t, root);
  assert.equal(check.work("w1")?.status, "awaiting-gate");
  assert.equal(check.events().length, 7);
});

const runCli = (args: readonly string[]) =>
  spawnSync(
    process.execPath,
    ["--import", "tsx", join(repoRoot, "src/cli.ts"), ...args],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}`,
      },
    },
  );

test("runs the narrowed loop, verify, and offline receipt verification through the CLI", (t) => {
  const helpResult = runCli(["--help"]);
  assert.equal(helpResult.status, 0);
  assert.equal(
    helpResult.stdout,
    readFileSync(join(repoRoot, "src/cli-help.md"), "utf8"),
  );

  const root = tempDir(t, "cli-loop");
  const filesDir = tempDir(t, "cli-files");
  const mandateFile = join(filesDir, "mandate.md");
  const testFile = join(filesDir, "test.json");
  const judgeFile = join(filesDir, "judge.json");
  writeFileSync(mandateFile, mandateBytes);
  writeFileSync(testFile, testBytes);
  writeFileSync(judgeFile, judgeBytes);

  const okRun = (args: readonly string[]) => {
    const result = runCli(args);
    assert.equal(
      result.status,
      0,
      `${args.join(" ")} failed: ${result.stderr || result.stdout}`,
    );
    return result.stdout;
  };

  okRun(["init", "--root", root, "--actor", "human:owner"]);
  okRun([
    "project",
    "create",
    "p1",
    "CLI Project",
    "CLI test project",
    "--root",
    root,
    "--actor",
    "human:owner",
  ]);
  okRun([
    "work",
    "create",
    "p1",
    "w1",
    "CLI task",
    "canonflow/sample",
    candidateA.commit,
    "--root",
    root,
    "--actor",
    "human:owner",
  ]);

  const earlyClaim = runCli([
    "work",
    "claim",
    "w1",
    "--root",
    root,
    "--actor",
    "architect-agent:builder",
  ]);
  assert.equal(earlyClaim.status, 1);

  okRun([
    "mandate",
    "issue",
    "w1",
    mandateFile,
    "--root",
    root,
    "--actor",
    "human:owner",
  ]);
  okRun([
    "work",
    "claim",
    "w1",
    "--root",
    root,
    "--actor",
    "architect-agent:builder",
  ]);
  okRun([
    "test",
    "record",
    "w1",
    "PASS",
    testFile,
    "--root",
    root,
    "--actor",
    "independent-tester:tester",
  ]);
  okRun([
    "judge",
    "record",
    "w1",
    "Pass",
    judgeFile,
    "--root",
    root,
    "--actor",
    "llm-judge:judge",
  ]);
  okRun([
    "gate",
    "decide",
    "w1",
    "accept",
    "--root",
    root,
    "--actor",
    "human:owner",
  ]);
  okRun(["verify", "--root", root]);

  const receiptDir = join(tempDir(t, "cli-receipt"), "out");
  okRun(["receipt", "export", "w1", receiptDir, "--root", root]);

  const unrelatedRoot = tempDir(t, "unrelated-cwd");
  const verified = runCli([
    "receipt",
    "verify",
    receiptDir,
    "--root",
    unrelatedRoot,
  ]);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /"valid": true/u);

  writeFileSync(join(receiptDir, "receipt.json"), "{}");
  const invalidVerify = runCli(["receipt", "verify", receiptDir]);
  assert.equal(invalidVerify.status, 1);
});
