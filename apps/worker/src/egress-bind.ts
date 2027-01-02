import { connect } from "node:net";
import {
  type AttemptId,
  type BootstrapClaimResponse,
  brandedAttemptIdSchema,
  parseSessionId,
  type SessionId,
} from "@werft-ai/contracts";
import { egressTraceCredentialsOf } from "@werft-ai/runtime-core";
import { messageOf } from "./message-of.ts";

/**
 * The claim's egress trace ID (`egress_report`), bound to this worker's
 * address by the egress proxy before the engine holds it. The engine and its
 * tools reach the proxy from the same address as this process, so the proxy
 * sees the same peer for both; whoever else holds the ID later asks from
 * another one.
 *
 * Until it is bound, no question about an allowed address binds the ID or
 * opens anything with it. So a bind that fails is never passed over: the
 * engine starts without the ID, the workspace's allowed addresses stay
 * closed for the attempt, and the next attempt binds a new one. Bound later,
 * it would race whoever read it out of the engine's variables.
 */

/** The proxy's path; egress-proxy request.ts reads the same. */
export const EGRESS_BIND_PATH = "/egress-bind";
/** Likewise, the id of what it is asked to compare behind it. */
export const ENVIRONMENT_COMPARISON_PATH = "/environment-comparison/";

/**
 * The reason of a bind the proxy answered 409: the ID is held to another
 * address, which bound it first. Every other reason is a failure.
 */
export const EGRESS_BIND_ELSEWHERE_REASON =
  "another address bound the egress trace ID first";

export type EgressBindOutcome =
  | { bound: true }
  | { bound: false; reason: string };

/** Binds a claim's token; `skipped` is told of a claim that carried none. */
export type EgressBind = {
  (token: string): Promise<EgressBindOutcome>;
  skipped?: () => void;
};

/**
 * `bind`, and the token it bound last, for the worker's own git: none once a
 * later claim's bind fails or is skipped, so a claim the proxy did not bind
 * is fetched without it.
 */
export function rememberingBound(bind: EgressBind): {
  bind: EgressBind;
  bound: () => string | undefined;
} {
  let bound: string | undefined;
  const remembering: EgressBind = async (token) => {
    const outcome = await bind(token);
    bound = outcome.bound ? token : undefined;
    return outcome;
  };
  remembering.skipped = () => {
    bound = undefined;
  };
  return { bind: remembering, bound: () => bound };
}

/** Sends one bind and answers the proxy's status; throws when none came. */
export type BindSend = (
  proxy: URL,
  token: string,
  timeoutMs: number,
) => Promise<number>;

const TRY_MS = 3_000;
const TOTAL_MS = 10_000;
const PAUSE_MS = 1_000;

/**
 * The proxy the engine is handed, as this process's variables name it: the
 * launchers set every spelling to the same plain-HTTP proxy.
 */
export function egressProxyOf(environment: NodeJS.ProcessEnv): URL | null {
  const value = [
    environment.HTTPS_PROXY,
    environment.https_proxy,
    environment.HTTP_PROXY,
    environment.http_proxy,
  ].find((candidate) => candidate !== undefined && candidate !== "");
  if (value === undefined) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * Binds `token` through `proxy`, asked again while the proxy or the API
 * cannot answer (no connection, 503) until `totalMs` is spent. A refusal
 * (403), or a proxy that has no such path (400, 404), ends it at once.
 */
export function createEgressBind(options: {
  proxy: URL | null;
  send?: BindSend;
  tryMs?: number;
  totalMs?: number;
  pauseMs?: number;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
}): (token: string) => Promise<EgressBindOutcome> {
  const send = options.send ?? sendBind;
  const tryMs = options.tryMs ?? TRY_MS;
  const totalMs = options.totalMs ?? TOTAL_MS;
  const pauseMs = options.pauseMs ?? PAUSE_MS;
  const now = options.now ?? (() => performance.now());
  const pause =
    options.pause ??
    ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  return async (token) => {
    const proxy = options.proxy;
    if (proxy === null)
      return { bound: false, reason: "no egress proxy named" };
    const deadline = now() + totalMs;
    let reason = "not asked";
    for (;;) {
      const left = deadline - now();
      if (left <= 0) return { bound: false, reason };
      try {
        const status = await send(proxy, token, Math.min(tryMs, left));
        if (status === 200) return { bound: true };
        if (status === 409) {
          return { bound: false, reason: EGRESS_BIND_ELSEWHERE_REASON };
        }
        reason = `the egress proxy answered ${status}`;
        if (status !== 503) return { bound: false, reason };
      } catch (error) {
        reason = failureOf(error);
      }
      if (deadline - now() <= pauseMs) return { bound: false, reason };
      await pause(pauseMs);
    }
  };
}

/**
 * A socket error's code (ECONNREFUSED, ENOTFOUND), never its message, which
 * names the proxy's address. Errors without one are this file's own words.
 */
function failureOf(error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
  return typeof code === "string" && code !== "" ? code : messageOf(error);
}

/**
 * The worker log's line for a bind that failed: which attempt, and why. Never
 * the token or an address.
 */
export type EgressBindFailed = {
  session_id: SessionId;
  attempt_id: AttemptId;
  reason: string;
  effect: string;
};

export type EgressBindWarn = (
  message: "worker.egress_bind.failed",
  fields: EgressBindFailed,
) => void;

/**
 * The claim as the engine may be handed it: unchanged once its token is bound
 * or when it carries none, else without the token.
 */
export async function claimWithBoundToken(
  claim: BootstrapClaimResponse,
  bind: EgressBind,
  warn: EgressBindWarn,
): Promise<BootstrapClaimResponse> {
  const token = claim.egress_report?.token;
  if (token === undefined) {
    // An earlier claim's token would name its attempt, not this one.
    bind.skipped?.();
    return claim;
  }
  const outcome = await bind(token);
  if (outcome.bound) return claim;
  // The reason only: the token and the addresses stay out of the logs.
  warn("worker.egress_bind.failed", {
    session_id: parseSessionId(claim.session_id),
    attempt_id: brandedAttemptIdSchema.parse(claim.attempt_id),
    reason: outcome.reason,
    effect: "the attempt starts without the workspace's allowed addresses",
  });
  const { egress_report: _withheld, ...rest } = claim;
  return rest;
}

/**
 * Whether the proxy found the downloads of a preparation as they were. Any
 * other answer, a proxy from before the question among them, is a no.
 */
export async function askComparison(
  proxy: URL | null,
  token: string,
  id: string,
  timeoutMs: number,
): Promise<boolean> {
  if (proxy === null) return false;
  const path = `${ENVIRONMENT_COMPARISON_PATH}${id}`;
  return (await sendBind(proxy, token, timeoutMs, path)) === 200;
}

/** One bodiless POST straight to the proxy, past any proxy variable. */
export function sendBind(
  proxy: URL,
  token: string,
  timeoutMs: number,
  path: string = EGRESS_BIND_PATH,
): Promise<number> {
  const port = proxy.port === "" ? 80 : Number(proxy.port);
  const host = proxy.hostname.replace(/^\[(.*)\]$/, "$1");
  const { username, password } = egressTraceCredentialsOf(token);
  const credentials = btoa(
    `${encodeURIComponent(username)}:${encodeURIComponent(password)}`,
  );
  const head =
    `POST ${path} HTTP/1.1\r\n` +
    `host: ${proxy.host}\r\n` +
    `proxy-authorization: Basic ${credentials}\r\n` +
    "content-length: 0\r\n" +
    "connection: close\r\n\r\n";
  return new Promise<number>((resolve, reject) => {
    let read = "";
    let settled = false;
    const socket = connect({ host, port });
    const finish = (error: Error | null, status?: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error !== null) reject(error);
      else resolve(status ?? 0);
    };
    const timer = setTimeout(
      () => finish(new Error("the egress proxy did not answer in time")),
      timeoutMs,
    );
    socket.setEncoding("latin1");
    socket.on("connect", () => socket.write(head));
    socket.on("data", (chunk: string) => {
      read += chunk;
      const line = read.indexOf("\r\n");
      if (line < 0) {
        if (read.length > 1024) finish(new Error("no status line"));
        return;
      }
      const status = /^HTTP\/1\.[01] (\d{3}) /.exec(read.slice(0, line + 1));
      if (status === null) finish(new Error("no status line"));
      else finish(null, Number(status[1]));
    });
    socket.on("error", (error) => finish(error));
    socket.on("close", () =>
      finish(new Error("the egress proxy closed before it answered")),
    );
  });
}
