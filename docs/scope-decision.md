# Scope decision: narrow Workstream to the human gate ledger

## Human decision

- Decision: **Change**.
- Decision owner: Arun, human owner of the repository.
- Date of direction: 2026-12-22 (Asia/Calcutta local client date).
- Explicit owner instruction: "Tone it down — do not scrap the repo, and do not build M3 ok do this and squash push".

This document records the human direction given directly to the implementing session. It is not an automated blinded-trial result. No human trial receipt was fabricated.

## Decisions recorded with this direction

1. Keep the repository and retain the local human gate ledger, content-addressed evidence store, event chain, verified export/import, and independent installed-package tests.
2. Remove Compass, `VISION.md`, ideas, assumptions, trade-offs, product decisions, milestones, Shape briefs, Launch Readiness, and Outcome Reviews from the v0.2 core. Keep the pre-reset baseline at local tag `archive/m2c-75c6614` (commit `75c6614`).
3. Do not build an M3 milestone. Keep package version `0.0.0` unpublished until a separate human release decision.
4. Decouple the previous README rule that tied one Keep/Change/Stop decision across Workstream, ONDCFlow, and an Assay project. Those three projects occupy different layers. This decision governs Workstream only. Owners of ONDCFlow and the chosen Assay project record their own Keep, Change, or Stop decisions separately.
5. Replace the M2C redacted Handoff Pack with a self-contained Decision Receipt bundle that includes completed gate decisions, candidate binding, and evidence bytes, and verifies offline through the shared domain reducer.
6. Defer CanonForge `CF-054` and Engineering Playbook machine consumers until Workstream completes a real dogfooding pilot and an authenticated target decision design. The current local gate is trusted-local evidence and cannot satisfy target-side multi-user authentication by itself.

## Command-center direction: 2026-12-24

The human owner subsequently authorized an F# deterministic workflow kernel, aggressive skill distillation, reuse of applicable external systems, Forgejo implementation tracking, and a portable skill catalog with a Forgejo Action.

This direction permits the tracked WP1 and WP2 work packages. WP1 adds the F# Change, Defect, and Rule-Admission evidence kernel and offline receipt preview. WP2 adds the self-contained curated skill distribution and command-center Action. The TypeScript v0.2 package remains the production reference until complete parity and independent review support a separate cutover decision.

The work does not authorize merge, GitHub publication, release, deployment, remote agent-directory mutation, or acceptance of a human gate. Independent Gemini and Codex reviews are requested for the candidate; their findings remain advisory until the established human review process records a decision.

## Superseded validation blocker

The pre-reset README stated that the M2C screen could not run its prescribed blinded trial and blocked later milestones on a joint three-project decision. This human scope decision retires that M2C product direction and its joint gate. It replaces them with a narrow product hypothesis: a standalone, candidate-bound human gate receipt is useful alongside Forgejo review and Assay receipts. The dogfooding pilot in the next phase tests that hypothesis.
