import { canonicalJson, compareStrings } from "./canonical.js";
import {
  err,
  evidenceReferenceFromUnknown,
  hasExactKeys,
  isRecord,
  ledgerEventFromUnknown,
  ok,
  ownValue,
  projectFromUnknown,
  workFromUnknown,
} from "./decode.js";
import type {
  DecisionReceipt,
  EvidenceReference,
  HashCapabilities,
  LedgerEvent,
  Project,
  ReceiptEvidenceContent,
  Result,
  WorkItem,
} from "./model.js";
import { receiptLimitations, receiptSchemaVersion } from "./model.js";
import { eventHash, foldEvents, isTerminalStatus } from "./work-machine.js";

const receiptCore = (input: Omit<DecisionReceipt, "receiptSha256">) => ({
  events: input.events,
  evidence: input.evidence,
  limitations: input.limitations,
  project: input.project,
  schemaVersion: input.schemaVersion,
  work: input.work,
});

const selectWorkEvents = (
  events: readonly LedgerEvent[],
  work: WorkItem,
): readonly LedgerEvent[] =>
  events
    .filter(
      (event) =>
        event.type === "workstream.initialized" ||
        (event.type === "project.created" &&
          ownValue(event.payload, "id") === work.projectId) ||
        (event.type === "work.created" &&
          ownValue(event.payload, "id") === work.id) ||
        ownValue(event.payload, "workId") === work.id,
    )
    .toSorted((left, right) => left.sequence - right.sequence);

const sequenceResults = <T>(
  results: readonly Result<T>[],
): Result<readonly T[]> =>
  results.reduce<Result<readonly T[]>>(
    (acc, result) =>
      acc.kind === "error"
        ? acc
        : result.kind === "error"
          ? result
          : ok([...acc.value, result.value]),
    ok([]),
  );

const strictlyIncreasing = (events: readonly LedgerEvent[]): boolean => {
  const first = events[0];
  if (first === undefined) return false;
  const summary = events.slice(1).reduce(
    (acc, event) => ({
      last: event.sequence,
      valid: acc.valid && event.sequence > acc.last,
    }),
    { last: first.sequence, valid: true },
  );
  return summary.valid;
};

export const buildDecisionReceipt = (
  project: Project,
  work: WorkItem,
  allEvents: readonly LedgerEvent[],
  hashText: (text: string) => string,
): Result<DecisionReceipt> => {
  if (!isTerminalStatus(work.status) || work.gateDecision === null) {
    return err("A Decision Receipt requires a terminal work gate decision.");
  }
  const selected = selectWorkEvents(allEvents, work);
  const folded = foldEvents(selected);
  if (folded.kind === "error") return folded;
  const foldedWork = folded.value.workItems.find((item) => item.id === work.id);
  if (
    foldedWork === undefined ||
    canonicalJson(foldedWork) !== canonicalJson(work)
  ) {
    return err("Selected events do not reproduce the supplied work item.");
  }
  const evidence: readonly EvidenceReference[] = folded.value.evidence
    .map((meta) => ({
      sha256: meta.sha256,
      bytes: meta.bytes,
      path: `evidence/sha256/${meta.sha256}`,
    }))
    .toSorted((left, right) => compareStrings(left.sha256, right.sha256));
  const coreFields: Omit<DecisionReceipt, "receiptSha256"> = {
    schemaVersion: receiptSchemaVersion,
    project,
    work,
    evidence,
    events: selected,
    limitations: receiptLimitations,
  };
  return ok({
    schemaVersion: receiptSchemaVersion,
    project,
    work,
    evidence,
    events: selected,
    limitations: receiptLimitations,
    receiptSha256: hashText(canonicalJson(receiptCore(coreFields))),
  });
};

export const validateDecisionReceipt = (
  value: unknown,
  contents: readonly ReceiptEvidenceContent[],
  hash: HashCapabilities,
): Result<DecisionReceipt> => {
  if (!isRecord(value)) return err("Decision Receipt must be a JSON object.");
  if (
    !hasExactKeys(value, [
      "schemaVersion",
      "project",
      "work",
      "evidence",
      "events",
      "limitations",
      "receiptSha256",
    ])
  ) {
    return err("Decision Receipt fields do not match the schema.");
  }
  if (ownValue(value, "schemaVersion") !== receiptSchemaVersion) {
    return err("Decision Receipt schema version is unsupported.");
  }
  const project = projectFromUnknown(ownValue(value, "project"));
  if (project.kind === "error") return project;
  const work = workFromUnknown(ownValue(value, "work"));
  if (work.kind === "error") return work;
  if (work.value.projectId !== project.value.id) {
    return err("Work item project does not match the receipt project.");
  }
  if (
    !isTerminalStatus(work.value.status) ||
    work.value.gateDecision === null
  ) {
    return err("Decision Receipt work is not in a terminal gate state.");
  }
  const rawLimitations = ownValue(value, "limitations");
  if (
    !Array.isArray(rawLimitations) ||
    canonicalJson(rawLimitations) !== canonicalJson(receiptLimitations)
  ) {
    return err("Decision Receipt limitations block is missing or altered.");
  }
  const rawEvents = ownValue(value, "events");
  if (!Array.isArray(rawEvents) || rawEvents.length < 2) {
    return err("Decision Receipt must include its ledger events.");
  }
  const eventsResult = sequenceResults(rawEvents.map(ledgerEventFromUnknown));
  if (eventsResult.kind === "error") return eventsResult;
  const events = eventsResult.value;
  const first = events[0];
  if (
    first === undefined ||
    first.type !== "workstream.initialized" ||
    first.sequence !== 1 ||
    !strictlyIncreasing(events)
  ) {
    return err("Decision Receipt event ordering is invalid.");
  }
  const hashMismatch = events.some(
    (event) => event.sha256 !== eventHash(event, hash.hashText),
  );
  if (hashMismatch) {
    return err("Decision Receipt contains an event with an invalid hash.");
  }

  const rawEvidence = ownValue(value, "evidence");
  if (!Array.isArray(rawEvidence)) {
    return err("Decision Receipt evidence list must be an array.");
  }
  const evidenceResult = sequenceResults(
    rawEvidence.map(evidenceReferenceFromUnknown),
  );
  if (evidenceResult.kind === "error") return evidenceResult;
  const evidence = evidenceResult.value;
  const sortedEvidence = evidence
    .slice()
    .toSorted((left, right) => compareStrings(left.sha256, right.sha256));
  if (
    canonicalJson(sortedEvidence) !== canonicalJson(evidence) ||
    new Set(evidence.map((item) => item.sha256)).size !== evidence.length
  ) {
    return err(
      "Decision Receipt evidence references must be sorted and unique.",
    );
  }

  const declaredHash = ownValue(value, "receiptSha256");
  if (typeof declaredHash !== "string") {
    return err("Decision Receipt hash must be text.");
  }
  const coreFields: Omit<DecisionReceipt, "receiptSha256"> = {
    schemaVersion: receiptSchemaVersion,
    project: project.value,
    work: work.value,
    evidence,
    events,
    limitations: receiptLimitations,
  };
  const expectedHash = hash.hashText(canonicalJson(receiptCore(coreFields)));
  if (declaredHash !== expectedHash) {
    return err("Decision Receipt hash does not match its content.");
  }

  const folded = foldEvents(events);
  if (folded.kind === "error") {
    return err(
      `Decision Receipt events violate domain rules: ${folded.message}`,
    );
  }
  const foldedProject = folded.value.projects.find(
    (item) => item.id === project.value.id,
  );
  const foldedWork = folded.value.workItems.find(
    (item) => item.id === work.value.id,
  );
  if (
    foldedProject === undefined ||
    canonicalJson(foldedProject) !== canonicalJson(project.value) ||
    foldedWork === undefined ||
    canonicalJson(foldedWork) !== canonicalJson(work.value)
  ) {
    return err(
      "Decision Receipt events do not reproduce its project and work.",
    );
  }
  const expectedEvidence = folded.value.evidence
    .map((meta) => ({
      sha256: meta.sha256,
      bytes: meta.bytes,
      path: `evidence/sha256/${meta.sha256}`,
    }))
    .toSorted((left, right) => compareStrings(left.sha256, right.sha256));
  if (canonicalJson(expectedEvidence) !== canonicalJson(evidence)) {
    return err("Decision Receipt evidence list does not match its events.");
  }
  if (contents.length !== evidence.length) {
    return err("Decision Receipt evidence files do not match the manifest.");
  }
  for (const ref of evidence) {
    const entry = contents.find((item) => item.sha256 === ref.sha256);
    if (
      entry === undefined ||
      entry.content.length !== ref.bytes ||
      hash.hashBytes(entry.content) !== ref.sha256
    ) {
      return err(`Decision Receipt evidence ${ref.sha256} fails verification.`);
    }
  }
  return ok({
    schemaVersion: receiptSchemaVersion,
    project: project.value,
    work: work.value,
    evidence,
    events,
    limitations: receiptLimitations,
    receiptSha256: declaredHash,
  });
};
