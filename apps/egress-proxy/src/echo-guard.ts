import { pendingPrefix } from "./credential-headers.ts";

/** One stream read for the needles, across however it was cut. */
function createMatcher(needles: readonly Buffer[], longest: number) {
  let carry = Buffer.alloc(0);
  const seen = {
    found: false,
    /** How many bytes at the stream's end could still become a needle. */
    pending: 0,
    feed(bytes: Uint8Array): void {
      if (bytes.byteLength === 0) return;
      const window = Buffer.concat([carry, bytes]);
      seen.found ||= needles.some((needle) => window.includes(needle));
      seen.pending = pendingPrefix(window, needles);
      // A copy: a view would keep the whole window alive.
      carry = Buffer.from(
        window.subarray(Math.max(0, window.byteLength - longest + 1)),
      );
    },
  };
  return seen;
}

/** The body's own bytes among the bytes about to be written. */
export type EchoBody = {
  /** How many bytes at the end of those are the body as framed. */
  framed: number;
  /** Each run of body bytes, and where it starts in the framed part. */
  runs: ReadonlyArray<{ at: number; data: Uint8Array }>;
};

const NO_BODY: EchoBody = { framed: 0, runs: [] };

/**
 * Keeps a key an answer echoes from reaching the client. The answer is read
 * twice: as the bytes that would be written, and as the body those frame, so
 * a key split across chunks is still seen. Bytes wait from the first one
 * that could begin a key in either reading, and none of a match is ever
 * handed on.
 */
export const ECHOED_KEY = "response echoed a key";

export function createEchoGuard(secrets: readonly string[]) {
  const needles = secrets.map((secret) => Buffer.from(secret, "utf8"));
  const longest = Math.max(...needles.map((needle) => needle.byteLength));
  const wire = createMatcher(needles, longest);
  const body = createMatcher(needles, longest);
  let held = Buffer.alloc(0);
  /** Bytes seen so far, handed on or held. */
  let seen = 0;
  /** Where each of the body's last bytes is among the bytes seen. */
  let places: number[] = [];
  return {
    /** A header line carrying a key, in its value or its name. */
    echoes: (line: Uint8Array): boolean => {
      const text = Buffer.from(line).toString("utf8").toLowerCase();
      return secrets.some((secret) => text.includes(secret.toLowerCase()));
    },
    /** `last`: the answer is over, so nothing is left to wait for. */
    release(
      bytes: Uint8Array,
      last: boolean,
      { framed, runs }: EchoBody = NO_BODY,
    ): { bytes: Uint8Array } | { error: string } {
      wire.feed(bytes);
      const start = seen + bytes.byteLength - framed;
      for (const { at, data } of runs) {
        body.feed(data);
        const from = Math.max(0, data.byteLength - longest + 1);
        for (let i = from; i < data.byteLength; i += 1) {
          places.push(start + at + i);
        }
        places = places.slice(Math.max(0, places.length - longest + 1));
      }
      seen += bytes.byteLength;
      if (wire.found || body.found) return { error: ECHOED_KEY };
      const all = Buffer.concat([held, bytes]);
      const fromBody =
        body.pending === 0 ? seen : (places[places.length - body.pending] ?? 0);
      const keep = last ? 0 : Math.max(wire.pending, seen - fromBody);
      const cut = all.byteLength - Math.min(keep, all.byteLength);
      held = Buffer.from(all.subarray(cut));
      return { bytes: all.subarray(0, cut) };
    },
  };
}
