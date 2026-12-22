import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { isSha256 } from "../domain/canonical.js";
import type { EvidenceMeta } from "../domain/model.js";
import { sha256 } from "./canonical.js";

export const evidenceDirectoryPath = (root: string): string =>
  join(root, ".workstream", "evidence", "sha256");

export const evidenceFilePath = (root: string, hash: string): string => {
  if (!isSha256(hash)) {
    throw new Error("Evidence hash must be a lowercase SHA-256 digest.");
  }
  return join(evidenceDirectoryPath(root), hash);
};

export const storeEvidenceFile = (
  root: string,
  content: Uint8Array,
): { readonly meta: EvidenceMeta; readonly created: boolean } => {
  mkdirSync(evidenceDirectoryPath(root), { recursive: true });
  const digest = sha256(content);
  const target = evidenceFilePath(root, digest);
  if (existsSync(target)) {
    readEvidenceFileVerified(root, digest, content.length);
    return { meta: { sha256: digest, bytes: content.length }, created: false };
  }
  const temporary = `${target}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  writeFileSync(temporary, content, { flag: "wx" });
  renameSync(temporary, target);
  return { meta: { sha256: digest, bytes: content.length }, created: true };
};

export const readEvidenceFile = (root: string, hash: string): Uint8Array => {
  const target = evidenceFilePath(root, hash);
  const stats = lstatSync(target);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`Evidence ${hash} is not a regular local file.`);
  }
  return readFileSync(target);
};

export const readEvidenceFileVerified = (
  root: string,
  hash: string,
  expectedBytes: number,
): Uint8Array => {
  const content = readEvidenceFile(root, hash);
  if (content.length !== expectedBytes || sha256(content) !== hash) {
    throw new Error(`Evidence ${hash} bytes do not match its digest.`);
  }
  return content;
};

export const evidenceFileError = (
  root: string,
  hash: string,
  expectedBytes: number,
): string | null => {
  try {
    readEvidenceFileVerified(root, hash, expectedBytes);
    return null;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return detail.replaceAll(root, "<local>");
  }
};

export const removeCreatedEvidenceFile = (root: string, hash: string): void => {
  const target = evidenceFilePath(root, hash);
  if (existsSync(target)) {
    unlinkSync(target);
  }
};
