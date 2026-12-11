import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  ADDITIONAL_REPOSITORY_ID_PATTERN,
  type BudgetOwnerKind,
  mcpServerIdSchema,
  type SessionRefusedLimit,
} from "@werft-ai/contracts";
import { RequestDeadline, runWithDeadline } from "@werft-ai/db/pool";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  askAgainAfter,
  type BudgetChoice,
  type BuiltinMcpGrant,
  CONVERSATION_CALL_TOKEN_PREFIX,
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  GITHUB_MCP_UPSTREAM_PATH,
  hashConversationCallToken,
  hashToken,
  type JsonRpcResponse,
  PACKAGE_REGISTRY_NAMES,
  type ProviderCallGrade,
  type ProviderExchangeLedger,
  type ProviderLineAnswer,
  type ProviderUsage,
  verifyBuiltinMcpGrant,
  WERFT_MCP_UPSTREAM_PATH,
  type WerftMcpResponse,
  type WorkerGateway,
  WorkerGatewayError,
} from "@werft-ai/platform";
import type { ObjectRouteSigner } from "@werft-ai/storage";
import { z } from "zod";
import { isStorageUnavailable } from "./app.ts";

/**
 * The egress proxy's line to the gateway. Every request a worker
 * sends to one of the proxy's credential routes is authorized here, and the
 * answer carries the upstream credential the proxy injects. That is why
 * this is a listener of its own rather than a route on the API's port: the
 * API's port is on the workers' egress allowlist, and this one must never
 * be. The shared bearer is the second lock, not the first.
 *
 * The object store route asks the same question and one more
 * whether this one S3 request is one the session may make. Its answer is a
 * signature for that request, made here with the API's own key.
 */

export const EGRESS_AUTHORIZER_PATH = "/authorize";
// Where the proxy reports what a Messages call used, on the same
// listener for the same reason: only the proxy may say what a session spent.
export const EGRESS_USAGE_PATH = "/usage";
// Where the proxy opens, renews and releases a provider call in the exchange
// ledger before its usage is known; an open the
// session's budget cannot hold is refused.
export const EGRESS_EXCHANGES_PATH = "/exchanges";
// Where the proxy asks for the installation's own hosts as they are now,
// once its connection to a registered private upstream stands and before it
// writes the request. No token goes with the question: the list is one for
// every call, and a call whose one grant used its token up (a session title)
// is asked about as any other. A `private` grant says `upstream.recheck`
// where this route answers, and a proxy asks only of a grant that says so.
export const EGRESS_PRIVATE_DENY_PATH = "/private-deny";
// On an open, `title`: a session title call, which serves no turn and so is
// held on the account of the session's first turn, whichever turn runs now.
// A header, not the body: the open's body is strict, and an API before it
// ignores a header it does not know.
export const EGRESS_EXCHANGE_CALL_HEADER = "x-werft-exchange-call";
// On a provider authorize, the proxy's id for the exchange asking, which a
// conversation call's token is bound to. A header for the reason above.
export const EGRESS_EXCHANGE_ID_HEADER = "x-werft-exchange-id";
// On an authorize, what the proxy keeps to, comma separated:
// `registered-upstream`, a grant's `upstream.allow` mark,
// `registered-private-upstream`, its `private` value with `upstream.deny`,
// and `registered-public-deny`, `upstream.deny` on a public grant.
// A header for the reason above; a proxy from before sends none.
export const EGRESS_FEATURES_HEADER = "x-werft-egress-features";
// On a release, and on a conversation call's usage report, after the
// provider answered an error: its status and its retry-after as sent.
// Headers for the reason above; a proxy from before sends none.
export const EGRESS_PROVIDER_STATUS_HEADER = "x-werft-provider-status";
export const EGRESS_PROVIDER_RETRY_AFTER_HEADER =
  "x-werft-provider-retry-after";
// On a model call's grant question from a proxy that holds the call while
// it waits its turn in the provider's line. A proxy from before sends none,
// and is answered as it always was: it would hand the wait on as a failure.
export const EGRESS_PROVIDER_LINE_HEADER = "x-werft-provider-line";
// On the answer that tells such a call to wait: when to ask again.
export const EGRESS_ASK_AGAIN_HEADER = "x-werft-ask-again-ms";
// On that answer for a judgment's or a summary's one-call token: its caller
// waits, not the proxy, which hands the wait on at once. Asked of a proxy
// that says EGRESS_LINE_CALLER_WAITS among its features; one from before
// would hold the call past what its caller waits.
export const EGRESS_LINE_CALLER_WAITS_HEADER = "x-werft-line-caller-waits";
export const EGRESS_LINE_CALLER_WAITS = "line-caller-waits";
// On a report of a busy answer (throttleSecondsOf): the proxy kept it from
// the engine and asks the call again in its place, and how many such answers
// in a row the call has had, this one included. A proxy from before sends 1.
export const EGRESS_PROVIDER_ASKED_AGAIN_HEADER =
  "x-werft-provider-asked-again";
// On a report of a 503 whose body the proxy read: the error type it named.
export const EGRESS_PROVIDER_ERROR_TYPE_HEADER = "x-werft-provider-error-type";
/** The error types a provider's 503 names when it turns calls away for load. */
const BUSY_ERROR_TYPES: ReadonlySet<string> = new Set([
  "overloaded_error",
  "rate_limit_error",
]);
// On a report of a 429: all the input tokens a minute its provider said the
// connection and model are given, when it said.
export const EGRESS_PROVIDER_MINUTE_INPUT_TOKENS_HEADER =
  "x-werft-provider-minute-input-tokens";
// On a waiting call's grant question, of a request with nothing marked for
// the provider's cache: the bytes of its text.
export const EGRESS_UNCACHED_REQUEST_BYTES_HEADER =
  "x-werft-uncached-request-bytes";
// On a session call's usage report: how long its answer's head took from the
// request's going, in ms. Digits that fit the column, or it is not kept.
export const EGRESS_FIRST_HEADER_MS_HEADER = "x-werft-first-header-ms";
const firstHeaderMsOf = (headers: Headers) => {
  const ms = headers.get(EGRESS_FIRST_HEADER_MS_HEADER);
  return ms !== null && /^\d{1,9}$/.test(ms) ? Number(ms) : undefined;
};
/** The refusal of a call larger than all its provider gives in a minute. */
export const PROVIDER_REQUEST_TOO_LARGE = "provider_request_too_large";
const countOf = (header: string | null) =>
  header !== null && /^\d{1,12}$/.test(header) ? Number(header) : undefined;

/**
 * The seconds the line waits after a provider's busy answer, from the
 * headers the proxy passed on: a 429, a 529 (overloaded), or a 503 that said
 * when to come back or whose body named the overload or a rate limit. As
 * askAgainAfter waits a judgment's: the wait in seconds it asked for, from
 * the second in a row no less than a mention turn's; else that wait, doubled
 * with each answer in a row. Null for any other answer, which is a failure.
 */
export function throttleSecondsOf(headers: Headers): number | null {
  const status = headers.get(EGRESS_PROVIDER_STATUS_HEADER);
  const retryAfter = headers.get(EGRESS_PROVIDER_RETRY_AFTER_HEADER);
  const errorType = headers.get(EGRESS_PROVIDER_ERROR_TYPE_HEADER) ?? "";
  const busy =
    status === "429" ||
    status === "529" ||
    (status === "503" &&
      (retryAfter !== null || BUSY_ERROR_TYPES.has(errorType)));
  if (!busy) return null;
  const askedMs =
    retryAfter !== null && /^\d{1,6}$/.test(retryAfter)
      ? Number(retryAfter) * 1_000
      : 0;
  const inARow = countOf(headers.get(EGRESS_PROVIDER_ASKED_AGAIN_HEADER)) ?? 1;
  return Math.ceil(askAgainAfter(Math.max(inARow, 1), askedMs) / 1_000);
}
/**
 * Whose model call asks the line: a session's attempt, a turn's permit, or
 * a one-call conversation call.
 */
type ProviderLineAsker =
  | { sessionId: string; attemptId: string }
  | { turnPermitTokenHash: Uint8Array }
  | { conversationCallTokenHash: Uint8Array };
// A token, a purpose and, for the object store, one S3 request line and its
// headers; anything bigger is not a request from the proxy.
const MAX_BODY_BYTES = 16 * 1024;
// The proxy waits for this before the worker's request goes anywhere, so a
// slow database answers 503 rather than holding the engine's call open. Under
// the proxy's own wait for an answer, so that 503 is what the proxy reads.
export const AUTHORIZE_DEADLINE_MS = 10_000;
// A bearer an operator could type from memory is not a lock.
const MIN_TOKEN_LENGTH = 32;

export type EgressAuthorizerConfig = {
  hostname: string;
  port: number;
  token: string;
};

/**
 * Both variables or neither. Neither leaves the listener off, and then no
 * worker can reach its provider or repository: the claim no longer carries
 * a credential of its own to fall back on.
 */
export function egressAuthorizerConfigFromEnv(
  env: Record<string, string | undefined>,
): EgressAuthorizerConfig | null {
  const port = env.EGRESS_AUTHORIZER_PORT;
  const token = env.EGRESS_AUTHORIZER_TOKEN;
  if (port === undefined && token === undefined) return null;
  if (port === undefined || token === undefined) {
    throw new Error(
      "EGRESS_AUTHORIZER_PORT and EGRESS_AUTHORIZER_TOKEN are set together or not at all",
    );
  }
  const parsed = Number(port);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error(`EGRESS_AUTHORIZER_PORT ${port} is not a port`);
  }
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(
      `EGRESS_AUTHORIZER_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters`,
    );
  }
  return {
    hostname: env.EGRESS_AUTHORIZER_HOST ?? "0.0.0.0",
    port: parsed,
    token,
  };
}

/**
 * The key the built-in `github` MCP server's grants are signed with: derived
 * from the bearer only the API and the proxy hold, under a name of its own
 * so a grant is never also an authorizer bearer.
 */
export function githubMcpGrantKeyOf(config: EgressAuthorizerConfig): Buffer {
  return createHmac("sha256", config.token)
    .update("werft github mcp grant v1", "utf8")
    .digest();
}

/**
 * The key the built-in `werft` MCP server's grants are signed with, derived
 * the same way under its own name: a grant for one built-in server opens
 * neither the other nor the authorizer.
 */
export function werftMcpGrantKeyOf(config: EgressAuthorizerConfig): Buffer {
  return createHmac("sha256", config.token)
    .update("werft werft mcp grant v1", "utf8")
    .digest();
}

// What a built-in server takes in one message: a dispatch's inputs are
// the largest argument (25 inputs of up to 64 KiB).
const BUILTIN_MCP_MAX_BODY_BYTES = 2 * 1024 * 1024;

const tokenSchema = z.string().min(1).max(512);

const authorizeRequestSchema = z.union([
  z
    .object({
      token: tokenSchema,
      purpose: z.enum(["provider", "repository"]),
      // repository only: the route named another repository than the
      // session's own.
      repository_id: z
        .string()
        .regex(ADDITIONAL_REPOSITORY_ID_PATTERN)
        .optional(),
    })
    .strict(),
  // The judge's own calls: a judgment token, never a session's.
  z
    .object({ token: tokenSchema, purpose: z.literal("judgment") })
    .strict(),
  z
    .object({
      token: tokenSchema,
      purpose: z.literal("packages"),
      registry: z.enum(PACKAGE_REGISTRY_NAMES),
      // Path and query below the registry; a GitHub Packages registry is
      // judged on it, and a proxy from before them sends none.
      path: z.string().startsWith("/").max(4096).optional(),
      regrant: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      token: tokenSchema,
      purpose: z.literal("object_store"),
      request: z
        .object({
          method: z.string().regex(/^[A-Z]{1,16}$/),
          target: z.string().min(1).max(4096),
          headers: z
            .array(z.tuple([z.string().min(1).max(128), z.string().max(1024)]))
            .max(32),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      token: tokenSchema,
      purpose: z.literal("mcp"),
      server: mcpServerIdSchema,
      rpc: z
        .object({
          method: z.string().min(1).max(128).nullable(),
          tool: z.string().min(1).max(128).nullable(),
        })
        .strict(),
      regrant: z.boolean().default(false),
    })
    .strict(),
]);

const tokenCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const usageSchema = z
  .object({
    model: z.string().min(1).max(256),
    input_tokens: tokenCount,
    output_tokens: tokenCount,
    cache_creation_input_tokens: tokenCount,
    cache_creation_1h_input_tokens: tokenCount,
    cache_read_input_tokens: tokenCount,
    // Optional so a proxy from before still reports; its calls
    // may have been fast, so a missing speed is priced high.
    speed: z.string().min(1).max(64).default("unknown"),
    // Before as well; the call may have run in the US.
    inference_geo: z.string().min(1).max(64).default("unknown"),
    web_search_requests: tokenCount.default(0),
    web_fetch_requests: tokenCount.default(0),
    code_execution_requests: tokenCount.default(0),
    estimated: z.boolean(),
  })
  .strict();

// A session's call, one achievement judgment's, which no session pays, or a
// conversation call's, which its budget account pays.
const usageReportSchema = z.union([
  z
    .object({
      exchange_id: z.string().uuid(),
      session_id: z.string().uuid(),
      attempt_id: z.string().min(1).max(256),
      usage: usageSchema,
    })
    .strict(),
  z
    .object({
      exchange_id: z.string().uuid(),
      judgment_id: z.string().uuid(),
      usage: usageSchema,
    })
    .strict(),
  z
    .object({
      exchange_id: z.string().uuid(),
      conversation_call_id: z.string().uuid(),
      usage: usageSchema,
    })
    .strict(),
]);

// Open a provider call before calling upstream, with what its request alone
// says it may use, where the session's budget is judged; renew one still
// streaming; release one the provider never billed; cut one sent and ended
// before any answer, settled at once at an estimate. A session's calls only.
const exchangeCall = {
  exchange_id: z.string().uuid(),
  session_id: z.string().uuid(),
  attempt_id: z.string().min(1).max(256),
  reserve: usageSchema,
};
const exchangeRequestSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("open"), ...exchangeCall }).strict(),
  z.object({ op: z.literal("renew"), exchange_id: z.string().uuid() }).strict(),
  z.object({ op: z.literal("release"), ...exchangeCall }).strict(),
  z.object({ op: z.literal("cut"), ...exchangeCall }).strict(),
]);

/** The report's snake_case usage as the platform counts it. */
function countedOf(usage: z.infer<typeof usageSchema>): ProviderUsage {
  return {
    model: usage.model,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheCreationInputTokens: usage.cache_creation_input_tokens,
    cacheCreation1hInputTokens: usage.cache_creation_1h_input_tokens,
    cacheReadInputTokens: usage.cache_read_input_tokens,
    speed: usage.speed,
    inferenceGeo: usage.inference_geo,
    webSearchRequests: usage.web_search_requests,
    webFetchRequests: usage.web_fetch_requests,
    codeExecutionRequests: usage.code_execution_requests,
    estimated: usage.estimated,
  };
}

/**
 * The egress proxy's credential listener, where the API sends a session's
 * title call so the proxy meters it like the engine's own. Unset, every
 * session keeps the title cut from its first message.
 */
export function sessionTitleEgressUrlFromEnv(
  env: Record<string, string | undefined>,
): string | null {
  const value = env.SESSION_TITLE_EGRESS_URL;
  if (value === undefined || value === "") return null;
  const url = URL.parse(value);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) {
    throw new Error(`SESSION_TITLE_EGRESS_URL ${value} is not an http(s) URL`);
  }
  return url.href;
}

/** The body, or null the moment it passes `max`: the rest is never read. */
async function readAtMost(
  request: Request,
  max: number,
): Promise<Uint8Array | null> {
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.byteLength;
    if (total > max) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks, total);
}

/** Whether the proxy that asks said it keeps to `feature`. */
function proxyKeepsTo(request: Request, feature: string): boolean {
  return (request.headers.get(EGRESS_FEATURES_HEADER) ?? "")
    .split(",")
    .some((said) => said.trim() === feature);
}

function problem(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status });
}

/**
 * The store a decision is read from could not be read in time. No decision,
 * so no grant; marked apart from every other 503 because this one alone may
 * be answered differently a moment later, and the proxy asks again on it.
 */
function undecided(
  message: string,
  reasonCode?: string,
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    {
      code: "BACKEND_UNAVAILABLE",
      message,
      retryable: true,
      ...(reasonCode === undefined
        ? {}
        : { details: { reason_code: reasonCode } }),
    },
    { status: 503, headers: { "retry-after": "1", ...headers } },
  );
}

export function createEgressAuthorizer(deps: {
  gateway: Pick<
    WorkerGateway,
    | "authorizeEgress"
    | "authorizeMcpEgress"
    | "authorizeObjectAccess"
    | "authorizePackagesEgress"
    | "recordProviderUsage"
    | "authorizeJudgmentEgress"
    | "recordJudgmentUsage"
    | "authorizeMeteredCallEgress"
    | "recordMeteredCallUsage"
  >;
  logger: StructuredLogger;
  /** Absent, the exchanges route answers 404 as an older API does. */
  exchanges?: ProviderExchangeLedger;
  /**
   * The budget account an open also holds its call on; undefined, or this
   * absent, the session's limit alone. A release frees what the open held.
   */
  budgetOf?: (call: {
    exchangeId: string;
    sessionId: string;
    attemptId: string;
    title?: boolean;
  }) => Promise<{ choice: BudgetChoice | undefined; turnId: string | null }>;
  /**
   * Keeps an open a budget account refused on its session, where the
   * session's attention and its Slack thread read it. Absent, the log alone.
   */
  recordAccountRefusal?: (refusal: {
    sessionId: string;
    attemptId: string;
    /** The public id of the turn the call was chosen for, as logged. */
    turnId: string | null;
    owner: BudgetOwnerKind | null;
  }) => Promise<string>;
  /**
   * Keeps an open one of the session's own limits refused on the session,
   * where its attention reads it. Absent, the log alone.
   */
  recordSessionRefusal?: (refusal: {
    sessionId: string;
    attemptId: string;
    turnId: string | null;
    limit: SessionRefusedLimit;
  }) => Promise<string>;
  /**
   * Keeps a provider's 429 on the connection and model of the call it
   * answered. Absent, the 429 is not kept; a report's answer is the same.
   */
  recordThrottle?: (throttle: {
    call: { sessionId: string } | { conversationCallId: string };
    model: string;
    retryAfterSeconds: number;
    exchangeId: string;
    /** The proxy kept the 429 from the engine and asks the call again. */
    askedAgain: boolean;
    minuteInputTokens: number | undefined;
  }) => Promise<unknown>;
  /** A conversation call its provider answered was too large for it (413). */
  callTooLarge?: (conversationCallId: string) => Promise<unknown>;
  /**
   * The line a model call stands in while its provider holds calls back:
   * asked for a session's call and a conversation turn's, of a proxy that
   * holds the call meanwhile. Absent, or failing, the call goes as before.
   */
  askProviderLine?: (
    asker: ProviderLineAsker,
    exchangeId: string,
    uncachedBytes: number | undefined,
  ) => Promise<ProviderLineAnswer>;
  /** The exchange's call got the provider's answer: it leaves the line. */
  providerCallAnswered?: (exchangeId: string) => Promise<unknown>;
  /** Absent when the API runs without an object store: the route refuses. */
  objectStore?: ObjectRouteSigner;
  /**
   * The installation's own hosts as they are now, null when they cannot
   * all be told: what a private grant's deny list is made of. Absent, the
   * route answers 404 as an older API does and no grant says to ask.
   */
  privateDeny?: () => Promise<readonly string[] | null>;
  /**
   * The built-in `github` MCP server, reached by the proxy at
   * GITHUB_MCP_UPSTREAM_PATH with a grant this listener's gateway signed.
   */
  githubMcp?: {
    handle: (
      grant: BuiltinMcpGrant,
      message: unknown,
      requestId: string,
    ) => Promise<JsonRpcResponse | null>;
    grantKey: Uint8Array;
    now?: () => number;
  };
  /**
   * The built-in `werft` MCP server, reached at WERFT_MCP_UPSTREAM_PATH the
   * same way, with a grant signed under its own key.
   */
  werftMcp?: {
    handle: (
      grant: BuiltinMcpGrant,
      message: unknown,
      requestId: string,
    ) => Promise<WerftMcpResponse | null>;
    grantKey: Uint8Array;
    now?: () => number;
  };
  token: string;
  deadlineMs?: number;
}): (request: Request) => Promise<Response> {
  const { objectStore } = deps;
  // The fence first, then the request: a token whose attempt lost its
  // session learns nothing about which of its requests would have passed.
  async function authorizeObjectStore(
    token: string,
    request: z.infer<typeof authorizeRequestSchema> & {
      purpose: "object_store";
    },
  ) {
    const access = await deps.gateway.authorizeObjectAccess({ token });
    if (objectStore === undefined) {
      throw new WorkerGatewayError(
        503,
        "BACKEND_UNAVAILABLE",
        "This API has no object store to sign for",
      );
    }
    const signed = await objectStore.sign(request.request, access.scope);
    if (signed.kind === "refused") {
      throw new WorkerGatewayError(403, "FORBIDDEN", signed.reason);
    }
    return {
      session_id: access.session_id,
      attempt_id: access.attempt_id,
      upstream: {
        url: signed.url,
        target: signed.target,
        headers: signed.headers,
      },
    };
  }
  const expected = hashToken(`Bearer ${deps.token}`);
  const deadlineMs = deps.deadlineMs ?? AUTHORIZE_DEADLINE_MS;
  return async (request) => {
    const url = new URL(request.url);
    if (url.pathname === GITHUB_MCP_UPSTREAM_PATH) {
      return serveBuiltinMcp(request, deps.githubMcp, "GitHub");
    }
    if (url.pathname === WERFT_MCP_UPSTREAM_PATH) {
      return serveBuiltinMcp(request, deps.werftMcp, "Werft");
    }
    const { exchanges } = deps;
    if (
      request.method !== "POST" ||
      (url.pathname !== EGRESS_AUTHORIZER_PATH &&
        url.pathname !== EGRESS_USAGE_PATH &&
        (url.pathname !== EGRESS_EXCHANGES_PATH || exchanges === undefined) &&
        (url.pathname !== EGRESS_PRIVATE_DENY_PATH ||
          deps.privateDeny === undefined))
    ) {
      return problem(404, "NOT_FOUND", "Not found");
    }
    // Compared as digests so neither the length nor a prefix of the secret
    // leaks through timing.
    if (
      !timingSafeEqual(
        hashToken(request.headers.get("authorization") ?? ""),
        expected,
      )
    ) {
      return problem(401, "UNAUTHORIZED", "Egress authorizer token required");
    }
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    const bytes = await readAtMost(request, MAX_BODY_BYTES);
    if (bytes === null) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    const text = new TextDecoder().decode(bytes);
    const { privateDeny } = deps;
    if (
      url.pathname === EGRESS_PRIVATE_DENY_PATH &&
      privateDeny !== undefined
    ) {
      return answerWithin(
        async () => {
          const deny = await privateDeny();
          // No list, no answer: the proxy then writes nothing.
          return deny === null || deny.length === 0
            ? undecided(
                "The installation's own addresses could not be told; try again",
                "private_deny_unavailable",
              )
            : { deny };
        },
        { purpose: "private_deny" },
      );
    }
    if (url.pathname === EGRESS_USAGE_PATH) {
      let report: z.infer<typeof usageReportSchema>;
      try {
        report = usageReportSchema.parse(JSON.parse(text));
      } catch {
        return problem(
          400,
          "BAD_REQUEST",
          "Expected {exchange_id, session_id, attempt_id, usage}, {exchange_id, judgment_id, usage} or {exchange_id, conversation_call_id, usage}",
        );
      }
      // Kept before the report ends the call: what reads the turn's end
      // waits for its calls to end, and then finds the 429 kept.
      if ("conversation_call_id" in report) {
        await noteThrottle(
          request.headers,
          { conversationCallId: report.conversation_call_id },
          report.usage.model,
          report.exchange_id,
        );
      }
      const status = request.headers.get(EGRESS_PROVIDER_STATUS_HEADER);
      if (status === "413" && "conversation_call_id" in report) {
        await deps
          .callTooLarge?.(report.conversation_call_id)
          .catch(lineFailed);
      }
      // A report after the provider's error is of a call that may be sent
      // again, and keeps its place; one too large is never sent again.
      if (status === null || status === "413") {
        deps.providerCallAnswered?.(report.exchange_id).catch(lineFailed);
      }
      const firstHeaderMs = firstHeaderMsOf(request.headers);
      return answerWithin(() => recordUsage(report, firstHeaderMs), {
        purpose: "usage",
      });
    }
    if (url.pathname === EGRESS_EXCHANGES_PATH && exchanges !== undefined) {
      let body: z.infer<typeof exchangeRequestSchema>;
      try {
        body = exchangeRequestSchema.parse(JSON.parse(text));
      } catch {
        return problem(
          400,
          "BAD_REQUEST",
          "Expected {op: open | release | cut, exchange_id, session_id, attempt_id, reserve} or {op: renew, exchange_id}",
        );
      }
      if (body.op === "release") {
        noteThrottle(
          request.headers,
          { sessionId: body.session_id },
          body.reserve.model,
          body.exchange_id,
        );
      }
      const title =
        request.headers.get(EGRESS_EXCHANGE_CALL_HEADER) === "title";
      return answerWithin(() => recordExchange(exchanges, body, title), {
        purpose: "exchange",
      });
    }
    let body: z.infer<typeof authorizeRequestSchema>;
    try {
      body = authorizeRequestSchema.parse(JSON.parse(text));
    } catch {
      return problem(
        400,
        "BAD_REQUEST",
        "Expected {token, purpose} and, for the object store, {request}",
      );
    }
    return answerWithin(
      () => {
        switch (body.purpose) {
          case "object_store":
            return authorizeObjectStore(body.token, body);
          case "mcp":
            return deps.gateway.authorizeMcpEgress({
              ...body,
              registeredUpstream: proxyKeepsTo(request, "registered-upstream"),
              registeredPrivateUpstream: proxyKeepsTo(
                request,
                "registered-private-upstream",
              ),
              registeredPublicDeny: proxyKeepsTo(
                request,
                "registered-public-deny",
              ),
            });
          case "packages":
            return deps.gateway.authorizePackagesEgress(body);
          case "judgment":
            return deps.gateway.authorizeJudgmentEgress({
              ...body,
              registeredPrivateUpstream: proxyKeepsTo(
                request,
                "registered-private-upstream",
              ),
              registeredPublicDeny: proxyKeepsTo(
                request,
                "registered-public-deny",
              ),
            });
          default:
            return body.purpose === "provider"
              ? authorizeProvider(body, request)
              : deps.gateway.authorizeEgress(body);
        }
      },
      {
        purpose: body.purpose,
        // Which object store request was refused and why; a key is not a
        // secret, and the worker is told only that it was refused.
        ...(body.purpose === "object_store"
          ? {
              method: body.request.method,
              target: body.request.target.split("?")[0],
            }
          : {}),
        ...(body.purpose === "mcp"
          ? {
              server: body.server,
              method: body.rpc.method ?? undefined,
              tool: body.rpc.tool ?? undefined,
            }
          : {}),
      },
    );
  };

  // A conversation call's token first, then a session's.
  async function authorizeProvider(
    body: Extract<
      z.infer<typeof authorizeRequestSchema>,
      { purpose: "provider" | "repository" }
    >,
    request: Request,
  ) {
    const exchangeId = z
      .uuid()
      .safeParse(request.headers.get(EGRESS_EXCHANGE_ID_HEADER));
    const lineOf =
      exchangeId.success &&
      request.headers.get(EGRESS_PROVIDER_LINE_HEADER) !== null
        ? exchangeId.data
        : undefined;
    // The grade the call stands in, on its grant: a proxy that reads it
    // keeps the provider's 429 from the engine and asks the call again.
    let line: ProviderCallGrade | undefined;
    // A turn's call asks before its token is bound, so that it holds no
    // call place or reserve while it waits.
    if (
      lineOf !== undefined &&
      body.token.startsWith(CONVERSATION_TURN_PERMIT_TOKEN_PREFIX)
    ) {
      const asked = await lineAsked(
        { turnPermitTokenHash: hashConversationCallToken(body.token) },
        lineOf,
        request,
      );
      if (asked instanceof Response) return asked;
      line = asked;
    }
    // A judgment's or a summary's call was reserved when it was issued: it
    // waits with its caller, which gives back its place and its topic
    // meanwhile. Its grade is not on its grant: its token is bound to one
    // exchange, so the proxy could not ask it again after a 429; its
    // caller's next attempt finds its place in the line instead.
    if (
      lineOf !== undefined &&
      body.token.startsWith(CONVERSATION_CALL_TOKEN_PREFIX) &&
      proxyKeepsTo(request, EGRESS_LINE_CALLER_WAITS)
    ) {
      const asked = await lineAsked(
        { conversationCallTokenHash: hashConversationCallToken(body.token) },
        lineOf,
        request,
        { [EGRESS_LINE_CALLER_WAITS_HEADER]: "1" },
      );
      if (asked instanceof Response) return asked;
    }
    const called = await deps.gateway.authorizeMeteredCallEgress({
      token: body.token,
      exchange_id: exchangeId.success ? exchangeId.data : undefined,
      registeredPrivateUpstream: proxyKeepsTo(
        request,
        "registered-private-upstream",
      ),
      registeredPublicDeny: proxyKeepsTo(request, "registered-public-deny"),
    });
    if (called !== null && "outcome" in called) {
      // A turn's call refused with nothing held: the turn ends on it, and
      // its permit keeps why.
      if (called.outcome === "count_limited") {
        // A runtime that got past its own count of the turn's calls.
        deps.logger.warn("Conversation turn call refused", {
          turn_id: called.permitId,
          refused_by: "turn_limit",
        });
        throw new WorkerGatewayError(
          403,
          "FORBIDDEN",
          "The conversation turn has made as many provider calls as a turn may",
          false,
          undefined,
          "conversation_turn_call_limit",
        );
      }
      deps.logger.info("Conversation turn call refused", {
        turn_id: called.permitId,
        refused_by:
          called.outcome === "refused"
            ? called.by === "unknown_price_tokens"
              ? "unknown_price_tokens"
              : "budget"
            : "concurrency",
        ...(called.outcome === "refused"
          ? {
              budget_root_kind: called.rootKind,
              budget_account_id: called.accountId ?? undefined,
            }
          : {
              limit: called.limit,
              in_progress: called.inProgress,
              unknown: called.unknown,
            }),
      });
      throw called.outcome === "refused"
        ? new WorkerGatewayError(
            403,
            "BUDGET_EXCEEDED",
            called.by === "unknown_price_tokens"
              ? "The call's model has no known price, which a connection that bills never calls; or a call of the turn's budget account (its agent's, with no account) this month had a cost that could not be counted, which refuses its calls on such a connection until the 1st of next month (UTC)"
              : "The turn's budget account cannot hold this call's reserve",
          )
        : new WorkerGatewayError(
            403,
            "FORBIDDEN",
            "Too many conversation calls are in progress",
            false,
            undefined,
            `conversation_call_limit_${called.limit}`,
          );
    }
    // The grant as the proxy reads it: a metered call here is a
    // conversation's, which is the only kind that issues one.
    if (called !== null) {
      return {
        conversation_call_id: called.call_id,
        upstream: called.upstream,
        request_limits: called.request_limits,
        ...(line === undefined ? {} : { provider_line: line }),
      };
    }
    const grant = await deps.gateway.authorizeEgress({
      ...body,
      registeredPrivateUpstream: proxyKeepsTo(
        request,
        "registered-private-upstream",
      ),
      registeredPublicDeny: proxyKeepsTo(request, "registered-public-deny"),
    });
    // The engine's call, once its attempt holds its session; a grant for one
    // request is the session's title call, which stands in no line.
    if (lineOf === undefined || grant.request_limits !== undefined) {
      return grant;
    }
    const asked = await lineAsked(
      { sessionId: grant.session_id, attemptId: grant.attempt_id },
      lineOf,
      request,
    );
    if (asked instanceof Response) return asked;
    return asked === undefined ? grant : { ...grant, provider_line: asked };
  }

  // A declaration, as the ones beside it: all sit below the handler's return.
  function lineFailed(error: unknown): undefined {
    deps.logger.warn("Provider line unreadable; the call goes", {
      error: error instanceof Error ? error.name : "error",
    });
  }

  /**
   * The answer that tells the call to wait its turn; else the grade it goes
   * in, undefined when the line knows none for it. A call no wait lets
   * through is refused.
   */
  async function lineAsked(
    asker: ProviderLineAsker,
    exchangeId: string,
    request: Request,
    waitHeaders: Record<string, string> = {},
  ): Promise<Response | ProviderCallGrade | undefined> {
    const answer = await deps
      .askProviderLine?.(
        asker,
        exchangeId,
        countOf(request.headers.get(EGRESS_UNCACHED_REQUEST_BYTES_HEADER)),
      )
      .catch(lineFailed);
    if (answer === undefined || answer.go) return answer?.grade;
    if ("tooLarge" in answer) {
      throw new WorkerGatewayError(
        403,
        "FORBIDDEN",
        "The request is larger than all its provider gives this connection and model in a minute",
        false,
        undefined,
        PROVIDER_REQUEST_TOO_LARGE,
      );
    }
    return undecided(
      "The provider holds calls on this connection back; the call waits its turn",
      `provider_line_${answer.grade}`,
      { [EGRESS_ASK_AGAIN_HEADER]: String(answer.askAgainMs), ...waitHeaders },
    );
  }

  // Streamable HTTP without sessions or streams: one message in, one JSON
  // answer out. The grant alone names the session.
  async function serveBuiltinMcp(
    request: Request,
    mcp: typeof deps.githubMcp | typeof deps.werftMcp,
    label: "GitHub" | "Werft",
  ): Promise<Response> {
    if (mcp === undefined) return problem(404, "NOT_FOUND", "Not found");
    const bearer = /^Bearer (.+)$/.exec(
      request.headers.get("authorization") ?? "",
    )?.[1];
    const grant =
      bearer === undefined
        ? null
        : verifyBuiltinMcpGrant(mcp.grantKey, bearer, (mcp.now ?? Date.now)());
    if (grant === null) {
      return problem(401, "UNAUTHORIZED", `A ${label} MCP grant is required`);
    }
    if (request.method !== "POST") {
      return new Response(null, { status: 405, headers: { allow: "POST" } });
    }
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (!Number.isFinite(declared) || declared > BUILTIN_MCP_MAX_BODY_BYTES) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    const bytes = await readAtMost(request, BUILTIN_MCP_MAX_BODY_BYTES);
    if (bytes === null) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    let message: unknown;
    try {
      message = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return Response.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        },
        { status: 400 },
      );
    }
    try {
      const answer = await mcp.handle(grant, message, randomUUID());
      return answer === null
        ? new Response(null, { status: 202 })
        : Response.json(answer);
    } catch (error) {
      deps.logger.error(`${label} MCP call failed`, {
        session_id: grant.sessionId,
        error: error instanceof Error ? error.name : "error",
      });
      return problem(503, "BACKEND_UNAVAILABLE", `${label} MCP unavailable`);
    }
  }

  // Beside the report, never in its way: a 429 that cannot be kept is
  // logged, and the report is answered the same either way.
  function noteThrottle(
    headers: Headers,
    call: { sessionId: string } | { conversationCallId: string },
    model: string,
    exchangeId: string,
  ): Promise<void> | undefined {
    const retryAfterSeconds = throttleSecondsOf(headers);
    if (retryAfterSeconds === null || deps.recordThrottle === undefined) {
      return;
    }
    const askedAgain = headers.get(EGRESS_PROVIDER_ASKED_AGAIN_HEADER) !== null;
    return deps
      .recordThrottle({
        call,
        model,
        retryAfterSeconds,
        exchangeId,
        askedAgain,
        minuteInputTokens: countOf(
          headers.get(EGRESS_PROVIDER_MINUTE_INPUT_TOKENS_HEADER),
        ),
      })
      .then(() => undefined)
      .catch((error: unknown) =>
        deps.logger.warn("Provider 429 not kept", {
          model,
          error: error instanceof Error ? error.name : "error",
        }),
      );
  }

  async function recordUsage(
    report: z.infer<typeof usageReportSchema>,
    firstHeaderMs: number | undefined,
  ) {
    const { usage } = report;
    const counted = countedOf(usage);
    if ("conversation_call_id" in report) {
      const priced = await deps.gateway.recordMeteredCallUsage({
        exchangeId: report.exchange_id,
        callId: report.conversation_call_id,
        usage: counted,
      });
      if (priced.pricedBy === "unknown") {
        deps.logger.warn("Conversation call usage has no known price", {
          conversation_call_id: report.conversation_call_id,
          model: usage.model,
        });
      }
      return { cost_usd: priced.costUsd, priced_by: priced.pricedBy };
    }
    if ("judgment_id" in report) {
      const priced = await deps.gateway.recordJudgmentUsage({
        exchangeId: report.exchange_id,
        judgmentId: report.judgment_id,
        usage: counted,
      });
      if (priced.pricedBy === "unknown") {
        deps.logger.warn("Judgment usage has no known price", {
          judgment_id: report.judgment_id,
          model: usage.model,
        });
      }
      return { cost_usd: priced.costUsd, priced_by: priced.pricedBy };
    }
    const priced = await deps.gateway.recordProviderUsage({
      exchangeId: report.exchange_id,
      sessionId: report.session_id,
      attemptId: report.attempt_id,
      usage: counted,
      firstHeaderMs,
    });
    if (priced.pricedBy === "unknown") {
      deps.logger.warn("Provider usage has no known price", {
        session_id: report.session_id,
        model: usage.model,
        speed: usage.speed,
        inference_geo: usage.inference_geo,
      });
    }
    if (priced.ledgerForeignRow) {
      deps.logger.warn("Provider exchange ledger row names another owner", {
        exchange_id: report.exchange_id,
        session_id: report.session_id,
        attempt_id: report.attempt_id,
      });
    }
    if (priced.reservedWithPriceVersion !== undefined) {
      // Two releases' replicas shared the call: its reserve and its
      // settlement read different price data.
      deps.logger.info("Provider usage settled with other price data", {
        exchange_id: report.exchange_id,
        session_id: report.session_id,
        reserved_with: priced.reservedWithPriceVersion,
      });
    }
    return { cost_usd: priced.costUsd, priced_by: priced.pricedBy };
  }

  // The proxy calls upstream only on an open answered `open`; a renewal's
  // and a release's answers only say what was done.
  async function recordExchange(
    ledger: ProviderExchangeLedger,
    body: z.infer<typeof exchangeRequestSchema>,
    title: boolean,
  ): Promise<Response> {
    if (body.op === "renew") {
      return Response.json({ state: await ledger.renew(body.exchange_id) });
    }
    const call = {
      exchangeId: body.exchange_id,
      sessionId: body.session_id,
      attemptId: body.attempt_id,
      reserve: countedOf(body.reserve),
    };
    const unknownAttempt = () =>
      new WorkerGatewayError(
        404,
        "NOT_FOUND",
        "No such attempt of that session",
      );
    const conflict = () =>
      new WorkerGatewayError(
        409,
        "IDEMPOTENCY_CONFLICT",
        "That exchange is another owner's or was opened with another reserve",
      );
    if (body.op === "release") {
      const released = await ledger.release(call);
      if (released === "unknown_attempt") throw unknownAttempt();
      if (released === "conflict") throw conflict();
      return Response.json({ state: released });
    }
    if (body.op === "cut") {
      const cut = await ledger.cut(call);
      if (cut.outcome === "unknown_attempt") throw unknownAttempt();
      if (cut.outcome === "conflict") throw conflict();
      if (cut.outcome === "estimated") {
        // Money moved without a report, as the reconciler's settlement logs.
        deps.logger.warn(
          "Provider exchange cut before its answer settled as estimated",
          {
            exchange_id: body.exchange_id,
            session_id: body.session_id,
            attempt_id: body.attempt_id,
            cost_usd: cut.costUsd,
          },
        );
      }
      return Response.json({ state: cut.outcome });
    }
    const chosen = await deps.budgetOf?.({
      exchangeId: call.exchangeId,
      sessionId: call.sessionId,
      attemptId: call.attemptId,
      ...(title ? { title: true } : {}),
    });
    const budget = chosen?.choice;
    const opened = await ledger.open(
      budget === undefined ? call : { ...call, budget },
    );
    switch (opened.outcome) {
      case "created":
        return Response.json({ state: "open" }, { status: 201 });
      case "open":
      case "settled":
      case "released":
        return Response.json({ state: opened.outcome });
      case "budget_exceeded":
        deps.logger.info("Provider exchange refused for the budget", {
          session_id: body.session_id,
          attempt_id: body.attempt_id,
          turn_id: chosen?.turnId ?? undefined,
          refused_by: opened.by,
          session_limit: opened.limit,
          budget_root_kind: budget?.rootKind,
          budget_account_id: opened.accountId ?? undefined,
        });
        if (opened.by === "session") {
          // The refusal stands whether or not its record lands.
          await deps
            .recordSessionRefusal?.({
              sessionId: body.session_id,
              attemptId: body.attempt_id,
              turnId: chosen?.turnId ?? null,
              limit: opened.limit ?? "spend",
            })
            .then((result) =>
              deps.logger.info("Session limit refusal kept", {
                session_id: body.session_id,
                attempt_id: body.attempt_id,
                result,
              }),
            )
            .catch((error: unknown) =>
              deps.logger.warn("Session limit refusal not recorded", {
                session_id: body.session_id,
                attempt_id: body.attempt_id,
                error: error instanceof Error ? error.name : "error",
              }),
            );
          throw new WorkerGatewayError(
            403,
            "BUDGET_EXCEEDED",
            opened.limit === "unknown_price_tokens"
              ? "The call's model has no known price, or an earlier call of this session had a cost that could not be counted: a session on a connection that bills calls no model then"
              : "The session's spend with this call's reserve reaches its cost or token limit",
          );
        }
        // The refusal stands whether or not its record lands.
        await deps
          .recordAccountRefusal?.({
            sessionId: body.session_id,
            attemptId: body.attempt_id,
            turnId: chosen?.turnId ?? null,
            owner: opened.owner,
          })
          .then((result) =>
            deps.logger.info("Budget account refusal kept", {
              session_id: body.session_id,
              attempt_id: body.attempt_id,
              result,
            }),
          )
          .catch((error: unknown) =>
            deps.logger.warn("Budget account refusal not recorded", {
              session_id: body.session_id,
              attempt_id: body.attempt_id,
              error: error instanceof Error ? error.name : "error",
            }),
          );
        throw new WorkerGatewayError(
          403,
          "BUDGET_EXCEEDED",
          "The budget account this call is charged to cannot hold its reserve",
        );
      case "unknown_attempt":
        throw unknownAttempt();
      case "conflict":
        throw conflict();
    }
  }

  /**
   * A grant marked `private` as it goes to the proxy: with the word that
   * the installation's hosts are told again when asked, where they are.
   */
  function rechecked(outcome: unknown): unknown {
    if (deps.privateDeny === undefined) return outcome;
    const upstream = (outcome as { upstream?: unknown } | null)?.upstream;
    if (
      typeof upstream !== "object" ||
      upstream === null ||
      (upstream as { allow?: unknown }).allow !== "private"
    ) {
      return outcome;
    }
    return { ...(outcome as object), upstream: { ...upstream, recheck: true } };
  }

  async function answerWithin(
    work: () => Promise<unknown>,
    fields: Record<string, string | undefined>,
  ): Promise<Response> {
    const deadline = new RequestDeadline(performance.now() + deadlineMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<"expired">((resolve) => {
      timer = setTimeout(() => resolve("expired"), deadlineMs);
    });
    const answered = runWithDeadline(deadline, work);
    try {
      const outcome = await Promise.race([answered, expired]);
      if (outcome === "expired") {
        deadline.expire();
        answered.catch(() => {});
        deps.logger.warn("Egress authorization deadline exceeded", {
          purpose: fields.purpose,
          deadline_ms: deadlineMs,
        });
        return undecided("Authorization timed out");
      }
      deadline.finish();
      return outcome instanceof Response
        ? outcome
        : Response.json(rechecked(outcome));
    } catch (error) {
      if (error instanceof WorkerGatewayError) {
        // The reason, never the token: a refused token is still a secret
        // that may belong to a live attempt.
        deps.logger.info("Egress authorization refused", {
          ...fields,
          status: error.status,
          code: error.code,
          ...(fields.purpose === "object_store"
            ? { reason: error.message }
            : {}),
          ...(error.reasonCode === undefined
            ? {}
            : { reason_code: error.reasonCode }),
        });
        // Retryable and named: what the gateway could not tell this once
        // (the installation's own addresses, for a private upstream's deny
        // list). No decision, as when the store cannot be read.
        if (
          error.status === 503 &&
          error.retryable &&
          error.reasonCode !== undefined
        ) {
          return undecided(error.message, error.reasonCode);
        }
        if (error.receiptId !== undefined || error.reasonCode !== undefined) {
          return Response.json(
            {
              code: error.code,
              message: error.message,
              ...(error.receiptId === undefined
                ? {}
                : { receipt_id: error.receiptId }),
              ...(error.reasonCode === undefined
                ? {}
                : {
                    details: {
                      ...error.details,
                      reason_code: error.reasonCode,
                    },
                  }),
            },
            { status: error.status },
          );
        }
        return problem(error.status, error.code, error.message);
      }
      if (isStorageUnavailable(error)) {
        deps.logger.warn(
          "Egress authorization undecided: storage unavailable",
          {
            purpose: fields.purpose,
          },
        );
        return undecided("Authorization unavailable");
      }
      deps.logger.error("Egress authorization failed", {
        purpose: fields.purpose,
        error: error instanceof Error ? error.name : "error",
      });
      return problem(503, "BACKEND_UNAVAILABLE", "Authorization unavailable");
    } finally {
      clearTimeout(timer);
    }
  }
}
