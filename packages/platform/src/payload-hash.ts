import { createHash } from "node:crypto";

// Not contracts' canonicalJson: stored idempotency hashes were made by this
// one, which keeps what canonicalJson refuses (undefined, -0, array holes).
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          canonicalize((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

/** The hash an Idempotency-Key's payload is compared by on a repeat. */
export function payloadHash(payload: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(payload)), "utf8")
    .digest("hex");
}
