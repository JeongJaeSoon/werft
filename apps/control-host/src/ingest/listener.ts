// The telemetry ingest listener's request handler: a fetch function with no
// Bun or Postgres in it. `worker -> POST /v1/traces (OTLP/JSON, bearer session
// credential) -> checks -> rewrite -> queue -> monitoring tool`, and the log's
// lines the same way at /v1/logs. It answers from local state only; the tool
// is behind the queue. The conversation runtime sends one turn's spans per
// request the same way, under its own bearer and that turn's lease. Each
// credential has a lane of its own (attempt-lane.ts, conversation-lane.ts,
// own-process-lane.ts); this file picks one by the bearer and runs the rest
// alike.

import type { ApiErrorCode, MonitoringSignal } from "@werft-ai/contracts";
import {
  type IngestSizes,
  logLinesOf,
  withoutWords,
} from "@werft-ai/observability";
import type { CompanyRules } from "@werft-ai/system";
import { LOG_LINES_BYTES } from "@werft-ai/system/log-forward";
import {
  type ListenerLogger,
  listenerProblem,
} from "../api/listener-problem.ts";
import { attemptLane } from "./attempt-lane.ts";
import { lineByRules, recordByRules } from "./company-words.ts";
import {
  conversationTurnLane,
  leaseOf,
  runtimeLinesGrant,
} from "./conversation-lane.ts";
import { engineRecords } from "./engine-records.ts";
import type { ForwardQueue } from "./forward-queue.ts";
import { AttemptRateLimiter } from "./limits.ts";
import {
  decodeLogsRequest,
  decodeMetricsRequest,
  decodeTraceRequest,
  OtlpDecodeError,
} from "./otlp-json.ts";
import { ownProcessGrant } from "./own-process-lane.ts";
import type {
  AttemptAuthenticator,
  Clock,
  ConversationRuntimeLane,
  DropCounter,
  EngineRecord,
  EngineSink,
  IngestGrant,
  IngestRefusal,
  LineSink,
  OwnProcessLane,
  TurnTraceDirectory,
} from "./ports.ts";
import { sanitizeSpan } from "./sanitize.ts";

export interface IngestLimits {
  readonly fencedGraceSec: number;
  /** Requests being read or checked at once; more get a 503. */
  readonly maxConcurrent: number;
  /** How long a body may take to arrive. */
  readonly bodyTimeoutMs?: number;
}

const DEFAULT_BODY_TIMEOUT_MS = 10_000;
// As long as the settings source waits before it reads them again.
const SETTINGS_RETRY_AFTER_SEC = 30;
// How long a sender keeps its lines or spans to itself while they go nowhere.
const UNWANTED_RETRY_AFTER_SEC = 30;

export interface IngestDeps {
  readonly authenticator: AttemptAuthenticator;
  readonly turns: TurnTraceDirectory;
  readonly queue: ForwardQueue;
  readonly lines: LineSink;
  /** Whether spans go anywhere now, as `lines.wanted` is for lines. */
  readonly spansWanted: () => boolean;
  /** Absent where no installed engine writes any. */
  readonly engine?: EngineSink | undefined;
  /** A workspace's own masking rules; absent, Werft's are the only ones. */
  readonly companyRules?: (workspaceId: string) => Promise<CompanyRules | null>;
  readonly drops: DropCounter;
  readonly limits: IngestLimits;
  /**
   * The installation settings, read at each request: a request while they
   * cannot be read is answered 503, to be sent again.
   */
  readonly sizes: () => Promise<IngestSizes>;
  readonly clock?: Clock;
  /** Writes to stdout alone: what is said of a request here is not sent on. */
  readonly logger: ListenerLogger;
  readonly ownProcesses: OwnProcessLane;
  /** Absent while the conversation runtime is off: its bearer is then unknown here. */
  readonly conversationRuntime?: ConversationRuntimeLane;
}

/** What is posted to each path; the last three are an engine's own. */
const PATHS = {
  "/v1/traces": { engine: false, signal: "traces" },
  "/v1/logs": { engine: false, signal: "logs" },
  "/v1/engine/traces": { engine: true, signal: "traces" },
  "/v1/engine/logs": { engine: true, signal: "logs" },
  "/v1/engine/metrics": { engine: true, signal: "metrics" },
} as const satisfies Record<
  string,
  { engine: boolean; signal: MonitoringSignal }
>;
type IngestPath = keyof typeof PATHS;
const isIngestPath = (path: string): path is IngestPath =>
  Object.hasOwn(PATHS, path);

const JSON_HEADERS = { "content-type": "application/json" } as const;

function reply(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

function bearer(request: Request): string | undefined {
  const header = request.headers.get("authorization");
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return match?.[1];
}

/**
 * Reads at most `limit` bytes within `timeoutMs`. "too_large" for a larger
 * body, "timeout" for one that is still arriving at the deadline: a slow
 * sender holds a concurrency slot and an authentication result that ages.
 */
async function readBounded(
  request: Request,
  limit: number,
  timeoutMs: number,
): Promise<Uint8Array | "too_large" | "timeout"> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return "too_large";
  if (request.body === null) return new Uint8Array();
  const reader = request.body.getReader();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => {});
  }, timeoutMs);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        return "too_large";
      }
      chunks.push(value);
    }
  } catch {
    return "timeout";
  } finally {
    clearTimeout(timer);
  }
  if (timedOut) return "timeout";
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

export function createIngestHandler(
  deps: IngestDeps,
): (request: Request) => Promise<Response> {
  const clock = deps.clock ?? { now: () => Date.now() };
  const { limits } = deps;
  const rate = new AttemptRateLimiter(clock);
  // Lines are many and spans few: neither takes the other's room, nor what
  // engines send either's.
  const inFlight = { lines: 0, spans: 0, engine: 0 };
  const roomOf = (path: IngestPath) =>
    PATHS[path].engine ? "engine" : path === "/v1/logs" ? "lines" : "spans";
  const problem = (
    status: number,
    code: ApiErrorCode,
    message: string,
    headers: Record<string, string> = {},
  ) => listenerProblem(deps.logger, status, code, message, headers);

  // One that cannot be read refuses the request: nothing goes unchecked.
  const rulesOf = async (workspaceId: unknown): Promise<CompanyRules | null> =>
    typeof workspaceId === "string"
      ? ((await deps.companyRules?.(workspaceId)) ?? null)
      : null;

  const graceMs = limits.fencedGraceSec * 1000;
  const attempts = attemptLane({
    authenticator: deps.authenticator,
    turns: deps.turns,
    clock,
    graceMs,
  });
  const runtime = deps.conversationRuntime;
  const runtimeTurns =
    runtime === undefined
      ? undefined
      : conversationTurnLane({ turns: runtime.turns, graceMs });

  // The lane is chosen once, by the bearer alone: a runtime's bearer never
  // reaches the credential lookup, and a refusal in either lane is the
  // answer, never a cue to ask the other.
  async function handle(request: Request, path: IngestPath): Promise<Response> {
    const { engine, signal } = PATHS[path];
    const take: typeof accept = engine
      ? (asked, authorize) => acceptEngine(asked, authorize, signal)
      : path === "/v1/logs"
        ? acceptLines
        : accept;
    const token = bearer(request);
    if (token === undefined) {
      return problem(
        401,
        "UNAUTHORIZED",
        "A bearer session credential is required",
      );
    }
    const runtimeToken =
      runtimeTurns === undefined || runtime === undefined
        ? null
        : await runtime.runtimeTokenOf(token);
    if (runtimeToken !== null && path === "/v1/logs") {
      // Its lines are the process's, of many turns or none.
      return acceptLines(request, async () => runtimeLinesGrant(runtimeToken));
    }
    if (runtimeTurns !== undefined && runtimeToken !== null) {
      const lease = leaseOf(request.headers);
      if (lease === undefined) {
        return problem(
          400,
          "BAD_REQUEST",
          "A conversation turn's lease headers are missing or malformed",
        );
      }
      if (
        runtime?.usedByOwn !== undefined &&
        !(await runtime.usedByOwn(runtimeToken, lease.runtimeId))
      ) {
        return problem(
          403,
          "FORBIDDEN",
          "The turn is not leased to this runtime under this lease",
        );
      }
      // Of the lease, its turn alone is logged.
      return deps.logger.withContext(
        { conversation_turn_id: lease.turnId.toLowerCase() },
        () => take(request, () => runtimeTurns(lease, runtimeToken)),
      );
    }
    const service = await deps.ownProcesses.serviceOf(token);
    if (service !== null) {
      const grant = ownProcessGrant(service, request.headers);
      return take(request, async () => grant);
    }
    return take(request, () => attempts(token));
  }

  /**
   * The body and what it may be accepted under, or the refusal. The lane is
   * asked twice, before the body and after it: a body can take seconds to
   * arrive, and what was true before it is not what it is accepted under.
   */
  async function admitted(
    request: Request,
    authorize: () => Promise<IngestGrant | IngestRefusal>,
    of: { wanted: () => boolean; rate: string; maxBytes?: number },
  ): Promise<Response | { grant: IngestGrant; body: string }> {
    const granted = async () => {
      const answer = await authorize();
      return "status" in answer
        ? problem(answer.status, answer.code, answer.message)
        : answer;
    };
    const first = await granted();
    if (first instanceof Response) return first;
    if (!of.wanted()) {
      void request.body?.cancel().catch(() => {});
      return new Response(null, {
        status: 204,
        headers: { "retry-after": String(UNWANTED_RETRY_AFTER_SEC) },
      });
    }
    let sizes: IngestSizes;
    try {
      sizes = await deps.sizes();
    } catch {
      return problem(
        503,
        "BACKEND_UNAVAILABLE",
        "The installation's trace ingest settings cannot be read",
        { "retry-after": String(SETTINGS_RETRY_AFTER_SEC) },
      );
    }

    const bytes = await readBounded(
      request,
      of.maxBytes ?? sizes.maxRequestBytes,
      limits.bodyTimeoutMs ?? DEFAULT_BODY_TIMEOUT_MS,
    );
    if (bytes === "too_large") {
      return problem(413, "PAYLOAD_TOO_LARGE", "Body too large");
    }
    if (bytes === "timeout") {
      return problem(408, "REQUEST_TIMEOUT", "Body too slow");
    }
    const grant = await granted();
    if (grant instanceof Response) return grant;
    const limited = rate.admit(
      `${of.rate}${grant.rateKey}`,
      bytes.byteLength,
      sizes.maxBytesPerMinute,
    );
    if (limited !== undefined) {
      deps.drops.dropped("rate_limited", 1);
      return problem(
        429,
        "RATE_LIMITED",
        "Per-minute telemetry byte limit reached",
        { "retry-after": String(limited.retryAfterSec) },
      );
    }

    return { grant, body: new TextDecoder().decode(bytes) };
  }

  /** The log's lines, each as another process wrote it to its own stdout. */
  async function acceptLines(
    request: Request,
    authorize: () => Promise<IngestGrant | IngestRefusal>,
  ): Promise<Response> {
    const taken = await admitted(request, authorize, {
      wanted: deps.lines.wanted,
      rate: "lines:",
      maxBytes: LOG_LINES_BYTES,
    });
    if (taken instanceof Response) return taken;
    const { grant, body } = taken;
    const { records, unread } = logLinesOf(body);
    if (unread > 0) deps.drops.dropped("unread_line", unread);
    const { span, resource } = grant.identity;
    const {
      "werft.workspace_id": workspaceId,
      "werft.session_id": sessionId,
      "werft.attempt_id": attemptId,
    } = span;
    const rules = await rulesOf(workspaceId);
    for (const record of records) {
      const {
        workspace_id: _workspace,
        session_id: _session,
        attempt_id: _attempt,
        ...worded
      } = withoutWords(record);
      const line = await lineByRules(rules, grant.ownProcess ? record : worded);
      if (line === null) {
        deps.drops.dropped("unread_line", 1);
        continue;
      }
      deps.lines.write(
        {
          ...line,
          ...(workspaceId === undefined
            ? {}
            : { workspace_id: String(workspaceId) }),
          ...(sessionId === undefined ? {} : { session_id: String(sessionId) }),
          ...(attemptId === undefined ? {} : { attempt_id: String(attemptId) }),
        },
        {
          "service.namespace": "werft",
          ...(record.version === undefined
            ? {}
            : { "service.version": record.version }),
          "service.name": String(resource["service.name"]),
          "service.instance.id": String(resource["service.instance.id"]),
        },
      );
    }
    return new Response(null, { status: 204 });
  }

  async function accept(
    request: Request,
    authorize: () => Promise<IngestGrant | IngestRefusal>,
  ): Promise<Response> {
    const taken = await admitted(request, authorize, {
      wanted: deps.spansWanted,
      rate: "",
    });
    if (taken instanceof Response) return taken;
    const { grant, body } = taken;
    const spans = decodeTraceRequest(body);
    const allowed: ReadonlySet<string> | null = await grant.traceIds();
    const accepted = spans
      .filter(({ traceId }) => allowed === null || allowed.has(traceId))
      .map((span) => sanitizeSpan(span, grant));
    let rejected = spans.length - accepted.length;
    if (rejected > 0) deps.drops.dropped("foreign_trace", rejected);
    const refused = deps.queue.enqueue(accepted);
    rejected += refused;
    return reply(
      200,
      rejected === 0 ? {} : { partialSuccess: { rejectedSpans: rejected } },
    );
  }

  /**
   * What the engine of a session or a conversation wrote about itself. It
   * goes to the connection made for the engine, never the server's.
   */
  async function acceptEngine(
    request: Request,
    authorize: () => Promise<IngestGrant | IngestRefusal>,
    signal: MonitoringSignal,
  ): Promise<Response> {
    const { engine } = deps;
    const taken = await admitted(
      request,
      async () => {
        const grant = await authorize();
        return "status" in grant || grant.engine !== null
          ? grant
          : {
              status: 403,
              code: "FORBIDDEN",
              message: "This credential's process runs no engine",
            };
      },
      { wanted: () => engine?.wanted(signal) ?? false, rate: "engine:" },
    );
    if (taken instanceof Response) return taken;
    const { grant, body } = taken;
    // None can be told from words while they cannot be read.
    const models: ReadonlySet<string> =
      (await engine?.models().catch(() => null)) ?? new Set();
    // Asked again after the body: an owner's change holds at once.
    if (!engine?.wanted(signal) || grant.engine === null)
      return new Response(null, { status: 204 });
    const rewritten = engineRecords(engine, models, grant.engine);
    const rules = await rulesOf(grant.engine.ids["werft.workspace_id"]);
    const checked = <T>(records: EngineRecord<T>[]) =>
      Promise.all(records.map((record) => recordByRules(rules, record)));
    if (signal === "traces")
      engine.spans(await checked(decodeTraceRequest(body).map(rewritten.span)));
    else if (signal === "logs")
      for (const log of await checked(
        decodeLogsRequest(body).map(rewritten.log),
      ))
        engine.log(log);
    else {
      const { metrics, unread } = decodeMetricsRequest(body);
      if (unread > 0) deps.drops.dropped("unread_metric", unread);
      for (const metric of await checked(metrics.map(rewritten.metric)))
        engine.metric(metric);
    }
    return reply(200, {});
  }

  return async (request) => {
    const path = new URL(request.url).pathname;
    if (!isIngestPath(path)) {
      return problem(404, "NOT_FOUND", "Not found");
    }
    if (request.method !== "POST") {
      return problem(405, "BAD_REQUEST", "POST only", { allow: "POST" });
    }
    const type = request.headers.get("content-type") ?? "";
    if (path === "/v1/logs") {
      if (!/^application\/x-ndjson\s*(;|$)/i.test(type)) {
        return problem(
          415,
          "BAD_REQUEST",
          "Send one JSON record per line as application/x-ndjson",
        );
      }
    } else if (!/^application\/json\s*(;|$)/i.test(type)) {
      return problem(415, "BAD_REQUEST", "Send OTLP/JSON as application/json");
    }
    if (request.headers.get("content-encoding")) {
      return problem(415, "BAD_REQUEST", "Content-Encoding is not accepted");
    }
    const room = roomOf(path);
    if (inFlight[room] >= limits.maxConcurrent) {
      return problem(503, "BACKEND_UNAVAILABLE", "Busy", {
        "retry-after": "1",
      });
    }
    inFlight[room] += 1;
    try {
      return await handle(request, path);
    } catch (error) {
      if (error instanceof OtlpDecodeError)
        return problem(400, "BAD_REQUEST", error.message);
      return problem(500, "INTERNAL_ERROR", "Telemetry ingest failed");
    } finally {
      inFlight[room] -= 1;
    }
  };
}
