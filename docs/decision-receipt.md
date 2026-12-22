# Decision Receipt

A Decision Receipt is a self-contained bundle proving that a terminal human gate decision exists in a self-consistent ledger chain bound to a candidate.

## Export and verify

Run export against the source ledger:

```sh
workstream receipt export <work-id> <new-or-empty-directory> [--root <ledger-path>]
```

Run verification anywhere, including on a machine that has no Workstream database:

```sh
workstream receipt verify <directory>
```

`receipt verify` exits with status `0` and prints JSON containing `valid: true`, `workId`, `status`, `decision`, `candidate`, and `receiptSha256` when valid. It exits with status `1` and prints `valid: false` with `errors` when invalid. Verification never creates `.workstream` state.

Receipt export works for `accepted`, `rejected`, and `stopped` work items because `gateDecision` is populated for all three terminal states. A consumer checking approval must check `work.status === "accepted"`, `work.gateDecision.decision === "accept"`, and the exact `candidate` values, not merely that the receipt is valid.

## Privacy and redacted sharing

Unlike the retired M2C Handoff Pack, a Decision Receipt includes the raw bytes of the mandate, attachments, test result, and Judge result. This is what lets a third party verify evidence content hashes offline.

Inspect evidence files before attaching a receipt bundle to an issue, pull request, or external ticket. If evidence logs contain internal paths, user data, or secrets, do not attach the bundle. Instead share:

- the `receiptSha256` and `candidate` printed at export; and
- a redacted reviewer note linking the local verification run.

## Relationship to Forgejo, Assay, and Hallmark

A Decision Receipt is evidence for a human or platform gate, not execution permission. It records:

- which candidate commit and optional artifact digest were reviewed;
- which mandate, test evidence, and Judge evidence hashes backed the decision;
- what terminal decision the ledger attributes to a `human:<id>` label; and
- the ledger's fixed limitation strings.

It does not authenticate the approver to an external system. CanonForge `CF-054` or any future Hallmark consumer must enforce its own target-side identity, authorization, policy, target, and expiry checks. A matching `human:owner` string in a Workstream bundle is never sufficient target authentication on its own. Signed decisions or Forgejo-anchored approval digests are a separate future milestone only after dogfooding proves the receipt format useful.
