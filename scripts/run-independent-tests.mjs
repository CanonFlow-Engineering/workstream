import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const pinnedNode = resolve(root, "node_modules/node/bin/node");
const pinnedBinDir = join(root, "node_modules/node/bin");

const npmCandidates = [
  process.env.npm_execpath ?? "",
  resolve(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js"),
  resolve(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"),
];
const npmCli =
  npmCandidates.find(
    (candidate) => candidate.endsWith(".js") && existsSync(candidate),
  ) ?? "";

if (!existsSync(pinnedNode) || npmCli === "") {
  process.stderr.write(
    "Pinned Node 24 binary or npm CLI script is missing. Run npm ci first.\n",
  );
  process.exit(2);
}

const env = {
  ...process.env,
  PATH: `${pinnedBinDir}${delimiter}${process.env.PATH ?? ""}`,
};

const work = mkdtempSync(join(tmpdir(), "workstream-independent-run-"));
try {
  const pack = spawnSync(
    pinnedNode,
    [npmCli, "pack", "--pack-destination", work],
    {
      cwd: root,
      env,
      encoding: "utf8",
    },
  );
  if (pack.status !== 0) {
    process.stderr.write(pack.stderr || pack.stdout || "npm pack failed.\n");
    process.exit(pack.status ?? 1);
  }
  const tarballName = pack.stdout.trim().split("\n").at(-1);
  if (!tarballName || !tarballName.endsWith(".tgz")) {
    process.stderr.write(`Unexpected npm pack output: ${pack.stdout}\n`);
    process.exit(2);
  }
  const tarball = join(work, tarballName);
  const testRun = spawnSync(
    pinnedNode,
    ["--test", "verification/independent/installed-package.test.mjs"],
    {
      cwd: root,
      stdio: "inherit",
      env: {
        ...env,
        WORKSTREAM_TARBALL: tarball,
        WORKSTREAM_NODE: pinnedNode,
        WORKSTREAM_NPM_CLI: npmCli,
      },
    },
  );
  process.exitCode = testRun.status ?? 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
