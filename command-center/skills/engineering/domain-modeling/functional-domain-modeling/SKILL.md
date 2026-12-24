---
name: functional-domain-modeling
description: "Design domain types, invariants, workflows, and boundary mappings from business requirements."
---

# Functional domain modelling

Collect the named workflow, terminology, actors, accepted/rejected outcomes and examples. Separate confirmed requirements from assumptions. Use the business vocabulary rather than persistence-table structure as the domain model.

Define constrained values through checked construction. Model state-specific data with alternatives so operations require the state they can act on. A collection's non-emptiness, a money amount's currency and a date range's ordering need explicit construction rules, not just suggestive names.

Write transition signatures and a few concrete cases before implementation. Keep expected business rejection separate from unavailable infrastructure. Decide which failures accumulate (independent field validation) and which short-circuit (a workflow step that needs a prior result).

For a workflow, distinguish the identity of the subject from the start of its current review. Ask what survives a return to the same revision. If an update invalidates observations, test A → B → A and a repeated A. Preserve history while checking that only eligible observations satisfy the next decision.

Map untrusted DTOs to domain values once at the boundary; retain useful field-level diagnostics. Domain functions return values/events; application functions own transactions and call adapters. Function dependencies and small interfaces are both valid seams when they match the host framework.

Test forbidden and permitted transitions, arithmetic/rounding bounds, deterministic time and idempotency where effects repeat. Preserve the distinction between model correctness and real adapter integration. Produce a compact glossary, types, workflow and unresolved decisions; do not add mandatory approval pauses unless the user requested design approval.
