# Release instructions

Workstream has no publication automation. Package version remains `0.0.0` and unpublished until a human owner makes a separate release decision after dogfooding.

Before any future publication decision, a human reviews:

1. The packed tarball file list and checksums (`npm pack --dry-run` and a fresh tarball hash).
2. An independent installed-package test result from the exact tarball bytes (`npm run test:independent`).
3. The authoritative TypeScriptAssay and STEAssay receipts from the exact commit.
4. The HTML5Assay chain result with its `cantTell` and `Inconclusive` items retained.
5. The list of open limitations, including actor labels not being authentication and unkeyed hash chains.

No agent may publish to a registry, create remote tags or releases, or deploy. Any GitHub push uses only an explicitly authorized single clean squashed commit on top of the current `origin/main` with no generated outputs.
