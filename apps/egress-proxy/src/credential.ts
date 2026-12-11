import type { Server } from "bun";
import { interfaceAddresses } from "./address-report.ts";
import { createAdmission, DEFAULT_ADMISSION_WAIT_MS } from "./admission.ts";
import { tracked } from "./answer-body.ts";
import {
  arrivingBody,
  bodyReservation,
  lfsAnswer,
  objectBody,
  readAtMost,
  s3Error,
  untilEnded,
} from "./credential-bodies.ts";
import {
  BUDGET_EXCEEDED,
  BUILTIN_CONNECT_TIMEOUT_MS,
  BUILTIN_RETRY_BACKOFF_MS,
  BUILTIN_RETRY_BUDGET_MS,
  DEFAULT_AUTHORIZE_TIMEOUT_MS,
  DEFAULT_CREDENTIAL_PORT,
  DEFAULT_EXCHANGE_TIMEOUT_MS,
  DEFAULT_MAX_BODY_BYTES_IN_FLIGHT,
  DEFAULT_MAX_EXCHANGES,
  DEFAULT_MAX_EXCHANGES_PER_CLIENT,
  DEFAULT_REGRANT_GRACE_MS,
  DEFAULT_REGRANT_INTERVAL_MS,
  DEFAULT_UNDECIDED_HOLD_MS,
  DEFAULT_USAGE_REPORT_BACKOFF_MS,
  LEDGER_TIMEOUT_MS,
  MAX_ERROR_BODY_BYTES,
  MAX_OBJECT_BODY_BYTES,
  MAX_REQUEST_BODY_BYTES,
  PACKAGES_OFF,
  PACKAGES_OFF_REASONS,
  REFUSAL_EXCERPT_CHARS,
  TURN_STOPPED,
  UNAUTHORIZED_IDLE_SECONDS,
} from "./credential-constants.ts";
import {
  createDialing,
  type Dialable,
  type PrivateVerdict,
} from "./credential-dial.ts";
import {
  AUTHORIZER_ADDRESS_MEMORY_MS,
  addressMemory,
  chargedOf,
  denyOf,
  EGRESS_FEATURES,
  type EgressGrant,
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
import { createPackageReads } from "./credential-package-reads.ts";
import { createRedirects } from "./credential-redirects.ts";
import { createCredentialReplies } from "./credential-replies.ts";
import {
  type CredentialRoute,
  isPushAdvertisement,
  LFS_MEDIA_TYPE,
  lfsBatchBody,
  lfsBatchForWorker,
  lfsDownloadBatch,
  lfsDownloadHref,
  mcpCallOf,
  type Parse,
  pushNotice,
  REDIRECT_STATUSES,
  routeOf,
} from "./credential-route.ts";
import { createExchangeLine } from "./exchange-line.ts";
import { outsideLimits } from "./granted-request.ts";
import { hostKey } from "./host-key.ts";
import { createProxyLogger, type ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";
import {
  createOwnAddressesHandler,
  OWN_ADDRESSES_PATH,
} from "./own-addresses.ts";
import {
  askWholeDocument,
  cutoffOf,
  isBunClient,
  packageRefusal,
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
  authorizerFault,
  callerWaitsReply,
  caughtRounds,
  DEFAULT_UNDECIDED_BACKOFF_MS,
  decidedWithin,
  grantBody,
  hasReasonCode,
  heldGradeOf,
  heldInLine,
  holdClock,
  isUndecided,
  LINE_HOLD_MS,
  type LineGrade,
  lineGradeOf,
  lineHeaders,
  lineWait,
  PROVIDER_REQUEST_TOO_LARGE,
  providerBusy,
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
import { REDACTED, sanitizeText } from "./redaction.ts";
import {
  type BodyRoom,
  BodyStalledError,
  createHeldBodies,
  DEFAULT_OTHER_BODY_BYTES_IN_FLIGHT,
  readWhole,
  throwIfStalled,
} from "./request-bodies.ts";
import {
  failedBeforeRequest,
  type UpstreamBody,
  upstreamExchange,
  wroteNothing,
} from "./upstream-http.ts";
import {
  type MessagesUsage,
  requestEstimate,
  type UsageMeter,
  unbilledUsage,
  usageMeter,
} from "./usage.ts";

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
  isPushAdvertisement,
  lfsBatchForWorker,
  lfsDownloadBatch,
  lfsDownloadHref,
  type McpCall,
  mcpCallOf,
  PUSH_NOTICE,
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
  hostname?: string;
  logger?: ProxyLogger;
  maxExchanges?: number;
  maxExchangesPerClient?: number;
  /** How long an exchange that is no model call waits for a slot. */
  admissionWaitMs?: number;
  /** Rooms in bytes, as main solves them from the container's memory. */
  bodyRooms?: Partial<Record<BodyRoom, number>>;
  policy: EgressPolicy;
  /**
   * Where the packages route follows a registry's redirect, and where the
   * repository route fetches an LFS object from; nowhere when absent.
   */
  packagesRedirect?: EgressPolicy;
  /** Where a download refused for its release's age is reported; nowhere when absent. */
  reportPackageHold?: (hold: PackageHold) => void;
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
  /** How long a call is held for its turn, by grade (LINE_HOLD_MS). */
  lineHoldMs?: Readonly<Record<LineGrade, number>> & { conversation?: number };
  /** Roots for https upstreams; tests name a private CA. */
  upstreamCa?: string;
};

export type CredentialProxyServer = {
  readonly port: number;
  stop(): void;
};

type Refused = {
  kind: "refused";
  status: number;
  budgetExceeded?: true;
  // A person stopped the turn the call is for: an answer, not a fault.
  turnStopped?: true;
  // The session's agent has the public package registries off.
  packagesOff?: PackagesOff;
  receiptId?: string;
  // Larger than all its provider gives in a minute: no wait lets it go.
  tooLarge?: true;
  unreachable?: { reasonCode: string; retryAfterSeconds?: number };
};
export type Authorized =
  | { kind: "granted"; grant: EgressGrant }
  | Refused
  | Undecided;

const RECEIPT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function receiptOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const { receipt_id } = body as { receipt_id?: unknown };
  return typeof receipt_id === "string" && RECEIPT_ID.test(receipt_id)
    ? receipt_id
    : null;
}

type PackagesOff = { agentId: string | null; cause: string | null };

/** The agent and cause a packages_off refusal names, each null when absent. */
function packagesOffOf(body: unknown): PackagesOff {
  const { agent_id, cause } = ((body as { details?: unknown }).details ??
    {}) as { agent_id?: unknown; cause?: unknown };
  return {
    // A uuid, as a receipt id is: only that goes to the log.
    agentId:
      typeof agent_id === "string" && RECEIPT_ID.test(agent_id)
        ? agent_id
        : null,
    cause:
      typeof cause === "string" && PACKAGES_OFF_REASONS.has(cause)
        ? cause
        : null,
  };
}

function isBudgetRefusal(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { code?: unknown }).code === BUDGET_EXCEEDED
  );
}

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
    waitMs: options.admissionWaitMs ?? DEFAULT_ADMISSION_WAIT_MS,
  });
  // One client's count, ahead of the line; the line holds the count in all.
  // No wait is set: an exchange past it stands until one of its client's
  // own ends or it hangs up, as the forward proxy's connections do.
  const clientSlots = createAdmission({
    total: Number.POSITIVE_INFINITY,
    perClient:
      options.maxExchangesPerClient ?? DEFAULT_MAX_EXCHANGES_PER_CLIENT,
  });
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
  const packagesRedirect = options.packagesRedirect ?? {
    allow: [],
    allowPrivate: [],
  };
  const releaseTimes = new ReleaseTimes();
  const reserveBody = createHeldBodies({
    stored: DEFAULT_MAX_BODY_BYTES_IN_FLIGHT,
    called: DEFAULT_MAX_BODY_BYTES_IN_FLIGHT,
    other: DEFAULT_OTHER_BODY_BYTES_IN_FLIGHT,
    ...options.bodyRooms,
  });

  const {
    reply,
    retryLater,
    undecidedReply,
    stalledReply,
    crowded,
    bodyRefused,
    builtinUnavailable,
    budgetExceededReply,
    turnStoppedReply,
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
    /** A Messages call's headers for the line (provider-line-hold.ts). */
    line: Record<string, string> = {},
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
            ? { "x-werft-exchange-id": exchangeId, ...line }
            : {}),
        },
        body: JSON.stringify({ token, purpose, ...question }),
        redirect: "manual",
        signal: AbortSignal.timeout(Math.min(timeoutMs, withinMs)),
      });
      if (response.status === 200) granted = await grantBody(response);
    } catch (error) {
      logger.warn("Egress authorizer unreachable", {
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
      const refusal: unknown =
        response.status === 403 || response.status === 503
          ? await response.json().catch(() => null)
          : await response.body?.cancel();
      if (response.status === 503 && isUndecided(refusal)) {
        const undecided = undecidedOf(refusal, response.headers);
        // A call told to wait its turn is decided; each ask of it says so.
        if (lineGradeOf(undecided) !== null) return undecided;
        const { reasonCode } = undecided;
        logger.warn("Egress authorizer could not decide", {
          purpose,
          ...(reasonCode === undefined ? {} : { reason_code: reasonCode }),
        });
        return undecided;
      }
      const status = [401, 403, 409].includes(response.status)
        ? response.status
        : 503;
      const outage = status === 503 ? authorizerFault(response, logger) : null;
      if (isBudgetRefusal(refusal)) {
        return { kind: "refused", status, budgetExceeded: true };
      }
      if (outage) return { kind: "refused", status, unreachable: outage };
      if (status === 403 && hasReasonCode(refusal, TURN_STOPPED)) {
        return { kind: "refused", status, turnStopped: true };
      }
      if (
        status === 403 &&
        hasReasonCode(refusal, PROVIDER_REQUEST_TOO_LARGE)
      ) {
        return { kind: "refused", status, tooLarge: true };
      }
      if (status === 403 && hasReasonCode(refusal, PACKAGES_OFF)) {
        return { kind: "refused", status, packagesOff: packagesOffOf(refusal) };
      }
      const receiptId = receiptOf(refusal);
      return receiptId === null
        ? { kind: "refused", status }
        : { kind: "refused", status, receiptId };
    }
    const grant = parseGrant(granted, authorizeUrl);
    if (grant === null) {
      logger.error("Egress authorizer answered something unusable", {});
      return { kind: "refused", status: 503 };
    }
    return { kind: "granted", grant };
  }

  /**
   * The installation's own hosts as the authorizer tells them now, or null
   * when it does not: asked once a connection to a registered private
   * upstream stands. No token goes with it, so a call whose one grant used
   * its token up (a session title) is asked about as any other.
   */
  async function deniedNow(): Promise<string[] | null> {
    try {
      const response = await fetch(privateDenyUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.authorizer.token}`,
          "content-type": "application/json",
        },
        body: "{}",
        redirect: "error",
        signal: AbortSignal.timeout(askMs),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        return null;
      }
      const body: unknown = await response.json().catch(() => null);
      const deny = denyOf((body as { deny?: unknown } | null)?.deny);
      // A list that names nothing is not one: the API always holds itself.
      return deny === null || deny.length === 0 ? null : deny;
    } catch {
      return null;
    }
  }

  // What one Messages call used goes to the API, which prices it and adds it
  // to the session's cost. After the exchange, never in its way
  // the worker already has its answer, and the ids come from the grant, so
  // an attempt that has since lost its session is still charged for it.
  async function reportUsage(
    grant: EgressGrant,
    exchangeId: string,
    usage: MessagesUsage,
    provider?: Response,
    askedAgain = 0,
    firstHeaderMs?: number,
  ): Promise<void> {
    const charged = chargedOf(grant);
    const fields = { ...charged, exchange_id: exchangeId, model: usage.model };
    const body = JSON.stringify({ exchange_id: exchangeId, ...charged, usage });
    for (let tried = 0; ; tried++) {
      let status: number | null = null;
      try {
        const response = await fetch(usageUrl, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.authorizer.token}`,
            "content-type": "application/json",
            ...providerStatusHeaders(provider, askedAgain, firstHeaderMs),
          },
          body,
          redirect: "error",
          signal: AbortSignal.any([AbortSignal.timeout(askMs), stopped.signal]),
        });
        status = response.status;
        await response.body?.cancel();
      } catch {}
      if (status !== null && status >= 200 && status < 300) return;
      // A refusal is an answer about the report, and asking again would get
      // the same one; only an authorizer that could not answer is retried.
      const backoff = usageBackoffMs[tried];
      if ((status !== null && status < 500) || backoff === undefined) {
        // The call's ledger row stays and goes on counting its reserve, so
        // the session's later calls are still judged against it.
        logger.error("Provider usage went unreported", { ...fields, status });
        return;
      }
      await untilEnded(Bun.sleep(backoff), stopped.signal).catch(() => {});
    }
  }

  // A billed call's open in the exchange ledger: "open" lets it go upstream, "budget" is the session's limit, and
  // anything else, an older API's 404 included, is "failed".
  async function openLedger(
    body: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    title: boolean,
  ): Promise<"open" | "budget" | "failed"> {
    try {
      const response = await fetch(exchangesUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.authorizer.token}`,
          "content-type": "application/json",
          // The API holds a title call on the account of the session's first
          // turn, not the running one's; one before this header ignores it.
          ...(title ? { "x-werft-exchange-call": "title" } : {}),
        },
        body: JSON.stringify({ op: "open", ...body }),
        redirect: "error",
        signal: AbortSignal.any([
          AbortSignal.timeout(LEDGER_TIMEOUT_MS),
          signal,
        ]),
      });
      const answer: unknown = await response.json().catch(() => null);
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
      if (response.status === 403 && isBudgetRefusal(answer)) return "budget";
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
  async function toLedger(body: object, provider?: Response, kept = 0) {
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
    packagesRedirect,
    refusedOwn,
    reply,
    send,
  });

  const {
    listingForWorker,
    releaseTimesAt,
    refusedYoung,
    manifestForWorker,
    datedForWorker,
  } = createPackageReads({ logger, releaseTimes, reply, send });

  async function exchange(
    request: Request,
    route: CredentialRoute,
    grant: EgressGrant,
    client: string,
    signal: AbortSignal,
    // The route's body as read since admission; null for the object store,
    // whose body streams upstream.
    whole: Promise<UpstreamBody> | null,
    // The object store's body as it has arrived since admission.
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
    since?: {
      denied: () => readonly string[];
      unsure: () => boolean;
      again?: () => Promise<boolean>;
      caught?: (provider: Response) => number;
    },
    // Told of a download refused for its release's age.
    onHeld?: (hold: Omit<PackageHold, "token" | "attemptId">) => void,
  ): Promise<Response> {
    const who = {
      purpose: route.purpose,
      ...(route.registry === undefined ? {} : { registry: route.registry }),
      ...(route.repository === undefined
        ? {}
        : { repository_id: route.repository }),
      ...chargedOf(grant),
      client,
    };
    // The upstream is the catalog's, not the worker's, and it is still held
    // to the same allowlist and address rules as anything a worker asks for
    // (a registered MCP server, to the address rules for its own host:port).
    // The one exception is the API's own built-in MCP server, named by a
    // path on the authorizer's listener: this process's control line, which
    // no allowlist names on purpose. A catalog URL to that origin is not it.
    const retryable = route.purpose === "mcp" && grant.builtin;
    const deadline = Date.now() + BUILTIN_RETRY_BUDGET_MS;
    const dialUpstream = () =>
      dialable(
        grant.upstream,
        retryable ? null : upstreamPolicy(route.purpose, grant, options.policy),
        route.purpose,
        who,
        signal,
        registeredPrivate(route.purpose, grant)
          ? () => [...(grant.deny ?? []), ...(since?.denied() ?? [])]
          : null,
        registeredPublicDeny(route.purpose, grant)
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
    try {
      const body =
        typeof route.lfs === "object"
          ? lfsBatchBody([route.lfs])
          : whole === null
            ? objectBody(streamed, grant)
            : await whole;
      if (body instanceof Uint8Array) sent = body;
      const refused = await ledger?.open(sent, signal);
      if (refused) return refused;
      const headers = upstreamRequestHeaders(request.headers, grant);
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
        // A registered private upstream is asked about once more when the
        // connection stands, of an authorizer that says it answers: an
        // address a component took since the last grant is on no list this
        // exchange holds, a connection waiting on an address no one held
        // goes through the moment one takes it, and nothing has been
        // written yet. No answer, nothing is written.
        const refusal = at.refusal;
        const again = since?.again;
        const atConnection =
          refusal === undefined || again === undefined || grant.recheck !== true
            ? undefined
            : async () => {
                const renewed = await again();
                const verdict = refusal();
                if (verdict !== null) throw new RefusedAtConnection(verdict);
                if (!renewed) throw new UnrenewedAtConnection();
              };
        try {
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
            atConnection,
          );
          dialled = at;
          break;
        } catch (error) {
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
      await (wroteNothing(error) ? ledger?.release() : ledger?.cut());
      const refused = bodyRefused(error, route.purpose, fields);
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
      logger.warn("Credential route upstream failed", {
        ...fields,
        error: messageOf(error),
      });
      return reply(502, "upstream connection failed", route.purpose);
    }
    const firstHeaderMs = Math.round(performance.now() - sentAt);
    if (grant.providerLine !== undefined) {
      response = await tooLargeIfMinuteFree(response);
    }
    if (route.purpose === "provider") response = await withErrorType(response);
    const caught = response.ok ? 0 : (since?.caught?.(response) ?? 0);
    // A provider bills no call it answered with an error.
    if (!response.ok) ledger?.release(response, caught);
    // A busy answer says which it was: kept here and asked again, or handed on.
    logger.info("Credential route", {
      ...fields,
      status: response.status,
      ...(providerBusy(response) ? { caught: caught > 0 } : {}),
    });
    // A conversation call so answered has ended: reported before its caller
    // hears, so the place and the reservation it held are free for a retry.
    if (!response.ok && grant.conversationCallId !== null) {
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
      // The service account's credential is the operator's to fix; a 401 and
      // its challenge would send the worker's client after a login of its own.
      headers.delete("www-authenticate");
    }
    if (!response.ok) {
      const relayed = await withheldIfLeaking(
        response,
        headers,
        secrets,
        route.purpose,
        { ...fields, path: route.path },
        grant.conversationCallId !== null,
      );
      return route.purpose === "mcp" && relayed.status === 401
        ? new Response(relayed.body, { status: 403, headers: relayed.headers })
        : relayed;
    }
    const encoding = response.headers.get("content-encoding");
    if (encoding !== null && encoding.toLowerCase() !== "identity") {
      // Asked for identity; a body it cannot read is one it cannot vouch for.
      await response.body?.cancel();
      return reply(
        502,
        "upstream answered with an encoded body",
        route.purpose,
      );
    }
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
      const timesOf = (version: string) => {
        const at = (path: string, accept: string, parse: Parse) =>
          releaseTimesAt(
            upstream,
            dialled,
            `${base}${path}`,
            accept,
            parse,
            grant,
            signal,
          );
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
    // count_tokens is free; only a Messages answer and a judgment are metered.
    if (
      route.purpose !== "judgment" &&
      (route.purpose !== "provider" || route.path !== "/v1/messages")
    ) {
      return new Response(guarded, { status: response.status, headers });
    }
    const meter = usageMeter(response.headers.get("content-type"), {
      requestModel: route.purpose === "judgment",
    });
    return new Response(
      metered(guarded, meter, signal, () => {
        const usage = meter.result(sent);
        if (usage.estimated) {
          logger.warn("Provider usage estimated", {
            ...fields,
            model: usage.model,
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
          });
        }
        void reportUsage(grant, exchangeId, usage, undefined, 0, firstHeaderMs);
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
    // A conversation call's prompt is the installation's channel text, which
    // an upstream may echo; its refusals are logged without the excerpt.
    conversationCall: boolean,
  ): Promise<Response> {
    const encoding = response.headers.get("content-encoding");
    const body = await readAtMost(response, MAX_ERROR_BODY_BYTES);
    const text = body === null ? null : new TextDecoder().decode(body);
    // readAtMost answers null for a body over the cap and for one that
    // failed mid-read alike.
    const unsafe =
      text === null
        ? "too_large_or_unreadable"
        : encoding !== null && encoding.toLowerCase() !== "identity"
          ? "encoded"
          : secrets.some((secret) => text.includes(secret))
            ? "secret_match"
            : null;
    // The worker's engine reports any 401/403 as a failed login; the
    // upstream's own words are what tell a bad key from, say, a local
    // server refusing the Host header.
    if (
      purpose === "provider" &&
      (response.status === 401 || response.status === 403)
    ) {
      const excerpt = text?.slice(0, REFUSAL_EXCERPT_CHARS) ?? "";
      // Said here rather than left to the logger, which would replace a
      // secret-shaped excerpt with a bare [REDACTED] and no reason.
      const withheld = conversationCall
        ? "conversation_call"
        : (unsafe ??
          (sanitizeText(excerpt) === REDACTED ? "redacted_pattern" : null));
      logger.warn("Provider upstream refused the credential route", {
        ...fields,
        status: response.status,
        ...(withheld === null
          ? { upstream_error: excerpt }
          : {
              upstream_error_withheld: true,
              upstream_error_withheld_reason: withheld,
            }),
      });
    }
    if (unsafe !== null) {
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
    idleTimeout: UNAUTHORIZED_IDLE_SECONDS,
    // The object store's cap; the other routes hold to their own below.
    maxRequestBodySize: MAX_OBJECT_BODY_BYTES,
    async fetch(request, server) {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/healthz") {
        return reply(200, "ok");
      }
      if (isPushAdvertisement(request.method, url.pathname, url.search)) {
        return pushNotice();
      }
      if (url.pathname === OWN_ADDRESSES_PATH) return ownAddresses(request);
      const route = routeOf(request.method, url.pathname, url.search);
      if (route === null) return reply(404, "no such credential route");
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
            : route.repository === undefined
              ? {}
              : { repository_id: route.repository };
      // Decided before anything is awaited: Bun takes the body off the
      // socket meanwhile, and only a request answered now is never held.
      const reservation = bodyReservation(request.headers, route.purpose);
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
      // Reserved before any wait: Bun takes the body off the socket while
      // the request waits for a slot, so a waiting body is held too, and a
      // wait would save none of it. The one answer no turn is waited for.
      const bodyHeld = reserveBody(reservation.bytes, route.purpose);
      if (bodyHeld === null) {
        return crowded(route.purpose, { client, bytes: reservation.bytes });
      }
      const reading = new AbortController();
      // A chunked body is read from arrival, reserving what comes: the
      // route's whole cap reserved would crowd out others for bytes never
      // sent. A body given up while it waits for a slot ends the wait.
      const cut = new AbortController();
      const early = reservation.chunked
        ? readWhole(
            request.body,
            AbortSignal.any([request.signal, reading.signal]),
            MAX_REQUEST_BODY_BYTES,
            holdMs,
            bodyHeld,
          )
        : undefined;
      early?.catch((error) => cut.abort(error));
      const place = turnLine.place(
        token,
        route.purpose === "provider" && route.path === "/v1/messages",
      );
      // No authorizer ask and nothing upstream before a slot. The line ends
      // the wait itself, so the idle clock is off for it.
      server.timeout(request, 0);
      const waits = AbortSignal.any([request.signal, cut.signal]);
      const ownSlot = await clientSlots.admit(client, waits);
      const admitted =
        ownSlot === null ? null : await turnLine.enter(place, waits);
      if (admitted === null) {
        ownSlot?.();
        bodyHeld.release();
        reading.abort(new Error("exchange ended"));
        const fields = { purpose: route.purpose, client };
        if (cut.signal.reason instanceof BodyStalledError) {
          return stalledReply(route.purpose, fields);
        }
        const refused = bodyRefused(cut.signal.reason, route.purpose, fields);
        if (refused !== null) return refused;
        if (ownSlot === null) {
          logger.warn("Refusing a credential exchange over the cap", {
            client,
            waited_ms: Math.round(performance.now() - place.arrivedAt),
          });
          return reply(
            503,
            "too many exchanges from this client",
            route.purpose,
          );
        }
        if (!request.signal.aborted) {
          logger.warn("Credential route wait ended", {
            ended: "line",
            grade: place.grade,
            client,
            waited_ms: Math.round(performance.now() - place.arrivedAt),
          });
        }
        return retryLater(
          route.purpose,
          "no slot came free while the exchange waited its turn; retry in a few seconds",
        );
      }
      server.timeout(request, UNAUTHORIZED_IDLE_SECONDS);
      const revocation = new AbortController();
      // Aborted with the `BodyStalledError` once the body stopped arriving.
      const bodyStall = new AbortController();
      // All that ends an exchange, a trickled request body's wait included.
      const ends = AbortSignal.any([
        request.signal,
        revocation.signal,
        bodyStall.signal,
        exchangeDeadline(exchangeTimeoutMs),
      ]);
      let regrant: ReturnType<typeof setTimeout> | undefined;
      // A call asked for again after a caught busy answer is a new exchange.
      let exchangeId = crypto.randomUUID();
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
        bodyHeld.release();
        admitted();
        ownSlot?.();
      };
      ends.addEventListener("abort", hungUp);
      // Not once the upstream has answered: nothing waits on the rest of the
      // body then, and its answer is on the way to the worker.
      const stalled = (error: BodyStalledError) => {
        if (!answered) bodyStall.abort(error);
      };
      // Read from admission on, so what Bun takes off the socket moves into
      // the reservation rather than piling up beside it while the
      // authorizer is asked, and so the body's silence is timed from the
      // request's admission, not counting its wait for a slot: whole for the
      // routes that send it whole, into a stream for the object store. A
      // chunked body, read since its arrival, now ends with the exchange.
      ends.addEventListener("abort", () => reading.abort(ends.reason));
      const arriving = AbortSignal.any([ends, reading.signal]);
      let whole =
        route.purpose === "object_store"
          ? null
          : early !== undefined
            ? Promise.resolve(early)
            : readWhole(request.body, arriving, reservation.bytes, holdMs);
      whole?.catch((error) => {
        if (error instanceof BodyStalledError) stalled(error);
      });
      const streamed =
        route.purpose === "object_store"
          ? arrivingBody(request.body, arriving, holdMs, stalled)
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
            const fields = {
              purpose: route.purpose,
              session_id: grant.sessionId,
              attempt_id: grant.attemptId,
              judgment_id: grant.judgmentId,
              conversation_call_id: grant.conversationCallId,
              status:
                again.kind === "refused"
                  ? again.status
                  : again.kind === "undecided"
                    ? 503
                    : 200,
              stale,
              client,
            };
            // A person's stop is recorded, not raised as a fault.
            if (again.kind === "refused" && again.turnStopped === true) {
              logger.info(
                "Credential exchange cut: its turn was stopped",
                fields,
              );
            } else {
              logger.warn("Credential exchange cut: its grant ended", fields);
            }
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
        let line = lineHeaders(route);
        const ask = (withinMs?: number) =>
          authorize(token, route.purpose, question, exchangeId, withinMs, line);
        const askedAt = performance.now();
        const clock = holdClock(ends, (ms) => untilEnded(Bun.sleep(ms), ends));
        // Held for its turn, the idle clock off (the exchange's deadline
        // bounds it); a waiting call's later asks say how large it is.
        let sized: Promise<Record<string, string>> | undefined;
        const inLine = async (waiting: Undecided, grade: LineGrade) => {
          server.timeout(request, 0);
          turnLine.learned(place, grade);
          sized ??= Promise.resolve(whole).then(waitingHeaders);
          line = await sized;
          // One span with the wait for a slot: both count from the arrival.
          const until = place.arrivedAt + turnLine.holdMs(place)[grade];
          return heldInLine(ask, waiting, until, clock);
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
                grade,
                client,
              });
            }
            return undecidedReply(route.purpose, answer);
          }
          const { unreachable } = answer;
          if (unreachable) return undecidedReply(route.purpose, unreachable);
          if (answer.budgetExceeded && route.purpose === "provider") {
            return budgetExceededReply();
          }
          if (answer.turnStopped) return turnStoppedReply(route.purpose);
          if (answer.tooLarge) return requestTooLargeReply();
          if (answer.packagesOff !== undefined) {
            const { agentId, cause } = answer.packagesOff;
            // A log line, not a receipt: clients retry a refusal (Bundler
            // four times), and the authorizer's log holds the decision.
            logger.info("Credential route packages off", {
              registry: route.registry ?? null,
              agent_id: agentId,
              cause,
            });
            const reason = `${PACKAGES_OFF}: ${PACKAGES_OFF_REASONS.get(cause ?? "switched_off")}`;
            const refused = packageRefusal(
              reason,
              route.registry,
              // Bundler reads a 401 or 403 from any of its fetches as a bad
              // token; a 409 it reports as a failed fetch.
              route.registry === "rubygems" ? 409 : 403,
            );
            // Bun prints no refusal's body, and its headers under --verbose.
            refused.headers.set("x-werft-refusal", reason);
            return refused;
          }
          return reply(
            answer.status,
            answer.receiptId === undefined
              ? "egress token refused"
              : `egress denied: credential_unbound (receipt ${answer.receiptId})`,
            route.purpose,
          );
        };
        let authorized = await Promise.race([ask(), bodyStalled]);
        if (
          authorized.kind === "undecided" &&
          route.purpose === "provider" &&
          lineGradeOf(authorized) === null
        ) {
          // Silent for the whole hold, so the idle clock is moved past it.
          server.timeout(
            request,
            UNAUTHORIZED_IDLE_SECONDS + Math.ceil(holdMs / 1000),
          );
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
        const grade = heldGradeOf(authorized);
        if (authorized.kind === "undecided" && grade !== null) {
          authorized = await Promise.race([
            inLine(authorized, grade),
            bodyStalled,
          ]);
        }
        throwIfStalled(bodyStall, request.body);
        if (authorized.kind !== "granted") {
          release();
          return unauthorized(authorized);
        }
        // A judgment's grant charges no session, and a session's no
        // judgment: either on the other's route is an authorizer fault.
        // A conversation call's is for the provider route alone.
        if (
          (route.purpose === "judgment") !==
            (authorized.grant.judgmentId !== null) ||
          (authorized.grant.conversationCallId !== null &&
            route.purpose !== "provider")
        ) {
          release();
          logger.error("Egress authorizer granted for another route", {
            purpose: route.purpose,
          });
          return reply(503, "egress token refused", route.purpose);
        }
        turnLine.learned(
          place,
          authorized.grant.providerLine,
          authorized.grant.conversationCallId !== null,
        );
        const limits = authorized.grant.requestLimits;
        if (limits !== undefined) {
          const read = whole === null ? null : await whole;
          const outside = outsideLimits(
            limits,
            route,
            read instanceof Uint8Array ? read : null,
            authorized.grant.conversationCallId !== null,
          );
          if (outside !== null) {
            release();
            logger.warn("Provider call refused: outside its grant's limits", {
              ...chargedOf(authorized.grant),
              path: route.path,
            });
            return reply(403, outside, route.purpose);
          }
        }
        // Authorized: from here the exchange deadline bounds it, not the
        // idle clock, which a silent non-streaming call would trip.
        server.timeout(request, 0);
        watchGrant(authorized.grant);
        // A session's billed provider call (the engine's or its title) and a
        // judgment's call are opened in the ledger; count_tokens is not.
        const { sessionId, attemptId, judgmentId } = authorized.grant;
        const ledgered =
          judgmentId !== null ||
          (route.purpose === "provider" &&
            route.path === "/v1/messages" &&
            sessionId !== null &&
            attemptId !== null);
        // The open's body, once sent: a release repeats it.
        let entry: Record<string, unknown> | null = null;
        const ledger: LedgerCall | undefined = ledgered
          ? {
              async open(sent, signal) {
                const asked = {
                  exchange_id: exchangeId,
                  ...chargedOf(authorized.grant),
                  reserve: requestEstimate(sent),
                };
                entry = asked;
                // A session's grant for one request is its title call's.
                const answer = await openLedger(
                  asked,
                  signal,
                  authorized.grant.requestLimits !== undefined,
                );
                if (answer === "open") {
                  opened = true;
                  return null;
                }
                if (answer === "budget") {
                  logger.warn("Provider call refused: session budget", {
                    session_id: sessionId,
                  });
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
        const sent = () =>
          exchange(
            request,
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
              again: async () => {
                const now = await deniedNow();
                if (ended || now === null) return false;
                for (const host of now) deniedSince.add(host);
                return true;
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
                    attemptId: authorized.grant.attemptId,
                  }),
          );
        // The exchange a caught busy answer ended is over: the call waits its
        // turn and goes as a new one, with its own ledger entry and regrants.
        const askedAgain = async (waitMs: number) => {
          const grade = grant.providerLine ?? "second";
          clearTimeout(regrant);
          exchangeId = crypto.randomUUID();
          opened = false;
          entry = null;
          const again = await inLine(lineWait(grade, waitMs), grade);
          if (again.kind !== "granted") return unauthorized(again);
          grant = again.grant;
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
            purpose: route.purpose,
            client,
            status: response.status,
            error: messageOf(error),
          });
          return reply(502, "upstream connection failed", route.purpose);
        }
        return new Response(body, {
          status: response.status,
          headers: response.headers,
        });
      } catch (error) {
        release();
        const refused = bodyRefused(error, route.purpose, { client });
        if (refused !== null) return refused;
        if (bodyStall.signal.aborted) {
          return stalledReply(route.purpose, {
            purpose: route.purpose,
            client,
          });
        }
        logger.error("Credential exchange failed", {
          error: error instanceof Error ? error.name : "error",
        });
        return reply(502, "credential exchange failed", route.purpose);
      }
    },
  });

  logger.info("Credential routes listening", {
    port: server.port,
    authorizer: authorizeUrl.origin,
  });
  return {
    port: server.port ?? 0,
    stop(): void {
      stopped.abort();
      server.stop(true);
    },
  };
}

/**
 * A registered private upstream that the lists as they are once the
 * connection stands hold off: nothing was written to it.
 */
class RefusedAtConnection extends Error {
  constructor(readonly verdict: PrivateVerdict) {
    super(verdict.reason);
  }
}

/** The authorizer could not tell its hosts when asked at the connection. */
class UnrenewedAtConnection extends Error {}

/** A billed provider call's entry in the exchange ledger. */
type LedgerCall = {
  /** Null lets the call go upstream; a response answers it instead. */
  open(body: Uint8Array | null, signal: AbortSignal): Promise<Response | null>;
  /** Says the provider never billed an opened call; `provider`: its error answer. */
  release(provider?: Response, kept?: number): void;
  /** Says an opened call was sent and no answer came: the API settles it now. */
  cut(): Promise<unknown>;
};

/**
 * A body read through `meter`, which is settled once however the exchange ends:
 * the body in full, broken or cancelled, or the exchange cut, which is all a
 * worker that hung up leaves behind (Bun neither reads nor cancels the body
 * after that, ). A cut stream was still billed for what the upstream had done.
 */
function metered(
  body: ReadableStream<Uint8Array> | null,
  meter: UsageMeter,
  ended: AbortSignal,
  settle: () => void,
): ReadableStream<Uint8Array> | null {
  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    ended.removeEventListener("abort", done);
    settle();
  };
  if (body === null || ended.aborted) {
    done();
    if (body === null) return null;
  }
  ended.addEventListener("abort", done);
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          done();
          controller.close();
          return;
        }
        meter.observe(next.value);
        controller.enqueue(next.value);
      } catch (error) {
        done();
        controller.error(error);
      }
    },
    cancel(reason) {
      done();
      return reader.cancel(reason);
    },
  });
}
