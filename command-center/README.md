# Workstream command center

This directory is the portable WP2 skill and workflow distribution. A Workstream clone contains every curated skill, the installer, workflow identities, composite Action, and SHA-256 manifest. The host CanonFlow skills checkout is needed only when synchronizing upstream-owned skills.

## Curated skills

- `workstream`
- `functional-domain-modeling`
- `defect-diagnosis`
- `candidate-review`
- `evidence-bounded-verification`
- `stylish-fsharp`
- `controlled-technical-writing`
- `workflow-retrospective`

Four skills are owned by this command-center distribution. Four carry `sourcePath` values that identify their upstream CanonFlow skill. `catalog.json` records the upstream revision and exact file hashes, including any upstream working-tree content at synchronization time.

## Workflow examples

The installer help lists `change/1`, `defect/1` and `rule-admission/1`. Each entry in `workflows.json` shows a reviewed acceptance path for the F# preview. The human creates the work and issues the mandate. The architect claims the work before anyone records profile evidence. Review depends on policy. A human can also reject or stop active work.

Use the TypeScript v0.2 ledger for a formal run. It requires a Judge pass before acceptance. An agent can prepare evidence. Only a human can issue the mandate and decide the gate.

## Offline workspace installation

Python 3.10 or later is the only installer requirement. Use a dedicated explicit workspace destination.

```sh
python3 command-center/installer.py validate
python3 command-center/installer.py list
python3 command-center/installer.py install --all --dest /path/to/workspace/.workstream/skills
python3 command-center/installer.py verify --all --dest /path/to/workspace/.workstream/skills
```

Install selected skills by repeating `--skill <name>` or select a category with `--category <path>`. Installation flattens category directories and preserves local references. It rejects path escape, symlinks, broken local links, unexpected bytes, existing target skills, and partial publication.

## Upstream synchronization

Synchronization is a development operation, not an installation prerequisite.

```sh
python3 command-center/installer.py sync --source /path/to/CanonFlowFoundation/skills
python3 command-center/installer.py sync --source /path/to/CanonFlowFoundation/skills --update
```

The first form lists files added, removed or changed inside the four mirrored skills. A missing source skill stops synchronization. New upstream skills need an explicit selection decision. Use a clean source revision for handoff and compare the recorded hashes to that commit.

The update checks the current catalog and upstream bytes. It stages each mirror and checks it against the input inventory. A failure before the swap leaves the original in place. If publication fails, the installer attempts to restore the original. A cleanup error after validation leaves the new catalog in place. The remaining backup can be incomplete.

If a competing directory prevents restoration, the installer leaves it alone and reports the path to the original backup. The swap uses two renames. An interruption between them can leave a backup with no live catalog. Use an idle workspace. Inspect and validate any recovery copy before restoring it. Review the diff and repeat the tests.

Use a direct directory path for both source and destination. Parent traversal and linked ancestors fail validation. The installer checks the staged files against the manifest before it publishes a skill. Local Python caches in the installer module stay outside the distribution. Skill directories must contain only listed resources.

## Forgejo Action

`action.yml` is a composite Action that validates the repository-contained catalog and installs and verifies an explicit workspace destination. `.forgejo/workflows/command-center.yml` exercises this distribution on Forgejo with read-only repository permissions. Staging skills in a CI workspace is verification, not authorization to mutate a developer's global agent directories or deploy to an external target.
