import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { canonicalJson, isSha256, sha256 } from "./canonical.js";
import {
  evidenceFileError,
  readEvidenceFileVerified,
  removeCreatedEvidenceFile,
  storeEvidenceFile,
} from "./evidence-store.js";
import { systemClock, type Clock } from "./clock.js";
import { LedgerDatabase } from "./sqlite-ledger.js";
import {
  actorFromText,
  evidenceReferenceFromUnknown,
  hasExactKeys,
  isRecord,
  ledgerEventFromUnknown,
  ownValue,
} from "../domain/decode.js";
import { auditLedger } from "../domain/audit.js";
import { buildDecisionReceipt } from "../domain/receipt.js";
import {
  applyEvent,
  eventHash,
  foldEvents,
  verifyEventChain,
} from "../domain/work-machine.js";
import type {
  Actor,
  AuditFinding,
  Candidate,
  DecisionReceipt,
  EventType,
  EvidenceReference,
  ExportManifest,
  GateDecision,
  JudgeVerdict,
  LedgerEvent,
  LedgerState,
  Project,
  Result,
  TestVerdict,
  VerificationReport,
  WorkItem,
} from "../domain/model.js";
import { bundleSchemaVersion, zeroHash } from "../domain/model.js";

export const parseActor = (value: string): Actor => {
  const parsed = actorFromText(value);
  if (parsed.kind === "error") {
    throw new Error(parsed.message);
  }
  return parsed.value;
};

const unwrap = <T>(result: Result<T>): T => {
  if (result.kind === "error") {
    throw new Error(result.message);
  }
  return result.value;
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const projectionSlice = (state: LedgerState): unknown => ({
  projects: state.projects,
  workItems: state.workItems,
  evidence: state.evidence,
  attachments: state.attachments,
});

const requireEmptyDirectory = (directory: string): string => {
  const target = resolve(directory);
  if (existsSync(target)) {
    const stats = lstatSync(target);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error("Output path must be a real directory, not a symlink.");
    }
    if (readdirSync(target).length !== 0) {
      throw new Error("Output directory must be empty.");
    }
  }
  mkdirSync(target, { recursive: true });
  return target;
};

const writeBundleEvidence = (
  destination: string,
  refs: readonly EvidenceReference[],
  readBytes: (ref: EvidenceReference) => Uint8Array,
): void => {
  const evidenceDir = join(destination, "evidence", "sha256");
  mkdirSync(evidenceDir, { recursive: true });
  for (const ref of refs) {
    writeFileSync(join(evidenceDir, ref.sha256), readBytes(ref), {
      flag: "wx",
    });
  }
};

interface LoadedBundle {
  readonly manifest: ExportManifest;
  readonly events: readonly LedgerEvent[];
  readonly state: LedgerState;
  readonly contents: ReadonlyMap<string, Uint8Array>;
}

const readValidatedBundle = (sourcePath: string): LoadedBundle => {
  const source = resolve(sourcePath);
  const rootStats = lstatSync(source);
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
    throw new Error("Bundle path must be a real directory.");
  }
  const rootNames = readdirSync(source).slice().sort();
  if (
    JSON.stringify(rootNames) !==
    JSON.stringify(["events.ndjson", "evidence", "manifest.json"].sort())
  ) {
    throw new Error("Bundle root entries are unexpected.");
  }
  for (const entry of ["manifest.json", "events.ndjson", "evidence"]) {
    const stats = lstatSync(join(source, entry));
    if (stats.isSymbolicLink()) {
      throw new Error("Bundle entries must not be symlinks.");
    }
  }
  const evidenceDir = join(source, "evidence");
  if (
    !lstatSync(evidenceDir).isDirectory() ||
    readdirSync(evidenceDir).join("\0") !== "sha256"
  ) {
    throw new Error("Bundle evidence directory is malformed.");
  }
  const shaDir = join(evidenceDir, "sha256");
  if (lstatSync(shaDir).isSymbolicLink() || !lstatSync(shaDir).isDirectory()) {
    throw new Error("Bundle sha256 directory must be a real directory.");
  }

  const rawManifest: unknown = JSON.parse(
    readFileSync(join(source, "manifest.json"), "utf8"),
  );
  if (
    !isRecord(rawManifest) ||
    !hasExactKeys(rawManifest, [
      "schemaVersion",
      "createdAt",
      "eventsSha256",
      "evidence",
    ]) ||
    ownValue(rawManifest, "schemaVersion") !== bundleSchemaVersion
  ) {
    throw new Error("Bundle manifest has an unsupported schema.");
  }
  const createdAt = ownValue(rawManifest, "createdAt");
  const eventsSha256 = ownValue(rawManifest, "eventsSha256");
  const rawEvidence = ownValue(rawManifest, "evidence");
  if (
    typeof createdAt !== "string" ||
    createdAt.length === 0 ||
    typeof eventsSha256 !== "string" ||
    !isSha256(eventsSha256) ||
    !Array.isArray(rawEvidence)
  ) {
    throw new Error("Bundle manifest fields are malformed.");
  }
  const evidence: EvidenceReference[] = rawEvidence.map((entry) =>
    unwrap(evidenceReferenceFromUnknown(entry)),
  );
  const sorted = evidence
    .slice()
    .sort((left, right) =>
      left.sha256 < right.sha256 ? -1 : left.sha256 > right.sha256 ? 1 : 0,
    );
  if (
    canonicalJson(sorted) !== canonicalJson(evidence) ||
    new Set(evidence.map((item) => item.sha256)).size !== evidence.length
  ) {
    throw new Error("Bundle evidence references must be sorted and unique.");
  }

  const eventText = readFileSync(join(source, "events.ndjson"), "utf8");
  if (sha256(eventText) !== eventsSha256 || !eventText.endsWith("\n")) {
    throw new Error(
      "Bundle events file digest or trailing newline is invalid.",
    );
  }
  const lines = eventText.slice(0, -1).split("\n");
  if (lines.length === 0 || lines.some((line) => line.length === 0)) {
    throw new Error("Bundle events file contains invalid lines.");
  }
  const events = lines.map((line) => {
    const parsed: unknown = JSON.parse(line);
    return unwrap(ledgerEventFromUnknown(parsed));
  });
  unwrap(verifyEventChain(events, (text) => sha256(text)));
  const state = unwrap(foldEvents(events));
  if (!state.initialized) {
    throw new Error("Bundle ledger was never initialized.");
  }
  const expectedEvidence: readonly EvidenceReference[] = state.evidence
    .map((meta) => ({
      sha256: meta.sha256,
      bytes: meta.bytes,
      path: `evidence/sha256/${meta.sha256}`,
    }))
    .sort((left, right) =>
      left.sha256 < right.sha256 ? -1 : left.sha256 > right.sha256 ? 1 : 0,
    );
  if (canonicalJson(expectedEvidence) !== canonicalJson(evidence)) {
    throw new Error("Bundle manifest evidence does not match event evidence.");
  }

  const fileNames = readdirSync(shaDir).slice().sort();
  const expectedNames = evidence.map((item) => item.sha256);
  if (canonicalJson(fileNames) !== canonicalJson(expectedNames)) {
    throw new Error("Bundle evidence files do not match manifest references.");
  }
  const contents = new Map<string, Uint8Array>();
  for (const ref of evidence) {
    const path = join(shaDir, ref.sha256);
    const stats = lstatSync(path);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error(`Bundle evidence ${ref.sha256} is not a regular file.`);
    }
    const content = readFileSync(path);
    if (content.length !== ref.bytes || sha256(content) !== ref.sha256) {
      throw new Error(`Bundle evidence ${ref.sha256} fails byte verification.`);
    }
    contents.set(ref.sha256, content);
  }
  return {
    manifest: {
      schemaVersion: bundleSchemaVersion,
      createdAt,
      eventsSha256,
      evidence,
    },
    events,
    state,
    contents,
  };
};

export class WorkstreamStore {
  readonly root: string;
  readonly database: DatabaseSync;
  private readonly db: LedgerDatabase;
  readonly clock: Clock;

  constructor(root: string, clock: Clock = systemClock) {
    this.root = resolve(root);
    this.clock = clock;
    this.db = new LedgerDatabase(this.root);
    this.database = this.db.raw;
  }

  close(): void {
    this.database.close();
  }

  private currentEvents(): readonly LedgerEvent[] {
    return this.db.readEvents();
  }

  private currentState(): LedgerState {
    return unwrap(foldEvents(this.currentEvents()));
  }

  private commit(
    actor: Actor,
    type: EventType,
    payload: Record<string, unknown>,
    content: Uint8Array | null,
  ): LedgerState {
    let createdHash: string | null = null;
    try {
      return this.db.transaction(() => {
        const events = this.currentEvents();
        const currentState = unwrap(foldEvents(events));
        const sequence = events.length + 1;
        const last = events[events.length - 1];
        const previousSha256 = last === undefined ? zeroHash : last.sha256;
        const digest = content === null ? null : sha256(content);
        const fullPayload =
          digest === null
            ? payload
            : {
                ...payload,
                evidenceHash: digest,
                evidenceBytes: content?.length ?? 0,
              };
        const base = {
          sequence,
          actor,
          timestamp: this.clock(),
          type,
          payload: fullPayload,
          previousSha256,
        };
        const event: LedgerEvent = {
          ...base,
          sha256: eventHash(base, (text) => sha256(text)),
        };
        const next = applyEvent(currentState, event);
        if (next.kind === "error") {
          throw new Error(next.message);
        }
        if (content !== null) {
          const stored = storeEvidenceFile(this.root, content);
          if (stored.created) createdHash = stored.meta.sha256;
        }
        this.db.insertEvent(event);
        this.db.replaceProjections(next.value);
        return next.value;
      });
    } catch (error) {
      if (createdHash !== null) {
        try {
          removeCreatedEvidenceFile(this.root, createdHash);
        } catch {
          // Keep the command error.
        }
      }
      throw error;
    }
  }

  initialize(actor: Actor): LedgerEvent {
    if (this.currentEvents().length !== 0) {
      throw new Error("Workstream is already initialized.");
    }
    this.commit(
      actor,
      "workstream.initialized",
      { schemaVersion: "workstream/0.2" },
      null,
    );
    const event = this.currentEvents()[0];
    if (event === undefined) throw new Error("Initialization event missing.");
    return event;
  }

  createProject(
    actor: Actor,
    id: string,
    name: string,
    description: string,
  ): Project {
    const state = this.commit(
      actor,
      "project.created",
      { id, name, description },
      null,
    );
    return this.requireProjectInState(state, id);
  }

  createWork(
    actor: Actor,
    id: string,
    projectId: string,
    title: string,
    candidate: Candidate,
  ): WorkItem {
    const state = this.commit(
      actor,
      "work.created",
      { id, projectId, title, candidate },
      null,
    );
    return this.requireWorkInState(state, id);
  }

  issueMandate(
    actor: Actor,
    workId: string,
    content: Uint8Array,
  ): EvidenceReference {
    this.commit(actor, "mandate.issued", { workId }, content);
    const hash = sha256(content);
    return {
      sha256: hash,
      bytes: content.length,
      path: `evidence/sha256/${hash}`,
    };
  }

  claimWork(actor: Actor, workId: string): WorkItem {
    const state = this.commit(actor, "work.claimed", { workId }, null);
    return this.requireWorkInState(state, workId);
  }

  updateCandidate(
    actor: Actor,
    workId: string,
    candidate: Candidate,
  ): WorkItem {
    const state = this.commit(
      actor,
      "candidate.updated",
      { workId, candidate },
      null,
    );
    return this.requireWorkInState(state, workId);
  }

  attachEvidence(
    actor: Actor,
    workId: string,
    kind: string,
    content: Uint8Array,
  ): EvidenceReference {
    this.commit(actor, "evidence.attached", { workId, kind }, content);
    const hash = sha256(content);
    return {
      sha256: hash,
      bytes: content.length,
      path: `evidence/sha256/${hash}`,
    };
  }

  recordTest(
    actor: Actor,
    workId: string,
    verdict: TestVerdict,
    content: Uint8Array,
  ): WorkItem {
    const state = this.commit(
      actor,
      "test.recorded",
      { workId, verdict },
      content,
    );
    return this.requireWorkInState(state, workId);
  }

  recordJudge(
    actor: Actor,
    workId: string,
    verdict: JudgeVerdict,
    content: Uint8Array,
  ): WorkItem {
    const state = this.commit(
      actor,
      "judge.recorded",
      { workId, verdict },
      content,
    );
    return this.requireWorkInState(state, workId);
  }

  decideGate(actor: Actor, workId: string, decision: GateDecision): WorkItem {
    const state = this.commit(
      actor,
      "gate.decided",
      { workId, decision },
      null,
    );
    return this.requireWorkInState(state, workId);
  }

  private requireProjectInState(state: LedgerState, id: string): Project {
    const project = state.projects.find((item) => item.id === id);
    if (project === undefined) throw new Error(`Project ${id} does not exist.`);
    return project;
  }

  private requireWorkInState(state: LedgerState, id: string): WorkItem {
    const work = state.workItems.find((item) => item.id === id);
    if (work === undefined) throw new Error(`Work ${id} does not exist.`);
    return work;
  }

  project(id: string): Project | null {
    return this.currentState().projects.find((item) => item.id === id) ?? null;
  }

  projects(): readonly Project[] {
    return this.currentState().projects;
  }

  work(id: string): WorkItem | null {
    return this.currentState().workItems.find((item) => item.id === id) ?? null;
  }

  workItems(projectId?: string): readonly WorkItem[] {
    return this.currentState().workItems.filter(
      (item) => projectId === undefined || item.projectId === projectId,
    );
  }

  queue(): readonly WorkItem[] {
    return this.currentState().workItems.filter(
      (item) => item.status === "ready",
    );
  }

  workEvidence(workId: string): readonly EvidenceReference[] {
    const state = this.currentState();
    this.requireWorkInState(state, workId);
    const refs: EvidenceReference[] = [];
    for (const item of state.workItems) {
      if (item.id !== workId) continue;
      const hashes = [
        item.mandateEvidenceHash,
        item.testObservation?.evidenceHash ?? null,
        item.judgeObservation?.evidenceHash ?? null,
      ];
      for (const hash of hashes) {
        if (hash !== null) refs.push(this.refFromState(state, hash));
      }
    }
    for (const attachment of state.attachments) {
      if (attachment.workId === workId) {
        refs.push(this.refFromState(state, attachment.evidenceHash));
      }
    }
    const unique = new Map<string, EvidenceReference>();
    for (const ref of refs) unique.set(ref.sha256, ref);
    return [...unique.values()].sort((a, b) =>
      a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0,
    );
  }

  private refFromState(state: LedgerState, hash: string): EvidenceReference {
    const meta = state.evidence.find((item) => item.sha256 === hash);
    if (meta === undefined)
      throw new Error(`Evidence ${hash} is unregistered.`);
    return {
      sha256: meta.sha256,
      bytes: meta.bytes,
      path: `evidence/sha256/${meta.sha256}`,
    };
  }

  activity(workId?: string): readonly LedgerEvent[] {
    return this.currentEvents().filter(
      (event) =>
        workId === undefined || ownValue(event.payload, "workId") === workId,
    );
  }

  events(): readonly LedgerEvent[] {
    return this.currentEvents();
  }

  evidenceReferences(): readonly EvidenceReference[] {
    return this.currentState().evidence.map((meta) => ({
      sha256: meta.sha256,
      bytes: meta.bytes,
      path: `evidence/sha256/${meta.sha256}`,
    }));
  }

  verify(): VerificationReport {
    try {
      const errors: string[] = [];
      const events = this.currentEvents();
      const chain = verifyEventChain(events, (text) => sha256(text));
      if (chain.kind === "error") errors.push(chain.message);
      const projected = this.db.readProjectedState();
      const folded = foldEvents(events);
      if (folded.kind === "error") {
        errors.push(`Domain fold failed: ${folded.message}`);
        return {
          valid: false,
          projectionsMatch: false,
          eventCount: events.length,
          evidenceCount: projected.evidence.length,
          errors,
        };
      }
      const projectionsMatch =
        canonicalJson(projectionSlice(folded.value)) ===
        canonicalJson(projectionSlice(projected));
      if (!projectionsMatch) {
        errors.push("SQLite projections do not match the folded event ledger.");
      }
      for (const meta of folded.value.evidence) {
        const fileError = evidenceFileError(this.root, meta.sha256, meta.bytes);
        if (fileError !== null) errors.push(fileError);
      }
      return {
        valid: errors.length === 0,
        projectionsMatch,
        eventCount: events.length,
        evidenceCount: folded.value.evidence.length,
        errors,
      };
    } catch (error) {
      return {
        valid: false,
        projectionsMatch: false,
        eventCount: 0,
        evidenceCount: 0,
        errors: [messageOf(error)],
      };
    }
  }

  audit(projectId: string | null = null): readonly AuditFinding[] {
    const state = this.currentState();
    if (projectId !== null) this.requireProjectInState(state, projectId);
    const invalid = state.evidence
      .filter(
        (meta) =>
          evidenceFileError(this.root, meta.sha256, meta.bytes) !== null,
      )
      .map((meta) => meta.sha256);
    return auditLedger(state, projectId, invalid);
  }

  exportBundle(destination: string): ExportManifest {
    const verification = this.verify();
    if (!verification.valid || !verification.projectionsMatch) {
      throw new Error(
        `Cannot export an invalid ledger: ${verification.errors.join(" ")}`,
      );
    }
    const events = this.currentEvents();
    const state = this.currentState();
    if (!state.initialized) {
      throw new Error("Cannot export an uninitialized ledger.");
    }
    const target = requireEmptyDirectory(destination);
    const evidence: readonly EvidenceReference[] = state.evidence
      .map((meta) => ({
        sha256: meta.sha256,
        bytes: meta.bytes,
        path: `evidence/sha256/${meta.sha256}`,
      }))
      .sort((a, b) => (a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0));
    writeBundleEvidence(target, evidence, (ref) =>
      readEvidenceFileVerified(this.root, ref.sha256, ref.bytes),
    );
    const eventText = `${events.map((event) => canonicalJson(event)).join("\n")}\n`;
    writeFileSync(join(target, "events.ndjson"), eventText, { flag: "wx" });
    const manifest: ExportManifest = {
      schemaVersion: bundleSchemaVersion,
      createdAt: this.clock(),
      eventsSha256: sha256(eventText),
      evidence,
    };
    writeFileSync(join(target, "manifest.json"), canonicalJson(manifest), {
      flag: "wx",
    });
    return manifest;
  }

  importBundle(bundle: string): ExportManifest {
    const loaded = readValidatedBundle(bundle);
    const createdHashes: string[] = [];
    try {
      this.db.transaction(() => {
        if (!this.db.isEmpty()) {
          throw new Error("Import requires an empty workstream store.");
        }
        for (const ref of loaded.manifest.evidence) {
          const content = loaded.contents.get(ref.sha256);
          if (content === undefined)
            throw new Error("Bundle evidence missing in memory.");
          const stored = storeEvidenceFile(this.root, content);
          if (stored.created) createdHashes.push(ref.sha256);
        }
        for (const event of loaded.events) {
          this.db.insertEvent(event);
        }
        this.db.replaceProjections(loaded.state);
        const report = this.verify();
        if (!report.valid) {
          throw new Error(
            `Imported ledger failed verification: ${report.errors.join(" ")}`,
          );
        }
      });
    } catch (error) {
      for (const hash of createdHashes) {
        try {
          removeCreatedEvidenceFile(this.root, hash);
        } catch {
          // Keep the import error.
        }
      }
      throw new Error(messageOf(error));
    }
    return loaded.manifest;
  }

  exportDecisionReceipt(workId: string, destination: string): DecisionReceipt {
    const state = this.currentState();
    const work = this.requireWorkInState(state, workId);
    const project = this.requireProjectInState(state, work.projectId);
    const receipt = unwrap(
      buildDecisionReceipt(project, work, this.currentEvents(), (text) =>
        sha256(text),
      ),
    );
    const target = requireEmptyDirectory(destination);
    writeBundleEvidence(target, receipt.evidence, (ref) =>
      readEvidenceFileVerified(this.root, ref.sha256, ref.bytes),
    );
    writeFileSync(join(target, "receipt.json"), canonicalJson(receipt), {
      flag: "wx",
    });
    return receipt;
  }
}
