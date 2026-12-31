import { createHash } from "node:crypto";
import { canonicalJson } from "./canonical-json.ts";

/**
 * Over the arguments the engine will act on, before any redaction: an
 * approval is for exactly these, and a display copy cannot tell apart two
 * calls that differ only in a redacted value. Throws for arguments that are
 * not JSON.
 */
export function approvalInputHash(tool: string, input: unknown): string {
  return createHash("sha256")
    .update(canonicalJson({ tool, input }))
    .digest("hex");
}
