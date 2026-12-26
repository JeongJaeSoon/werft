import {
  failedBeforeRequest,
  type UpstreamBody,
  upstreamExchange,
  wroteNothing,
} from "@werft-ai/system/upstream-http";
import type { Server } from "bun";
import { interfaceAddresses } from "./address-report.ts";
import { createAdmission, type WaitRoom } from "./admission.ts";
import { metered, tracked } from "./answer-body.ts";
import {
  budgetRefusalLog,
  credentialRefused,
  isBudgetRefusal,
  type Refused,
  refusalKindOf,
  refusedOf,
} from "./authorizer-refusals.ts";
import {
  BUDGET_WAIT_HEADER,
  budgetHeld,
  heldForBudget,
  stillForBudget,
} from "./budget-hold.ts";
import {
  arrivingBody,
  bodyReservation,
  lfsAnswer,
  objectBody,
  pulledBody,
  pushBody,
  readAtMost,
  s3Error,
  untilEnded,
} from "./credential-bodies.ts";
import {
  BUILTIN_CONNECT_TIMEOUT_MS,
  BUILTIN_RETRY_BACKOFF_MS,
  BUILTIN_RETRY_BUDGET_MS,
  DEFAULT_AUTHORIZE_TIMEOUT_MS,
  DEFAULT_CREDENTIAL_PORT,
  DEFAULT_EXCHANGE_TIMEOUT_MS,
  DEFAULT_MAX_BODY_BYTES_IN_FLIGHT,
  DEFAULT_MAX_EXCHANGES,
  DEFAULT_REGRANT_GRACE_MS,
  DEFAULT_REGRANT_INTERVAL_MS,
  DEFAULT_UNDECIDED_HOLD_MS,
  DEFAULT_USAGE_REPORT_BACKOFF_MS,
  DRAIN_LOOK_MS,
  EGRESS_EXCHANGES_AT_ONCE,
  LEDGER_TIMEOUT_MS,
  MAX_ERROR_BODY_BYTES,
  UNAUTHORIZED_IDLE_SECONDS,
} from "./credential-constants.ts";
import {
  askedAtConnection,
  createDialing,
  type Dialable,
  RefusedAtConnection,
  UnrenewedAtConnection,
} from "./credential-dial.ts";
import {
  AUTHORIZER_ADDRESS_MEMORY_MS,
  addressMemory,
  deniedNow,
  EGRESS_FEATURES,
  type EgressGrant,
  type ExchangeSince,
  grantedFor,
  isModelCall,
  type LedgerCall,
  ledgered,
  MAX_AUTHORIZER_ADDRESSES,
  parseGrant,
  registeredPrivate,
  registeredPublicDeny,
  upstreamPolicy,
} from "./credential-grant.ts";
import {
  objectRequestOf,
  objectStoreSecrets,
  responseHeaders,
  secretGuard,
  secretsOf,
  upstreamRequestHeaders,
} from "./credential-headers.ts";
import { builtinRefusal, serverUnauthorized } from "./credential-mcp-401.ts";
import { createPackageReads } from "./credential-package-reads.ts";
import { createRedirects } from "./credential-redirects.ts";
import { createCredentialReplies } from "./credential-replies.ts";
import {
  type CredentialRoute,
  LFS_MEDIA_TYPE,
  lfsBatchBody,
  lfsBatchForWorker,
  lfsDownloadBatch,
  lfsDownloadHref,
  type McpCall,
  mcpCallOf,
  REDIRECT_STATUSES,
  repositoryQuestion,
  routeOf,
} from "./credential-route.ts";
import type { EgressDenial, McpServerRefusal } from "./denial-report.ts";
import { createExchangeLine } from "./exchange-line.ts";
import { waitTurn } from "./exchange-wait.ts";
import { hostKey } from "./host-key.ts";
import { createProxyLogger, type ProxyLogger } from "./logger.ts";
import {
  bindSession,
  sessionAccountHeaders,
  sessionNotFound,
  unbindSession,
} from "./mcp-session-account.ts";
import {
  inNewSession,
  sessionMovedUnder,
  toldSession,
} from "./mcp-session-renewal.ts";
import { messageOf } from "./message-of.ts";
import { type ModelCall, modelCallRecord } from "./model-call-report.ts";
import { connectionsFor, openFileLimitAtStart } from "./open-files.ts";
import {
  createOwnAddressesHandler,
  OWN_ADDRESSES_PATH,
} from "./own-addresses.ts";
import {
  askWholeDocument,
  cutoffOf,
  isBunClient,
  packumentPathOf,
  ReleaseTimes,
  releaseTimesOf,
} from "./package-age.ts";
import {
  agedReadOf,
  goEncode,
  goInfoOf,
  infoTimesOf,
  unjudgedPackagePath,
} from "./package-age-registries.ts";
import type { PackageHold } from "./package-hold-report.ts";
import {
  type EgressPolicy,
  type EgressResolver,
  normalizeHost,
} from "./policy.ts";
import {
  answeredInLine,
  callerWaitsReply,
  caughtRounds,
  DEFAULT_UNDECIDED_BACKOFF_MS,
  decidedWithin,
  grantBody,
  heldGradeOf,
  holdClock,
  isUndecided,
  LINE_HOLD_MS,
  type LineGrade,
  lineGradeOf,
  lineHeaders,
  lineWait,
  lineWaited,
  providerBusy,
  refusalBody,
  refusalOf,
  requestTooLargeReply,
  tooLargeIfMinuteFree,
  UNREACHABLE,
  type Undecided,
  undecidedOf,
  waitingHeaders,
  withErrorType,
} from "./provider-line-hold.ts";
import { providerStatusHeaders } from "./provider-status.ts";
import { systemResolver } from "./proxy.ts";
import type { EgressPurpose } from "./purposes.ts";
import {
  type BodyRoom,
  BodyStalledError,
  bodyRoomOf,
  createHeldBodies,
  DEFAULT_OTHER_BODY_BYTES_IN_FLIGHT,
  readWhole,
  throwIfStalled,
} from "./request-bodies.ts";
import { requestEstimate, unbilledUsage, usageMeter } from "./usage.ts";
import { usageSender } from "./usage-report.ts";
import { grantedCall } from "./web-search.ts";

/**
 * The proxy's credential routes: the one place a worker's request picks up a
 * provider key or a repository login, which the worker itself never holds. The
 * worker presents an attempt-scoped token; the gateway's authorizer says what
 * it stands for right now and hands back the upstream and the credential; the
 * request goes there with the credential injected and the token stripped.
 *
 * A listener of its own rather than a mode of the forward proxy: this one has
 * to understand each HTTP exchange — one request, its framing, its headers —
 * where the forward proxy deliberately only pipes bytes, and a second request
 * pipelined behind an authorized one must never reach the upstream on its
 * coat-tails. Bun's HTTP server does the framing. Plaintext on the worker's
 * side is fine: only the worker and this proxy sit on a worker's network.
 *
 * Only the operations a session needs are routed — the Messages API, and
 * the read half of git's smart HTTP and of Git LFS — so a leaked token buys at most that,
 * for as long as its attempt still owns its session.
 *
 * The object store route is the one way a worker reaches its
 * objects: the store itself is not on its allowlist. The worker's S3 client
 * sends ordinary S3 requests here with its token as the access key id; the
 * authorizer judges each one against the session's prefix and signs it with
 * the API's key, and only what it signed — its target, its headers — goes
 * upstream. Nothing of the worker's request travels but the body.
 *
 * An authorizer whose store cannot be read has not decided, which is neither
 * a grant nor a refusal: nothing goes upstream, and the worker is told to
 * send the request again (503 with Retry-After). A provider call is held
 * here meanwhile and asked about again, since the engine sending it gives up
 * after a few tries of its own.
 */

const BEARER = /^Bearer ([!-~]+)$/;
/** An S3 client's header signature; the access key id is the token. */
const SIGV4 = /^AWS4-HMAC-SHA256 Credential=([A-Za-z0-9_-]+)\//;
/**
 * Bundler and Go send a URL's userinfo as Basic, and neither can be given a
 * bearer, so the packages route takes the token as the password; the user
 * name is anything.
 */
const BASIC = /^Basic ([A-Za-z0-9+/]+={0,2})$/;

function basicPassword(encoded: string): string | null {
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const password = decoded.slice(decoded.indexOf(":") + 1);
  return decoded.includes(":") && /^[!-~]+$/.test(password) ? password : null;
}

/**
 * The one token the request carries. Two carriers — an `x-api-key` beside an
 * `authorization`, even equal ones — are refused: which one an upstream
 * would have read is exactly the ambiguity to avoid.
 */
export function tokenOf(
  headers: Headers,
  purpose: EgressPurpose,
): string | null {
  const apiKey = headers.get("x-api-key");
  const authorization = headers.get("authorization");
  if (purpose === "object_store") {
    if (apiKey !== null || authorization === null) return null;
    return SIGV4.exec(authorization)?.[1] ?? null;
  }
  if (apiKey !== null && authorization !== null) return null;
  if (authorization !== null && purpose === "packages") {
    const basic = BASIC.exec(authorization)?.[1];
    if (basic !== undefined) return basicPassword(basic);
  }
  if (authorization !== null) return BEARER.exec(authorization)?.[1] ?? null;
  if (apiKey !== null && purpose === "provider" && /^[!-~]+$/.test(apiKey)) {
    return apiKey;
  }
  return null;
}

export { bodyReservation } from "./credential-bodies.ts";
export {
  DEFAULT_AUTHORIZE_TIMEOUT_MS,
  DEFAULT_CREDENTIAL_PORT,
  DEFAULT_MAX_BODY_BYTES_IN_FLIGHT,
  EGRESS_EXCHANGES_AT_ONCE,
} from "./credential-constants.ts";
export {
  addressKeys,
  addressMemory,
  denyOf,
  type EgressGrant,
  installationHosts,
  installationRefusal,
  parseGrant,
  privateRefusal,
  registeredPrivate,
  registeredPublicDeny,
  upstreamPolicy,
} from "./credential-grant.ts";
export {
  responseHeaders,
  secretGuard,
  secretsOf,
  upstreamRequestHeaders,
} from "./credential-headers.ts";
export {
  type CredentialRoute,
  lfsBatchForWorker,
  lfsDownloadBatch,
  lfsDownloadHref,
  type McpCall,
  mcpCallOf,
  routeOf,
} from "./credential-route.ts";
export { hostKey };

type AuthorizerClient = {
  url: string;
  token: string;
  timeoutMs?: number;
};

export type CredentialProxyOptions = {
  authorizer: AuthorizerClient;
  /** How long one exchange may take, admission to last response byte. */
  exchangeTimeoutMs?: number;
  /**
   * Starts one exchange's deadline; `AbortSignal.timeout` when absent.
   * Tests pass their own signal so a deadline fires when they say, not when
   * a loaded runner gets round to it.
   */
  exchangeDeadline?: (timeoutMs: number) => AbortSignal;
  goRetractionsTimeoutMs?: number;
  hostname?: string;
  /**
   * Bun's idle clock, in seconds, where nothing else sets it: before a
   * request is authorized, and after an answer. 30 when unset.
   */
  idleSeconds?: number;
  logger?: ProxyLogger;
  maxExchanges?: number;
  maxExchangesPerClient?: number;
  /**
   * Where exchanges waiting past their client's count are counted, from all
   * clients: once it is full the next is answered 503 at once. Each holds a
   * file descriptor, so main gives the forward proxy's room; unset, a room
   * of the forward proxy's share (open-files.ts).
   */
  waitRoom?: number | WaitRoom;
  /** Rooms in bytes, as main solves them from the container's memory. */
  bodyRooms?: Partial<Record<BodyRoom, number>>;
  policy: EgressPolicy;
  /** Where a download refused for its release's age is reported; nowhere when absent. */
  reportPackageHold?: (hold: PackageHold) => void;
  /** Where the end of each model call that went out is reported; nowhere when absent. */
  reportModelCall?: (grant: EgressGrant, call: ModelCall) => void;
  /** Where a workspace MCP server's own 401 or 403 is reported; nowhere when absent. */
  reportMcpServerRefusal?: (refusal: McpServerRefusal) => void;
  /** Where a model call refused for its web search tool is reported; nowhere when absent. */
  reportDenial?: (denial: EgressDenial) => void;
  port?: number;
  regrantGraceMs?: number;
  regrantIntervalMs?: number;
  resolve?: EgressResolver;
  /**
   * This proxy's own addresses, which no registered private upstream may
   * be; the host's interfaces when absent.
   */
  selfAddresses?: () => readonly string[];
  /** How long an address the authorizer's name resolved to is remembered. */
  authorizerAddressMemoryMs?: number;
  /** Waits between tries of a usage report the authorizer could not take. */
  usageReportBackoffMs?: readonly number[];
  /**
   * How a provider call the authorizer could not decide is held: for how
   * long and the waits between asks; however many are held at once. `ms` is
   * also how long any request's body may stop arriving.
   */
  undecidedHold?: { ms?: number; backoffMs?: readonly number[] };
  /**
   * How long a call is held for its turn, by grade (LINE_HOLD_MS); any
   * exchange waits as long for its slot and its body's room.
   */
  lineHoldMs?: Readonly<Record<LineGrade, number>> & { conversation?: number };
  /** How soon a call waiting for its budget asks again (budget-hold.ts). */
  budgetAskAgainMs?: number;
  /** Roots for https upstreams; tests name a private CA. */
  upstreamCa?: string;
};

export type CredentialProxyServer = {
  readonly port: number;
  /**
   * Refuses every new call; resolves once those under way have ended. The
   * listener goes on answering `/own-addresses` until `stop`.
   */
  drain(): Promise<void>;
  /** Calls under way now. */
  open(): number;
  stop(): void;
};

export type Authorized =
  | { kind: "granted"; grant: EgressGrant }
  | Refused
  | Undecided;

export function startCredentialProxy(
  options: CredentialProxyOptions,
): CredentialProxyServer {
  const logger = options.logger ?? createProxyLogger();
  const resolve = options.resolve ?? systemResolver;
  const exchangeTimeoutMs =
    options.exchangeTimeoutMs ?? DEFAULT_EXCHANGE_TIMEOUT_MS;
  const exchangeDeadline =
    options.exchangeDeadline ?? ((ms: number) => AbortSignal.timeout(ms));
  const turnLine = createExchangeLine({
    slots: options.maxExchanges ?? DEFAULT_MAX_EXCHANGES,
    holdMs: { ...LINE_HOLD_MS, ...options.lineHoldMs },
  });
  // One client's count, ahead of the line; the line holds the count in all.
  // An exchange past it waits until one of its client's own ends, its wait
  // in the line ends, or it hangs up. No one client's waiting is turned
  // away; only the wait room in all is, as the forward proxy's is.
  const clientSlots = createAdmission({
    total: Number.POSITIVE_INFINITY,
    perClient: options.maxExchangesPerClient ?? EGRESS_EXCHANGES_AT_ONCE,
    waitRoom: options.waitRoom ?? connectionsFor(openFileLimitAtStart()),
  });
  const idleSeconds = options.idleSeconds ?? UNAUTHORIZED_IDLE_SECONDS;
  const regrantIntervalMs =
    options.regrantIntervalMs ?? DEFAULT_REGRANT_INTERVAL_MS;
  const regrantGraceMs = options.regrantGraceMs ?? DEFAULT_REGRANT_GRACE_MS;
  const holdMs = options.undecidedHold?.ms ?? DEFAULT_UNDECIDED_HOLD_MS;
  const undecidedBackoffMs =
    options.undecidedHold?.backoffMs ?? DEFAULT_UNDECIDED_BACKOFF_MS;
  const authorizeUrl = new URL("/authorize", options.authorizer.url);
  const authorizerHost =
    hostKey(authorizeUrl.hostname) ?? normalizeHost(authorizeUrl.hostname);
  const authorizerSeen = addressMemory(
    options.authorizerAddressMemoryMs ?? AUTHORIZER_ADDRESS_MEMORY_MS,
    MAX_AUTHORIZER_ADDRESSES,
  );
  const selfAddresses = options.selfAddresses ?? interfaceAddresses;
  // The API's question, under the bearer this proxy asks the authorizer with.
  const ownAddresses = createOwnAddressesHandler({
    token: options.authorizer.token,
    addresses: selfAddresses,
  });
  const usageUrl = new URL("/usage", options.authorizer.url);
  const exchangesUrl = new URL("/exchanges", options.authorizer.url);
  const privateDenyUrl = new URL("/private-deny", options.authorizer.url);
  const askMs = options.authorizer.timeoutMs ?? DEFAULT_AUTHORIZE_TIMEOUT_MS;
  const usageBackoffMs =
    options.usageReportBackoffMs ?? DEFAULT_USAGE_REPORT_BACKOFF_MS;
  // A usage report still being tried when the proxy stops is given up: a
  // later try would reach whatever has the authorizer's address by then.
  const stopped = new AbortController();
  // What is being told to the authorizer, for a drain to wait for: a call that
  // ends while the proxy drains is still counted.
  const sending = new Set<Promise<void>>();
  let draining = false;
  function awaited<A extends unknown[]>(send: (...args: A) => Promise<void>) {
    return (...args: A): Promise<void> => {
      const sent = send(...args);
      sending.add(sent);
      void sent.finally(() => sending.delete(sent));
      return sent;
    };
  }
  const reportUsage = awaited(
    usageSender({
      url: usageUrl,
      token: options.authorizer.token,
      askMs,
      backoffMs: usageBackoffMs,
      stopped: stopped.signal,
      logger,
    }),
  );
  const toLedger = awaited(sendLedger);
  const releaseTimes = new ReleaseTimes();
  const bodyRooms = {
    stored: DEFAULT_MAX_BODY_BYTES_IN_FLIGHT,
    called: DEFAULT_MAX_BODY_BYTES_IN_FLIGHT,
    other: DEFAULT_OTHER_BODY_BYTES_IN_FLIGHT,
    ...options.bodyRooms,
  };
  const reserveBody = createHeldBodies(bodyRooms);
  const {
    reply,
    retryLater,
    undecidedReply,
    stalledReply,
    upstreamFailed,
    crowded,
    unread,
    bodyRefused,
    builtinUnavailable,
    budgetExceededReply,
    turnStoppedReply,
    packagesOffReply,
    logCut,
  } = createCredentialReplies({ logger });

  async function authorize(
    token: string,
    purpose: EgressPurpose,
    question: Record<string, unknown>,
    // The exchange asking, which a conversation call's token is bound to.
    // A header: an authorizer before it ignores one, and refuses a field.
    exchangeId: string,
    /** What is left of a hold; the ask is cut there if that comes first. */
    withinMs = Number.POSITIVE_INFINITY,
    /**
     * A Messages call's headers for the line (provider-line-hold.ts), or an
     * MCP call's session's account (mcp-session-account.ts).
     */
    more: Record<string, string> = {},
  ): Promise<Authorized> {
    const timeoutMs = askMs;
    let response: Response;
    let granted: unknown = null;
    try {
      response = await fetch(authorizeUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.authorizer.token}`,
          "content-type": "application/json",
          // The marks this proxy reads, so the API can tell it from one that
          // would hold a registered upstream to the operator's list.
          "x-werft-egress-features": EGRESS_FEATURES,
          ...(purpose === "provider"
            ? { "x-werft-exchange-id": exchangeId }
            : {}),
          ...more,
        },
        body: JSON.stringify({ token, purpose, ...question }),
        redirect: "manual",
        signal: AbortSignal.timeout(Math.min(timeoutMs, withinMs)),
      });
      if (response.status === 200) granted = await grantBody(response);
    } catch (error) {
      logger.warn("Egress authorizer unreachable", {
        exchange_id: exchangeId,
        error: error instanceof Error ? error.name : "error",
      });
      // Cut by the hold, not by the authorizer's own limit: still undecided.
      // A timer may fire a moment early, so the clock cannot tell the two apart.
      if (
        withinMs < timeoutMs &&
        error instanceof Error &&
        error.name === "TimeoutError"
      ) {
        return { kind: "undecided" };
      }
      return { kind: "refused", status: 503, unreachable: UNREACHABLE };
    }
    if (response.status !== 200) {
      // Its reasons stay with it: the worker learns only that it was refused,
      // and whether the session's budget is spent, which its turn reports.
      const refusal = await refusalBody(response);
      if (response.status === 503 && isUndecided(refusal)) {
        const undecided = undecidedOf(refusal, response.headers);
        // A call told to wait its turn, or for its budget, is decided; each
        // ask of it says so.
        if (lineGradeOf(undecided) !== null || budgetHeld(undecided)) {
          return undecided;
        }
        const { reasonCode } = undecided;
        logger.warn("Egress authorizer could not decide", {
          purpose,
          exchange_id: exchangeId,
          ...(reasonCode === undefined ? {} : { reason_code: reasonCode }),
        });
        return undecided;
      }
      return refusedOf(response, refusal, logger);
    }
    const grant = parseGrant(granted, authorizeUrl);
    if (grant === null) {
      logger.error("Egress authorizer answered something unusable", {});
      return { kind: "refused", status: 503 };
    }
    return { kind: "granted", grant };
  }

  // A billed call's open in the exchange ledger: "open" lets it go upstream, "held" tells one that `waits` that other calls
  // hold its budget, a budget's refusal comes back as its body, and anything else, an older API's 404 included, is "failed".
  async function openLedger(
    body: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    { title, waits }: { title: boolean; waits: boolean },
  ): Promise<"open" | "held" | "failed" | object> {
    try {
      const response = await fetch(exchangesUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.authorizer.token}`,
          "content-type": "application/json",
          // The API holds a title call on the account of the session's first
          // turn, not the running one's; one before this header ignores it.
          ...(title ? { "x-werft-exchange-call": "title" } : {}),
          ...(waits ? { [BUDGET_WAIT_HEADER]: "1" } : {}),
        },
        body: JSON.stringify({ op: "open", ...body }),
        redirect: "error",
        signal: AbortSignal.any([
          AbortSignal.timeout(LEDGER_TIMEOUT_MS),
          signal,
        ]),
      });
      const answer = refusalOf(await response.json().catch(() => null));
      const state =
        typeof answer === "object" && answer !== null
          ? (answer as { state?: unknown }).state
          : undefined;
      if (
        response.status === 201 ||
        (response.status === 200 && state === "open")
      ) {
        return "open";
      }
      if (waits && response.status === 200 && state === "held") return "held";
      if (response.status === 403 && isBudgetRefusal(answer)) return answer;
      logger.warn("Exchange ledger did not open the call", {
        status: response.status,
        state: typeof state === "string" ? state : null,
      });
    } catch (error) {
      logger.warn("Exchange ledger unreachable", {
        error: error instanceof Error ? error.name : "error",
      });
    }
    return "failed";
  }

  // Never rejects; only a cut waits for it. A lost release keeps the row counted.
  async function sendLedger(body: object, provider?: Response, kept = 0) {
    try {
      const response = await fetch(exchangesUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.authorizer.token}`,
          "content-type": "application/json",
          ...providerStatusHeaders(provider, kept),
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(LEDGER_TIMEOUT_MS),
      });
      await response.body?.cancel();
    } catch {}
  }

  const { dialable, refusedPrivate, refusedInstallation, refusedOwn } =
    createDialing({
      resolve,
      authorizeUrl,
      authorizerHost,
      authorizerSeen,
      selfAddresses,
      logger,
      reply,
    });

  function send(
    upstream: URL,
    at: Dialable,
    exchange: Parameters<typeof upstreamExchange>[1],
    connectTimeoutMs?: number,
    // Asked once the connection stands, before the request is written.
    beforeRequest?: () => Promise<void>,
  ): Promise<Response> {
    return upstreamExchange(
      {
        address: at.address,
        port: at.port,
        ...(connectTimeoutMs === undefined ? {} : { connectTimeoutMs }),
        ...(beforeRequest === undefined ? {} : { beforeRequest }),
        tls:
          upstream.protocol === "https:"
            ? {
                serverName: at.host,
                ...(options.upstreamCa === undefined
                  ? {}
                  : { ca: options.upstreamCa }),
              }
            : null,
      },
      exchange,
    );
  }
  const { followRedirects, lfsObject } = createRedirects({
    dialable,
    logger,
    refusedOwn,
    reply,
    send,
  });
  const {
    listingForWorker,
    pypiForWorker,
    registryReader,
    refusedYoung,
    manifestForWorker,
    datedForWorker,
  } = createPackageReads({ logger, releaseTimes, reply, send }, options);

  async function exchange(
    request: Request,
    route: CredentialRoute,
    grant: EgressGrant,
    client: string,
    signal: AbortSignal,
    // The route's body as read since admission; null for one that streams
    // upstream.
    whole: Promise<UpstreamBody> | null,
    // The object store's body as it has arrived since admission, or a push's.
    streamed: ReadableStream<Uint8Array> | null,
    // The exchange's id: the ledger's open and renewals and the usage
    // report all name the call by it.
    exchangeId: string,
    // A billed call's ledger entry, opened with the whole body just before
    // the upstream is called.
    ledger?: LedgerCall,
    // What the regrants since `grant` said, for a registered private
    // upstream: the body is waited for after the upstream is judged, and an
    // address any of them held off meanwhile is not dialled. `unsure`: the
    // newest of them got no answer, so its deny list may be behind.
    // `again` asks the authorizer for its hosts as they are now and takes
    // what it holds off; false when it could not tell them.
    // `caught`: its busy answers in a row kept back (caughtRounds), or 0.
    since?: ExchangeSince,
    // Told of a download refused for its release's age.
    onHeld?: (hold: Omit<PackageHold, "token" | "attemptId">) => void,
    // Told of an MCP server's own 401 or 403.
    onMcpRefused?: (status: 401 | 403) => void,
  ): Promise<Response> {
    const who = {
      purpose: route.purpose,
      ...(route.registry === undefined ? {} : { registry: route.registry }),
      ...(route.repository === undefined
        ? {}
        : { repository_id: route.repository }),
      ...grant.logFields,
      exchange_id: exchangeId,
      client,
      ...since?.line?.(),
    };
    // The upstream is the catalog's, not the worker's, and it is still held
    // to the same allowlist and address rules as anything a worker asks for
    // (a registered MCP server, to the address rules for its own host:port).
    // The one exception is what the API serves itself (a built-in MCP server,
    // a push), named by a path on the authorizer's listener: this process's
    // control line, which no allowlist names on purpose. A catalog URL to
    // that origin is not it.
    const retryable =
      grant.builtin && (route.purpose === "mcp" || route.push === true);
    const deadline = Date.now() + BUILTIN_RETRY_BUDGET_MS;
    const dialUpstream = () =>
      dialable(
        grant.upstream,
        retryable ? null : upstreamPolicy(grant, options.policy),
        route.purpose,
        who,
        signal,
        registeredPrivate(grant)
          ? () => [...(grant.deny ?? []), ...(since?.denied() ?? [])]
          : null,
        registeredPublicDeny(grant)
          ? () => [...(grant.deny ?? []), ...(since?.denied() ?? [])]
          : null,
      );
    let first = await dialUpstream();
    // The built-in server's name stops resolving while its container is
    // replaced; that is the same restart window as a refused connection.
    for (
      let tried = 0;
      retryable &&
      first instanceof Response &&
      first.status === 502 &&
      !signal.aborted;
      tried++
    ) {
      const backoff = BUILTIN_RETRY_BACKOFF_MS[tried];
      if (backoff === undefined || Date.now() + backoff > deadline) {
        return builtinUnavailable();
      }
      await first.body?.cancel();
      await untilEnded(Bun.sleep(backoff), signal);
      first = await dialUpstream();
    }
    if (first instanceof Response) return first;
    const upstream = grant.upstream;
    const fields = { ...who, host: first.host, port: first.port };
    const days = grant.minReleaseAgeDays;
    const bunClient =
      route.purpose === "packages" &&
      route.registry === "npm" &&
      isBunClient(request.headers);
    const aged =
      route.purpose === "packages" &&
      route.registry !== undefined &&
      (days !== undefined || bunClient)
        ? agedReadOf(route.registry, route.path)
        : null;
    if (
      aged === null &&
      days !== undefined &&
      route.registry !== undefined &&
      unjudgedPackagePath(route.registry, route.path)
    ) {
      logger.warn("Credential route package path not judged", {
        ...fields,
        path: route.path,
      });
      return reply(
        403,
        "the packages route cannot tell this path's release age",
        "packages",
      );
    }
    // Where the request went, for a release time asked of the same registry.
    let dialled = first;
    const trimmed = upstream.pathname.replace(/\/$/, "");
    // As Git LFS finds the endpoint from a remote URL; GitHub answers a batch
    // at the URL without `.git` with a 422.
    const base =
      route.lfs === undefined || trimmed.endsWith(".git")
        ? trimmed
        : `${trimmed}.git`;
    const target = grant.target ?? `${base}${route.path}${route.search}`;
    const objectStore = route.purpose === "object_store";
    if (objectStore && grant.target === null) {
      logger.error("Egress authorizer signed no target", fields);
      return reply(502, "the authorizer signed no request", route.purpose);
    }
    let response: Response;
    // Charged from when a Messages answer says too little about its usage.
    let sent: Uint8Array | null = null;
    // When the request began to go: the answer's head is timed from it.
    let sentAt = performance.now();
    const modelCall = isModelCall(route);
    let record: ReturnType<typeof modelCallRecord> | undefined;
    try {
      const body =
        typeof route.lfs === "object"
          ? lfsBatchBody([route.lfs])
          : whole !== null
            ? await whole
            : objectStore
              ? objectBody(streamed, grant)
              : pushBody(streamed, request.headers);
      if (body instanceof Uint8Array) sent = body;
      const refused = await ledger?.open(sent, signal);
      if (refused instanceof Response) return refused;
      if (refused === "waited") {
        // Minutes may have passed since the upstream was judged.
        const again = await dialUpstream();
        if (again instanceof Response) {
          ledger?.release();
          return again;
        }
        first = again;
        dialled = again;
      }
      const headers = upstreamRequestHeaders(request.headers, grant);
      if (grant.account !== undefined) unbindSession(headers);
      if (aged !== null && aged.kind !== "download" && days !== undefined) {
        askWholeDocument(aged.registry, headers);
      }
      if (route.lfs !== undefined) {
        headers.set("accept", LFS_MEDIA_TYPE);
        headers.set("content-type", LFS_MEDIA_TYPE);
      }
      const call = {
        method: route.lfs === undefined ? request.method : "POST",
        target,
        // Only what the authorizer signed: the worker's own headers are
        // what it was judged on, not what goes upstream.
        headers: objectStore
          ? ([
              ["host", upstream.host],
              ["accept-encoding", "identity"],
              ...grant.headers,
            ] as Array<[string, string]>)
          : [...headers],
        body,
        signal,
      };
      let at = first;
      sentAt = performance.now();
      if (modelCall) {
        const { model } = unbilledUsage(sent);
        record = modelCallRecord(
          { exchangeId, grant, model, sentAt },
          options.reportModelCall,
        );
      }
      for (let tried = 0; ; tried++) {
        // Nothing is awaited between this and the connection starting: the
        // body and the ledger were waited for since the upstream was judged.
        const late = at.refusal?.();
        if (late != null) {
          ledger?.release();
          return refusedPrivate(late, fields, route.purpose);
        }
        const self = at.own?.();
        if (self != null) {
          ledger?.release();
          return refusedOwn(self, fields, route.purpose);
        }
        const theirs = at.installation?.();
        if (theirs != null) {
          ledger?.release();
          return refusedInstallation(theirs, fields, route.purpose);
        }
        if (
          (at.refusal !== undefined || at.own !== undefined) &&
          since?.unsure()
        ) {
          ledger?.release();
          logger.warn("Credential route held: its grant could not be renewed", {
            ...fields,
          });
          return undecidedReply(route.purpose);
        }
        try {
          since?.sending?.(true);
          response = await send(
            upstream,
            at,
            call,
            retryable
              ? Math.max(
                  1,
                  Math.min(BUILTIN_CONNECT_TIMEOUT_MS, deadline - Date.now()),
                )
              : undefined,
            askedAtConnection(at, since?.again, grant.recheck === true),
          );
          dialled = at;
          break;
        } catch (error) {
          if (error instanceof UnrenewedAtConnection) {
            // Waited for with no connection open, which an upstream closes
            // when it stays silent, and judged afresh on the next one.
            since?.sending?.(false);
            if (!(await since?.told?.())) throw error;
            const next = await dialUpstream();
            if (next instanceof Response) {
              ledger?.release();
              return next;
            }
            at = next;
            continue;
          }
          // Only a connection that never took a byte is dialled again, and
          // against a fresh lookup: the replaced container has a new address.
          if (!retryable || !failedBeforeRequest(error) || signal.aborted) {
            throw error;
          }
          const backoff = BUILTIN_RETRY_BACKOFF_MS[tried];
          if (backoff === undefined || Date.now() + backoff > deadline) {
            logger.warn("Credential route upstream unavailable", {
              ...fields,
              error: messageOf(error),
            });
            return builtinUnavailable();
          }
          await untilEnded(Bun.sleep(backoff), signal);
          const again = await dialUpstream();
          if (again instanceof Response) {
            // Only a lookup that came back empty keeps the address judged
            // before; a refusal (an address that turned public) ends it.
            if (again.status !== 502) return again;
            await again.body?.cancel();
          } else at = again;
        }
      }
    } catch (error) {
      record?.unanswered({
        ended: signal.aborted,
        held:
          error instanceof RefusedAtConnection ||
          error instanceof UnrenewedAtConnection,
        sent: !wroteNothing(error),
      });
      if (wroteNothing(error)) since?.sending?.(false);
      await (wroteNothing(error) ? ledger?.release() : ledger?.cut());
      const refused = bodyRefused(error, route);
      if (refused !== null) return refused;
      if (error instanceof RefusedAtConnection) {
        return refusedPrivate(error.verdict, fields, route.purpose);
      }
      if (error instanceof UnrenewedAtConnection) {
        logger.warn(
          "Credential route held: the installation's addresses could not be told at the connection",
          { ...fields },
        );
        return undecidedReply(route.purpose);
      }
      // The stall ended the exchange: its signal carries it to whatever
      // the upstream call was waiting on, a write that is not draining too.
      if (signal.reason instanceof BodyStalledError) {
        return stalledReply(route.purpose, fields);
      }
      return upstreamFailed(error, route.purpose, fields);
    }
    const firstHeaderMs = Math.round(performance.now() - sentAt);
    response = await withErrorType(response, route.purpose);
    record?.headed(response, firstHeaderMs);
    if (grant.providerLine !== undefined) {
      response = await tooLargeIfMinuteFree(response);
    }
    const caught = response.ok ? 0 : (since?.caught?.(response) ?? 0);
    // A provider bills no call it answered with an error.
    if (!response.ok) ledger?.release(response, caught);
    // A busy answer says which it was: kept here and asked again, or handed on.
    logger.info("Credential route", {
      ...fields,
      status: response.status,
      ...(providerBusy(response) ? { caught: caught > 0 } : {}),
    });
    // A reserved call so answered has ended: reported before its caller
    // hears, so the place and the reservation it held are free for a retry.
    if (!response.ok && grant.reservedCall) {
      const unbilled = unbilledUsage(sent);
      await reportUsage(grant, exchangeId, unbilled, response, caught);
    }
    let presigned: string[] = [];
    if (route.lfs !== undefined && response.ok) {
      const answered = await lfsAnswer(response);
      if (answered === null) {
        logger.warn("Credential route LFS answer unusable", fields);
        return reply(502, "the LFS server's answer was unusable");
      }
      if (route.lfs === "batch") {
        const url = new URL(request.url);
        const forWorker = lfsBatchForWorker(
          answered,
          `${url.origin}${url.pathname.slice(0, -"/batch".length)}`,
        );
        if (forWorker === null) {
          logger.warn("Credential route LFS answer unusable", fields);
          return reply(502, "the LFS server's answer was unusable");
        }
        response = new Response(JSON.stringify(forWorker), {
          headers: { "content-type": LFS_MEDIA_TYPE },
        });
      } else {
        const href = lfsDownloadHref(answered, route.lfs.oid);
        if (href === null) {
          return reply(404, "the LFS server offered no download");
        }
        const fetched = await lfsObject(href, request, grant, fields, signal);
        if ("refused" in fetched) return fetched.refused;
        response = fetched.response;
        // The presigned location is a credential of its own; a storage
        // error that echoes it must not hand it over.
        presigned = [...href.searchParams.values()].filter(
          (value) => value.length >= 8,
        );
      }
    }
    if (
      route.purpose === "packages" &&
      REDIRECT_STATUSES.has(response.status)
    ) {
      const followed = await followRedirects(
        response,
        new URL(target, upstream),
        request,
        grant,
        fields,
        signal,
      );
      if ("refused" in followed) return followed.refused;
      response = followed.response;
    }
    if (
      response.status >= 300 &&
      response.status < 400 &&
      !(route.purpose === "packages" && response.status === 304)
    ) {
      // A followed redirect would carry the credential somewhere the catalog
      // never named, and a relayed one invites the client to.
      await response.body?.cancel();
      return reply(502, "upstream redirected", route.purpose);
    }
    // Every spelling the upstream could echo back to the worker: headers,
    // a success body and an error body are all checked for them.
    const secrets = objectStore
      ? objectStoreSecrets(grant)
      : [...secretsOf(grant), ...presigned];
    const headers = responseHeaders(response.headers, secrets);
    // A head's answer is its length; there is no body to take it from.
    const length = response.headers.get("content-length");
    if (objectStore && request.method === "HEAD" && length !== null) {
      headers.set("content-length", length);
    }
    if (route.purpose === "mcp") {
      // A built-in server's answer is the API's own, not the server's.
      if (!grant.builtin && [401, 403].includes(response.status)) {
        onMcpRefused?.(response.status as 401 | 403);
      }
      // No challenge is the worker's to answer.
      if (response.status === 401 && !grant.builtin)
        return serverUnauthorized(response, reply);
      headers.delete("www-authenticate");
      if (grant.account !== undefined) bindSession(headers, grant.account);
    }
    if (!response.ok) {
      const relayed = await withheldIfLeaking(
        response,
        headers,
        secrets,
        route.purpose,
        { ...fields, path: route.path },
      );
      return route.purpose === "mcp" ? builtinRefusal(relayed) : relayed;
    }
    const encoding = response.headers.get("content-encoding");
    if (encoding !== null && encoding.toLowerCase() !== "identity") {
      record?.ended("cut");
      // Asked for identity; a body it cannot read is one it cannot vouch for.
      await response.body?.cancel();
      return reply(
        502,
        "upstream answered with an encoded body",
        route.purpose,
      );
    }
    if (route.registry === "pypi")
      return pypiForWorker(response, headers, request, fields, days);
    if (
      aged !== null &&
      days === undefined &&
      aged.kind === "listing" &&
      request.method === "GET"
    ) {
      // With the wait off only Bun's document is read.
      return listingForWorker(
        response,
        headers,
        request,
        aged,
        null,
        bunClient,
        fields,
        async () => null,
      );
    }
    if (aged !== null && days !== undefined) {
      const cutoff = cutoffOf(days, Date.now());
      // Where a version's release time is read: the same registry, at the
      // address the request went to.
      const goBase = aged.registry === "go" ? aged.base : "";
      const { at, retractionsOf } = registryReader(
        upstream,
        dialled,
        base,
        goBase,
        grant,
        signal,
      );
      const timesOf = (version: string) => {
        if (aged.registry === "npm") {
          return at(packumentPathOf(aged.name), "application/json", (body) =>
            releaseTimesOf(JSON.parse(new TextDecoder().decode(body))),
          );
        }
        if (aged.registry === "rubygems") {
          return at(`/info/${aged.name}`, "*/*", (body) =>
            infoTimesOf(new TextDecoder().decode(body)),
          );
        }
        return at(`${goBase}${goEncode(version)}.info`, "*/*", (body) => {
          const info = goInfoOf(body);
          return info === null ? null : new Map([[info.version, info.at]]);
        });
      };
      if (aged.kind === "listing" && request.method === "GET") {
        return listingForWorker(
          response,
          headers,
          request,
          aged,
          { cutoff, days },
          bunClient,
          fields,
          timesOf,
          retractionsOf,
        );
      }
      if (aged.kind === "dated" && request.method === "GET") {
        return datedForWorker(
          response,
          headers,
          aged,
          cutoff,
          days,
          fields,
          onHeld,
        );
      }
      if (aged.kind === "manifest" && request.method === "GET") {
        return manifestForWorker(
          response,
          headers,
          aged,
          cutoff,
          days,
          fields,
          timesOf,
          onHeld,
        );
      }
      if (aged.kind === "download" && aged.version !== null) {
        const version = aged.version;
        const refused = await refusedYoung(
          { registry: aged.registry, name: aged.name, version },
          response,
          cutoff,
          days,
          fields,
          () => timesOf(version),
          onHeld,
        );
        if (refused !== null) {
          await response.body?.cancel();
          return refused;
        }
      }
    }
    const guarded =
      response.body?.pipeThrough(
        secretGuard(secrets, () =>
          logger.error("Credential route upstream echoed the credential", {
            ...fields,
            status: response.status,
          }),
        ),
      ) ?? null;
    if (!modelCall) {
      return new Response(guarded, { status: response.status, headers });
    }
    const meter = usageMeter(response.headers.get("content-type"), {
      requestModel: route.purpose === "judgment",
    });
    return new Response(
      metered(guarded, meter, signal, (read) => {
        const usage = meter.result(sent);
        record?.answered(meter, read, usage);
        if (usage.estimated) {
          logger.warn("Provider usage estimated", {
            ...fields,
            model: usage.model,
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
          });
        }
        void reportUsage(grant, exchangeId, usage);
      }),
      { status: response.status, headers },
    );
  }

  /**
   * An error body is small and read whole, so it can be checked before the
   * worker sees it: an upstream that echoes the credential it was sent
   * (in a 401 explaining which key failed, say) would otherwise hand it to
   * the very process it was kept from.
   */
  async function withheldIfLeaking(
    response: Response,
    headers: Headers,
    secrets: readonly string[],
    purpose: EgressPurpose,
    fields: Readonly<Record<string, unknown>>,
  ): Promise<Response> {
    const encoding = response.headers.get("content-encoding");
    const encoded = encoding !== null && encoding.toLowerCase() !== "identity";
    // Null for a body over the cap and for one that failed mid-read alike.
    const body = await readAtMost(response, MAX_ERROR_BODY_BYTES);
    const text = body === null ? null : new TextDecoder().decode(body);
    const unsafe =
      encoded ||
      text === null ||
      secrets.some((secret) => text.includes(secret));
    // The worker's engine reports any 401/403 as a failed login; the kind
    // is what tells a bad key from, say, a local server refusing the Host
    // header.
    if (
      purpose === "provider" &&
      (response.status === 401 || response.status === 403)
    ) {
      logger.warn("Provider upstream refused the credential route", {
        ...fields,
        status: response.status,
        upstream_error_kind: refusalKindOf(
          encoded ? null : text,
          response.status,
        ),
      });
    }
    if (unsafe) {
      if (purpose === "object_store") {
        const withheld = s3Error(
          response.status,
          "the upstream error was withheld by the egress proxy",
        );
        return new Response(withheld.body, {
          status: response.status,
          headers: withheld.headers,
        });
      }
      headers.delete("content-encoding");
      headers.set("content-type", "application/json");
      return new Response(
        JSON.stringify({
          type: "error",
          error: {
            type: "api_error",
            message: "The upstream error was withheld by the egress proxy",
          },
        }),
        { status: response.status, headers },
      );
    }
    return new Response(body, { status: response.status, headers });
  }

  const server: Server<undefined> = Bun.serve({
    hostname: options.hostname ?? "0.0.0.0",
    port: options.port ?? DEFAULT_CREDENTIAL_PORT,
    idleTimeout: idleSeconds,
    // A push may be of any size; the other routes hold to their own below.
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    async fetch(request, server) {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/healthz") {
        return reply(200, "ok");
      }
      if (url.pathname === OWN_ADDRESSES_PATH) return ownAddresses(request);
      const route = routeOf(request.method, url.pathname, url.search);
      if (route === null) return reply(404, "no such credential route");
      if (draining) {
        const refused = reply(
          503,
          "the egress proxy is stopping",
          route.purpose,
        );
        refused.headers.set("connection", "close");
        return refused;
      }
      // A path token beside a header token is two carriers, refused alike.
      const token =
        route.pathToken === undefined
          ? tokenOf(request.headers, route.purpose)
          : request.headers.has("authorization") ||
              request.headers.has("x-api-key")
            ? null
            : route.pathToken;
      if (token === null) {
        return reply(401, "one egress token is required", route.purpose);
      }
      const question: Record<string, unknown> =
        route.purpose === "object_store"
          ? {
              request: objectRequestOf(
                request.method,
                `${route.path}${route.search}`,
                request.headers,
              ),
            }
          : route.purpose === "packages"
            ? { registry: route.registry, path: `${route.path}${route.search}` }
            : repositoryQuestion(route);
      // Decided before anything is awaited: Bun takes the body off the
      // socket meanwhile, and only a request answered now is never held.
      const reservation = bodyReservation(request.headers, route);
      if ("refused" in reservation) {
        return reply(
          reservation.refused,
          reservation.refused === 413
            ? "request body too large"
            : "a request body needs a content-length",
          route.purpose,
        );
      }
      const client = server.requestIP(request)?.address ?? "unknown";
      if (reservation.bytes > bodyRooms[bodyRoomOf(route.purpose)]) {
        return crowded(route.purpose, { client, bytes: reservation.bytes });
      }
      const reading = new AbortController();
      const place = turnLine.place(token);
      // Nothing asked, sent or read before the wait ends, at the place's end
      // at the latest: the idle clock is off until a second past it.
      const waitS = (turnLine.waitEndsAt(place) - performance.now()) / 1_000;
      server.timeout(request, Math.ceil(waitS) + 1);
      const turn = await waitTurn(
        { clientSlots, turnLine, reserveBody },
        { client, place, bytes: reservation.bytes, purpose: route.purpose },
        request.signal,
      );
      if (turn === "wait_room") {
        logger.warn("Credential exchange past the wait room", { client });
        return unread(
          retryLater(route.purpose, "proxy is at its connection limit"),
        );
      }
      if (typeof turn === "string") {
        if (turn !== "gone") {
          logger.warn("Credential route wait ended", {
            ended: turn,
            room: turn === "body_room" ? bodyRoomOf(route.purpose) : undefined,
            grade: place.grade,
            client,
            waited_ms: Math.round(performance.now() - place.arrivedAt),
          });
        }
        const answer = retryLater(
          route.purpose,
          "no slot came free while the exchange waited its turn; retry in a few seconds",
        );
        server.timeout(request, idleSeconds);
        return turn === "body_room" ? unread(answer) : answer;
      }
      server.timeout(request, idleSeconds);
      const revocation = new AbortController();
      // Aborted with the `BodyStalledError` once the body stopped arriving.
      const bodyStall = new AbortController();
      // All that ends an exchange, a trickled request body's wait included.
      const ends = AbortSignal.any([
        request.signal,
        revocation.signal,
        bodyStall.signal,
        // The API ends a push that gets nowhere, and only it can tell.
        ...(route.push ? [] : [exchangeDeadline(exchangeTimeoutMs)]),
      ]);
      let regrant: ReturnType<typeof setTimeout> | undefined;
      // A call asked for again after a caught busy answer is a new exchange.
      let exchangeId = crypto.randomUUID();
      const { purpose } = route;
      const logged = () => ({ purpose, exchange_id: exchangeId, client });
      // The grant of a reserved call, and whether any of it may have gone
      // upstream. The API keeps the call in flight until it is told the end.
      let reserved: EgressGrant | null = null;
      let mayHaveGone = false;
      // Set once the ledger opened the call: renewals follow it, never lead.
      let opened = false;
      let ended = false;
      let answered = false;
      // Once answered, an ended exchange frees its slot whatever becomes of
      // the body: one handed back after the worker hung up is pulled once by
      // Bun and then neither read nor cancelled. Until then the
      // slot stays held, and `ends` cuts every wait of the exchange short.
      const hungUp = () => {
        if (answered) release();
      };
      const release = () => {
        ended = true;
        clearTimeout(regrant);
        ends.removeEventListener("abort", hungUp);
        reading.abort(new Error("exchange ended"));
        turn.release();
      };
      ends.addEventListener("abort", hungUp);
      // Not once the upstream has answered: nothing waits on the rest of the
      // body then, and its answer is on the way to the worker.
      const stalled = (error: BodyStalledError) => {
        if (!answered) bodyStall.abort(error);
      };
      // Read from admission on, while the authorizer is asked, so the body's
      // silence is timed from the request's admission, not counting its
      // wait for a slot and room: whole for the routes that send it whole,
      // into a stream for the object store. A push's stays where it is until
      // the API takes it.
      // No listener is left on `ends`: one would keep `whole` past the exchange.
      const arriving = AbortSignal.any([ends, reading.signal]);
      const streams = route.purpose === "object_store" || route.push === true;
      let whole = streams
        ? null
        : readWhole(request.body, arriving, reservation.bytes, holdMs);
      whole?.catch((error) => {
        if (error instanceof BodyStalledError) stalled(error);
      });
      const streamedBody = route.push ? pulledBody : arrivingBody;
      const streamed = streams
        ? streamedBody(request.body, arriving, holdMs, stalled)
        : null;
      // Rejects with the stall and otherwise never settles: what a wait
      // that does not end with `ends` is raced with.
      const bodyStalled = new Promise<never>((_, reject) => {
        bodyStall.signal.addEventListener(
          "abort",
          () => reject(bodyStall.signal.reason),
          { once: true },
        );
      });
      bodyStalled.catch(() => {});
      // A definite refusal cuts the exchange at once. An authorizer that
      // cannot answer does only after the grace: a blip must not break
      // every stream in flight, and an outage must not hide an ended grant.
      let grantedAt = performance.now();
      // Only ever added to: a later grant from a replica that has not seen
      // an address does not let it back in.
      const deniedSince = new Set<string>();
      let unsure = false;
      // The request as it goes upstream: in the MCP session begun for it, once
      // its own was another account's.
      let going = request;
      let session =
        route.purpose === "mcp" ? sessionAccountHeaders(request.headers) : {};
      const watchGrant = (grant: EgressGrant) => {
        regrant = setTimeout(async () => {
          // From its start: a call that would connect while it is under way
          // has no answer either.
          unsure = true;
          const again = await authorize(
            token,
            route.purpose,
            route.purpose === "mcp" || route.purpose === "packages"
              ? { ...question, regrant: true }
              : question,
            exchangeId,
            undefined,
            session,
          );
          if (ended) return;
          unsure = again.kind !== "granted";
          if (again.kind === "granted") {
            grantedAt = performance.now();
            for (const host of again.grant.deny ?? []) deniedSince.add(host);
            // Beside the regrant, not in its way: its answer and the next
            // timer do not wait on the ledger.
            if (opened) toLedger({ op: "renew", exchange_id: exchangeId });
          }
          const refused = again.kind === "refused" && again.status !== 503;
          const stale = performance.now() - grantedAt >= regrantGraceMs;
          if (refused || stale) {
            logCut(again, { ...grant.logFields, ...logged(), stale });
            revocation.abort(new Error("egress grant ended"));
            return;
          }
          watchGrant(grant);
        }, regrantIntervalMs);
      };
      try {
        if (route.purpose === "mcp") {
          const read = whole === null ? null : await whole;
          if (request.method === "POST") {
            const parsed = read instanceof Uint8Array ? mcpCallOf(read) : null;
            if (parsed === null) {
              release();
              return reply(400, "one JSON-RPC message is required");
            }
            Object.assign(question, { server: route.server, rpc: parsed.call });
            whole = Promise.resolve(parsed.body);
          } else {
            // Judged as no call at all, so it must carry none: a server that
            // reads a DELETE's body would otherwise run an unchecked one.
            if (read instanceof Uint8Array && read.byteLength > 0) {
              release();
              return reply(400, "a GET or DELETE carries no body");
            }
            Object.assign(question, {
              server: route.server,
              rpc: { method: null, tool: null },
            });
          }
        }
        if (route.lfs === "batch") {
          // Before the authorizer, so an upload costs no token.
          const read = whole === null ? null : await whole;
          const batch =
            read instanceof Uint8Array ? lfsDownloadBatch(read) : null;
          if (batch === null) {
            release();
            return reply(400, "only an LFS download batch is routed");
          }
          whole = Promise.resolve(batch);
        }
        let line: Record<string, string> = {
          ...lineHeaders(route),
          ...session,
        };
        const waitsForBudget =
          isModelCall(route) && purpose === "provider"
            ? { [BUDGET_WAIT_HEADER]: "1" }
            : {};
        const ask = (
          withinMs?: number,
          waits: Record<string, string> = waitsForBudget,
        ) =>
          authorize(token, route.purpose, question, exchangeId, withinMs, {
            ...line,
            ...waits,
          });
        const mcpRefusal = (rpc: McpCall) => (status: 401 | 403) =>
          options.reportMcpServerRefusal?.({
            token,
            server: route.server ?? "",
            ...rpc,
            status,
          });
        const askedAt = performance.now();
        const clock = holdClock(ends, (ms) => untilEnded(Bun.sleep(ms), ends));
        // Held for its turn, the idle clock off (the exchange's deadline
        // bounds it); a waiting call's later asks say how large it is.
        let sized: Promise<Record<string, string>> | undefined;
        const waited = lineWaited();
        const inLine = async (waiting: Undecided, grade: LineGrade) => {
          server.timeout(request, 0);
          turnLine.learned(place, grade);
          sized ??= Promise.resolve(whole).then(waitingHeaders);
          line = await sized;
          // One span with the wait for a slot: both count from the arrival.
          const until = place.arrivedAt + turnLine.holdMs(place)[grade];
          return waited.hold(grade, ask, waiting, until, clock, budgetHeld);
        };
        const budgetHold = {
          clock,
          askAgainMs: options.budgetAskAgainMs,
          logger,
        };
        // Held for as long as it is told to wait, for its turn in the line
        // or for its budget, one after the other in one span.
        const heldWhileTold = async (told: Authorized): Promise<Authorized> => {
          let answer = told;
          for (;;) {
            const grade = heldGradeOf(answer);
            if (answer.kind === "undecided" && grade !== null) {
              answer = await inLine(answer, grade);
              if (!budgetHeld(answer)) return answer;
            } else if (budgetHeld(answer)) {
              server.timeout(request, 0);
              // Only a conversation turn's call is told so in its grant's place.
              turnLine.learned(place, undefined, true);
              ({ answer } = await heldForBudget(
                {
                  ...budgetHold,
                  ask: (waits) => ask(undefined, waits ? undefined : {}),
                  held: stillForBudget,
                  until: turnLine.waitEndsAt(place),
                  fields: logged(),
                },
                answer,
              ));
              if (heldGradeOf(answer) === null) return answer;
            } else return answer;
          }
        };
        const unauthorized = (answer: Undecided | Refused): Response => {
          if (answer.kind === "undecided") {
            const handedOn = callerWaitsReply(answer);
            if (handedOn !== null) return handedOn;
            const grade = lineGradeOf(answer);
            if (grade !== null && !ends.aborted) {
              turnLine.keep(place);
              logger.info("Credential route wait ended", {
                ended: "hold",
                exchange_id: exchangeId,
                grade,
                client,
                ...waited.take(),
              });
            }
            return undecidedReply(route.purpose, answer);
          }
          const { unreachable, unanswerable } = answer;
          if (unreachable) return undecidedReply(route.purpose, unreachable);
          if (unanswerable) return reply(503, unanswerable, route.purpose);
          if (answer.budgetExceeded && route.purpose === "provider") {
            return budgetExceededReply();
          }
          if (answer.turnStopped) return turnStoppedReply(route.purpose);
          if (answer.sessionMoved) return sessionNotFound();
          if (answer.tooLarge) return requestTooLargeReply();
          if (answer.packagesOff !== undefined) {
            return packagesOffReply(answer.packagesOff, route.registry);
          }
          const said = answer.said ?? credentialRefused(null);
          return reply(answer.status, said, route.purpose);
        };
        let authorized = await Promise.race([ask(), bodyStalled]);
        if (sessionMovedUnder(request, authorized)) {
          server.timeout(request, 0);
          const next = await inNewSession(request, ends, {
            ask: (rpc, its) => {
              const asked = { ...question, rpc };
              return authorize(token, "mcp", asked, exchangeId, undefined, its);
            },
            send: (message, rpc, grant, body, signal) =>
              exchange(
                message,
                route,
                grant,
                client,
                signal,
                Promise.resolve(body),
                null,
                exchangeId,
                undefined,
                undefined,
                undefined,
                mcpRefusal(rpc),
              ),
          });
          if (next instanceof Response) {
            release();
            return next;
          }
          if (next instanceof Request) {
            server.timeout(request, idleSeconds);
            going = next;
            session = sessionAccountHeaders(going.headers);
            line = { ...lineHeaders(route), ...session };
            authorized = await ask();
          } else authorized = next;
        }
        if (
          authorized.kind === "undecided" &&
          route.purpose === "provider" &&
          lineGradeOf(authorized) === null &&
          !budgetHeld(authorized)
        ) {
          // Silent for the whole hold, so the idle clock is moved past it.
          server.timeout(request, idleSeconds + Math.ceil(holdMs / 1000));
          authorized = await Promise.race([
            // The first ask is part of the hold, not ahead of it.
            decidedWithin(
              ask,
              {
                ms: holdMs - (performance.now() - askedAt),
                backoffMs: undecidedBackoffMs,
              },
              clock,
              authorized,
            ),
            bodyStalled,
          ]);
        }
        if (heldGradeOf(authorized) !== null || budgetHeld(authorized)) {
          authorized = await Promise.race([
            heldWhileTold(authorized),
            bodyStalled,
          ]);
        }
        // Before the stall below, which leaves the call nothing to be sent with.
        if (authorized.kind === "granted" && authorized.grant.reservedCall) {
          reserved = authorized.grant;
        }
        throwIfStalled(bodyStall, request.body);
        if (authorized.kind !== "granted") {
          release();
          return unauthorized(authorized);
        }
        // A judgment's grant charges no session, and a session's no
        // judgment: either on the other's route is an authorizer fault.
        // A reserved call's is for the provider route alone.
        if (!grantedFor(authorized.grant, route.purpose)) {
          release();
          logger.error("Egress authorizer granted for another route", {
            purpose: route.purpose,
            exchange_id: exchangeId,
          });
          return reply(503, "egress token refused", route.purpose);
        }
        turnLine.learned(
          place,
          authorized.grant.providerLine,
          authorized.grant.reservedCall,
        );
        const held = await grantedCall(
          authorized.grant,
          route,
          whole,
          token,
          request.headers.get("content-encoding"),
        );
        if (held !== null && !(held instanceof Uint8Array)) {
          release();
          logger.warn(held.because, {
            ...held.fields,
            exchange_id: exchangeId,
          });
          if (held.denial) options.reportDenial?.(held.denial);
          return reply(403, held.reply, route.purpose);
        }
        if (held !== null) whole = Promise.resolve(held);
        // Authorized: from here the exchange deadline bounds it, not the
        // idle clock, which a silent non-streaming call would trip.
        server.timeout(request, 0);
        watchGrant(authorized.grant);
        // The open's body, once sent: a release repeats it.
        let entry: Record<string, unknown> | null = null;
        // A session's billed provider call (the engine's or its title) and a
        // judgment's call are opened in the ledger; count_tokens is not.
        const ledger: LedgerCall | undefined = ledgered(authorized.grant, route)
          ? {
              async open(sent, signal) {
                const asked = {
                  exchange_id: exchangeId,
                  ...authorized.grant.charged,
                  reserve: requestEstimate(sent),
                };
                entry = asked;
                // A session's grant for one request is its title call's.
                const title = authorized.grant.requestLimits !== undefined;
                const { answer, waited: budgetWaited } = await heldForBudget({
                  ...budgetHold,
                  ask: (waits) => openLedger(asked, signal, { title, waits }),
                  held: (said) => said === "held",
                  until: turnLine.waitEndsAt(place),
                  fields: { ...authorized.grant.logFields, ...logged() },
                });
                if (answer === "open") {
                  opened = true;
                  return budgetWaited ? "waited" : null;
                }
                if (answer === "held") {
                  // Its caller hung up while it waited: nothing was opened.
                  entry = null;
                  return retryLater(route.purpose, "the call ended");
                }
                if (typeof answer === "object") {
                  logger.warn(
                    ...budgetRefusalLog(
                      answer,
                      authorized.grant.logFields.session_id ?? null,
                      exchangeId,
                    ),
                  );
                  return budgetExceededReply();
                }
                // The API may have opened it and lost only its answer.
                toLedger({ op: "release", ...asked });
                return reply(
                  503,
                  "the usage ledger could not open the call; retry in a few seconds",
                  route.purpose,
                );
              },
              release(answer, kept) {
                if (entry) toLedger({ op: "release", ...entry }, answer, kept);
              },
              cut: async () => entry && toLedger({ op: "cut", ...entry }),
            }
          : undefined;
        // The call's grant as last asked for; its busy answers kept back.
        let grant = authorized.grant;
        const rounds = caughtRounds(
          place.arrivedAt,
          clock.ended,
          turnLine.holdMs(place),
        );
        const renewed = async () => {
          const bearer = options.authorizer.token;
          const now = await deniedNow(privateDenyUrl, bearer, askMs);
          if (ended || now === null) return { kind: "undecided" } as const;
          for (const host of now) deniedSince.add(host);
          return { kind: "granted" } as const;
        };
        let untoldAt: number | undefined;
        const sent = () =>
          exchange(
            going,
            route,
            grant,
            client,
            ends,
            whole,
            streamed,
            exchangeId,
            ledger,
            {
              denied: () => [...deniedSince],
              unsure: () => unsure,
              again: async () => (await renewed()).kind === "granted",
              // Held as its grant is: an API that is being replaced tells
              // its hosts again within seconds, and a conversation's engine
              // sends no second try.
              told: async () => {
                if (route.purpose !== "provider") return false;
                untoldAt ??= performance.now();
                const ms = holdMs - (performance.now() - untoldAt);
                const hold = { ms, backoffMs: undecidedBackoffMs };
                const held = await decidedWithin(renewed, hold, clock);
                return held.kind === "granted";
              },
              line: waited.take,
              sending: (may) => {
                mayHaveGone = may;
              },
              caught: (provider) => {
                const kept = rounds.caught(provider, grant.providerLine);
                // Handed on, its next try stands where this call stood.
                if (!kept && providerBusy(provider)) turnLine.keep(place);
                return kept;
              },
            },
            options.reportPackageHold === undefined
              ? undefined
              : (hold) =>
                  options.reportPackageHold?.({
                    ...hold,
                    token,
                    attemptId: authorized.grant.logFields.attempt_id ?? null,
                  }),
            mcpRefusal(question.rpc as McpCall),
          );
        // The exchange a caught busy answer ended is over: the call waits its
        // turn and goes as a new one, with its own ledger entry and regrants.
        const askedAgain = async (waitMs: number) => {
          const grade = grant.providerLine ?? "second";
          clearTimeout(regrant);
          reserved = null;
          mayHaveGone = false;
          exchangeId = crypto.randomUUID();
          opened = false;
          entry = null;
          const again = await heldWhileTold(lineWait(grade, waitMs));
          if (again.kind !== "granted") return unauthorized(again);
          grant = again.grant;
          if (grant.reservedCall) reserved = grant;
          grantedAt = performance.now();
          unsure = false;
          watchGrant(grant);
          return null;
        };
        const response = await answeredInLine(sent, rounds.taken, askedAgain);
        answered = true;
        if (ends.aborted) release();
        // A body that fails before its first chunk is answered as an
        // upstream that failed before its head is (answer-body.ts).
        let body: ReadableStream<Uint8Array> | null;
        try {
          body = await tracked(response.body, release);
        } catch (error) {
          release();
          logger.warn("Credential route upstream failed", {
            ...logged(),
            status: response.status,
            error: messageOf(error),
          });
          return reply(502, "upstream connection failed", route.purpose);
        }
        return new Response(body, {
          status: response.status,
          headers: toldSession(response.headers, going, request),
        });
      } catch (error) {
        release();
        const refused = bodyRefused(error, route);
        if (refused !== null) return refused;
        if (bodyStall.signal.aborted) {
          return stalledReply(route.purpose, logged());
        }
        logger.error("Credential exchange failed", {
          exchange_id: exchangeId,
          error: error instanceof Error ? error.name : "error",
        });
        return reply(502, "credential exchange failed", route.purpose);
      } finally {
        // Reported before the caller hears, as a provider's error answer is.
        const unsent = reserved as EgressGrant | null;
        if (unsent !== null && !mayHaveGone) {
          // What arrived of the body names the model; a body still on its
          // way is not waited for.
          const read = await Promise.race([whole, null]).catch(() => null);
          await reportUsage(
            unsent,
            exchangeId,
            unbilledUsage(read instanceof Uint8Array ? read : null),
            "unsent",
          );
        }
      }
    },
  });

  logger.info("Credential routes listening", {
    port: server.port,
    authorizer: authorizeUrl.origin,
  });
  return {
    port: server.port ?? 0,
    async drain(): Promise<void> {
      // The listener stays: the API holds every new model call while one proxy
      // does not say its addresses, the calls this drain waits for included
      // at their next regrant. `stopped` is not aborted: a usage report is
      // still tried.
      draining = true;
      while (!stopped.signal.aborted) {
        // A kept connection's next call is opened anew, to another proxy.
        server.closeIdleConnections();
        if (server.pendingRequests === 0) break;
        await Bun.sleep(DRAIN_LOOK_MS);
      }
      await Promise.allSettled(sending);
    },
    open: () => server.pendingRequests,
    stop(): void {
      stopped.abort();
      server.stop(true);
    },
  };
}
