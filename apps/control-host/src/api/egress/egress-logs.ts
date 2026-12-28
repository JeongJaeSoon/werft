import { timingSafeEqual } from "node:crypto";
import type { ApiErrorCode } from "@werft-ai/contracts";
import { logLinesOf } from "@werft-ai/observability";
import { hashToken } from "@werft-ai/platform";
import { LOG_LINES_BYTES } from "@werft-ai/system/log-forward";
import { ownProcessGrant } from "../../ingest/own-process-lane.ts";
import type { LineSink } from "../../ingest/ports.ts";
import { type ListenerLogger, listenerProblem } from "../listener-problem.ts";
import { readAtMost } from "./http.ts";

/**
 * Where the egress proxy hands its log lines, to go on to a monitoring tool:
 * it holds no token for the telemetry listener and is on no network that
 * reaches it. On the authorizer's listener, behind the proxy's bearer.
 */
export const EGRESS_LOGS_PATH = "/egress-logs";

const PROXY_SERVICE = "werft-egress-proxy";
// How long the proxy keeps its lines to itself while they go nowhere.
const UNWANTED_RETRY_AFTER_SEC = 30;

export function createEgressLogHandler(deps: {
  lines: LineSink;
  /** Writes to stdout alone: what is said of a request here is not sent on. */
  logger: ListenerLogger;
  token: string;
}): (request: Request) => Promise<Response> {
  const expected = hashToken(`Bearer ${deps.token}`);
  const problem = (status: number, code: ApiErrorCode, message: string) =>
    listenerProblem(deps.logger, status, code, message);
  return async (request) => {
    if (request.method !== "POST") {
      return problem(405, "BAD_REQUEST", "POST only");
    }
    // Compared as digests, as the authorizer does.
    if (
      !timingSafeEqual(
        hashToken(request.headers.get("authorization") ?? ""),
        expected,
      )
    ) {
      return problem(401, "UNAUTHORIZED", "Egress authorizer token required");
    }
    if (!deps.lines.wanted()) {
      void request.body?.cancel().catch(() => {});
      return new Response(null, {
        status: 204,
        headers: { "retry-after": String(UNWANTED_RETRY_AFTER_SEC) },
      });
    }
    const bytes = await readAtMost(request, LOG_LINES_BYTES);
    if (bytes === null) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    const { resource } = ownProcessGrant(
      PROXY_SERVICE,
      request.headers,
    ).identity;
    for (const record of logLinesOf(new TextDecoder().decode(bytes)).records) {
      deps.lines.write(record, {
        "service.namespace": "werft",
        ...(record.version === undefined
          ? {}
          : { "service.version": record.version }),
        "service.name": PROXY_SERVICE,
        "service.instance.id": String(resource["service.instance.id"]),
      });
    }
    return new Response(null, { status: 204 });
  };
}

/** The authorizer's listener, with the proxy's log lines taken off the front. */
export function routeEgressLogs<Listener extends unknown[]>(
  logs: (request: Request) => Promise<Response>,
  rest: (request: Request, ...listener: Listener) => Promise<Response>,
): (request: Request, ...listener: Listener) => Promise<Response> {
  return (request, ...listener) =>
    new URL(request.url).pathname === EGRESS_LOGS_PATH
      ? logs(request)
      : rest(request, ...listener);
}
