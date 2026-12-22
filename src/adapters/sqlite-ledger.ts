import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  actorFromText,
  isRecord,
  ledgerEventFromUnknown,
  ownValue,
  projectFromUnknown,
  workFromUnknown,
} from "../domain/decode.js";
import { canonicalJson } from "../domain/canonical.js";
import type {
  Actor,
  EvidenceMeta,
  LedgerEvent,
  LedgerState,
  Project,
  Result,
  WorkAttachment,
  WorkItem,
} from "../domain/model.js";

const createSchema = (database: DatabaseSync): void => {
  database.exec(`
    CREATE TABLE IF NOT EXISTS events (
      sequence INTEGER PRIMARY KEY,
      actor TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      previous_sha256 TEXT NOT NULL,
      event_sha256 TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS work_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id),
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      claimant TEXT,
      mandate_evidence_hash TEXT,
      candidate_json TEXT NOT NULL,
      test_observation_json TEXT,
      judge_observation_json TEXT,
      gate_decision_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS evidence (
      sha256 TEXT PRIMARY KEY,
      bytes INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS work_attachments (
      work_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      evidence_hash TEXT NOT NULL,
      actor TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      sequence INTEGER NOT NULL
    );
  `);
};

const rowsOf = (value: unknown): readonly Record<string, unknown>[] => {
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new Error("Database query did not return record rows.");
  }
  return value;
};

const strField = (row: Record<string, unknown>, key: string): string => {
  const value = ownValue(row, key);
  if (typeof value !== "string") {
    throw new Error(`Database field ${key} must be text.`);
  }
  return value;
};

const numField = (row: Record<string, unknown>, key: string): number => {
  const value = ownValue(row, key);
  if (typeof value !== "number") {
    throw new Error(`Database field ${key} must be a number.`);
  }
  return value;
};

const nullableStrField = (
  row: Record<string, unknown>,
  key: string,
): string | null => {
  const value = ownValue(row, key);
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new Error(`Database field ${key} must be text or null.`);
  }
  return value;
};

const parseJson = (text: string): unknown => JSON.parse(text);

const unwrap = <T>(result: Result<T>): T => {
  if (result.kind === "error") {
    throw new Error(result.message);
  }
  return result.value;
};

const actorLabel = (actor: Actor): string => `${actor.kind}:${actor.id}`;

export class LedgerDatabase {
  readonly raw: DatabaseSync;

  constructor(root: string) {
    const directory = join(root, ".workstream");
    mkdirSync(directory, { recursive: true });
    this.raw = new DatabaseSync(join(directory, "workstream.db"));
    this.raw.exec("PRAGMA foreign_keys = ON;");
    createSchema(this.raw);
  }

  readEvents(): readonly LedgerEvent[] {
    const rows = rowsOf(
      this.raw
        .prepare(
          "SELECT sequence, actor, occurred_at, event_type, payload_json, previous_sha256, event_sha256 FROM events ORDER BY sequence",
        )
        .all(),
    );
    return rows.map((row) => {
      const actor = unwrap(actorFromText(strField(row, "actor")));
      return unwrap(
        ledgerEventFromUnknown({
          sequence: numField(row, "sequence"),
          actor,
          timestamp: strField(row, "occurred_at"),
          type: strField(row, "event_type"),
          payload: parseJson(strField(row, "payload_json")),
          previousSha256: strField(row, "previous_sha256"),
          sha256: strField(row, "event_sha256"),
        }),
      );
    });
  }

  insertEvent(event: LedgerEvent): void {
    this.raw
      .prepare(
        "INSERT INTO events (sequence, actor, occurred_at, event_type, payload_json, previous_sha256, event_sha256) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        event.sequence,
        actorLabel(event.actor),
        event.timestamp,
        event.type,
        canonicalJson(event.payload),
        event.previousSha256,
        event.sha256,
      );
  }

  replaceProjections(state: LedgerState): void {
    this.raw.exec("DELETE FROM work_attachments;");
    this.raw.exec("DELETE FROM work_items;");
    this.raw.exec("DELETE FROM evidence;");
    this.raw.exec("DELETE FROM projects;");

    const insertProject = this.raw.prepare(
      "INSERT INTO projects (id, name, description, created_at) VALUES (?, ?, ?, ?)",
    );
    for (const project of state.projects) {
      insertProject.run(
        project.id,
        project.name,
        project.description,
        project.createdAt,
      );
    }

    const insertEvidence = this.raw.prepare(
      "INSERT INTO evidence (sha256, bytes) VALUES (?, ?)",
    );
    for (const meta of state.evidence) {
      insertEvidence.run(meta.sha256, meta.bytes);
    }

    const insertWork = this.raw.prepare(
      "INSERT INTO work_items (id, project_id, title, status, claimant, mandate_evidence_hash, candidate_json, test_observation_json, judge_observation_json, gate_decision_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const work of state.workItems) {
      insertWork.run(
        work.id,
        work.projectId,
        work.title,
        work.status,
        work.claimant,
        work.mandateEvidenceHash,
        canonicalJson(work.candidate),
        work.testObservation === null
          ? null
          : canonicalJson(work.testObservation),
        work.judgeObservation === null
          ? null
          : canonicalJson(work.judgeObservation),
        work.gateDecision === null ? null : canonicalJson(work.gateDecision),
        work.createdAt,
        work.updatedAt,
      );
    }

    const insertAttachment = this.raw.prepare(
      "INSERT INTO work_attachments (work_id, kind, evidence_hash, actor, recorded_at, sequence) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const attachment of state.attachments) {
      insertAttachment.run(
        attachment.workId,
        attachment.kind,
        attachment.evidenceHash,
        actorLabel(attachment.actor),
        attachment.recordedAt,
        attachment.sequence,
      );
    }
  }

  readProjectedState(): LedgerState {
    const initializedRow: unknown = this.raw
      .prepare("SELECT COUNT(*) AS count FROM events WHERE event_type = ?")
      .get("workstream.initialized");
    const initialized =
      isRecord(initializedRow) && numField(initializedRow, "count") > 0;

    const projects: readonly Project[] = rowsOf(
      this.raw
        .prepare(
          "SELECT id, name, description, created_at FROM projects ORDER BY rowid",
        )
        .all(),
    ).map((row) =>
      unwrap(
        projectFromUnknown({
          id: strField(row, "id"),
          name: strField(row, "name"),
          description: strField(row, "description"),
          createdAt: strField(row, "created_at"),
        }),
      ),
    );

    const workItems: readonly WorkItem[] = rowsOf(
      this.raw.prepare("SELECT * FROM work_items ORDER BY rowid").all(),
    ).map((row) => {
      const jsonColumn = (key: string): unknown => {
        const text = nullableStrField(row, key);
        return text === null ? null : parseJson(text);
      };
      return unwrap(
        workFromUnknown({
          id: strField(row, "id"),
          projectId: strField(row, "project_id"),
          title: strField(row, "title"),
          status: strField(row, "status"),
          claimant: nullableStrField(row, "claimant"),
          mandateEvidenceHash: nullableStrField(row, "mandate_evidence_hash"),
          candidate: parseJson(strField(row, "candidate_json")),
          testObservation: jsonColumn("test_observation_json"),
          judgeObservation: jsonColumn("judge_observation_json"),
          gateDecision: jsonColumn("gate_decision_json"),
          createdAt: strField(row, "created_at"),
          updatedAt: strField(row, "updated_at"),
        }),
      );
    });

    const evidence: readonly EvidenceMeta[] = rowsOf(
      this.raw
        .prepare("SELECT sha256, bytes FROM evidence ORDER BY rowid")
        .all(),
    ).map((row) => ({
      sha256: strField(row, "sha256"),
      bytes: numField(row, "bytes"),
    }));

    const attachments: readonly WorkAttachment[] = rowsOf(
      this.raw
        .prepare(
          "SELECT work_id, kind, evidence_hash, actor, recorded_at, sequence FROM work_attachments ORDER BY rowid",
        )
        .all(),
    ).map((row) => ({
      workId: strField(row, "work_id"),
      kind: strField(row, "kind"),
      evidenceHash: strField(row, "evidence_hash"),
      actor: unwrap(actorFromText(strField(row, "actor"))),
      recordedAt: strField(row, "recorded_at"),
      sequence: numField(row, "sequence"),
    }));

    return { initialized, projects, workItems, evidence, attachments };
  }

  transaction<T>(action: () => T): T {
    this.raw.exec("BEGIN IMMEDIATE;");
    try {
      const value = action();
      this.raw.exec("COMMIT;");
      return value;
    } catch (error) {
      try {
        this.raw.exec("ROLLBACK;");
      } catch {
        this.raw.exec("PRAGMA user_version;");
      }
      throw error;
    }
  }

  isEmpty(): boolean {
    const count = (sql: string): number => {
      const row: unknown = this.raw.prepare(sql).get();
      return isRecord(row) ? numField(row, "count") : 0;
    };
    return (
      count("SELECT COUNT(*) AS count FROM events") === 0 &&
      count("SELECT COUNT(*) AS count FROM projects") === 0 &&
      count("SELECT COUNT(*) AS count FROM work_items") === 0 &&
      count("SELECT COUNT(*) AS count FROM evidence") === 0 &&
      count("SELECT COUNT(*) AS count FROM work_attachments") === 0
    );
  }
}
