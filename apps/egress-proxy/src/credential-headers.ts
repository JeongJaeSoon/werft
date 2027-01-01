import { WERFT_ERROR_HEADER } from "@werft-ai/contracts/agent-error";
import { UPSTREAM_UNREACHED_HEADER } from "./credential-constants.ts";
import type { EgressGrant } from "./credential-grant.ts";

/**
 * What of an S3 request the authorizer is shown, to judge and sign: the
 * standard headers that change what S3 does, and every `x-amz-` header but
 * the ones a signature is made of, which it replaces. The rest (the SDK's
 * user agent and invocation ids) is dropped. The authorizer refuses any
 * header it does not know, so a copy source or an Object Lock header is a
 * refusal, not a header quietly lost on the way.
 */
const OBJECT_REQUEST_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "content-md5",
  "content-type",
  "if-match",
  "if-modified-since",
  "if-none-match",
  "if-unmodified-since",
  "range",
]);
const SIGNATURE_HEADERS = new Set([
  "x-amz-content-sha256",
  "x-amz-date",
  "x-amz-security-token",
  "x-amz-user-agent",
]);

type ObjectRequest = {
  method: string;
  target: string;
  headers: Array<[string, string]>;
};

export function objectRequestOf(
  method: string,
  target: string,
  incoming: Headers,
): ObjectRequest {
  const headers: Array<[string, string]> = [];
  incoming.forEach((value, name) => {
    if (
      OBJECT_REQUEST_HEADERS.has(name) ||
      (name.startsWith("x-amz-") && !SIGNATURE_HEADERS.has(name))
    ) {
      headers.push([name, value]);
    }
  });
  return { method, target, headers };
}

/**
 * The credentials in an object store grant, for the echo checks: the API's
 * access key id inside the signature, and a session token if it signs with
 * one. The rest of what it adds (a date, a length, a signature good for one
 * request) is not worth withholding a response over.
 */
export function objectStoreSecrets(grant: EgressGrant): string[] {
  const found: string[] = [];
  for (const [name, value] of grant.headers) {
    if (name === "x-amz-security-token") found.push(value);
    if (name === "authorization") {
      const keyId = /Credential=([^/,\s]+)\//.exec(value)?.[1];
      if (keyId !== undefined) found.push(keyId);
    }
  }
  return found;
}

/** Headers that describe this hop, or that this proxy sets itself. */
const DROPPED_REQUEST_HEADERS = new Set([
  "accept-encoding",
  "authorization",
  "connection",
  "cookie",
  "expect",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "x-api-key",
  // The injected key reaches whatever organization or project the worker
  // names here, so the connection's own default is the only one.
  "openai-organization",
  "openai-project",
]);

const DROPPED_RESPONSE_HEADERS = new Set([
  "connection",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-connection",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  UPSTREAM_UNREACHED_HEADER,
  WERFT_ERROR_HEADER,
]);

function nominated(headers: Headers): Set<string> {
  return new Set(
    (headers.get("connection") ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ""),
  );
}

export function upstreamRequestHeaders(
  incoming: Headers,
  grant: EgressGrant,
): Headers {
  const byConnection = nominated(incoming);
  const outgoing = new Headers();
  incoming.forEach((value, name) => {
    if (DROPPED_REQUEST_HEADERS.has(name) || byConnection.has(name)) return;
    outgoing.append(name, value);
  });
  outgoing.set("host", grant.upstream.host);
  // Identity so an error body can be checked for the credential below; a
  // compressed one could carry it unseen.
  outgoing.set("accept-encoding", "identity");
  for (const [name, value] of grant.headers) outgoing.set(name, value);
  return outgoing;
}

/**
 * A header that echoes the injected credential, in its value or its name
 * (which arrives lowercased), is dropped, not relayed.
 */
export function responseHeaders(
  incoming: Headers,
  secrets: readonly string[],
): Headers {
  const byConnection = nominated(incoming);
  const outgoing = new Headers();
  incoming.forEach((value, name) => {
    if (DROPPED_RESPONSE_HEADERS.has(name) || byConnection.has(name)) return;
    if (
      secrets.some(
        (secret) =>
          value.includes(secret) || name.includes(secret.toLowerCase()),
      )
    ) {
      return;
    }
    outgoing.append(name, value);
  });
  return outgoing;
}

/**
 * Shortest injected value a streamed body is checked for. A pack file is
 * arbitrary bytes, and a four-byte password would turn up in a large one by
 * chance; at eight the odds are nil. A catalog credential shorter than that
 * is still kept out of headers and error bodies, just not out of a stream.
 */
const MIN_STREAMED_SECRET_BYTES = 8;

/** Length of the longest tail of `window` that some needle starts with. */
export function pendingPrefix(
  window: Buffer,
  needles: readonly Buffer[],
): number {
  let longest = 0;
  for (const needle of needles) {
    const most = Math.min(needle.byteLength - 1, window.byteLength);
    for (let size = most; size > longest; size--) {
      if (
        window
          .subarray(window.byteLength - size)
          .equals(needle.subarray(0, size))
      ) {
        longest = size;
        break;
      }
    }
  }
  return longest;
}

/**
 * Passes a successful body through unless it contains the credential: the
 * tail that could be the start of one is held back until the next chunk
 * shows it is not, and a match errors the stream before any of its bytes
 * are written. The worker sees a broken response, never the value.
 */
export function secretGuard(
  secrets: readonly string[],
  onMatch: () => void = () => {},
): TransformStream<Uint8Array, Uint8Array> {
  const needles = secrets
    .map((secret) => Buffer.from(secret, "utf8"))
    .filter((needle) => needle.byteLength >= MIN_STREAMED_SECRET_BYTES);
  let carry = Buffer.alloc(0);
  return new TransformStream({
    transform(chunk, controller) {
      if (needles.length === 0) {
        controller.enqueue(chunk);
        return;
      }
      const window = Buffer.concat([carry, chunk]);
      if (needles.some((needle) => window.includes(needle))) {
        onMatch();
        controller.error(new Error("upstream body echoed the credential"));
        return;
      }
      // Only a tail that could still become a value waits; anything else,
      // like the blank line closing an event, goes out now.
      const cut = window.byteLength - pendingPrefix(window, needles);
      if (cut > 0) controller.enqueue(new Uint8Array(window.subarray(0, cut)));
      carry = window.subarray(cut);
    },
    flush(controller) {
      if (carry.byteLength > 0) controller.enqueue(new Uint8Array(carry));
    },
  });
}

/** Every spelling of the injected credential an upstream might echo. */
export function secretsOf(grant: EgressGrant): string[] {
  const found = new Set<string>();
  for (const [, value] of grant.headers) {
    found.add(value);
    const [scheme, rest] = value.split(" ", 2);
    if (rest === undefined) continue;
    found.add(rest);
    if (scheme?.toLowerCase() === "basic") {
      const decoded = Buffer.from(rest, "base64").toString("utf8");
      found.add(decoded);
      const colon = decoded.indexOf(":");
      if (colon >= 0) found.add(decoded.slice(colon + 1));
    }
  }
  return [...found].filter((secret) => secret.length >= 4);
}
