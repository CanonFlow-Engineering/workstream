import { compareStrings } from "./canonical.js";
import { hasValidGateEvidence } from "./work-machine.js";
import type { AuditFinding, AuditSeverity, LedgerState } from "./model.js";

const severityRank = (severity: AuditSeverity): number =>
  severity === "Blocker" ? 0 : severity === "Attention" ? 1 : 2;

const finding = (
  ruleId: string,
  severity: AuditSeverity,
  subjectId: string,
  cause: string,
  nextLocalAction: string,
): AuditFinding => ({ ruleId, severity, subjectId, cause, nextLocalAction });

const workFindings = (
  work: LedgerState["workItems"][number],
  invalidEvidenceHashes: readonly string[],
): readonly AuditFinding[] => [
  ...(work.status !== "ready" && work.mandateEvidenceHash === null
    ? [
        finding(
          "WSG-01",
          "Blocker",
          work.id,
          "Non-ready work has no recorded mandate.",
          "Record a human mandate or reject the work item.",
        ),
      ]
    : []),
  ...(work.status === "awaiting-gate" && !hasValidGateEvidence(work)
    ? [
        finding(
          "WSG-02",
          "Blocker",
          work.id,
          "Work awaits a gate without matching test and Judge evidence.",
          "Record passing test and Judge evidence for this candidate.",
        ),
      ]
    : []),
  ...(work.status === "accepted" && !hasValidGateEvidence(work)
    ? [
        finding(
          "WSG-03",
          "Blocker",
          work.id,
          "Accepted work lacks a complete evidence chain for its candidate.",
          "Stop relying on this ledger copy and review the event log.",
        ),
      ]
    : []),
  ...[
    work.mandateEvidenceHash,
    work.testObservation?.evidenceHash ?? null,
    work.judgeObservation?.evidenceHash ?? null,
  ].flatMap((hash) =>
    hash !== null && invalidEvidenceHashes.includes(hash)
      ? [
          finding(
            "WSG-04",
            "Blocker",
            work.id,
            `Referenced evidence ${hash} is absent or fails verification.`,
            "Restore the original evidence bytes before relying on this gate.",
          ),
        ]
      : [],
  ),
  ...(work.status === "awaiting-gate"
    ? [
        finding(
          "WSG-05",
          "Attention",
          work.id,
          "Work awaits a human gate decision.",
          "Have a human record accept, reject, or stop.",
        ),
      ]
    : []),
];

export const auditLedger = (
  state: LedgerState,
  projectId: string | null,
  invalidEvidenceHashes: readonly string[],
): readonly AuditFinding[] =>
  state.workItems
    .filter((work) => projectId === null || work.projectId === projectId)
    .flatMap((work) => workFindings(work, invalidEvidenceHashes))
    .toSorted(
      (left, right) =>
        severityRank(left.severity) - severityRank(right.severity) ||
        compareStrings(left.ruleId, right.ruleId) ||
        compareStrings(left.subjectId, right.subjectId),
    );
