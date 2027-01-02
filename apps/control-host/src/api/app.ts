import { OpenAPIHono } from "@hono/zod-openapi";
import {
  AGENT_SAVE_BODY_MAX_BYTES,
  type ApiErrorCode,
  apiErrorResponseSchema,
  apiRootResponseSchema,
  githubRefusalStatus,
  healthResponseSchema,
  LINK_MESSAGES,
  MASKED_HEADER_NAME,
  ownerScopeOf,
  PAYLOAD_TOO_LARGE_ISSUE,
  type Principal,
  REQUEST_BODY_MAX_BYTES,
  type RequestBodyInvalidDetails,
  readyResponseSchema,
  SETTINGS_IMPORT_BODY_MAX_BYTES,
  SKILL_UPLOAD_BODY_MAX_BYTES,
  WEB_BUILD_HEADER_NAME,
  type WebSessionId,
} from "@werft-ai/contracts";
import {
  API_ERROR_DEFINITIONS,
  type RetryCase,
  retryableOf,
} from "@werft-ai/contracts/errors";
import {
  type ConnectionFailureKind,
  connectionFailureKind,
  currentLineRank,
  type LineRank,
  RequestDeadlineExceededError,
  runWithLineRank,
  runWithRequestSignal,
} from "@werft-ai/db/pool";
import {
  createLogger,
  type StructuredLogger,
  type Tracer,
} from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type Caller,
  CodedError,
  type ConversationRuntimeBearer,
  callerFor,
  type IdentityStore,
  InstallationConfigUnavailableError,
  InvalidCursorError,
  isKeyServiceAway,
  KeyServiceError,
  localDiskFull,
  type ResolvedWebSession,
  reasonCodeOf,
  roleHolds,
  SessionServiceError,
} from "@werft-ai/platform";
import { maskSecretShapes } from "@werft-ai/system";
import type { Context, Handler, MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import {
  AGENT_REF_PATHS,
  type HiddenAgentRefs,
  withoutHiddenAgents,
} from "./agent-refs.ts";
import type { SlackEventResponses } from "./api-metrics.ts";
import { registerApiReferenceRoutes } from "./api-reference.ts";
import { createAuthenticator, csrfViolation } from "./auth.ts";
import {
  BODY_DEADLINE_MS,
  CLOSING_IDLE_TIMEOUT_SECONDS,
  isFileUpload,
  readBodyWithin,
  requestDeadline,
  withinRequest,
} from "./deadline.ts";
import { keyMayCall } from "./key-routes.ts";
import type { ApiKeyStore } from "./keys.ts";
import { INTERNAL_ROUTE_RANKS, V1_ROUTE_RANKS } from "./line-ranks.ts";
import type { HandWrittenRouteId } from "./old-routes.ts";
import {
  type ApiOperationId,
  apiRouteConfig,
  buildOpenApiDocument,
} from "./openapi.ts";
import {
  PHOTO_READ_MS,
  type PhotoVersions,
  personPaths,
  withPersonPhotos,
} from "./person-photos.ts";
import type { ReadinessProbe } from "./readiness.ts";
import { RENAMED, renamedIn, renamedPath } from "./renamed.ts";
import {
  type ApiErrorNote,
  RequestTracing,
  routeTemplate,
} from "./request-tracing.ts";
import { actionForScope, missingScope } from "./scope-policy.ts";
import { createWebDistHandler, webBuildOf } from "./web-dist.ts";

interface ApiVariables {
  // The alpha partition key; every existing route authorizes on it alone.
  ownerId: string;
  principal: Principal;
  // What every session service is called as.
  caller: Caller;
  hiddenAgentRefs: HiddenAgentRefs;
  photoVersions: PhotoVersions;
  // Present on the cookie path only.
  webSession?: ResolvedWebSession;
  requestId: string;
  // Re-runs the credential check that admitted this request; false once the
  // key is revoked. Long-lived responses (SSE) call it on their clock so a
  // revocation ends the stream instead of outliving it.
  reauthenticate: () => Promise<boolean>;
  // The idle clock while the handler does database work: above the request
  // deadline under /v1, off (0) elsewhere.
  handlerIdleSeconds?: number;
  // The error answer's code, for the request's span.
  apiError?: ApiErrorNote;
  // The conversation runtime token its own routes were asked with.
  runtimeToken?: ConversationRuntimeBearer;
}

interface ApiBindings {
  // Sets the server's idle clock for this request, in seconds; 0 stops it.
  // The app lifts it above the request deadline (or stops it) for database
  // work so a response that waits on the pool's timeouts is not reset
  // mid-flight, and re-arms it while it ingests a body so a slow sender is
  // still cut off.
  setIdleTimeout?: (seconds: number) => void;
  // The socket peer's address, as the server saw it.
  clientAddress?: string;
}

export type ApiEnvironment = {
  Bindings: ApiBindings;
  Variables: ApiVariables;
};

const BODYLESS_METHODS = new Set(["GET", "HEAD"]);

// Authenticated routes whose documented body is larger than the default; the
// route passes the same limit to parseJsonBody. Only a console session of a
// workspace owner gets it; anyone else reads no more than the default, and a
// member saving an agent does so within it.
function largeBodyLimit(
  route: string,
  skillUploads: boolean,
): number | undefined {
  if (route === "POST /v1/workspace/skills") {
    return skillUploads ? SKILL_UPLOAD_BODY_MAX_BYTES : undefined;
  }
  if (route === "POST /v1/installation/settings/import") {
    return SETTINGS_IMPORT_BODY_MAX_BYTES;
  }
  return route === "POST /v1/agents" ||
    /^PATCH \/v1\/agents\/[^/]+$/.test(route)
    ? AGENT_SAVE_BODY_MAX_BYTES
    : undefined;
}
// What a connection gets while bytes are still expected; above
// BODY_DEADLINE_MS, so a sender that stops outright gets the 408 too rather
// than a reset.
export const BODY_IDLE_TIMEOUT_SECONDS = 20;

export type ApiRouter = OpenAPIHono<ApiEnvironment>;

// The pool's line takes what the rest of the request does in this rank.
const rankedAs =
  (rank: LineRank): MiddlewareHandler<ApiEnvironment> =>
  (_context, next) =>
    runWithLineRank(rank, next);

function registerOpenApiRoute(
  router: ApiRouter,
  operationId: ApiOperationId,
  handler: Handler<ApiEnvironment>,
  options: {
    basePath?: string;
    middleware?: MiddlewareHandler<ApiEnvironment>;
  } = {},
): void {
  const route = apiRouteConfig(operationId, options.basePath);
  const rank = V1_ROUTE_RANKS[operationId];
  const agentRefs = AGENT_REF_PATHS[operationId];
  const people = personPaths().get(operationId);
  const middleware = [
    ...(rank === undefined ? [] : [rankedAs(rank)]),
    ...(people === undefined ? [] : [withPersonPhotos(people)]),
    ...(agentRefs === undefined ? [] : [withoutHiddenAgents(agentRefs)]),
    ...(options.middleware ? [options.middleware] : []),
  ];
  const registered = middleware.length > 0 ? { ...route, middleware } : route;
  // The config is found by operation id at runtime, so there is no per-route
  // type for OpenAPIHono to check the handler against.
  router.openapi(registered as never, handler as never);
}

export function apiRoute(
  router: ApiRouter,
  operationId: HandWrittenRouteId,
  handler: Handler<ApiEnvironment>,
): void;
export function apiRoute(
  router: ApiRouter,
  operationId: HandWrittenRouteId,
  middleware: MiddlewareHandler<ApiEnvironment>,
  handler: Handler<ApiEnvironment>,
): void;
export function apiRoute(
  router: ApiRouter,
  operationId: HandWrittenRouteId,
  middlewareOrHandler:
    | MiddlewareHandler<ApiEnvironment>
    | Handler<ApiEnvironment>,
  handler?: Handler<ApiEnvironment>,
): void {
  registerOpenApiRoute(
    router,
    operationId,
    handler ?? (middlewareOrHandler as Handler<ApiEnvironment>),
    {
      basePath: "/v1",
      ...(handler ? { middleware: middlewareOrHandler } : {}),
    },
  );
}

export interface CreateApiAppOptions {
  keyStore?: ApiKeyStore;
  // Enables the cookie-session path of the /v1 middleware.
  identity?: IdentityStore;
  logger?: StructuredLogger;
  registerRoutes?: (router: ApiRouter) => void;
  // Mounted under /v1 ahead of the auth middleware: the public allowlist
  // (bootstrap, login, invite accept). Anything not registered here still
  // falls through to the authenticated router and answers 401. Each route
  // attaches ingestThenStopClock itself.
  registerPublicRoutes?: (router: ApiRouter) => void;
  // Mounted under /internal, outside the /v1 API-key middleware; each
  // internal route family brings its own authentication. For tests that drive
  // both from one app: the server mounts these on createInternalApiApp, so
  // its public listener has none.
  registerInternalRoutes?: (router: ApiRouter) => void;
  // Backs GET /readyz; without one the process reports 503 NOT_READY, so a
  // build that forgot to wire the probe is never routed traffic.
  readiness?: ReadinessProbe;
  // Overrides REQUEST_DEADLINE_MS, for tests.
  requestDeadlineMs?: number;
  webDistDir?: string | undefined;
  authorization?: AuthorizationPolicy;
  // Without one, an answer that names an agent (AGENT_REF_PATHS) fails.
  hiddenAgentRefs?: HiddenAgentRefs;
  // Without one, no answer has a `photo_url`.
  photoVersions?: PhotoVersions;
  // Without one, requests are not traced and nothing else changes.
  tracer?: Tracer;
  // The skill upload route is registered, so its larger body limit applies.
  skillUploads?: boolean;
  // Counts every answer to Slack's events URL, the deadline's 503 included.
  slackEventResponses?: Pick<SlackEventResponses, "count">;
  // Logged beside a storage 503; without one the line has no counts.
  storagePressure?: StoragePressure;
}

/** How full the request pool and the heartbeat line were, in counts only. */
export type StoragePressure = () => {
  pool_waiting: number;
  pool_total: number;
  pool_idle: number;
  heartbeat_waiting: number;
};

export class ApiHttpError extends CodedError<ApiErrorCode> {
  constructor(
    readonly status: ContentfulStatusCode,
    code: ApiErrorCode,
    message: string,
    // Sent as Retry-After: when a retry is worth making, not a promise.
    readonly retryAfterSeconds?: number,
    readonly details: unknown = null,
    retryCase?: RetryCase,
  ) {
    super(code, message, { reason: retryCase ?? reasonCodeOf(details) });
  }
}

// A lost connection or a pool line that stopped moving (isConnectionFailure;
// a line that moves is waited out, never answered), insufficient resources (53xxx:
// too many connections, disk full), operator intervention (57xxx: a
// shutdown on command, and 57014 for a statement_timeout cancel), a transaction rolled
// back for losing to a concurrent one (40001 serialization, 40P01 deadlock,
// 55P03 a lock_timeout: nothing it wrote landed, so the same request can
// simply be sent again), or the request's own deadline. Walks the cause
// chain because Drizzle and pg-pool both wrap the original error.
export function isStorageUnavailable(error: unknown): boolean {
  return storageFailure(error) !== null;
}

/** What a start that opens the installation's key waits out. */
export const isKeyAway = (error: unknown): boolean =>
  isKeyServiceAway(error) || isStorageUnavailable(error);

export type StorageFailureCause =
  | "request_deadline"
  | ConnectionFailureKind
  | "sqlstate";

/**
 * Which of the storage failures above it was, for the log: never the
 * error's text, only the cause and a SQLSTATE when the link that decided it
 * carries one (a statement timeout and a lock timeout read the same to the
 * caller). Every SQLSTATE has a digit; a five-letter socket code such as
 * EPIPE has none and is no SQLSTATE.
 */
export function storageFailure(
  error: unknown,
): { cause: StorageFailureCause; sqlstate: string | null } | null {
  for (let depth = 0, current = error; depth < 5; depth += 1) {
    if (current instanceof RequestDeadlineExceededError) {
      return { cause: "request_deadline", sqlstate: null };
    }
    const code = (current as { code?: unknown } | null)?.code;
    const sqlstate =
      typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) && /\d/.test(code)
        ? code
        : null;
    const kind = connectionFailureKind(current);
    if (kind !== null) return { cause: kind, sqlstate };
    if (
      sqlstate !== null &&
      (sqlstate.startsWith("53") ||
        sqlstate.startsWith("57") ||
        sqlstate === "40001" ||
        sqlstate === "40P01" ||
        sqlstate === "55P03")
    ) {
      return { cause: "sqlstate", sqlstate };
    }
    if (!(current instanceof Error) || !current.cause) {
      return null;
    }
    current = current.cause;
  }
  return null;
}

export function storageUnavailableError(): ApiHttpError {
  return new ApiHttpError(
    503,
    "BACKEND_UNAVAILABLE",
    "Storage is unavailable, retry later",
    1,
  );
}

/**
 * A service's refusal as an answer: its code's status in the table, a GitHub
 * refusal's by its reason, and 500 for a code that is never an HTTP answer (a
 * session event's). Storage outages are answered by the error hook.
 */
export function serviceErrorAnswer(error: unknown): ApiHttpError | undefined {
  if (error instanceof SessionServiceError) {
    return new ApiHttpError(
      error.code === "GITHUB_REFUSED"
        ? githubRefusalStatus(reasonCodeOf(error.details))
        : (API_ERROR_DEFINITIONS[error.code].status ?? 500),
      error.code,
      error.message,
      error.retry?.afterSeconds,
      error.details,
      error.retryCase,
    );
  }
  if (error instanceof InvalidCursorError) {
    return new ApiHttpError(400, "BAD_REQUEST", "Invalid cursor");
  }
  return undefined;
}

// What the app answers around the handlers; route tests need not produce
// these to match the OpenAPI document (route-error-coverage.ts).
// The error hook, on any route, for a failure nothing mapped.
export const globalRouteErrors = [500];
// The auth middleware, on every authenticated /v1 route.
export const rootRouteErrors = [401, 503];
// What the same middleware adds on an unsafe method: the CSRF refusal of a
// cookie principal.
export const mutationRouteErrors = [403];
// What every /v1 route that reads a body can answer before its handler runs,
// public or not: the body deadline.
export const bodyRouteErrors = [408];

const missingKeyStore: ApiKeyStore = {
  async find() {
    return null;
  },
};

function errorResponse(
  context: Context<ApiEnvironment>,
  status: ContentfulStatusCode,
  code: ApiErrorCode,
  message: string,
  details: unknown = null,
  retryable = retryableOf(code, reasonCodeOf(details)),
): Response {
  context.set("apiError", { code, retryable });
  return context.json(
    apiErrorResponseSchema.parse({
      error: {
        code,
        message,
        retryable,
        request_id: context.get("requestId"),
        details,
      },
    }),
    status,
  );
}

// The fields a person writes why in. What they hold stays in the audit log, so
// a pasted key is masked before the schema, a handler or an error reads it.
export const WRITTEN_REASON_FIELDS = [
  "reason",
  "justification",
  "justification_reference",
  "evidence_ref",
  "note",
] as const;

/** Masks those fields of a request body in place; true when one changed. */
function maskWrittenReasons(body: unknown): boolean {
  if (typeof body !== "object" || body === null) return false;
  const fields = body as Record<string, unknown>;
  let masked = false;
  for (const name of WRITTEN_REASON_FIELDS) {
    const written = fields[name];
    if (typeof written !== "string") continue;
    const shown = maskSecretShapes(written);
    if (shown === written) continue;
    fields[name] = shown;
    masked = true;
  }
  return masked;
}

/** Before the schema, which may drop an unknown field without a word. */
export function refuseRenamed(input: unknown): void {
  const said = renamedIn(input);
  if (said === null) return;
  throw new SessionServiceError("BAD_REQUEST", said, undefined, RENAMED);
}

export async function parseJsonBody<T extends z.ZodType>(
  context: Context<ApiEnvironment>,
  schema: T,
  maxBytes = REQUEST_BODY_MAX_BYTES,
  /** Applied to the parsed JSON before the schema reads it. */
  reviver?: (key: string, value: unknown) => unknown,
): Promise<z.infer<T>> {
  // Measure the bytes actually received; Content-Length can be absent or lie.
  const raw = await context.req.arrayBuffer();
  if (raw.byteLength > maxBytes) {
    throw new ApiHttpError(413, "PAYLOAD_TOO_LARGE", "Request body too large");
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(raw), reviver);
  } catch {
    throw new ApiHttpError(400, "BAD_REQUEST", "Invalid JSON body");
  }
  refuseRenamed(body);
  const masked = maskWrittenReasons(body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const oversized = parsed.error.issues.some(
      (issue) =>
        issue.code === "custom" &&
        issue.params?.code === PAYLOAD_TOO_LARGE_ISSUE,
    );
    if (oversized) {
      throw new ApiHttpError(
        413,
        "PAYLOAD_TOO_LARGE",
        "Request field too large",
      );
    }
    const details: RequestBodyInvalidDetails = {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
        ...(issue.code === "custom" && typeof issue.params?.code === "string"
          ? { code: issue.params.code }
          : {}),
      })),
    };
    throw new ApiHttpError(
      400,
      "BAD_REQUEST",
      "Request body is invalid",
      undefined,
      details,
    );
  }
  if (masked) context.header(MASKED_HEADER_NAME, "true");
  return parsed.data;
}

export function jsonWithSchema<T extends z.ZodType>(
  context: Context<ApiEnvironment>,
  schema: T,
  value: z.input<T>,
  status: ContentfulStatusCode = 200,
): Response {
  return context.json(schema.parse(value), status);
}

/**
 * The caller of a route that hands out a copy to keep outside Werft: each is a
 * row of its own in the audit log, not counted with the screens opened.
 */
export function callerTakingCopy(context: Context<ApiEnvironment>): Caller {
  const caller = context.get("caller");
  const { read_only: _, ...subject } = caller.subject;
  return { ...caller, subject };
}

function setHandlerClock(context: Context<ApiEnvironment>): void {
  (context.env?.setIdleTimeout ?? (() => {}))(
    context.get("handlerIdleSeconds") ?? 0,
  );
}

// Read and bound a body under the idle clock and BODY_DEADLINE_MS; the
// caller sets the handler's clock afterwards for its database work. The bytes
// go into Hono's body cache, so parseJsonBody reads the same bytes. Returns
// the 408 or 413 to send, or null.
async function ingestBody(
  context: Context<ApiEnvironment>,
  maxBytes = REQUEST_BODY_MAX_BYTES,
): Promise<Response | null> {
  if (BODYLESS_METHODS.has(context.req.method)) {
    return null;
  }
  const setIdleTimeout = context.env?.setIdleTimeout ?? (() => {});
  setIdleTimeout(BODY_IDLE_TIMEOUT_SECONDS);
  const read = await readBodyWithin(
    context.req.raw,
    BODY_DEADLINE_MS,
    maxBytes,
  );
  if (read.kind !== "read") {
    // The rest of the body may still be on its way; close rather than keep
    // the connection for the next request behind it.
    context.header("Connection", "close");
    // Outside /v1 no deadline middleware follows to shorten the clock.
    setIdleTimeout(CLOSING_IDLE_TIMEOUT_SECONDS);
    // Nothing has run yet, so sending a late request again is safe.
    return read.kind === "timeout"
      ? errorResponse(
          context,
          408,
          "REQUEST_TIMEOUT",
          "Request body was not received in time",
        )
      : errorResponse(
          context,
          413,
          "PAYLOAD_TOO_LARGE",
          "Request body too large",
        );
  }
  // Hono keeps the pending read per body type here (#cachedBody); its
  // declared type is the Body interface, not what it actually stores.
  (
    context.req.bodyCache as unknown as { arrayBuffer?: Promise<ArrayBuffer> }
  ).arrayBuffer = Promise.resolve(read.bytes);
  return null;
}

/**
 * A body its route reads itself (`isFileUpload`), under the idle clock a
 * sender has. Once it has all come the clock is off: a large file's store
 * takes its time, and the request's own deadline still ends it.
 */
export async function* bodyAsItComes(
  context: Context<ApiEnvironment>,
): AsyncGenerator<Uint8Array> {
  const setIdleTimeout = context.env?.setIdleTimeout ?? (() => {});
  setIdleTimeout(BODY_IDLE_TIMEOUT_SECONDS);
  try {
    if (context.req.raw.body) yield* context.req.raw.body;
  } catch {
    // The sender stopped, or went: nothing was kept.
    throw new SessionServiceError(
      "REQUEST_TIMEOUT",
      "Request body was not received in time",
    );
  }
  setIdleTimeout(0);
}

// Body under the clock, then the handler's clock: what every route outside
// the /v1 principal middleware does. Public /v1 routes attach
// it per route, never as a `*` middleware: that router is mounted ahead of
// the authenticated one, so a wildcard there would read every /v1 body
// before authentication and undo the auth-before-body rule.
export function ingestThenStopClockWithin(maxBytes: number) {
  return async (
    context: Context<ApiEnvironment>,
    next: () => Promise<void>,
  ): Promise<Response | undefined> => {
    const rejected = await ingestBody(context, maxBytes);
    if (rejected) {
      return rejected;
    }
    setHandlerClock(context);
    await next();
    return undefined;
  };
}

export const ingestThenStopClock = ingestThenStopClockWithin(
  REQUEST_BODY_MAX_BYTES,
);

/**
 * Request id, trace span, completion log and the client's hang-up signal
 * for the pool's line, on every listener's app.
 */
function useRequestLog(
  app: ApiRouter,
  logger: StructuredLogger,
  tracing: RequestTracing,
): void {
  app.use("*", async (context, next) => {
    const requestId = crypto.randomUUID();
    const startedAt = performance.now();
    context.set("requestId", requestId);
    context.header("X-Request-Id", requestId);
    // The span encloses the completion log below, so that line carries it.
    await logger.withContext({ request_id: requestId }, () =>
      tracing.traceApiRequest(context, requestId, async () => {
        try {
          await runWithRequestSignal(context.req.raw.signal, next);
        } finally {
          const status = context.res.status;
          // Worker routes are too frequent to log every call; their 5xx are
          // what a lost lease is traced back to.
          if (
            context.req.path === "/v1" ||
            context.req.path.startsWith("/v1/") ||
            (status >= 500 && context.req.path.startsWith("/internal/"))
          ) {
            logger.info("API request completed", {
              event: "api.request.completed",
              operation: "api_request",
              outcome:
                status < 400
                  ? "succeeded"
                  : status < 500
                    ? "client_error"
                    : "server_error",
              reason_code: status < 400 ? "none" : `http_${status}`,
              route_template: routeTemplate(context),
              method: context.req.method,
              status,
              duration_ms: Math.round(performance.now() - startedAt),
            });
          }
        }
      }),
    );
  });
}

/**
 * Who may read a thing decides whether it answers 404, so no error is one a
 * proxy in front may keep and hand to the next person.
 */
function useUncachedErrors(app: ApiRouter): void {
  app.use("*", async (context, next) => {
    await next();
    if (context.res.status >= 400) context.header("Cache-Control", "no-store");
  });
}

/** A storage 503's log fields, or null when the error is no storage failure. */
export function storageFailureFields(
  error: unknown,
  pressure: StoragePressure | undefined,
): Record<string, string | number | null> | null {
  const failure = storageFailure(error);
  if (failure === null) return null;
  // The rank the request waits in the pool's line with.
  return { ...failure, line_rank: currentLineRank(), ...pressure?.() };
}

/**
 * The log fields of a request whose caller hung up while it stood in the
 * pool's line (the pool refused it at its deadline, nobody read the answer),
 * or null for any other failure or a caller that is still there.
 */
export function callerLeftFields(
  error: unknown,
  gone: AbortSignal,
  pressure: StoragePressure | undefined,
): Record<string, string | number | null> | null {
  if (!gone.aborted || storageFailure(error)?.cause !== "request_deadline") {
    return null;
  }
  const counts = pressure?.();
  return {
    line_rank: currentLineRank(),
    pool_waiting: counts?.pool_waiting ?? null,
    pool_total: counts?.pool_total ?? null,
  };
}

function useErrorHandlers(
  app: ApiRouter,
  logger: StructuredLogger,
  pressure: StoragePressure | undefined,
): void {
  app.notFound((context) => {
    const moved = renamedPath(context.req.path);
    const [said, details] =
      moved === null ? ["Resource not found", null] : [moved, RENAMED];
    return errorResponse(context, 404, "NOT_FOUND", said, details);
  });
  const logStorageFailure = (
    context: Context<ApiEnvironment>,
    storage: Record<string, string | number | null>,
  ) =>
    logger.warn("Storage unavailable during API request", {
      method: context.req.method,
      path: context.req.path,
      // What the metric is split by: `path` holds ids.
      route_template: routeTemplate(context),
      ...storage,
      metric: "storage_unavailable_total",
      value: 1,
    });
  app.onError((error, context) => {
    // A service's refusal a route did not pass through mapped() answers the
    // same as one it did.
    const answer =
      error instanceof ApiHttpError ? error : serviceErrorAnswer(error);
    if (answer) {
      // An unwrapped AuthorizationUndecidedError is a storage outage too: its
      // answer is the storage 503, so its log is too.
      if (!(error instanceof ApiHttpError)) {
        const storage = storageFailureFields(error, pressure);
        if (storage !== null) logStorageFailure(context, storage);
      } else if (error.cause instanceof Error) {
        // An answer that leaves its cause out (a worker call's 503) keeps it
        // here, masked as every logged error is.
        logger.warn("API request answered without its cause", {
          error: error.cause,
          code: error.code,
          method: context.req.method,
          path: context.req.path,
          ...(localDiskFull(error.cause)
            ? {
                route_template: routeTemplate(context),
                metric: "local_disk_full_total",
                value: 1,
              }
            : {}),
        });
      }
      if (answer.retryAfterSeconds !== undefined) {
        context.header("Retry-After", String(answer.retryAfterSeconds));
      }
      return errorResponse(
        context,
        answer.status,
        answer.code,
        answer.message,
        answer.details,
        answer.retryable,
      );
    }
    // A limit with no value this release accepts, or settings not read for
    // too long: what it sets is refused, never run on a default.
    if (error instanceof InstallationConfigUnavailableError) {
      return errorResponse(context, 503, "BACKEND_UNAVAILABLE", error.message);
    }
    if (error instanceof KeyServiceError) {
      logger.warn("The key service was not usable during an API request", {
        error,
        method: context.req.method,
        path: context.req.path,
      });
      // Whoever asked reads this; why the key service is not usable is for
      // owners, in the installation's status.
      return errorResponse(
        context,
        503,
        "BACKEND_UNAVAILABLE",
        "A stored credential could not be opened or kept: the key service cannot be used",
        { reason_code: "key_service" },
        error.retryable,
      );
    }
    // The key lookup in the auth middleware runs before any route, so a
    // database outage must map to 503 here, not only inside the handlers.
    const storage = storageFailureFields(error, pressure);
    if (storage !== null) {
      const unavailable = storageUnavailableError();
      logStorageFailure(context, storage);
      context.header("Retry-After", String(unavailable.retryAfterSeconds));
      return errorResponse(
        context,
        unavailable.status,
        unavailable.code,
        unavailable.message,
      );
    }
    logger.error("Unhandled API request error", {
      // The logger lifts an Error to the record's masked `error`; a thrown
      // value that is not an Error is never logged.
      ...(error instanceof Error ? { error } : {}),
      error_name: error instanceof Error ? error.name : "UnknownError",
      method: context.req.method,
      path: context.req.path,
    });
    return errorResponse(
      context,
      500,
      "INTERNAL_ERROR",
      "Internal server error",
    );
  });
}

function mountInternalRoutes(
  app: ApiRouter,
  register: (router: ApiRouter) => void,
): void {
  const internal = new OpenAPIHono<ApiEnvironment>({ strict: false });
  // These routes are outside the /v1 middleware but need the same clock
  // management, and more of it: the gateway's long poll holds a connection
  // open for longer than the server's idle default, so a poll that finds
  // no input would be cut off mid-wait. Each internal family authenticates
  // itself, so the body is read under the clock and the clock is then
  // stopped for the handler.
  // Hono routes on the decoded path, but the ALB's 404 rule for /internal
  // matches the path as sent, so /%69nternal would pass the ALB through the
  // console's "/" rule and land here. Only the undecoded prefix counts.
  internal.use("*", async (context, next) => {
    const sent = new URL(context.req.url).pathname;
    if (sent !== "/internal" && !sent.startsWith("/internal/")) {
      return errorResponse(context, 404, "NOT_FOUND", "Resource not found");
    }
    await next();
  });
  internal.use("*", (context, next) =>
    runWithLineRank(
      INTERNAL_ROUTE_RANKS.get(
        `${context.req.method} ${routePath(context, -1)}`,
      ) ?? "other",
      next,
    ),
  );
  internal.use("*", ingestThenStopClock);
  register(internal);
  app.route("/internal", internal);
}

/**
 * The app the internal listener serves: /internal alone, without the
 * console, /v1, the probes or the API reference, so the public listener
 * never needs an /internal route.
 */
export function createInternalApiApp(options: {
  logger?: StructuredLogger;
  tracer?: Tracer;
  registerInternalRoutes: (router: ApiRouter) => void;
  storagePressure?: StoragePressure;
}): ApiRouter {
  const logger = options.logger ?? createLogger();
  const app = new OpenAPIHono<ApiEnvironment>({ strict: false });
  useRequestLog(app, logger, new RequestTracing(options.tracer));
  useUncachedErrors(app);
  mountInternalRoutes(app, options.registerInternalRoutes);
  useErrorHandlers(app, logger, options.storagePressure);
  return app;
}

export function createApiApp(options: CreateApiAppOptions = {}): ApiRouter {
  const keyStore = options.keyStore ?? missingKeyStore;
  const logger = options.logger ?? createLogger();
  const app = new OpenAPIHono<ApiEnvironment>({ strict: false });
  const v1 = new OpenAPIHono<ApiEnvironment>({ strict: false });
  const tracing = new RequestTracing(options.tracer);
  useRequestLog(app, logger, tracing);
  useUncachedErrors(app);

  // Probes sit outside /v1 so an orchestrator needs no API key to call them.
  registerOpenApiRoute(app, "getHealth", (context) =>
    jsonWithSchema(context, healthResponseSchema, { status: "ok" }),
  );
  registerOpenApiRoute(app, "getReady", async (context) => {
    const result = options.readiness
      ? await options.readiness()
      : ({
          ready: false,
          check: "config",
          reason: "no readiness probe",
        } as const);
    if (!result.ready) {
      logger.warn("API readiness check failed", {
        check: result.check,
        reason: result.reason,
      });
      return errorResponse(
        context,
        503,
        "NOT_READY",
        `Not ready: ${result.check} check failed`,
        { check: result.check },
      );
    }
    return jsonWithSchema(context, readyResponseSchema, {
      status: "ready",
      checks: { database: "ok", schema: "ok", config: "ok" },
      ...(result.detail === undefined ? {} : { detail: result.detail }),
    });
  });

  registerApiReferenceRoutes(app);

  const authenticator = createAuthenticator({
    keyStore,
    logger,
    ...(options.identity ? { identity: options.identity } : {}),
  });
  const slackEventResponses = options.slackEventResponses;
  if (slackEventResponses !== undefined) {
    // Slack only POSTs; other methods would dilute the failure share.
    app.use("/v1/slack/events/:agent_id", async (context, next) => {
      await next();
      if (context.req.method === "POST") {
        slackEventResponses.count(context.res.status);
      }
    });
  }
  const webBuild = options.webDistDir && webBuildOf(options.webDistDir);
  if (webBuild) {
    app.use("/v1/*", async (context, next) => {
      await next();
      context.header(WEB_BUILD_HEADER_NAME, webBuild);
    });
  }
  // Ahead of both /v1 routers, so the public routes are bounded too.
  app.use(
    "/v1/*",
    requestDeadline({
      logger,
      expired: storageUnavailableError,
      ...(options.requestDeadlineMs === undefined
        ? {}
        : { deadlineMs: options.requestDeadlineMs }),
    }),
  );
  // Who sends it is not known until the key lookup has run; that lookup and
  // anything public waits as a person's.
  app.use("/v1/*", rankedAs("person"));
  registerOpenApiRoute(app, "getOpenApiDocument", (context) =>
    context.json(buildOpenApiDocument()),
  );
  const hiddenAgentRefs =
    options.hiddenAgentRefs ??
    (() => {
      throw new Error("nothing says which agents a caller is told of");
    });
  // The answer is ready, and a write has landed: a photo neither fails it nor
  // holds it up.
  const photoVersions: PhotoVersions = async (workspaceId, userIds) => {
    const read = options.photoVersions;
    if (!read) return new Map();
    try {
      return await withinRequest(PHOTO_READ_MS, () =>
        read(workspaceId, userIds),
      );
    } catch (error) {
      logger.warn("Photos not read", { error });
      return new Map();
    }
  };
  v1.use("*", async (context, next) => {
    // Authenticate before touching the body, so an unauthenticated sender
    // cannot hold a connection open by dripping bytes; the key lookup is
    // database work, which requestDeadline already set the clock for.
    const authenticated = await authenticator.authenticate(context);
    if (!authenticated) {
      logger.info("API authentication failed", {
        method: context.req.method,
        path: context.req.path,
      });
      return errorResponse(
        context,
        401,
        "UNAUTHORIZED",
        // A link opened from Slack lands here before any login; the person
        // may have no account at all, and should learn who can invite them.
        context.req.path.startsWith("/v1/linked-accounts")
          ? LINK_MESSAGES.signInRequired
          : "Authentication is required",
      );
    }
    const caller = callerFor(
      authenticated.principal,
      { kind: authenticated.webSession ? "web" : "api" },
      context.get("requestId"),
      authenticated.storedKey,
      authenticated.webSession?.sessionId as WebSessionId | undefined,
    );
    if (BODYLESS_METHODS.has(context.req.method)) {
      caller.subject.read_only = true;
    }
    if (
      authenticated.storedKey !== undefined &&
      !keyMayCall(
        authenticated.storedKey.kind,
        context.req.method,
        context.req.path,
      )
    ) {
      logger.info("API request refused: route not open to API keys", {
        method: context.req.method,
        path: context.req.path,
        key_kind: authenticated.storedKey.kind,
      });
      // A role action, which the policy refuses to every key and records.
      await options.authorization
        ?.authorize({
          subject: caller.subject,
          action: "workspace.manage",
          resource: {
            kind: "workspace",
            id: caller.ownerId,
            owner_scope: caller.ownerId,
          },
          request_id: caller.requestId,
        })
        .catch(() => undefined);
      return errorResponse(
        context,
        403,
        "FORBIDDEN",
        "This route takes a signed-in person, not an API key",
        { reason_code: "web_session_required" },
      );
    }
    const violation = csrfViolation(context, authenticated.principal);
    if (violation) {
      logger.info("API request refused by CSRF check", {
        method: context.req.method,
        path: context.req.path,
        reason: violation,
      });
      return errorResponse(context, 403, "FORBIDDEN", `Refused: ${violation}`);
    }
    const missing = missingScope(
      context.req.method,
      context.req.path,
      authenticated.principal,
    );
    if (missing) {
      logger.info("API request refused for a missing scope", {
        method: context.req.method,
        path: context.req.path,
        scope: missing,
      });
      await options.authorization
        ?.authorize({
          subject: caller.subject,
          action: actionForScope(missing),
          resource: { kind: "session", id: null, owner_scope: caller.ownerId },
          request_id: caller.requestId,
        })
        .catch(() => undefined);
      return errorResponse(
        context,
        403,
        "FORBIDDEN",
        `This credential does not hold ${missing}`,
      );
    }
    context.set("principal", authenticated.principal);
    context.set("ownerId", ownerScopeOf(authenticated.principal));
    context.set("caller", caller);
    context.set("hiddenAgentRefs", hiddenAgentRefs);
    context.set("photoVersions", photoVersions);
    context.set("reauthenticate", authenticated.reauthenticate);
    if (authenticated.webSession) {
      context.set("webSession", authenticated.webSession);
    }

    // Ingest and bound the body under the idle clock, then hand the request
    // to the route with the handler's clock for its database work.
    if (
      !BODYLESS_METHODS.has(context.req.method) &&
      !isFileUpload(context.req)
    ) {
      const principal = authenticated.principal;
      const rejected = await ingestBody(
        context,
        authenticated.webSession !== undefined &&
          principal.kind === "user" &&
          roleHolds(principal.role, "workspace.manage")
          ? largeBodyLimit(
              `${context.req.method} ${context.req.path.replace(/\/$/, "")}`,
              options.skillUploads === true,
            )
          : undefined,
      );
      if (rejected) {
        return rejected;
      }
      setHandlerClock(context);
    }
    // An agent's key: no person is waiting on the answer.
    await (authenticated.storedKey?.kind === "agent"
      ? runWithLineRank("other", next)
      : next());
  });

  const rootHandler = (context: Context<ApiEnvironment>) =>
    jsonWithSchema(context, apiRootResponseSchema, {
      status: "ok",
      owner_id: context.get("ownerId"),
    });
  apiRoute(v1, "getApiRoot", rootHandler);
  options.registerRoutes?.(v1);
  if (options.registerPublicRoutes) {
    // No middleware here: see ingestThenStopClock.
    const publicV1 = new OpenAPIHono<ApiEnvironment>({ strict: false });
    options.registerPublicRoutes(publicV1);
    app.route("/v1", publicV1);
  }
  app.route("/v1", v1);
  if (options.registerInternalRoutes) {
    mountInternalRoutes(app, options.registerInternalRoutes);
  }

  if (options.webDistDir) {
    const serveWeb = createWebDistHandler(options.webDistDir);
    app.get(
      "*",
      async (context) => (await serveWeb(context)) ?? context.notFound(),
    );
  }

  useErrorHandlers(app, logger, options.storagePressure);
  return app;
}
