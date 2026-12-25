import type { ApiErrorCode } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  countQueries,
  noopTracer,
  parseTraceparent,
  SPAN_ATTRIBUTES,
  type Span,
  type SpanContext,
  type Tracer,
  turnTraceId,
} from "@werft-ai/observability";
import type { Context } from "hono";
import { matchedRoutes } from "hono/route";

/** What an error answer told its caller, as the app's error answer sets it. */
export interface ApiErrorNote {
  readonly code: ApiErrorCode;
  readonly retryable: boolean;
}

/**
 * The code on any answer that has one, a 4xx included: the span status and
 * `error.type` follow the HTTP convention, so this is where a 409's cause is.
 */
function setErrorNote(span: Span, note: ApiErrorNote | undefined): void {
  if (note === undefined) return;
  span.setAttribute(SPAN_ATTRIBUTES.errorCode, note.code);
  span.setAttribute(
    SPAN_ATTRIBUTES.errorCategory,
    API_ERROR_DEFINITIONS[note.code].category,
  );
  span.setAttribute(SPAN_ATTRIBUTES.errorRetryable, note.retryable);
}

/** The HTTP convention's `error.type` on a failed span: the status as text. */
function setServerError(span: Span, status: number): void {
  if (status < 500) return;
  span.setAttribute("error.type", String(status));
  span.setError(`HTTP ${status}`);
}

const TURN_SEQUENCE = /^[1-9][0-9]*$/;

/**
 * The template of the route a request is for, also when a middleware answers
 * ahead of it: `/v1/sessions/:id/turns`. With no such route it is the
 * narrowest middleware pattern that matched, as `/v1/*`. Always a registered
 * pattern, never the address sent, so it holds no id and its values are few.
 */
export function routeTemplate(context: Context): string {
  const matched = matchedRoutes(context);
  // Hono registers `use()` under the method ALL, and the first route
  // registered is the one that answers. The console's `GET *` is no route.
  const route = matched.find(
    ({ method, path }) => method !== "ALL" && !path.includes("*"),
  );
  if (route) return route.path;
  return (
    matched.filter(({ path }) => path !== "*" && path !== "/*").at(-1)?.path ??
    "*"
  );
}

function spanName(context: Context): string {
  return `${context.req.method} ${routeTemplate(context)}`;
}

/**
 * Routes whose statements are summed onto their span (`countQueries`)
 * instead of a span each: the most statements per request when measured,
 * the two GETs being what a client polls a session with.
 */
const QUERY_COUNTED_ROUTES: ReadonlySet<string> = new Set([
  "GET /v1/sessions/:id",
  "GET /v1/sessions/:id/pending-requests",
  "POST /v1/sessions",
  "POST /internal/worker/append-events",
  "POST /internal/worker/finalize",
]);

function underSpan<T>(
  context: Context,
  span: Span,
  work: () => Promise<T>,
): Promise<T> {
  return QUERY_COUNTED_ROUTES.has(spanName(context))
    ? countQueries(span, work)
    : work();
}

// ApiHttpError lives in app.ts, which imports this module.
function httpStatusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" && status >= 400 && status < 600
    ? status
    : undefined;
}

function errorNoteOf(error: unknown): ApiErrorNote | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { code, retryable } = error as { code?: unknown; retryable?: unknown };
  return typeof code === "string" &&
    Object.hasOwn(API_ERROR_DEFINITIONS, code) &&
    typeof retryable === "boolean"
    ? { code: code as ApiErrorCode, retryable }
    : undefined;
}

function sessionIdParam(context: Context): string | undefined {
  return context.req.path.startsWith("/v1/sessions/")
    ? context.req.param("id")
    : undefined;
}

/**
 * HTTP spans for the API, kept out of the Hono wiring so the span rules live
 * in one place and run against any `Tracer`.
 */
export class RequestTracing {
  constructor(private readonly tracer: Tracer = noopTracer) {}

  /**
   * Runs `work` inside the span of a `/v1` request. The span is always a new
   * root: the client's `traceparent` becomes a link, and its sampled flag is
   * not followed, so a client can neither join another trace nor mute ours.
   */
  async traceApiRequest<T>(
    context: Context,
    requestId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const path = context.req.path;
    if (path !== "/v1" && !path.startsWith("/v1/")) return work();

    const sent = context.req.header("traceparent");
    const client = sent === undefined ? undefined : parseTraceparent(sent);
    return this.tracer.withSpan(
      spanName(context),
      {
        kind: "server",
        parent: "root",
        ...(client === undefined ? {} : { links: [client] }),
        attributes: {
          "http.request.method": context.req.method,
          "http.route": routeTemplate(context),
          "werft.request_id": requestId,
        },
      },
      async (span) => {
        try {
          return await underSpan(context, span, work);
        } finally {
          const status = context.res.status;
          span.setAttribute("http.response.status_code", status);
          const sessionId = sessionIdParam(context);
          if (sessionId !== undefined) {
            span.setAttribute("werft.session_id", sessionId);
          }
          setErrorNote(
            span,
            context.get("apiError") as ApiErrorNote | undefined,
          );
          setServerError(span, status);
        }
      },
    );
  }

  /**
   * A worker gateway call is traced only as a child of its turn's trace: the
   * `traceparent` must carry the trace id derived from the session and turn
   * the call acts for. Anything else (no header, another trace, no turn)
   * gets no span, because heartbeats and long polls would otherwise fill the
   * collector with single-span traces.
   */
  async traceGatewayCall(
    context: Context,
    scope: { readonly session_id?: unknown; readonly turn_id?: unknown },
    work: () => Promise<Response>,
  ): Promise<Response> {
    const parent = this.turnParent(context, scope);
    if (parent === undefined) return work();
    const outcome = await this.tracer.withSpan<
      { response: Response } | { refusal: unknown }
    >(
      spanName(context),
      {
        kind: "server",
        parent,
        attributes: {
          "http.request.method": context.req.method,
          "http.route": routeTemplate(context),
          "werft.session_id": String(scope.session_id),
        },
      },
      async (span) => {
        try {
          const response = await underSpan(context, span, work);
          span.setAttribute("http.response.status_code", response.status);
          return { response };
        } catch (error) {
          // The gateway routes throw an HTTP error the app turns into the
          // response later. Settle the span like a response, then rethrow
          // outside it, so a 409 is not an error span.
          const status = httpStatusOf(error);
          if (status === undefined) throw error;
          span.setAttribute("http.response.status_code", status);
          setErrorNote(span, errorNoteOf(error));
          setServerError(span, status);
          return { refusal: error };
        }
      },
    );
    if ("refusal" in outcome) throw outcome.refusal;
    return outcome.response;
  }

  /**
   * As traceGatewayCall, for a call whose caller is known to act for its
   * scope only once it is answered: the span is written then, from `started`.
   */
  gatewayCallAnswered(
    context: Context,
    scope: { readonly session_id?: unknown; readonly turn_id?: unknown },
    started: number,
    status: number,
  ): void {
    const parent = this.turnParent(context, scope);
    if (parent === undefined) return;
    this.tracer
      .startSpan(spanName(context), {
        kind: "server",
        parent,
        startTime: started,
        attributes: {
          "http.request.method": context.req.method,
          "http.route": routeTemplate(context),
          "werft.session_id": String(scope.session_id),
          "http.response.status_code": status,
        },
      })
      .end();
  }

  private turnParent(
    context: Context,
    scope: { readonly session_id?: unknown; readonly turn_id?: unknown },
  ): SpanContext | undefined {
    const sent = context.req.header("traceparent");
    if (sent === undefined) return undefined;
    const { session_id: sessionId, turn_id: turnId } = scope;
    if (typeof sessionId !== "string" || typeof turnId !== "string") {
      return undefined;
    }
    if (!TURN_SEQUENCE.test(turnId)) return undefined;
    const parent = parseTraceparent(sent);
    if (parent === undefined) return undefined;
    return parent.traceId === turnTraceId(sessionId, Number(turnId))
      ? parent
      : undefined;
  }
}
