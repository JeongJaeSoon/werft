import { createHash } from "node:crypto";

/**
 * What a launched resource is labelled with so a later pass can tell which
 * credential it holds without reading the credential: a digest of the hash
 * the registry stores, so the registry can compute it from its own column
 * and the label is never the column's lookup key itself. Labels are readable
 * by anyone on the daemon; this reveals nothing the plaintext env var next
 * to it does not already.
 */
export function launchNonceFingerprint(nonceHash: Uint8Array): string {
  return createHash("sha256").update(nonceHash).digest("hex");
}
