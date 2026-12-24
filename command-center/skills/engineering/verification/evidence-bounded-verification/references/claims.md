# Claim and receipt decisions

## An assessment envelope

An envelope can retain: producer identity, source/config identities, original raw receipt, application requirements and acceptance results, missing evidence, assessment status and explanation. Keep original verdicts visible. A passing application demonstration must not rewrite a failing verifier receipt.

## Counterexamples

- A zero-finding lexical scan does not prove absence of effects through aliases or dynamic calls.
- A configured test command marked NotRun cannot become a passing command result.
- A source change after tests invalidates claims tied to the earlier source snapshot.
- A deterministic receipt is reproducible under its declared inputs; timestamps in an execution log can still vary.
- A frozen rule catalogue with zero admitted rules cannot support a claim that functional purity was enforced.
- A malformed/unavailable required input is not the same as an observed empty or inapplicable scope.
- A successful renderer does not imply admission: an isolated Weave 0.9.2 specimen rendered an imperative action in a convergent state block, while the separate source check rejected it with W0099. Establish the actual boundary for each producer instead of transferring that command's semantics to another tool.

## Replay and identity

Distinguish integrity verification, re-evaluation and resuming effects. An integrity check establishes a relation to recorded bytes. Re-evaluation runs the evaluator again. Resuming effects additionally needs the workflow's checkpoint and repetition semantics.

A version label alone cannot identify the computation behind a receipt or checkpoint. Record the relevant input closure, configuration, policy/profile implementation and producer identities. Preserve a stable logical identifier when the same obligation evolves, and a content digest when its bytes change. Reject or explicitly requalify reuse when a required identity changes; do not silently apply a checkpoint made by different code to new code.

## When a repair claims complete coverage

Trace a prior failure through the first check that rejected it. A missing input can stop validation before a rollback path runs. Inject a failure after publication to exercise cleanup. Inspect the surviving files and any recovery copy as well as the exit code.

For distinct evidence, try reuse after an intervening stage and after replacement of a failed test. For a replayable history, use an internally consistent chain with an invalid transition. An integrity failure alone cannot show that the transition rule ran.

## Qualification

Use known positive and negative specimens, incomplete-input cases, source/config drift and independent consumer execution where distribution is claimed. Retain actual command exits and output identities. A mutation survivor means this test set did not detect that change; it is not automatically an equivalent program. A checksum is not authentication against an actor able to rewrite both artifact and checksum.

Producer contracts are pinned in the repository source register. Inspect the current producer before using a documented historical lane.
