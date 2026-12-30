import { WIRE_VALUES } from "@werft-ai/system/wire-values";
import type { ProxyLogger } from "./logger.ts";
import type { McpToolList } from "./tool-list-report.ts";

/**
 * Why a request to an address the workspace allows was refused all the same:
 * by an entry's rules (entry-rules.ts), as an upgrade off HTTP, or because
 * the client did not finish TLS with this proxy's certificate, or because a
 * look-around run only reads (`look_around`); or why a model call was
 * (`web_search_off`, reported with the call's own token).
 */
export type EgressDenialReason =
  | "blocked"
  | "method"
  | "path"
  | "traversal"
  | "rule_error"
  | "websocket"
  | "tls_handshake_failed"
  | "look_around"
  | "web_search_off";

/**
 * A destination the forward port refused, and the attempt that asked. With
 * no `reason` it is off the lists. Never a path: `hint` is what the path
 * said that an owner can act on, and all that is kept of it.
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
 * A git fetch's second request: an owner who allowed the address read only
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
// What the worker writes (runtime-core/src/egress-trace.ts).
const TRACE_PASSWORD = "none";
// The prefix and 32 random bytes in base64url, as `mint` writes them.
const TRACE_ID = new RegExp(
  `^${WIRE_VALUES.egressTraceId.prefix}[A-Za-z0-9_-]{43}$`,
);

/**
 * The egress trace ID in a request's `Proxy-Authorization`, whose Basic
 * credentials an HTTP client builds from the userinfo the worker put on its
 * proxy variable (runtime-core/src/egress-trace.ts): the user name beside the
 * word `none`. Anything else, an operator's own proxy credentials among them,
 * is no trace id and is not sent on.
 */
export function egressTraceIdOf(field: string | undefined): string | undefined {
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
  if (colon < 0) return undefined;
  const user = decodeURIComponentOrNull(decoded.slice(0, colon));
  const password = decodeURIComponentOrNull(decoded.slice(colon + 1));
  return user !== null && TRACE_ID.test(user) && password === TRACE_PASSWORD
    ? user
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

type ReporterOptions = {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  timeoutMs?: number;
  maxInFlight?: number;
};

/**
 * Sends each report to `path` on the authorizer and forgets it. What it
 * reports is answered before and whatever happens here: a report that
 * fails, times out or finds too many ahead of it is logged and dropped.
 * `older` is the report an authorizer from before a field can read, sent
 * once when the authorizer refuses the shape with a 400.
 */
function createReporter<T>(
  path: string,
  name: string,
  // What the log names a report by; never its token.
  fieldsOf: (report: T) => Record<string, unknown>,
  options: ReporterOptions,
  older?: (report: T) => T | undefined,
): (report: T) => void {
  const url = new URL(path, options.authorizerUrl);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxInFlight = options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
  let inFlight = 0;
  const post = (report: T): Promise<Response> =>
    fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(report),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  return (report) => {
    const fields = fieldsOf(report);
    if (inFlight >= maxInFlight) {
      options.logger.warn(`${name} report dropped`, {
        ...fields,
        reason: "too many in flight",
      });
      return;
    }
    inFlight += 1;
    void post(report)
      .then(async (first) => {
        let response = first;
        if (response.status === 400) {
          const retry = older?.(report);
          if (retry !== undefined) {
            await response.body?.cancel();
            response = await post(retry);
          }
        }
        await response.body?.cancel();
        if (!response.ok) {
          options.logger.warn(`${name} report refused`, {
            ...fields,
            status: response.status,
          });
        }
      })
      .catch((error: unknown) => {
        options.logger.warn(`${name} report failed`, {
          ...fields,
          error,
        });
      })
      .finally(() => {
        inFlight -= 1;
      });
  };
}

/**
 * Each refusal goes to the authorizer's denial path. An authorizer from
 * before the reason reads none of it: it is told the address alone.
 */
export function createDenialReporter(
  options: ReporterOptions & {
    reasonMemoryMs?: number;
    now?: () => number;
  },
): (denial: EgressDenial) => void {
  const send = createReporter<EgressDenial>(
    "/egress-denials",
    "Egress denial",
    (denial) => ({ host: denial.host, port: denial.port }),
    options,
    ({ token, host, port, reason }) =>
      reason === undefined ? undefined : { token, host, port },
  );
  const memoryMs = options.reasonMemoryMs ?? REASON_MEMORY_MS;
  const now = options.now ?? (() => performance.now());
  const told = new Map<string, number>();
  return (denial) => {
    if (denial.reason !== undefined) {
      const at = now();
      for (const [key, until] of told) if (until <= at) told.delete(key);
      const key = JSON.stringify(denial);
      if (told.has(key)) return;
      told.set(key, at + memoryMs);
    }
    send(denial);
  };
}

/**
 * A workspace MCP server's own 401 or 403 to a call it was sent, with the
 * egress token of the attempt that made it.
 */
export type McpServerRefusal = {
  token: string;
  server: string;
  /** Null for a GET or DELETE, which carries no JSON-RPC message. */
  method: string | null;
  /** Null for any method but tools/call. */
  tool: string | null;
  status: 401 | 403;
};

export const MCP_SERVER_REFUSALS_PATH = "/mcp-server-refusals";
export const MCP_TOOL_LISTS_PATH = "/mcp-tool-lists";

/** Each tool list goes to the authorizer; an older one drops it with a 404. */
export function createMcpToolListReporter(
  options: ReporterOptions,
): (list: McpToolList) => void {
  return createReporter<McpToolList>(
    MCP_TOOL_LISTS_PATH,
    "MCP tool list",
    ({ server, part, tools }) => ({ server, part, tools: tools.length }),
    options,
  );
}

/**
 * Each refusal goes to the authorizer, which keeps it on the turn. An older
 * one answers 404, and the report is dropped as any refused one.
 */
export function createMcpServerRefusalReporter(
  options: ReporterOptions,
): (refusal: McpServerRefusal) => void {
  return createReporter<McpServerRefusal>(
    MCP_SERVER_REFUSALS_PATH,
    "MCP server refusal",
    (refusal) => ({
      server: refusal.server,
      method: refusal.method,
      tool: refusal.tool,
      status: refusal.status,
    }),
    options,
  );
}
