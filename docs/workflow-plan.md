# Workstream pilot plan

## Decision to test

Can a second person reconstruct a repair decision from the issue, the exact revision and the retained evidence without asking the author for missing context?

Use one owner-selected defect. The proposed pilot tracks a repair to the F# preview in the TypeScript ledger. In the preview, an old attachment could satisfy the gate again after a return to a prior candidate. The owner must authorize the pilot and issue the mandate. The synthetic examples exercise the mechanics only.

## Choose the workflow

| Request        | First action                                                 | Required evidence                                                                    | Stop condition                                                                    |
| -------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Review or plan | Read the mandate or issue and pin the revision.              | Standards and Spec findings, or a plan with open decisions.                          | Deliver the requested review or plan. Leave the ledger unchanged.                 |
| Change         | Agree on one observable result and one behavior to preserve. | A passing example, a rejection case and retained behavior.                           | An independent tester can repeat the result.                                      |
| Defect         | Reproduce the exact failure before repair.                   | Symptom, red reproduction, smaller case, demonstrated cause and regression.          | The original failure and a neighboring valid case both have the expected outcome. |
| Rule Admission | Name the rule, scope, exceptions and limits.                 | Specimens, clean pass, deliberate failure, restored pass and packaged consumer pass. | A human reviews the rule under the producer's admission policy.                   |

## Run one defect pilot

1. **Owner** — Select the issue. Record the original revision, expected behavior, scope and exclusions. Create the item in the TypeScript ledger and issue the mandate. An issue alone grants no authority to claim work.
2. **Architect** — Check the mandate and claim the item. Keep the original failing case. In the F# tests, return from A to B to A without a fresh attachment and again with a fresh attachment. Keep the failing history and the repaired candidate separate.
3. **Tester** — Verify the exact repair independently. Record the command, exit, environment, input identities and raw result for each check. Keep build, behavior, Assay and offline verification separate. Run both live and replay cases. Include an intact event chain with an invalid transition.
4. **Reviewer** — Compare the repair to the issue and the project rules separately. Record each finding against the revision it concerns. Preserve open objections even if the test suite passes. Follow the [Judge protocol](judge-protocol.md) for the TypeScript ledger.
5. **Owner** — Read the findings. Decide whether to accept, reject or stop. Only the owner records the gate. After a candidate update, obtain fresh evidence before acceptance.
6. **Second reader** — After a terminal decision, verify the [Decision Receipt](decision-receipt.md) offline. Recover the candidate, decision, evidence and limitations without consulting the author. Record any missing link and the time needed.

## Keep the two contracts separate

The TypeScript v0.2 ledger requires a current independent test pass and a Judge pass for acceptance. Use its [CLI reference](cli-reference.md) for the formal run. A Judge result cannot grant release authority.

The [F# preview](fsharp-kernel.md) demonstrates a synthetic Change receipt. Its tests exercise Change, Defect and Rule Admission. Its review requirement comes from policy. An LLM cannot satisfy independent review. The preview has no live project store. Its evidence bytes alone cannot prove a producer verdict.

Forgejo holds the issue, dependencies and review history. Workstream checks candidate transitions. Each Assay checks its technical scope. Add judgment guidance to the smallest relevant skill.

## Decide after the run

Record the revision, repeatable commands, missing evidence, duplicate entry time and reviewer questions. Keep the process if a second reader reconstructs the decision and every required artifact without help. Change the step that caused a missed fact. Stop expansion if the receipt adds no information or a second reader cannot verify it.

Defer a production migration, automated ticket routing, rule admission and service integration. Each requires its own decision. The pilot grants no publication or deployment authority.
