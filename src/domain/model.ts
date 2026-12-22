export const ledgerSchemaVersion = "workstream/0.2";
export const bundleSchemaVersion = "workstream-bundle/0.2";
export const receiptSchemaVersion = "workstream-decision/0.1";
export const zeroHash = "0".repeat(64);

export type ActorKind =
  | "human"
  | "architect-agent"
  | "independent-tester"
  | "llm-judge";

export interface Actor {
  readonly kind: ActorKind;
  readonly id: string;
}

export interface Candidate {
  readonly repository: string;
  readonly commit: string;
  readonly artifactSha256: string | null;
}

export type WorkStatus =
  | "ready"
  | "claimed"
  | "testing"
  | "awaiting-gate"
  | "accepted"
  | "rejected"
  | "stopped";

export type TestVerdict = "PASS" | "FAIL" | "BLOCKED";
export type JudgeVerdict = "Pass" | "Fail" | "Inconclusive" | "ToolFailure";
export type GateDecision = "accept" | "reject" | "stop";

export interface Project {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly createdAt: string;
}

export interface EvidenceMeta {
  readonly sha256: string;
  readonly bytes: number;
}

export interface EvidenceReference extends EvidenceMeta {
  readonly path: string;
}

interface ObservationCommon {
  readonly evidenceHash: string;
  readonly candidate: Candidate;
  readonly actor: Actor;
  readonly recordedAt: string;
  readonly sequence: number;
}

export interface TestObservation extends ObservationCommon {
  readonly kind: "test";
  readonly verdict: TestVerdict;
}

export interface JudgeObservation extends ObservationCommon {
  readonly kind: "judge";
  readonly verdict: JudgeVerdict;
}

export interface GateRecord {
  readonly decision: GateDecision;
  readonly actor: Actor;
  readonly recordedAt: string;
  readonly sequence: number;
}

export interface WorkItem {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly status: WorkStatus;
  readonly claimant: string | null;
  readonly mandateEvidenceHash: string | null;
  readonly candidate: Candidate;
  readonly testObservation: TestObservation | null;
  readonly judgeObservation: JudgeObservation | null;
  readonly gateDecision: GateRecord | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkAttachment {
  readonly workId: string;
  readonly kind: string;
  readonly evidenceHash: string;
  readonly actor: Actor;
  readonly recordedAt: string;
  readonly sequence: number;
}

export type EventType =
  | "workstream.initialized"
  | "project.created"
  | "work.created"
  | "mandate.issued"
  | "work.claimed"
  | "candidate.updated"
  | "evidence.attached"
  | "test.recorded"
  | "judge.recorded"
  | "gate.decided";

export interface LedgerEvent {
  readonly sequence: number;
  readonly actor: Actor;
  readonly timestamp: string;
  readonly type: EventType;
  readonly payload: Record<string, unknown>;
  readonly previousSha256: string;
  readonly sha256: string;
}

export interface LedgerState {
  readonly initialized: boolean;
  readonly projects: readonly Project[];
  readonly workItems: readonly WorkItem[];
  readonly evidence: readonly EvidenceMeta[];
  readonly attachments: readonly WorkAttachment[];
}

export interface VerificationReport {
  readonly valid: boolean;
  readonly projectionsMatch: boolean;
  readonly eventCount: number;
  readonly evidenceCount: number;
  readonly errors: readonly string[];
}

export interface ExportManifest {
  readonly schemaVersion: "workstream-bundle/0.2";
  readonly createdAt: string;
  readonly eventsSha256: string;
  readonly evidence: readonly EvidenceReference[];
}

export type AuditSeverity = "Blocker" | "Attention" | "Information";

export interface AuditFinding {
  readonly ruleId: string;
  readonly severity: AuditSeverity;
  readonly subjectId: string;
  readonly cause: string;
  readonly nextLocalAction: string;
}

export interface DecisionReceipt {
  readonly schemaVersion: "workstream-decision/0.1";
  readonly project: Project;
  readonly work: WorkItem;
  readonly evidence: readonly EvidenceReference[];
  readonly events: readonly LedgerEvent[];
  readonly limitations: readonly string[];
  readonly receiptSha256: string;
}

export interface HashCapabilities {
  readonly hashText: (text: string) => string;
  readonly hashBytes: (bytes: Uint8Array) => string;
}

export interface ReceiptEvidenceContent {
  readonly sha256: string;
  readonly content: Uint8Array;
}

export type Result<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "error"; readonly message: string };

export const receiptLimitations: readonly string[] = [
  "Actor labels are ledger labels and do not authenticate a person.",
  "Event hashes are unkeyed and prove self-consistency, not authorship.",
  "A local gate decision does not authorize merge, release, or deployment.",
];
