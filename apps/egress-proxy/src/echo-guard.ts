import { pendingPrefix } from "./credential-headers.ts";

/** One stream read for the needles, across however it was cut. */
function createMatcher(needles: readonly Buffer[]) {
  const longest = Math.max(...needles.map((needle) => needle.byteLength));
  let carry = Buffer.alloc(0);
  const seen = {
    found: false,
    /** The stream's tail could still become a needle. */
    pending: false,
    feed(bytes: Uint8Array): void {
      if (bytes.byteLength === 0) return;
      const window = Buffer.concat([carry, bytes]);
      seen.found ||= needles.some((needle) => window.includes(needle));
      seen.pending = pendingPrefix(window, needles) > 0;
      carry = window.subarray(Math.max(0, window.byteLength - longest + 1));
    },
  };
  return seen;
}

/**
 * Keeps a key an answer echoes from reaching the client. The answer is read
 * twice: as the bytes that would be written, and as the body those frame, so
 * a key split across chunks is still seen. Bytes wait while either could end
 * in the start of a key, and none of a match is ever handed on.
 */
export function createEchoGuard(secrets: readonly string[]) {
  const needles = secrets.map((secret) => Buffer.from(secret, "utf8"));
  const wire = createMatcher(needles);
  const body = createMatcher(needles);
  let held: Uint8Array[] = [];
  return {
    /** A header line carrying a key, in its value or its name. */
    echoes: (line: Uint8Array): boolean => {
      const text = Buffer.from(line).toString("utf8").toLowerCase();
      return secrets.some((secret) => text.includes(secret.toLowerCase()));
    },
    body: body.feed,
    /** `last`: the answer is over, so nothing is left to wait for. */
    release(
      bytes: Uint8Array,
      last: boolean,
    ): { bytes: Uint8Array } | { error: string } {
      wire.feed(bytes);
      if (wire.found || body.found) return { error: "response echoed a key" };
      held.push(bytes);
      if (!last && (wire.pending || body.pending)) {
        return { bytes: new Uint8Array(0) };
      }
      const out = Buffer.concat(held);
      held = [];
      return { bytes: out };
    },
  };
}
