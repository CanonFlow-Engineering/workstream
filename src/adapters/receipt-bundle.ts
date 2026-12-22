import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isSha256 } from "../domain/canonical.js";
import { err } from "../domain/decode.js";
import { validateDecisionReceipt } from "../domain/receipt.js";
import type {
  DecisionReceipt,
  ReceiptEvidenceContent,
  Result,
} from "../domain/model.js";
import { hashCapabilities } from "./canonical.js";

const sortedNames = (path: string): string[] =>
  readdirSync(path).slice().sort();

export const verifyDecisionReceiptDirectory = (
  directory: string,
): Result<DecisionReceipt> => {
  try {
    const root = resolve(directory);
    const rootStats = lstatSync(root);
    if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
      return err("Receipt directory must be a real local directory.");
    }
    const expectedRoot = ["evidence", "receipt.json"].sort().join("\0");
    if (sortedNames(root).join("\0") !== expectedRoot) {
      return err("Receipt directory has missing or unexpected root entries.");
    }
    const evidenceDir = join(root, "evidence");
    const evidenceStats = lstatSync(evidenceDir);
    if (evidenceStats.isSymbolicLink() || !evidenceStats.isDirectory()) {
      return err("Receipt evidence directory is unsafe.");
    }
    const shaDir = join(evidenceDir, "sha256");
    if (
      existsSync(shaDir) &&
      sortedNames(evidenceDir).join("\0") === "sha256"
    ) {
      const shaStats = lstatSync(shaDir);
      if (shaStats.isSymbolicLink() || !shaStats.isDirectory()) {
        return err("Receipt sha256 directory is unsafe.");
      }
    } else {
      return err("Receipt evidence/sha256 directory is missing.");
    }
    const receiptPath = join(root, "receipt.json");
    const receiptStats = lstatSync(receiptPath);
    if (receiptStats.isSymbolicLink() || !receiptStats.isFile()) {
      return err("receipt.json must be a regular file.");
    }
    const names = sortedNames(shaDir);
    const contents: ReceiptEvidenceContent[] = names.map((name) => {
      if (!isSha256(name)) {
        throw new Error(`Unexpected evidence file name: ${name}.`);
      }
      const path = join(shaDir, name);
      const stats = lstatSync(path);
      if (stats.isSymbolicLink() || !stats.isFile()) {
        throw new Error(`Evidence ${name} must be a regular file.`);
      }
      return { sha256: name, content: readFileSync(path) };
    });
    const parsed: unknown = JSON.parse(readFileSync(receiptPath, "utf8"));
    return validateDecisionReceipt(parsed, contents, hashCapabilities);
  } catch (error) {
    return err(error instanceof Error ? error.message : String(error));
  }
};
