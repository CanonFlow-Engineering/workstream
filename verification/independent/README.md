# Independent installed-package verification

This suite imports no candidate source file, private helper, or candidate hash function. It installs a packed tarball offline into a fresh consumer directory and exercises only the installed package and CLI.

Preferred run from the repository root after `npm ci`:

```sh
npm run test:independent
```

Manual run after `npm pack`:

```sh
WORKSTREAM_TARBALL="$PWD/canonflow-workstream-0.0.0.tgz" \
WORKSTREAM_NPM_CLI="<path-to-npm-cli.js>" \
WORKSTREAM_NODE="$PWD/node_modules/node/bin/node" \
"$PWD/node_modules/node/bin/node" --test verification/independent/installed-package.test.mjs
```

The suite is excluded from the published package (`files` in `package.json` includes only `dist`, `README.md`, `LICENSE`, and `AGENTS.md`). It never alters candidate source files.
