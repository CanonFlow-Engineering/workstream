---
name: workstream
description: "Route a CanonFlow engineering task through Workstream profiles, candidate evidence, human gates, and offline receipts."
---

# Workstream command center

Start with the requested outcome, repository, candidate and authority. For a review or a plan, deliver that result without changing the ledger. Use existing Forgejo issues to recover the requirements. Draft changes locally unless the owner authorizes posting.

For a formal run, the human creates the work item and issues the mandate. Check the scope and candidate before claiming work as the architect. Never issue a mandate or record a human decision as an agent.

Choose the applicable contract.

- The TypeScript v0.2 ledger requires an independent test pass and a current Judge pass before human acceptance.
- The F# preview provides three example histories. Use `change/1` for an agreed behavior change, `defect/1` for a reproduced failure and `rule-admission/1` for a proposed verifier rule. Its CLI can demonstrate and verify receipts. It cannot run a live project.

For an F# change, name one observable result and the prior behavior to retain. For a defect, retain the symptom, failing case, smaller case, cause and regression. For a rule, retain scope and specimens, then separate clean, mutated, restored and packaged consumer results. A human owns rule admission.

After a candidate update, require fresh observations even when the revision returns to an earlier value. Keep Standards and Spec separate. Follow the review policy. An LLM cannot fill the independent reviewer role.

Hand off the exact revision, commands, exits, raw evidence and open findings. Keep the human decision pending until the owner acts. Verify an exported receipt offline. A local decision grants no merge, publication or deployment authority.
