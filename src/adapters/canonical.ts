import { createHash } from "node:crypto";
import type { HashCapabilities } from "../domain/model.js";

export { canonicalJson, isSha256 } from "../domain/canonical.js";

export const sha256 = (value: string | Uint8Array): string =>
  createHash("sha256").update(value).digest("hex");

export const hashCapabilities: HashCapabilities = {
  hashText: (text) => sha256(text),
  hashBytes: (bytes) => sha256(bytes),
};
