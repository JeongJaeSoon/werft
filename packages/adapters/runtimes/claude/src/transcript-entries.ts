import { createHash } from "node:crypto";
import { canonicalJsonOfJson } from "@werft-ai/contracts";
import type { TranscriptEntry } from "@werft-ai/runtime-core";

const NEWLINE = 0x0a;
const LINE_BREAK = new Uint8Array([NEWLINE]);

export function parseEntries(bytes: Uint8Array): TranscriptEntry[] {
  return new TextDecoder()
    .decode(bytes)
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as TranscriptEntry);
}

/** Parts as one, each ending its last line. */
export function backToBack(bodies: readonly Uint8Array[]): Uint8Array {
  return Buffer.concat(
    bodies.flatMap((body) =>
      body.byteLength === 0 || body[body.byteLength - 1] === NEWLINE
        ? [body]
        : [body, LINE_BREAK],
    ),
  );
}

export function deduplicate(
  entries: readonly TranscriptEntry[],
): TranscriptEntry[] {
  return deduplicator()(entries);
}

/**
 * Deduplication across calls, for a transcript fed in part by part. Each
 * uuid is remembered by the digest of its body rather than the body itself,
 * in canonical form: key order is not meaningful in JSON.
 */
export function deduplicator(): (
  entries: readonly TranscriptEntry[],
) => TranscriptEntry[] {
  const seen = new Map<string, string>();
  return (entries) =>
    entries.filter((entry) => {
      if (typeof entry.uuid !== "string") return true;
      const encoded = createHash("sha256")
        .update(canonicalJsonOfJson(entry))
        .digest("hex");
      const previous = seen.get(entry.uuid);
      if (previous !== undefined) {
        if (previous !== encoded) {
          throw new Error(`Conflicting transcript entry uuid: ${entry.uuid}`);
        }
        return false;
      }
      seen.set(entry.uuid, encoded);
      return true;
    });
}
