import { createHash } from "node:crypto";
import {
  failedBeforeRequest,
  upstreamExchange,
} from "@werft-ai/system/upstream-http";
import { normalizeHost } from "./policy.ts";
import type { UnlistedOpen } from "./unlisted.ts";

/** A request of a preparation and what came, as the API keeps it. */
export type EnvironmentFile = {
  verdict: "listed" | "compared" | "unverified" | "blocked";
  reason: "withdrawn" | "differs" | null;
  method: string;
  url: string;
  userAgent: string | null;
  accept: string | null;
  status: number | null;
  location: string | null;
  told: string | null;
  sha256: string | null;
};

const CONNECT_MS = 10_000;
/** An answer that says nothing for so long is over. */
const SILENT_MS = 60_000;
const ADDRESSES_TRIED = 3;

/** That there is no such file is an answer: installers ask for what may not be. */
export const MAY_BE_ABSENT = new Set([404, 405, 410, 416]);
const isLater = (status: number) =>
  status >= 500 || [408, 425, 429].includes(status);

export const addressless = (url: URL): string => {
  url.hash = "";
  return url.href;
};
const withoutQuery = (url: string | null) => url?.split("?", 1)[0];

/** Two answers to one request say the same, whatever follows a `?`. */
export const agrees = (one: EnvironmentFile, other: EnvironmentFile) =>
  one.status === other.status &&
  withoutQuery(one.location) === withoutQuery(other.location) &&
  one.told === other.told &&
  one.sha256 === other.sha256;

/**
 * Of an answer's headers what names the file, and nothing else, goes on to who
 * asked: what is given is what is compared. Without the file itself, what
 * tells one from another too.
 */
export const toldOf = (method: string, { headers }: Response) =>
  [
    "content-type",
    "content-disposition",
    ...(method === "HEAD" ? ["content-length", "etag", "last-modified"] : []),
  ].flatMap((name) => {
    const value = headers.get(name);
    return value === null ? [] : [[name, value] as const];
  });

export type Sent = {
  response: Response;
  /** Where it redirects to. */
  next: URL | null;
  /** The file as it is, in no other encoding. */
  plain: boolean;
  /** It says where it ends, so that one cut short is known for it. */
  framed: boolean;
};

/** What is kept of an answer, `sha256` being of the whole body it came with. */
export const kept = (
  method: string,
  { response, next }: Sent,
  sha256: string,
) => ({
  status: response.status,
  location: next?.href ?? null,
  told:
    response.status === 200 ? JSON.stringify(toldOf(method, response)) : null,
  sha256: response.status === 200 && method === "GET" ? sha256 : null,
});

/**
 * One request of this proxy's own, down a connection to an address judged for
 * it. Only the two headers that are kept of the request go along: no login, no
 * cookie, no range, and no `If-`. Null where the address has no time for it
 * now, which says nothing of the file.
 */
export async function exchange(
  request: {
    method: string;
    url: URL;
    userAgent: string | null;
    accept: string | null;
  },
  via: UnlistedOpen,
  signal: AbortSignal,
  sending: typeof upstreamExchange = upstreamExchange,
): Promise<Sent | null> {
  const { method, url, userAgent, accept } = request;
  const host = normalizeHost(url.hostname);
  const secure = url.protocol === "https:";
  const send = (address: string) =>
    sending(
      {
        address,
        port: Number(url.port) || (secure ? 443 : 80),
        connectTimeoutMs: CONNECT_MS,
        tls: secure ? { serverName: host } : null,
        beforeRequest: async () => {
          const refusal = await via.recheck(address);
          if (refusal !== null) throw new Error(refusal.message);
        },
      },
      {
        method,
        target: `${url.pathname}${url.search}`,
        headers: [
          ["host", url.host],
          ...(userAgent === null
            ? []
            : ([["user-agent", userAgent]] as [string, string][])),
          ...(accept === null
            ? []
            : ([["accept", accept]] as [string, string][])),
          ["accept-encoding", "identity"],
        ],
        body: null,
        signal: AbortSignal.any([signal, silence.signal]),
      },
    );
  const silence = new AbortController();
  const timer = setTimeout(() => silence.abort(new Error("silent")), SILENT_MS);
  let response: Response | undefined;
  try {
    const addresses = via.decision.addresses.slice(0, ADDRESSES_TRIED);
    for (const [index, address] of addresses.entries()) {
      try {
        response = await send(address);
        break;
      } catch (error) {
        if (index === addresses.length - 1 || !failedBeforeRequest(error)) {
          throw error;
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }
  if (response === undefined) throw new Error("no address to connect to");
  const { status, headers } = response;
  if (isLater(status)) {
    await response.body?.cancel();
    return null;
  }
  const location = headers.get("location");
  const next =
    location !== null && [301, 302, 303, 307, 308].includes(status)
      ? URL.parse(location, url)
      : null;
  if (next !== null) next.hash = "";
  return {
    response,
    next,
    plain: ["identity", null].includes(headers.get("content-encoding")),
    framed:
      method === "HEAD" ||
      headers.has("content-length") ||
      headers.has("transfer-encoding"),
  };
}

/**
 * Reads the whole of a body and hands on all but its last piece, which is
 * given back with the hash of everything. Throws for one that was cut short.
 */
export async function whole(
  body: ReadableStream<Uint8Array> | null,
  give: (chunk: Uint8Array) => Promise<void> = async () => {},
): Promise<{ sha256: string; last: Uint8Array | null }> {
  const hash = createHash("sha256");
  let last: Uint8Array | null = null;
  const reader = body?.getReader();
  try {
    while (reader !== undefined) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const silent = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("silent")), SILENT_MS);
      });
      const next = await Promise.race([reader.read(), silent]).finally(() =>
        clearTimeout(timer),
      );
      if (next.done) break;
      if (next.value.byteLength === 0) continue;
      if (last !== null) await give(last);
      hash.update(next.value);
      last = next.value;
    }
  } catch (error) {
    await reader?.cancel().catch(() => {});
    throw error;
  }
  return { sha256: hash.digest("hex"), last };
}
