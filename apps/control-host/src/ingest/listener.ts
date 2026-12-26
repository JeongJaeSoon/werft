// The telemetry ingest listener's request handler: a fetch function with no
// Bun or Postgres in it. `worker -> POST /v1/traces (OTLP/JSON, bearer session
// credential) -> checks -> rewrite -> queue -> collector`. It answers from
// local state only; the collector is behind the queue. The conversation
// runtime sends one turn's spans per request the same way, under its own
// bearer and that turn's lease. Each credential has a lane of its own
// (attempt-lane.ts, conversation-lane.ts); this file picks one by the bearer
// and runs the rest alike.

import type { ApiErrorCode } from "@werft-ai/contracts";
import type { ContentMode, IngestSizes } from "@werft-ai/observability";
import {
  type ListenerLogger,
  listenerProblem,
} from "../api/listener-problem.ts";
import { attemptLane } from "./attempt-lane.ts";
import { conversationTurnLane, leaseOf } from "./conversation-lane.ts";
import type { ForwardQueue } from "./forward-queue.ts";
import { AttemptRateLimiter, TraceByteBudget } from "./limits.ts";
import { decodeTraceRequest, OtlpDecodeError } from "./otlp-json.ts";
import type {
  AttemptAuthenticator,
  Clock,
  ConversationRuntimeLane,
  DropCounter,
  IngestGrant,
  IngestRefusal,
  TurnTraceDirectory,
  ValueMasker,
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

export interface IngestDeps {
  readonly authenticator: AttemptAuthenticator;
  readonly turns: TurnTraceDirectory;
  readonly queue: ForwardQueue;
  readonly masker: ValueMasker;
  readonly drops: DropCounter;
  readonly limits: IngestLimits;
  /**
   * The installation settings, read at each request: a request while they
   * cannot be read is answered 503, to be sent again.
   */
  readonly sizes: () => Promise<IngestSizes>;
  /**
   * The installation's ceiling; a workspace's own mode is not plumbed yet.
   * Read at each request; while it cannot be read, spans keep no content.
   */
  readonly contentMode: () => Promise<ContentMode>;
  readonly clock?: Clock;
  readonly logger: ListenerLogger;
  /** Absent while the conversation runtime is off: its bearer is then unknown here. */
  readonly conversationRuntime?: ConversationRuntimeLane;
}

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
  const budget = new TraceByteBudget(clock);
  let inFlight = 0;
  const problem = (
    status: number,
    code: ApiErrorCode,
    message: string,
    headers: Record<string, string> = {},
  ) => listenerProblem(deps.logger, status, code, message, headers);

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
  async function handle(request: Request): Promise<Response> {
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
        () => accept(request, () => runtimeTurns(lease, runtimeToken)),
      );
    }
    return accept(request, () => attempts(token));
  }

  // The lane's answer as it stands now. Asked twice per request, of the
  // same lane: a body can take seconds to arrive, and what was true before
  // it is not what the spans are accepted under.
  async function accept(
    request: Request,
    authorize: () => Promise<IngestGrant | IngestRefusal>,
  ): Promise<Response> {
    const granted = async () => {
      const answer = await authorize();
      return "status" in answer
        ? problem(answer.status, answer.code, answer.message)
        : answer;
    };
    const first = await granted();
    if (first instanceof Response) return first;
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
      sizes.maxRequestBytes,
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
      grant.rateKey,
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

    let spans: ReturnType<typeof decodeTraceRequest>;
    try {
      spans = decodeTraceRequest(new TextDecoder().decode(bytes));
    } catch (error) {
      if (error instanceof OtlpDecodeError) {
        return problem(400, "BAD_REQUEST", error.message);
      }
      throw error;
    }

    const allowed: ReadonlySet<string> = await grant.traceIds();
    // Content goes on only while the settings say it may.
    const contentMode: ContentMode = grant.metadataOnly
      ? "metadata"
      : await deps.contentMode().catch((): ContentMode => "metadata");
    const accepted = [];
    let rejected = 0;
    for (const span of spans) {
      if (!allowed.has(span.traceId)) {
        rejected += 1;
        continue;
      }
      // UTF-8 bytes, as the limit is stated. The shared resource is left out:
      // it and the scope repeat on every span of the request and are capped
      // when decoded.
      const size = Buffer.byteLength(
        JSON.stringify({ ...span, resource: undefined, scope: undefined }),
      );
      const { overBudget } = budget.charge(
        span.traceId,
        size,
        sizes.maxBytesPerTrace,
      );
      accepted.push(
        sanitizeSpan(span, {
          identity: grant.identity,
          contentMode,
          contentDropped: overBudget,
          fenced: grant.fenced,
          masker: deps.masker,
        }),
      );
    }
    if (rejected > 0) deps.drops.dropped("foreign_trace", rejected);
    const refused = deps.queue.enqueue(accepted);
    rejected += refused;
    return reply(
      200,
      rejected === 0 ? {} : { partialSuccess: { rejectedSpans: rejected } },
    );
  }

  return async (request) => {
    const url = new URL(request.url);
    if (url.pathname !== "/v1/traces") {
      return problem(404, "NOT_FOUND", "Not found");
    }
    if (request.method !== "POST") {
      return problem(405, "BAD_REQUEST", "POST only", { allow: "POST" });
    }
    const type = request.headers.get("content-type") ?? "";
    if (!/^application\/json\s*(;|$)/i.test(type)) {
      return problem(415, "BAD_REQUEST", "Send OTLP/JSON as application/json");
    }
    if (request.headers.get("content-encoding")) {
      return problem(415, "BAD_REQUEST", "Content-Encoding is not accepted");
    }
    if (inFlight >= limits.maxConcurrent) {
      return problem(503, "BACKEND_UNAVAILABLE", "Busy", {
        "retry-after": "1",
      });
    }
    inFlight += 1;
    try {
      return await handle(request);
    } catch {
      return problem(500, "INTERNAL_ERROR", "Telemetry ingest failed");
    } finally {
      inFlight -= 1;
    }
  };
}
