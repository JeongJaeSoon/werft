import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";

/**
 * Why a request to an address the workspace allows was refused all the same:
 * by an entry's rules (entry-rules.ts), as an upgrade off HTTP, or because
 * the client did not finish TLS with this proxy's certificate.
 */
export type EgressDenialReason =
  | "blocked"
  | "method"
  | "path"
  | "traversal"
  | "rule_error"
  | "websocket"
  | "tls_handshake_failed";

/**
 * A destination the forward port refused, and the attempt that asked. With
 * no `reason` it is off the lists. Never a path: `hint` is what the path
 * said that an admin can act on, and all that is kept of it.
 */
export type EgressDenial = {
  token: string;
  host: string;
  port: number;
  reason?: EgressDenialReason;
  /** The method refused, of a request this proxy read. */
  method?: string;
  hint?: "git_fetch";
};

/** A request's method is reported only when it is one a line can hold. */
const REPORTED_METHOD = /^[A-Za-z]{1,32}$/;

/**
 * A git fetch's second request: an admin who allowed the address read only
 * meant to let it through.
 */
export function denialHintOf(
  method: string | undefined,
  path: string,
): "git_fetch" | undefined {
  return method === "POST" && path.endsWith("/git-upload-pack")
    ? "git_fetch"
    : undefined;
}

export function reportedMethodOf(method: string | undefined) {
  return method !== undefined && REPORTED_METHOD.test(method) ? { method } : {};
}

const BASIC = /^basic +([A-Za-z0-9+/]+={0,2})$/i;
const MAX_TOKEN_LENGTH = 512;
// What the worker writes (runtime-core) and the gateway issues (worker-gateway.ts).
const REPORT_USER = "werft";
const REPORT_TOKEN_PREFIX = "wed_";

/**
 * The `egress_report` token in a refused request's `Proxy-Authorization`:
 * the password of its Basic credentials, which an HTTP client builds from
 * the userinfo the worker put on its proxy variable
 * (runtime-core/src/egress-report.ts). Anything else, an operator's own proxy
 * credentials among them, is no token and is not sent on.
 */
export function reportTokenOf(field: string | undefined): string | undefined {
  if (field === undefined) return undefined;
  const encoded = BASIC.exec(field.trim())?.[1];
  if (encoded === undefined) return undefined;
  let decoded: string;
  try {
    decoded = atob(encoded);
  } catch {
    return undefined;
  }
  const colon = decoded.indexOf(":");
  if (colon < 0 || decoded.slice(0, colon) !== REPORT_USER) return undefined;
  const token = decodeURIComponentOrNull(decoded.slice(colon + 1));
  return token?.startsWith(REPORT_TOKEN_PREFIX) &&
    token.length <= MAX_TOKEN_LENGTH
    ? token
    : undefined;
}

function decodeURIComponentOrNull(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

const DEFAULT_TIMEOUT_MS = 5_000;
/** Reports past this many in flight are dropped, not queued. */
const DEFAULT_MAX_IN_FLIGHT = 16;
/**
 * How long a refusal with a reason is not reported again: the API keeps one
 * for a turn and an address, and a tool that asks again at once would have
 * it look each time. A refusal off the lists is held back where it is
 * asked about (forward-allow.ts).
 */
const REASON_MEMORY_MS = 5_000;

/**
 * Sends each refusal to the authorizer's denial path and forgets it. The
 * refusal is answered before and whatever happens here: a report that
 * fails, times out or finds too many ahead of it is logged and dropped.
 */
export function createDenialReporter(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  timeoutMs?: number;
  maxInFlight?: number;
  reasonMemoryMs?: number;
  now?: () => number;
}): (denial: EgressDenial) => void {
  const url = new URL("/egress-denials", options.authorizerUrl);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxInFlight = options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
  const memoryMs = options.reasonMemoryMs ?? REASON_MEMORY_MS;
  const now = options.now ?? (() => performance.now());
  const told = new Map<string, number>();
  let inFlight = 0;
  const post = (body: EgressDenial): Promise<Response> =>
    fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  return (denial) => {
    const destination = { host: denial.host, port: denial.port };
    if (denial.reason !== undefined) {
      const at = now();
      for (const [key, until] of told) if (until <= at) told.delete(key);
      const key = JSON.stringify(denial);
      if (told.has(key)) return;
      told.set(key, at + memoryMs);
    }
    if (inFlight >= maxInFlight) {
      options.logger.warn("Egress denial report dropped", {
        ...destination,
        reason: "too many in flight",
      });
      return;
    }
    inFlight += 1;
    void post(denial)
      .then(async (first) => {
        let response = first;
        // An API from before the reason reads none of it: told the address.
        if (response.status === 400 && denial.reason !== undefined) {
          await response.body?.cancel();
          const { token, host, port } = denial;
          response = await post({ token, host, port });
        }
        await response.body?.cancel();
        if (!response.ok) {
          options.logger.warn("Egress denial report refused", {
            ...destination,
            status: response.status,
          });
        }
      })
      .catch((error: unknown) => {
        options.logger.warn("Egress denial report failed", {
          ...destination,
          error: messageOf(error),
        });
      })
      .finally(() => {
        inFlight -= 1;
      });
  };
}
