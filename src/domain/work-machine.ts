import { canonicalJson } from "./canonical.js";
import {
  candidateFromUnknown,
  err,
  gateDecisionFromUnknown,
  judgeVerdictFromUnknown,
  ok,
  ownValue,
  reqByteCount,
  reqIdentifier,
  reqSha256,
  reqText,
  testVerdictFromUnknown,
} from "./decode.js";
import type {
  Candidate,
  EvidenceMeta,
  GateDecision,
  LedgerEvent,
  LedgerState,
  Result,
  TestObservation,
  WorkItem,
  WorkStatus,
} from "./model.js";
import { ledgerSchemaVersion, zeroHash } from "./model.js";

export const emptyLedgerState = (): LedgerState => ({
  initialized: false,
  projects: [],
  workItems: [],
  evidence: [],
  attachments: [],
});

export const eventMaterial = (
  event: Omit<LedgerEvent, "sha256">,
): Record<string, unknown> => ({
  actor: event.actor,
  payload: event.payload,
  previousSha256: event.previousSha256,
  sequence: event.sequence,
  timestamp: event.timestamp,
  type: event.type,
});

export const eventHash = (
  event: Omit<LedgerEvent, "sha256">,
  hashText: (text: string) => string,
): string => hashText(canonicalJson(eventMaterial(event)));

export const verifyEventChain = (
  events: readonly LedgerEvent[],
  hashText: (text: string) => string,
): Result<true> => {
  const initial: Result<{ previous: string; count: number }> = ok({
    previous: zeroHash,
    count: 0,
  });
  const outcome = events.reduce<Result<{ previous: string; count: number }>>(
    (acc, event) => {
      if (acc.kind === "error") {
        return acc;
      }
      const expectedSequence = acc.value.count + 1;
      if (event.sequence !== expectedSequence) {
        return err(`Event sequence ${event.sequence} is not contiguous.`);
      }
      if (event.previousSha256 !== acc.value.previous) {
        return err(`Event ${event.sequence} has an unexpected previous hash.`);
      }
      if (event.sha256 !== eventHash(event, hashText)) {
        return err(`Event ${event.sequence} hash does not match its content.`);
      }
      return ok({ previous: event.sha256, count: expectedSequence });
    },
    initial,
  );
  return outcome.kind === "error" ? outcome : ok(true);
};

export const isTerminalStatus = (status: WorkStatus): boolean =>
  status === "accepted" || status === "rejected" || status === "stopped";

const sameCandidate = (left: Candidate, right: Candidate): boolean =>
  left.repository === right.repository &&
  left.commit === right.commit &&
  left.artifactSha256 === right.artifactSha256;

export const hasValidGateEvidence = (work: WorkItem): boolean => {
  const test = work.testObservation;
  const judge = work.judgeObservation;
  return (
    work.mandateEvidenceHash !== null &&
    test !== null &&
    test.verdict === "PASS" &&
    judge !== null &&
    judge.verdict === "Pass" &&
    sameCandidate(test.candidate, work.candidate) &&
    sameCandidate(judge.candidate, work.candidate) &&
    test.evidenceHash !== work.mandateEvidenceHash &&
    judge.evidenceHash !== work.mandateEvidenceHash &&
    judge.evidenceHash !== test.evidenceHash
  );
};

const findWork = (state: LedgerState, workId: string): Result<WorkItem> => {
  const work = state.workItems.find((item) => item.id === workId);
  return work === undefined ? err(`Work ${workId} does not exist.`) : ok(work);
};

const replaceWork = (state: LedgerState, work: WorkItem): LedgerState => ({
  ...state,
  workItems: state.workItems.map((item) => (item.id === work.id ? work : item)),
});

const registerEvidence = (
  state: LedgerState,
  meta: EvidenceMeta,
): LedgerState => {
  const existing = state.evidence.find((item) => item.sha256 === meta.sha256);
  if (existing !== undefined) {
    return state;
  }
  return { ...state, evidence: [...state.evidence, meta] };
};

const evidenceFields = (
  state: LedgerState,
  payload: Record<string, unknown>,
): Result<{ state: LedgerState; sha256: string }> => {
  const sha256 = reqSha256(payload, "evidenceHash");
  if (sha256.kind === "error") {
    return sha256;
  }
  const bytes = reqByteCount(payload, "evidenceBytes");
  if (bytes.kind === "error") {
    return bytes;
  }
  return ok({
    state: registerEvidence(state, {
      sha256: sha256.value,
      bytes: bytes.value,
    }),
    sha256: sha256.value,
  });
};

const requireHuman = (actor: { readonly kind: string }): Result<true> =>
  actor.kind === "human"
    ? ok(true)
    : err("This action requires a human actor.");

const nonTerminalWork = (work: WorkItem): Result<true> =>
  isTerminalStatus(work.status) ? err("Work gate is final.") : ok(true);

export const applyEvent = (
  state: LedgerState,
  event: LedgerEvent,
): Result<LedgerState> => {
  switch (event.type) {
    case "workstream.initialized": {
      if (state.initialized || state.projects.length > 0) {
        return err("Workstream is already initialized.");
      }
      const human = requireHuman(event.actor);
      if (human.kind === "error") return human;
      if (ownValue(event.payload, "schemaVersion") !== ledgerSchemaVersion) {
        return err("Initialization schema version is unsupported.");
      }
      return ok({ ...emptyLedgerState(), initialized: true });
    }
    case "project.created": {
      if (!state.initialized) return err("Ledger is not initialized.");
      const human = requireHuman(event.actor);
      if (human.kind === "error") return human;
      const id = reqIdentifier(event.payload, "id");
      if (id.kind === "error") return id;
      const name = reqText(event.payload, "name");
      if (name.kind === "error") return name;
      const description = ownValue(event.payload, "description");
      if (typeof description !== "string") {
        return err("Project description must be text.");
      }
      if (state.projects.some((project) => project.id === id.value)) {
        return err(`Project ${id.value} already exists.`);
      }
      return ok({
        ...state,
        projects: [
          ...state.projects,
          {
            id: id.value,
            name: name.value,
            description,
            createdAt: event.timestamp,
          },
        ],
      });
    }
    case "work.created": {
      if (!state.initialized) return err("Ledger is not initialized.");
      const human = requireHuman(event.actor);
      if (human.kind === "error") return human;
      const id = reqIdentifier(event.payload, "id");
      if (id.kind === "error") return id;
      const projectId = reqIdentifier(event.payload, "projectId");
      if (projectId.kind === "error") return projectId;
      if (!state.projects.some((project) => project.id === projectId.value)) {
        return err(`Project ${projectId.value} does not exist.`);
      }
      const title = reqText(event.payload, "title");
      if (title.kind === "error") return title;
      const candidate = candidateFromUnknown(
        ownValue(event.payload, "candidate"),
      );
      if (candidate.kind === "error") return candidate;
      if (state.workItems.some((work) => work.id === id.value)) {
        return err(`Work ${id.value} already exists.`);
      }
      const created: WorkItem = {
        id: id.value,
        projectId: projectId.value,
        title: title.value,
        status: "ready",
        claimant: null,
        mandateEvidenceHash: null,
        candidate: candidate.value,
        testObservation: null,
        judgeObservation: null,
        gateDecision: null,
        createdAt: event.timestamp,
        updatedAt: event.timestamp,
      };
      return ok({ ...state, workItems: [...state.workItems, created] });
    }
    case "mandate.issued": {
      const human = requireHuman(event.actor);
      if (human.kind === "error") return human;
      const workId = reqIdentifier(event.payload, "workId");
      if (workId.kind === "error") return workId;
      const found = findWork(state, workId.value);
      if (found.kind === "error") return found;
      if (found.value.status !== "ready") {
        return err("A mandate can be issued only for ready work.");
      }
      const evidence = evidenceFields(state, event.payload);
      if (evidence.kind === "error") return evidence;
      return ok(
        replaceWork(evidence.value.state, {
          ...found.value,
          mandateEvidenceHash: evidence.value.sha256,
          updatedAt: event.timestamp,
        }),
      );
    }
    case "work.claimed": {
      if (event.actor.kind !== "architect-agent") {
        return err("Only an architect agent can claim work.");
      }
      const workId = reqIdentifier(event.payload, "workId");
      if (workId.kind === "error") return workId;
      const found = findWork(state, workId.value);
      if (found.kind === "error") return found;
      const work = found.value;
      if (work.mandateEvidenceHash === null) {
        return err(
          "Work requires an issued mandate before an architect can claim it.",
        );
      }
      if (work.status !== "ready") {
        return err(`Work in ${work.status} state cannot be claimed.`);
      }
      return ok(
        replaceWork(state, {
          ...work,
          status: "claimed",
          claimant: event.actor.id,
          updatedAt: event.timestamp,
        }),
      );
    }
    case "candidate.updated": {
      const workId = reqIdentifier(event.payload, "workId");
      if (workId.kind === "error") return workId;
      const found = findWork(state, workId.value);
      if (found.kind === "error") return found;
      const work = found.value;
      const terminal = nonTerminalWork(work);
      if (terminal.kind === "error") return terminal;
      const allowed =
        event.actor.kind === "human" ||
        (event.actor.kind === "architect-agent" &&
          work.claimant === event.actor.id);
      if (!allowed) {
        return err(
          "Only a human or the claiming architect can update the candidate.",
        );
      }
      const candidate = candidateFromUnknown(
        ownValue(event.payload, "candidate"),
      );
      if (candidate.kind === "error") return candidate;
      return ok(
        replaceWork(state, {
          ...work,
          candidate: candidate.value,
          status: work.claimant === null ? "ready" : "claimed",
          testObservation: null,
          judgeObservation: null,
          gateDecision: null,
          updatedAt: event.timestamp,
        }),
      );
    }
    case "evidence.attached": {
      const workId = reqIdentifier(event.payload, "workId");
      if (workId.kind === "error") return workId;
      const found = findWork(state, workId.value);
      if (found.kind === "error") return found;
      const work = found.value;
      const terminal = nonTerminalWork(work);
      if (terminal.kind === "error") return terminal;
      if (
        event.actor.kind === "architect-agent" &&
        work.claimant !== event.actor.id
      ) {
        return err(
          "An architect agent may attach evidence only to its claimed work.",
        );
      }
      const kind = reqText(event.payload, "kind");
      if (kind.kind === "error") return kind;
      const evidence = evidenceFields(state, event.payload);
      if (evidence.kind === "error") return evidence;
      return ok({
        ...evidence.value.state,
        attachments: [
          ...state.attachments,
          {
            workId: work.id,
            kind: kind.value,
            evidenceHash: evidence.value.sha256,
            actor: event.actor,
            recordedAt: event.timestamp,
            sequence: event.sequence,
          },
        ],
      });
    }
    case "test.recorded": {
      if (event.actor.kind !== "independent-tester") {
        return err("Test recording requires an independent-tester actor.");
      }
      const workId = reqIdentifier(event.payload, "workId");
      if (workId.kind === "error") return workId;
      const found = findWork(state, workId.value);
      if (found.kind === "error") return found;
      const work = found.value;
      if (work.status !== "claimed" && work.status !== "testing") {
        return err("Tests can be recorded only for claimed work.");
      }
      const verdict = testVerdictFromUnknown(
        ownValue(event.payload, "verdict"),
      );
      if (verdict.kind === "error") return verdict;
      const evidence = evidenceFields(state, event.payload);
      if (evidence.kind === "error") return evidence;
      if (evidence.value.sha256 === work.mandateEvidenceHash) {
        return err("Test evidence must differ from the mandate evidence.");
      }
      const observation: TestObservation = {
        kind: "test",
        verdict: verdict.value,
        evidenceHash: evidence.value.sha256,
        candidate: work.candidate,
        actor: event.actor,
        recordedAt: event.timestamp,
        sequence: event.sequence,
      };
      return ok(
        replaceWork(evidence.value.state, {
          ...work,
          status: verdict.value === "PASS" ? "testing" : "claimed",
          testObservation: observation,
          judgeObservation: null,
          updatedAt: event.timestamp,
        }),
      );
    }
    case "judge.recorded": {
      if (event.actor.kind !== "llm-judge") {
        return err("Judge recording requires an llm-judge actor.");
      }
      const workId = reqIdentifier(event.payload, "workId");
      if (workId.kind === "error") return workId;
      const found = findWork(state, workId.value);
      if (found.kind === "error") return found;
      const work = found.value;
      const test = work.testObservation;
      if (
        work.status !== "testing" ||
        test === null ||
        test.verdict !== "PASS"
      ) {
        return err(
          "Judge evidence requires a passing test on the current candidate.",
        );
      }
      const verdict = judgeVerdictFromUnknown(
        ownValue(event.payload, "verdict"),
      );
      if (verdict.kind === "error") return verdict;
      const evidence = evidenceFields(state, event.payload);
      if (evidence.kind === "error") return evidence;
      if (
        evidence.value.sha256 === work.mandateEvidenceHash ||
        evidence.value.sha256 === test.evidenceHash
      ) {
        return err(
          "Judge evidence must differ from mandate and test evidence.",
        );
      }
      return ok(
        replaceWork(evidence.value.state, {
          ...work,
          status: verdict.value === "Pass" ? "awaiting-gate" : "claimed",
          judgeObservation: {
            kind: "judge",
            verdict: verdict.value,
            evidenceHash: evidence.value.sha256,
            candidate: work.candidate,
            actor: event.actor,
            recordedAt: event.timestamp,
            sequence: event.sequence,
          },
          updatedAt: event.timestamp,
        }),
      );
    }
    case "gate.decided": {
      const human = requireHuman(event.actor);
      if (human.kind === "error") return human;
      const workId = reqIdentifier(event.payload, "workId");
      if (workId.kind === "error") return workId;
      const found = findWork(state, workId.value);
      if (found.kind === "error") return found;
      const work = found.value;
      const terminal = nonTerminalWork(work);
      if (terminal.kind === "error") return terminal;
      const decision: Result<GateDecision> = gateDecisionFromUnknown(
        ownValue(event.payload, "decision"),
      );
      if (decision.kind === "error") return decision;
      if (
        decision.value === "accept" &&
        (work.status !== "awaiting-gate" || !hasValidGateEvidence(work))
      ) {
        return err(
          "Acceptance requires a mandate and matching passing test and Judge evidence.",
        );
      }
      const status: WorkStatus =
        decision.value === "accept"
          ? "accepted"
          : decision.value === "reject"
            ? "rejected"
            : "stopped";
      return ok(
        replaceWork(state, {
          ...work,
          status,
          gateDecision: {
            decision: decision.value,
            actor: event.actor,
            recordedAt: event.timestamp,
            sequence: event.sequence,
          },
          updatedAt: event.timestamp,
        }),
      );
    }
  }
};

export const foldEvents = (
  events: readonly LedgerEvent[],
): Result<LedgerState> =>
  events.reduce<Result<LedgerState>>(
    (acc, event) => (acc.kind === "error" ? acc : applyEvent(acc.value, event)),
    ok(emptyLedgerState()),
  );
