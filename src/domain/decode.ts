import { isSha256 } from "./canonical.js";
import type {
  Actor,
  ActorKind,
  Candidate,
  EventType,
  EvidenceReference,
  GateDecision,
  GateRecord,
  JudgeObservation,
  JudgeVerdict,
  LedgerEvent,
  Project,
  Result,
  TestObservation,
  TestVerdict,
  WorkItem,
  WorkStatus,
} from "./model.js";
import { ledgerSchemaVersion } from "./model.js";

export const ok = <T>(value: T): Result<T> => ({ kind: "ok", value });
export const err = <T>(message: string): Result<T> => ({
  kind: "error",
  message,
});

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const ownValue = (
  record: Record<string, unknown>,
  key: string,
): unknown => {
  if (Object.hasOwn(record, key)) {
    return record[key];
  }
  return undefined;
};

export const hasExactKeys = (
  record: Record<string, unknown>,
  keys: readonly string[],
): boolean => {
  const actual = Object.keys(record).toSorted();
  const expected = keys.slice().toSorted();
  return actual.join("\0") === expected.join("\0");
};

export const reqText = (
  record: Record<string, unknown>,
  key: string,
): Result<string> => {
  const value = ownValue(record, key);
  return typeof value === "string" && value.trim().length > 0
    ? ok(value)
    : err(`Field ${key} must be non-empty text.`);
};

export const reqIdentifier = (
  record: Record<string, unknown>,
  key: string,
): Result<string> => {
  const text = reqText(record, key);
  if (text.kind === "error") {
    return text;
  }
  return /^[a-z][a-z0-9-]{0,63}$/u.test(text.value)
    ? text
    : err(`Field ${key} must be a lowercase identifier.`);
};

export const reqSha256 = (
  record: Record<string, unknown>,
  key: string,
): Result<string> => {
  const value = ownValue(record, key);
  return typeof value === "string" && isSha256(value)
    ? ok(value)
    : err(`Field ${key} must be a lowercase SHA-256 digest.`);
};

export const reqNullableSha256 = (
  record: Record<string, unknown>,
  key: string,
): Result<string | null> => {
  const value = ownValue(record, key);
  if (value === null) {
    return ok(null);
  }
  return typeof value === "string" && isSha256(value)
    ? ok(value)
    : err(`Field ${key} must be null or a lowercase SHA-256 digest.`);
};

export const reqByteCount = (
  record: Record<string, unknown>,
  key: string,
): Result<number> => {
  const value = ownValue(record, key);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? ok(value)
    : err(`Field ${key} must be a non-negative safe integer.`);
};

export const reqSequence = (
  record: Record<string, unknown>,
  key: string,
): Result<number> => {
  const value = ownValue(record, key);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
    ? ok(value)
    : err(`Field ${key} must be a positive safe integer.`);
};

const actorKinds: readonly ActorKind[] = [
  "human",
  "architect-agent",
  "independent-tester",
  "llm-judge",
];

export const actorFromText = (value: string): Result<Actor> => {
  const separator = value.indexOf(":");
  if (separator < 1 || separator !== value.lastIndexOf(":")) {
    return err("Actor must use kind:id with a single colon.");
  }
  const kind = value.slice(0, separator);
  const id = value.slice(separator + 1);
  const matchedKind = actorKinds.find((candidate) => candidate === kind);
  if (matchedKind === undefined || id.trim().length === 0) {
    return err("Actor kind must be a supported role and id must be non-empty.");
  }
  return ok({ kind: matchedKind, id });
};

export const actorFromUnknown = (value: unknown): Result<Actor> => {
  if (!isRecord(value)) {
    return err("Actor must be an object.");
  }
  const kind = ownValue(value, "kind");
  const id = ownValue(value, "id");
  return typeof kind === "string" && typeof id === "string"
    ? actorFromText(`${kind}:${id}`)
    : err("Actor kind and id must be text.");
};

export const candidateFromUnknown = (value: unknown): Result<Candidate> => {
  if (!isRecord(value)) {
    return err("Candidate must be an object.");
  }
  if (!hasExactKeys(value, ["repository", "commit", "artifactSha256"])) {
    return err("Candidate fields do not match the v0.2 schema.");
  }
  const repository = reqText(value, "repository");
  if (repository.kind === "error") {
    return repository;
  }
  const commit = ownValue(value, "commit");
  if (
    typeof commit !== "string" ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(commit)
  ) {
    return err("Candidate commit must be a 40- or 64-character hex commit id.");
  }
  const artifactSha256 = reqNullableSha256(value, "artifactSha256");
  if (artifactSha256.kind === "error") {
    return artifactSha256;
  }
  return ok({
    repository: repository.value,
    commit,
    artifactSha256: artifactSha256.value,
  });
};

const workStatuses: readonly WorkStatus[] = [
  "ready",
  "claimed",
  "testing",
  "awaiting-gate",
  "accepted",
  "rejected",
  "stopped",
];

export const workStatusFromUnknown = (value: unknown): Result<WorkStatus> => {
  const matched =
    typeof value === "string"
      ? workStatuses.find((candidate) => candidate === value)
      : undefined;
  return matched === undefined ? err("Unknown work status.") : ok(matched);
};

export const testVerdictFromUnknown = (value: unknown): Result<TestVerdict> => {
  const verdict =
    value === "PASS" || value === "FAIL" || value === "BLOCKED" ? value : null;
  return verdict === null ? err("Unknown test verdict.") : ok(verdict);
};

export const judgeVerdictFromUnknown = (
  value: unknown,
): Result<JudgeVerdict> => {
  const verdict =
    value === "Pass" ||
    value === "Fail" ||
    value === "Inconclusive" ||
    value === "ToolFailure"
      ? value
      : null;
  return verdict === null ? err("Unknown Judge verdict.") : ok(verdict);
};

export const gateDecisionFromUnknown = (
  value: unknown,
): Result<GateDecision> => {
  const decision =
    value === "accept" || value === "reject" || value === "stop" ? value : null;
  return decision === null ? err("Unknown gate decision.") : ok(decision);
};

const eventTypes: readonly EventType[] = [
  "workstream.initialized",
  "project.created",
  "work.created",
  "mandate.issued",
  "work.claimed",
  "candidate.updated",
  "evidence.attached",
  "test.recorded",
  "judge.recorded",
  "gate.decided",
];

export const eventTypeFromUnknown = (value: unknown): Result<EventType> => {
  const matched =
    typeof value === "string"
      ? eventTypes.find((candidate) => candidate === value)
      : undefined;
  return matched === undefined ? err("Unsupported event type.") : ok(matched);
};

export const projectFromUnknown = (value: unknown): Result<Project> => {
  if (!isRecord(value)) {
    return err("Project must be an object.");
  }
  if (!hasExactKeys(value, ["id", "name", "description", "createdAt"])) {
    return err("Project fields do not match the schema.");
  }
  const id = reqIdentifier(value, "id");
  if (id.kind === "error") return id;
  const name = reqText(value, "name");
  if (name.kind === "error") return name;
  const description = ownValue(value, "description");
  if (typeof description !== "string") {
    return err("Project description must be text.");
  }
  const createdAt = reqText(value, "createdAt");
  if (createdAt.kind === "error") return createdAt;
  return ok({
    id: id.value,
    name: name.value,
    description,
    createdAt: createdAt.value,
  });
};

const nullableActorText = (value: unknown): Result<string | null> =>
  value === null || typeof value === "string"
    ? ok(value)
    : err("Expected text or null.");

const testObservationFromUnknown = (
  value: unknown,
): Result<TestObservation | null> => {
  if (value === null) return ok(null);
  if (!isRecord(value)) return err("Test observation must be an object.");
  if (
    !hasExactKeys(value, [
      "kind",
      "verdict",
      "evidenceHash",
      "candidate",
      "actor",
      "recordedAt",
      "sequence",
    ]) ||
    ownValue(value, "kind") !== "test"
  ) {
    return err("Test observation fields are invalid.");
  }
  const verdict = testVerdictFromUnknown(ownValue(value, "verdict"));
  if (verdict.kind === "error") return verdict;
  const evidenceHash = reqSha256(value, "evidenceHash");
  if (evidenceHash.kind === "error") return evidenceHash;
  const candidate = candidateFromUnknown(ownValue(value, "candidate"));
  if (candidate.kind === "error") return candidate;
  const actor = actorFromUnknown(ownValue(value, "actor"));
  if (actor.kind === "error") return actor;
  const recordedAt = reqText(value, "recordedAt");
  if (recordedAt.kind === "error") return recordedAt;
  const sequence = reqSequence(value, "sequence");
  if (sequence.kind === "error") return sequence;
  return ok({
    kind: "test",
    verdict: verdict.value,
    evidenceHash: evidenceHash.value,
    candidate: candidate.value,
    actor: actor.value,
    recordedAt: recordedAt.value,
    sequence: sequence.value,
  });
};

const judgeObservationFromUnknown = (
  value: unknown,
): Result<JudgeObservation | null> => {
  if (value === null) return ok(null);
  if (!isRecord(value)) return err("Judge observation must be an object.");
  if (
    !hasExactKeys(value, [
      "kind",
      "verdict",
      "evidenceHash",
      "candidate",
      "actor",
      "recordedAt",
      "sequence",
    ]) ||
    ownValue(value, "kind") !== "judge"
  ) {
    return err("Judge observation fields are invalid.");
  }
  const verdict = judgeVerdictFromUnknown(ownValue(value, "verdict"));
  if (verdict.kind === "error") return verdict;
  const evidenceHash = reqSha256(value, "evidenceHash");
  if (evidenceHash.kind === "error") return evidenceHash;
  const candidate = candidateFromUnknown(ownValue(value, "candidate"));
  if (candidate.kind === "error") return candidate;
  const actor = actorFromUnknown(ownValue(value, "actor"));
  if (actor.kind === "error") return actor;
  const recordedAt = reqText(value, "recordedAt");
  if (recordedAt.kind === "error") return recordedAt;
  const sequence = reqSequence(value, "sequence");
  if (sequence.kind === "error") return sequence;
  return ok({
    kind: "judge",
    verdict: verdict.value,
    evidenceHash: evidenceHash.value,
    candidate: candidate.value,
    actor: actor.value,
    recordedAt: recordedAt.value,
    sequence: sequence.value,
  });
};

const gateRecordFromUnknown = (value: unknown): Result<GateRecord | null> => {
  if (value === null) return ok(null);
  if (!isRecord(value)) return err("Gate record must be an object.");
  if (!hasExactKeys(value, ["decision", "actor", "recordedAt", "sequence"])) {
    return err("Gate record fields are invalid.");
  }
  const decision = gateDecisionFromUnknown(ownValue(value, "decision"));
  if (decision.kind === "error") return decision;
  const actor = actorFromUnknown(ownValue(value, "actor"));
  if (actor.kind === "error") return actor;
  const recordedAt = reqText(value, "recordedAt");
  if (recordedAt.kind === "error") return recordedAt;
  const sequence = reqSequence(value, "sequence");
  if (sequence.kind === "error") return sequence;
  return ok({
    decision: decision.value,
    actor: actor.value,
    recordedAt: recordedAt.value,
    sequence: sequence.value,
  });
};

export const workFromUnknown = (value: unknown): Result<WorkItem> => {
  if (!isRecord(value)) return err("Work item must be an object.");
  if (
    !hasExactKeys(value, [
      "id",
      "projectId",
      "title",
      "status",
      "claimant",
      "mandateEvidenceHash",
      "candidate",
      "testObservation",
      "judgeObservation",
      "gateDecision",
      "createdAt",
      "updatedAt",
    ])
  ) {
    return err("Work item fields do not match the schema.");
  }
  const id = reqIdentifier(value, "id");
  if (id.kind === "error") return id;
  const projectId = reqIdentifier(value, "projectId");
  if (projectId.kind === "error") return projectId;
  const title = reqText(value, "title");
  if (title.kind === "error") return title;
  const status = workStatusFromUnknown(ownValue(value, "status"));
  if (status.kind === "error") return status;
  const claimant = nullableActorText(ownValue(value, "claimant"));
  if (claimant.kind === "error") return claimant;
  const mandateEvidenceHash = reqNullableSha256(value, "mandateEvidenceHash");
  if (mandateEvidenceHash.kind === "error") return mandateEvidenceHash;
  const candidate = candidateFromUnknown(ownValue(value, "candidate"));
  if (candidate.kind === "error") return candidate;
  const testObservation = testObservationFromUnknown(
    ownValue(value, "testObservation"),
  );
  if (testObservation.kind === "error") return testObservation;
  const judgeObservation = judgeObservationFromUnknown(
    ownValue(value, "judgeObservation"),
  );
  if (judgeObservation.kind === "error") return judgeObservation;
  const gateDecision = gateRecordFromUnknown(ownValue(value, "gateDecision"));
  if (gateDecision.kind === "error") return gateDecision;
  const createdAt = reqText(value, "createdAt");
  if (createdAt.kind === "error") return createdAt;
  const updatedAt = reqText(value, "updatedAt");
  if (updatedAt.kind === "error") return updatedAt;
  return ok({
    id: id.value,
    projectId: projectId.value,
    title: title.value,
    status: status.value,
    claimant: claimant.value,
    mandateEvidenceHash: mandateEvidenceHash.value,
    candidate: candidate.value,
    testObservation: testObservation.value,
    judgeObservation: judgeObservation.value,
    gateDecision: gateDecision.value,
    createdAt: createdAt.value,
    updatedAt: updatedAt.value,
  });
};

export const ledgerEventFromUnknown = (value: unknown): Result<LedgerEvent> => {
  if (!isRecord(value)) return err("Ledger event must be an object.");
  if (
    !hasExactKeys(value, [
      "sequence",
      "actor",
      "timestamp",
      "type",
      "payload",
      "previousSha256",
      "sha256",
    ])
  ) {
    return err("Ledger event fields do not match the schema.");
  }
  const sequence = reqSequence(value, "sequence");
  if (sequence.kind === "error") return sequence;
  const actor = actorFromUnknown(ownValue(value, "actor"));
  if (actor.kind === "error") return actor;
  const timestamp = reqText(value, "timestamp");
  if (timestamp.kind === "error") return timestamp;
  const type = eventTypeFromUnknown(ownValue(value, "type"));
  if (type.kind === "error") return type;
  const payload = ownValue(value, "payload");
  if (!isRecord(payload)) return err("Event payload must be an object.");
  const previousSha256 = reqSha256(value, "previousSha256");
  if (previousSha256.kind === "error") return previousSha256;
  const sha256 = reqSha256(value, "sha256");
  if (sha256.kind === "error") return sha256;
  return ok({
    sequence: sequence.value,
    actor: actor.value,
    timestamp: timestamp.value,
    type: type.value,
    payload,
    previousSha256: previousSha256.value,
    sha256: sha256.value,
  });
};

export const evidenceReferenceFromUnknown = (
  value: unknown,
): Result<EvidenceReference> => {
  if (!isRecord(value)) return err("Evidence reference must be an object.");
  if (!hasExactKeys(value, ["sha256", "bytes", "path"])) {
    return err("Evidence reference fields are invalid.");
  }
  const sha256 = reqSha256(value, "sha256");
  if (sha256.kind === "error") return sha256;
  const bytes = reqByteCount(value, "bytes");
  if (bytes.kind === "error") return bytes;
  const expectedPath = `evidence/sha256/${sha256.value}`;
  if (ownValue(value, "path") !== expectedPath) {
    return err("Evidence path does not match its digest.");
  }
  return ok({ sha256: sha256.value, bytes: bytes.value, path: expectedPath });
};

export const isLedgerSchema = (value: unknown): boolean =>
  value === ledgerSchemaVersion;
