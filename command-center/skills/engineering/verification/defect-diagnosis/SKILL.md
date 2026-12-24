---
name: defect-diagnosis
description: "Diagnose a reproducible defect with a tight red-capable loop, falsifiable hypotheses, and retained regression evidence."
---

# Defect diagnosis

Record the symptom, exact revision, environment and expected result. Exercise the failing path through the public operation. Save the command, exit and redacted output. Record the observed rate for intermittent failures.

Reduce the case while preserving the failure point. Compare predictions from plausible causes. Change one input at a time. For example, compare adjacent and separated reuse of one evidence file. For a failed update, locate the last successful step before you attribute the failure to rollback.

Keep the original failing case. Add a regression at the decision that explains it and a nearby case that should succeed. Remove temporary instrumentation. Run both cases, the original scenario and the retained checks against the fix.

In a Defect review, distinguish the original failure from the proof about the new candidate. Keep the original bytes and revision. Supply distinct observations for the symptom, red reproduction, minimization, cause and regression. A tester verifies the candidate independently. Leave the decision to the human. If reproduction fails, identify the missing evidence and preserve the uncertainty.
