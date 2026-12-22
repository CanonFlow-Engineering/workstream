#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseActor, WorkstreamStore } from "./adapters/workstream-store.js";
import { verifyDecisionReceiptDirectory } from "./adapters/receipt-bundle.js";
import { startLocalServer } from "./server.js";
import {
  candidateFromUnknown,
  gateDecisionFromUnknown,
  judgeVerdictFromUnknown,
  testVerdictFromUnknown,
} from "./domain/decode.js";
import type {
  Actor,
  Candidate,
  GateDecision,
  JudgeVerdict,
  Result,
  TestVerdict,
} from "./domain/model.js";

const help = readFileSync(new URL("./cli-help.md", import.meta.url), "utf8");

interface ParsedArguments {
  readonly positional: readonly string[];
  readonly root: string;
  readonly port: number;
  readonly actor: Actor | null;
  readonly artifact: string | null;
  readonly project: string | null;
  readonly status: string | null;
}

const unwrap = <T>(result: Result<T>): T => {
  if (result.kind === "error") throw new Error(result.message);
  return result.value;
};

const optionValue = (
  args: readonly string[],
  option: string,
): string | null => {
  const index = args.indexOf(option);
  if (index < 0) return null;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${option} requires a value.`);
  }
  return value;
};

const parseArguments = (args: readonly string[]): ParsedArguments => {
  const valueOptions = [
    "--root",
    "--actor",
    "--port",
    "--artifact",
    "--project",
    "--status",
  ];
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const item = args[index];
    if (item === undefined) continue;
    if (valueOptions.includes(item)) {
      optionValue(args, item);
      index += 1;
      continue;
    }
    if (item.startsWith("--")) {
      throw new Error(`Unknown option ${item}.`);
    }
    positional.push(item);
  }
  const root = optionValue(args, "--root") ?? ".";
  const portText = optionValue(args, "--port");
  const port = portText === null ? 3210 : Number(portText);
  const actorText = optionValue(args, "--actor");
  return {
    positional,
    root: resolve(root),
    port,
    actor: actorText === null ? null : parseActor(actorText),
    artifact: optionValue(args, "--artifact"),
    project: optionValue(args, "--project"),
    status: optionValue(args, "--status"),
  };
};

const requireActor = (actor: Actor | null): Actor => {
  if (actor === null) {
    throw new Error("--actor kind:id is required for this command.");
  }
  return actor;
};

const arg = (
  positional: readonly string[],
  index: number,
  label: string,
): string => {
  const value = positional[index];
  if (value === undefined || value.length === 0) {
    throw new Error(`${label} is required.`);
  }
  return value;
};

const candidateInput = (
  repository: string,
  commit: string,
  artifact: string | null,
): Candidate =>
  unwrap(
    candidateFromUnknown({ repository, commit, artifactSha256: artifact }),
  );

const printJson = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
};

const runWithStore = (
  root: string,
  action: (store: WorkstreamStore) => void,
): void => {
  const store = new WorkstreamStore(root);
  try {
    action(store);
  } finally {
    store.close();
  }
};

const execute = (args: readonly string[]): void => {
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    process.stdout.write(help);
    return;
  }
  const parsed = parseArguments(args);
  const pos = parsed.positional;
  const command = arg(pos, 0, "command");

  if (command === "serve") {
    const server = startLocalServer(parsed.root, parsed.port, (address) => {
      process.stdout.write(`Workstream read-only board: ${address}\n`);
    });
    process.on("SIGINT", () => {
      server.close(() => {
        process.exitCode = 0;
      });
    });
    return;
  }

  if (command === "receipt" && pos[1] === "verify") {
    const result = verifyDecisionReceiptDirectory(
      arg(pos, 2, "receipt directory"),
    );
    if (result.kind === "ok") {
      printJson({
        valid: true,
        workId: result.value.work.id,
        status: result.value.work.status,
        decision: result.value.work.gateDecision?.decision ?? null,
        candidate: result.value.work.candidate,
        receiptSha256: result.value.receiptSha256,
      });
      return;
    }
    printJson({ valid: false, errors: [result.message] });
    process.exitCode = 1;
    return;
  }

  runWithStore(parsed.root, (store) => {
    switch (command) {
      case "init": {
        printJson(store.initialize(requireActor(parsed.actor)));
        return;
      }
      case "project": {
        if (pos[1] !== "create") throw new Error("Use project create.");
        printJson(
          store.createProject(
            requireActor(parsed.actor),
            arg(pos, 2, "project-id"),
            arg(pos, 3, "name"),
            pos[4] ?? "",
          ),
        );
        return;
      }
      case "work": {
        const action = pos[1];
        if (action === "create") {
          printJson(
            store.createWork(
              requireActor(parsed.actor),
              arg(pos, 3, "work-id"),
              arg(pos, 2, "project-id"),
              arg(pos, 4, "title"),
              candidateInput(
                arg(pos, 5, "repository"),
                arg(pos, 6, "commit"),
                parsed.artifact,
              ),
            ),
          );
          return;
        }
        if (action === "claim") {
          printJson(
            store.claimWork(requireActor(parsed.actor), arg(pos, 2, "work-id")),
          );
          return;
        }
        if (action === "show") {
          const work = store.work(arg(pos, 2, "work-id"));
          if (work === null) throw new Error("Work item not found.");
          printJson({ work, evidence: store.workEvidence(work.id) });
          return;
        }
        if (action === "list") {
          printJson(
            store
              .workItems(parsed.project ?? undefined)
              .filter(
                (item) =>
                  parsed.status === null || item.status === parsed.status,
              ),
          );
          return;
        }
        if (action === "queue") {
          printJson(store.queue());
          return;
        }
        throw new Error("Use work create, claim, show, list, or queue.");
      }
      case "mandate": {
        if (pos[1] !== "issue") throw new Error("Use mandate issue.");
        const file = resolve(arg(pos, 3, "mandate-file"));
        printJson(
          store.issueMandate(
            requireActor(parsed.actor),
            arg(pos, 2, "work-id"),
            readFileSync(file),
          ),
        );
        return;
      }
      case "candidate": {
        if (pos[1] !== "update") throw new Error("Use candidate update.");
        printJson(
          store.updateCandidate(
            requireActor(parsed.actor),
            arg(pos, 2, "work-id"),
            candidateInput(
              arg(pos, 3, "repository"),
              arg(pos, 4, "commit"),
              parsed.artifact,
            ),
          ),
        );
        return;
      }
      case "evidence": {
        if (pos[1] !== "attach") throw new Error("Use evidence attach.");
        const file = resolve(arg(pos, 4, "evidence file"));
        printJson(
          store.attachEvidence(
            requireActor(parsed.actor),
            arg(pos, 2, "work-id"),
            arg(pos, 3, "kind"),
            readFileSync(file),
          ),
        );
        return;
      }
      case "test": {
        if (pos[1] !== "record") throw new Error("Use test record.");
        const verdict: TestVerdict = unwrap(testVerdictFromUnknown(pos[3]));
        const file = resolve(arg(pos, 4, "evidence file"));
        printJson(
          store.recordTest(
            requireActor(parsed.actor),
            arg(pos, 2, "work-id"),
            verdict,
            readFileSync(file),
          ),
        );
        return;
      }
      case "judge": {
        if (pos[1] !== "record") throw new Error("Use judge record.");
        const verdict: JudgeVerdict = unwrap(judgeVerdictFromUnknown(pos[3]));
        const file = resolve(arg(pos, 4, "evidence file"));
        printJson(
          store.recordJudge(
            requireActor(parsed.actor),
            arg(pos, 2, "work-id"),
            verdict,
            readFileSync(file),
          ),
        );
        return;
      }
      case "gate": {
        if (pos[1] !== "decide") throw new Error("Use gate decide.");
        const decision: GateDecision = unwrap(gateDecisionFromUnknown(pos[3]));
        printJson(
          store.decideGate(
            requireActor(parsed.actor),
            arg(pos, 2, "work-id"),
            decision,
          ),
        );
        return;
      }
      case "activity": {
        printJson(store.activity(pos[1]));
        return;
      }
      case "audit": {
        printJson(store.audit(parsed.project));
        return;
      }
      case "verify": {
        const report = store.verify();
        printJson(report);
        if (!report.valid) process.exitCode = 1;
        return;
      }
      case "export": {
        printJson(store.exportBundle(arg(pos, 1, "bundle directory")));
        return;
      }
      case "import": {
        printJson(store.importBundle(arg(pos, 1, "bundle directory")));
        return;
      }
      case "receipt": {
        if (pos[1] !== "export") throw new Error("Use receipt export.");
        const receipt = store.exportDecisionReceipt(
          arg(pos, 2, "work-id"),
          arg(pos, 3, "directory"),
        );
        printJson({
          workId: receipt.work.id,
          decision: receipt.work.gateDecision?.decision ?? null,
          candidate: receipt.work.candidate,
          receiptSha256: receipt.receiptSha256,
        });
        return;
      }
      default:
        throw new Error(`Unknown command ${command}. Run workstream --help.`);
    }
  });
};

try {
  execute(process.argv.slice(2));
} catch (error) {
  process.stderr.write(
    `error: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
