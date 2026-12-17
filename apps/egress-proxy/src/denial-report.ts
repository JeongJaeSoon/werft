import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";

/** A destination the forward port refused, and the attempt that asked. */
export type EgressDenial = { token: string; host: string; port: number };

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
 */
function createReporter<T>(
  path: string,
  name: string,
  // What the log names a report by; never its token.
  fieldsOf: (report: T) => Record<string, unknown>,
  options: ReporterOptions,
): (report: T) => void {
  const url = new URL(path, options.authorizerUrl);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxInFlight = options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
  let inFlight = 0;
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
    void fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(report),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then(async (response) => {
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
          error: messageOf(error),
        });
      })
      .finally(() => {
        inFlight -= 1;
      });
  };
}

/** Each refusal goes to the authorizer's denial path. */
export function createDenialReporter(
  options: ReporterOptions,
): (denial: EgressDenial) => void {
  return createReporter<EgressDenial>(
    "/egress-denials",
    "Egress denial",
    (denial) => ({ host: denial.host, port: denial.port }),
    options,
  );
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
