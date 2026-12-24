---
name: evidence-bounded-verification
description: "Design or interpret verifier evidence, receipts, scope completeness, and authority without overstating observed results."
---

# Evidence-bounded verification

Identify the claim and the evidence needed to support it. Bind observations to source membership/content, configuration, tool producer/version, dependencies and required command results. Keep the governing relationship: authority cannot exceed evidence, and evidence cannot exceed observed scope.

Separate readiness/doctor, static scan, executed verification and application assessment. Use the producer's actual verdicts and exit mapping; Assay tools do not all share identical command names or exit codes. Preserve Pass, Fail, Inconclusive and ToolFailure semantics without reducing missing coverage to a clean scan.

Establish what a preview or dry-run actually checks. Rendering may succeed while the producer's admission check rejects the same input; keep both results and use a forbidden specimen when this boundary matters. A rendered artifact establishes neither admissibility nor successful execution.

Missing roots, empty scope, unsupported syntax, unreadable input, stale identities and unexecuted required tests need explicit treatment. Retain known failures alongside missing evidence; do not discard one because another result has higher aggregate priority.

Execute only reviewed command policies within the user's authorization. Literal executable/argument arrays avoid shell interpretation but still execute trusted local programs; they are not a hostile-process sandbox. Bound time/output and own process cleanup.

Keep raw receipts unchanged within an additive assessment. Bind logs and artifacts with content identities; a hash is an integrity relation, not a signature or proof of truth. Re-observe inputs after required commands when commands may change them.

Read [claim and receipt decisions](references/claims.md) when building an aggregator or qualification workflow. Report observed scope, rule admission, required evidence, missing evidence and practical limits next to the result.
