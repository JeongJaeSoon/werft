import { isIP } from "node:net";
import type { Server } from "bun";
import { interfaceAddresses } from "./address-report.ts";
import { createAdmission, DEFAULT_ADMISSION_WAIT_MS } from "./admission.ts";
import { createExchangeLine } from "./exchange-line.ts";
import {
  ENGINE_QUERY,
  outsideLimits,
  PROVIDER_PATHS,
  type RequestLimits,
  requestLimitsOf,
} from "./granted-request.ts";
import { addressKey, hostKey, nat64Ipv4 } from "./host-key.ts";
import { isPrivateAddress } from "./ip-address.ts";
import { createProxyLogger, type ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";
import {
  createOwnAddressesHandler,
  OWN_ADDRESSES_PATH,
} from "./own-addresses.ts";
import {
  askWholeDocument,
  cutoffOf,
  etagOf,
  type HeldRelease,
  heldReply,
  isBunClient,
  MAX_PACKUMENT_BYTES,
  oldEnoughByDate,
  packagePathOf,
  packageRefusal,
  packumentPathOf,
  ReleaseTimes,
  releaseTimesOf,
  tarballsUnaddressed,
  withholdYoung,
} from "./package-age.ts";
import {
  AGED_REGISTRIES,
  type AgedRead,
  agedReadOf,
  type GoRead,
  goEncode,
  goInfoOf,
  goListVersions,
  goVersionsToCheck,
  infoDigest,
  infoTimesOf,
  MAX_GO_INFO_BYTES,
  unjudgedPackagePath,
  withholdYoungInfo,
  withholdYoungList,
} from "./package-age-registries.ts";
import type { PackageHold } from "./package-hold-report.ts";
import {
  classifyAddress,
  decideEgress,
  type EgressDecision,
  type EgressPolicy,
  type EgressResolver,
  normalizeHost,
  refusedAddress,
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
  LINE_CALLER_WAITS,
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
  undecidedMessage,
  undecidedOf,
  waitingHeaders,
  withErrorType,
} from "./provider-line-hold.ts";
import { providerStatusHeaders } from "./provider-status.ts";
import { systemResolver } from "./proxy.ts";
import type { EgressPurpose } from "./purposes.ts";
import { REDACTED, sanitizeText } from "./redaction.ts";
import {
  arrivingWithin,
  BodyCrowdedError,
  type BodyRoom,
  BodyStalledError,
  BodyTooLargeError,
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

export const DEFAULT_CREDENTIAL_PORT = 3129;
/**
 * Above the authorizer's own deadline (10 s, `AUTHORIZE_DEADLINE_MS`), so
 * what it answers at that deadline arrives rather than being cut off here:
 * a decision it could not reach in time is undecided, an authorizer that
 * said nothing is not.
 */
export const DEFAULT_AUTHORIZE_TIMEOUT_MS = 12_000;
/**
 * One request to the exchange ledger. A billed call waits this long for its
 * open; renewals and releases are waited on by nothing.
 */
const LEDGER_TIMEOUT_MS = 5_000;
/**
 * Waits between tries of one usage report. The report carries the exchange's
 * id, so a try whose answer was lost and the one after it charge once; a
 * report still refused after the last try goes uncounted, and says so.
 */
const DEFAULT_USAGE_REPORT_BACKOFF_MS = [1_000, 5_000, 15_000];
/**
 * One exchange, start to last byte. A clone of a large repository is one
 * exchange (the pack streams back on the upload-pack POST), and the worker
 * gives a clone 30 minutes, so this sits just above it.
 */
const DEFAULT_EXCHANGE_TIMEOUT_MS = 35 * 60_000;
const DEFAULT_MAX_EXCHANGES = 256;
/**
 * How often an open exchange asks again whether its grant still stands. A
 * revoked token stops new exchanges at once; one already streaming learns
 * of it here, so an attempt that lost its lease keeps an upstream call at
 * most this long rather than to the exchange deadline.
 */
const DEFAULT_REGRANT_INTERVAL_MS = 30_000;
/**
 * How long an open exchange may go without a fresh grant while the
 * authorizer cannot be asked. A blip passes; an outage long enough to hide
 * the attempt's end does not.
 */
const DEFAULT_REGRANT_GRACE_MS = 90_000;
const DEFAULT_MAX_EXCHANGES_PER_CLIENT = 32;
/**
 * The built-in MCP server's restart window: connection-stage failures are
 * dialled again, each time from a fresh lookup, until this budget is spent.
 * A dial is cut at the budget's end, so the wait stays under three seconds
 * plus the lookups.
 */
const BUILTIN_RETRY_BUDGET_MS = 3_000;
const BUILTIN_RETRY_BACKOFF_MS = [200, 400, 800];
const BUILTIN_CONNECT_TIMEOUT_MS = 500;
const BUILTIN_RETRY_AFTER_SECONDS = 5;
/**
 * How long a provider call waits for an authorizer whose store cannot be
 * read, asking again meanwhile. A worker gives its lease up this long after
 * the last heartbeat the same store took (the 30 s lease less its 10 s
 * safety margin), so past it the engine that sent the call is being stopped
 * anyway. Each ask is judged afresh, the attempt's hold on its session
 * included: a call held here is never let through on an earlier answer.
 *
 * Also how long a request may go on sending none of its body: the first
 * byte is due this long after the request arrived, each later one this long
 * after the byte before. Past it the request is answered the same 503: a
 * granted upload would otherwise hold its upstream open on a body that is
 * not coming, until the upstream gave up.
 */
const DEFAULT_UNDECIDED_HOLD_MS = 20_000;
const UNDECIDED_RETRY_AFTER_SECONDS = 1;
const MAX_ERROR_BODY_BYTES = 64 * 1024;
/** How much of a refusing provider's error body the warn log keeps. */
const REFUSAL_EXCERPT_CHARS = 512;
const BUDGET_EXCEEDED = "BUDGET_EXCEEDED";
const BUDGET_EXCEEDED_ERROR_CODE = "budget_exceeded";
// The authorizer's reason_code for a call of a turn a person stopped.
const TURN_STOPPED = "turn_stopped";
// The authorizer's reason_code for a public registry the agent has off.
const PACKAGES_OFF = "packages_off";
/**
 * What a packages_off refusal tells the worker, by the authorizer's
 * `details.cause`. An authorizer from before causes sends none, and means
 * the switch.
 */
const PACKAGES_OFF_REASONS = new Map([
  [
    "switched_off",
    "the public package registries are off for this session's agent; an admin of the agent turns them on in its settings",
  ],
  [
    "agent_paused",
    "this session's agent is paused, and a paused agent's sessions do not reach the public package registries",
  ],
  [
    "agent_deleted",
    "this session's agent was deleted, and a deleted agent's sessions do not reach the public package registries",
  ],
  [
    "no_agent",
    "this session has no agent, so no switch turns the public package registries on for it; start a session with an agent that has them on",
  ],
]);
/**
 * The Messages API's own request limit (32 MB), with the upstream left to
 * judge the last few bytes. Held whole, so it is also this route's share of
 * the body budget below.
 */
const MAX_REQUEST_BODY_BYTES = 32 * 1024 * 1024;
/**
 * Twice the control plane's workspace bundle ceiling (256 MiB,
 * `DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES`), the largest object a worker writes.
 * Streamed, but Bun holds whatever arrives before the upstream takes it.
 */
const MAX_OBJECT_BODY_BYTES = 512 * 1024 * 1024;
/**
 * Request body bytes the object store's exchanges together may hold, and as
 * many again model calls'; the other routes have their own room
 * (request-bodies.ts). Bun takes a body off the socket as fast as the client
 * sends it, read or not, so a body is held from the moment its request arrives,
 * waiting for a slot or not, until its exchange ends: the upstream answers from
 * its head, while the body may still be going out. Each request reserves its
 * declared length on arrival, and one that does not fit is answered at once,
 * before Bun has taken any of it: waiting would hold the same bytes. A chunked
 * body reserves as it arrives. The rooms are counted apart, so bundles going to
 * the object store (two of the largest fit) leave a model call its room. main
 * solves the three from the container's memory (bodyRoomsFor); this is the room
 * when no memory is set.
 */
export const DEFAULT_MAX_BODY_BYTES_IN_FLIGHT = 512 * 1024 * 1024;
/**
 * Bun's idle clock before a request is authorized: a client that opens a
 * connection and sends nothing is dropped. An authorized exchange runs on
 * the exchange deadline instead, since a non-streaming Messages call can
 * sit silent for minutes.
 */
const UNAUTHORIZED_IDLE_SECONDS = 30;

export type CredentialRoute = {
  purpose: EgressPurpose;
  server?: string;
  /** repository only: the catalog id the path named, for another repository. */
  repository?: string;
  /**
   * repository only: a Git LFS download batch, or one object the proxy
   * fetches from the location a batch answer names.
   */
  lfs?: "batch" | { oid: string; size: number };
  /** The packages route's registry name; the authorizer maps it to a host. */
  registry?: string;
  /**
   * A packages token carried as the `/_token/<token>` segment, already cut
   * from `path`: Go sends no credential to an http proxy in any header.
   */
  pathToken?: string;
  /** Path and query appended to the upstream's base. */
  path: string;
  search: string;
};

// The achievement judge's one call, made by the API with a judgment token.
const JUDGMENT_PATH = "/decisions/v1/decisions";
const PROVIDER_QUERIES = new Set(["", ENGINE_QUERY]);

const OBJECT_STORE_PREFIX = "/object-store";

// The streamable HTTP transport's three methods, on the server's one URL.
const MCP_METHODS = new Set(["POST", "GET", "DELETE"]);
const MCP_PATH = /^\/mcp\/([a-z0-9](?:[a-z0-9-]|_(?!_)){0,31})$/;
// `/repository/<id>/...`: a repository the session may fetch, named by its
// catalog id. The id is the authorizer's to judge; this only keeps it one
// segment. `/.git` is how a `https://github.com/<o>/<r>.git` URL comes out of
// the worker's `insteadOf`.
const REPOSITORY_PATH =
  /^\/repository\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})(?:\/\.git)?(\/info\/refs|\/git-upload-pack)$/;
// The worker's routes all end in `/.git`, which Git LFS keeps as is when it
// puts its endpoint at the remote URL plus `/info/lfs`. The object path is the
// proxy's own: the batch answer's hrefs are rewritten to it.
const LFS_PATH =
  /^\/repository\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})\/\.git\/info\/lfs\/objects\/(batch|[0-9a-f]{64})$/;
const LFS_OBJECT_QUERY = /^\?size=(0|[1-9][0-9]{0,15})$/;
const LFS_MEDIA_TYPE = "application/vnd.git-lfs+json";
// The Git LFS API's own ceiling on objects per batch.
const MAX_LFS_BATCH_OBJECTS = 100;
// A hundred objects with presigned hrefs fit many times over.
const MAX_LFS_BATCH_ANSWER_BYTES = 1024 * 1024;

type Parse = (body: Uint8Array) => Map<string, number> | null;

// Reads only: a publish, an unpublish or a yank has no route.
const PACKAGES_METHODS = new Set(["GET", "HEAD"]);
const PACKAGES_PATH = /^\/packages\/([a-z][a-z0-9-]{0,31})(\/.*)$/;
// No npm name starts with `_`, a Go module path's first element holds a dot,
// and the checksum database's paths are fixed, so no registry path is this.
const PACKAGES_TOKEN_SEGMENT = /^\/_token\/([A-Za-z0-9_-]{1,256})(\/.*)$/;
const MAX_PACKAGE_REDIRECTS = 5;
// A 304 answers a cache revalidation and carries no location to follow.
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * A segment the upstream would resolve as `.` or `..` once decoded, which
 * would step out of the registry's base path; `%2f` inside a segment is how
 * npm names a scoped package, and passes.
 */
function climbs(path: string): boolean {
  return path.split("/").some((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    return decoded === "." || decoded === "..";
  });
}

/** The exact operations routed, or null for everything else. */
export function routeOf(
  method: string,
  pathname: string,
  search: string,
): CredentialRoute | null {
  // Every object store request is the authorizer's to judge, so a refused
  // delete answers like S3 would, not as a missing route.
  if (pathname.startsWith(`${OBJECT_STORE_PREFIX}/`)) {
    return {
      purpose: "object_store",
      path: pathname.slice(OBJECT_STORE_PREFIX.length),
      search,
    };
  }
  const server = MCP_PATH.exec(pathname)?.[1];
  if (server !== undefined) {
    return MCP_METHODS.has(method) && search === ""
      ? { purpose: "mcp", server, path: "", search }
      : null;
  }
  const packages = PACKAGES_PATH.exec(pathname);
  if (packages !== null) {
    const [, registry = "", full = ""] = packages;
    if (full.startsWith("/_token/") && !PACKAGES_TOKEN_SEGMENT.test(full)) {
      return null;
    }
    const [, pathToken, raw = full] = PACKAGES_TOKEN_SEGMENT.exec(full) ?? [];
    if (pathToken !== undefined && raw.startsWith("/_token/")) return null;
    // A registry whose releases wait is judged on the path as it reads it,
    // and is sent that same path, so no spelling is judged as one file and
    // served as another.
    const path = AGED_REGISTRIES.has(registry) ? packagePathOf(raw) : raw;
    if (path === null) return null;
    // `//` would make the upstream target a protocol-relative URL.
    return PACKAGES_METHODS.has(method) && !path.includes("//") && !climbs(path)
      ? {
          purpose: "packages",
          registry,
          ...(pathToken === undefined ? {} : { pathToken }),
          path,
          search,
        }
      : null;
  }
  if (pathname === JUDGMENT_PATH) {
    return method === "POST" && search === ""
      ? { purpose: "judgment", path: "/v1/decisions", search }
      : null;
  }
  if (pathname.startsWith("/provider/")) {
    const path = pathname.slice("/provider".length);
    if (
      method === "POST" &&
      PROVIDER_PATHS.has(path) &&
      PROVIDER_QUERIES.has(search)
    ) {
      return { purpose: "provider", path, search };
    }
    return null;
  }
  // Only upload-pack, the read half: receive-pack (a push) has no route, and
  // its advertisement gets the push notice before this is asked.
  if (
    method === "GET" &&
    pathname === "/repository/info/refs" &&
    search === "?service=git-upload-pack"
  ) {
    return { purpose: "repository", path: "/info/refs", search };
  }
  if (
    method === "POST" &&
    pathname === "/repository/git-upload-pack" &&
    search === ""
  ) {
    return { purpose: "repository", path: "/git-upload-pack", search };
  }
  const [, repository, path] = REPOSITORY_PATH.exec(pathname) ?? [];
  if (repository !== undefined && path !== undefined) {
    const upload =
      path === "/info/refs"
        ? method === "GET" && search === "?service=git-upload-pack"
        : method === "POST" && search === "";
    return upload ? { purpose: "repository", repository, path, search } : null;
  }
  const [, lfsRepository, operation] = LFS_PATH.exec(pathname) ?? [];
  if (lfsRepository !== undefined && operation !== undefined) {
    if (operation === "batch") {
      return method === "POST" && search === ""
        ? {
            purpose: "repository",
            repository: lfsRepository,
            lfs: "batch",
            path: "/info/lfs/objects/batch",
            search,
          }
        : null;
    }
    const size = LFS_OBJECT_QUERY.exec(search)?.[1];
    return method === "GET" && size !== undefined
      ? {
          purpose: "repository",
          repository: lfsRepository,
          lfs: { oid: operation, size: Number(size) },
          path: "/info/lfs/objects/batch",
          search: "",
        }
      : null;
  }
  return null;
}

export const PUSH_NOTICE =
  "git push does not reach GitHub here. Push and open pull requests with the platform's GitHub tools (mcp__github__request_push, mcp__github__open_pull_request). If this agent has no GitHub tools, an administrator turns GitHub on in the agent's GitHub tab.";

/**
 * A push's first request, the receive-pack advertisement, on any repository
 * route. Push still has no route; this one request gets {@link pushNotice}.
 */
export function isPushAdvertisement(
  method: string,
  pathname: string,
  search: string,
): boolean {
  if (method !== "GET" || search !== "?service=git-receive-pack") return false;
  return (
    pathname === "/repository/info/refs" ||
    REPOSITORY_PATH.exec(pathname)?.[2] === "/info/refs"
  );
}

/**
 * One `ERR` pkt-line in place of the advertisement, which git prints as
 * `fatal: remote error: <notice>`. The same for every caller, so it asks
 * the authorizer nothing and tells nothing about the token or the session.
 */
function pushNotice(): Response {
  const line = new TextEncoder().encode(`ERR ${PUSH_NOTICE}\n`);
  const length = (line.length + 4).toString(16).padStart(4, "0");
  return new Response(new Blob([length, line]), {
    status: 200,
    headers: {
      "content-type": "application/x-git-receive-pack-advertisement",
      "cache-control": "no-cache",
    },
  });
}

/**
 * A worker's LFS batch as it goes upstream: a download, of objects named by
 * a SHA-256 and a size, and nothing else it sent. An upload has no route, as
 * receive-pack has none.
 */
export function lfsDownloadBatch(body: Uint8Array): Uint8Array | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.operation !== "download") return null;
  const { objects } = parsed;
  if (
    !Array.isArray(objects) ||
    objects.length === 0 ||
    objects.length > MAX_LFS_BATCH_OBJECTS
  ) {
    return null;
  }
  const named: Array<{ oid: string; size: number }> = [];
  for (const object of objects) {
    if (
      !isRecord(object) ||
      typeof object.oid !== "string" ||
      !/^[0-9a-f]{64}$/.test(object.oid) ||
      !Number.isSafeInteger(object.size) ||
      (object.size as number) < 0
    ) {
      return null;
    }
    named.push({ oid: object.oid, size: object.size as number });
  }
  return lfsBatchBody(named);
}

function lfsBatchBody(objects: Array<{ oid: string; size: number }>) {
  return new TextEncoder().encode(
    JSON.stringify({ operation: "download", transfers: ["basic"], objects }),
  );
}

/**
 * A batch answer as the worker gets it: each download pointed at the proxy's
 * own object path under `objectBase`, so the storage location, a capability
 * of its own, never reaches the worker, and nothing else the server offered
 * (an upload, a header) goes along.
 */
export function lfsBatchForWorker(
  answer: unknown,
  objectBase: string,
): Record<string, unknown> | null {
  if (!isRecord(answer) || !Array.isArray(answer.objects)) return null;
  const objects: Array<Record<string, unknown>> = [];
  for (const object of answer.objects) {
    if (
      !isRecord(object) ||
      typeof object.oid !== "string" ||
      !/^[0-9a-f]{64}$/.test(object.oid) ||
      !Number.isSafeInteger(object.size)
    ) {
      return null;
    }
    const kept: Record<string, unknown> = {
      oid: object.oid,
      size: object.size,
    };
    if (isRecord(object.error)) {
      // The server's message is free text that can name anything; the code
      // is what git-lfs acts on.
      kept.error = {
        code: Number.isSafeInteger(object.error.code) ? object.error.code : 500,
        message: "the LFS server refused this object",
      };
    }
    const download = isRecord(object.actions)
      ? object.actions.download
      : undefined;
    if (isRecord(download) && typeof download.href === "string") {
      kept.authenticated = true;
      kept.actions = {
        download: {
          href: `${objectBase}/${object.oid}?size=${object.size}`,
          ...(typeof download.expires_in === "number"
            ? { expires_in: download.expires_in }
            : {}),
          ...(typeof download.expires_at === "string"
            ? { expires_at: download.expires_at }
            : {}),
        },
      };
    }
    objects.push(kept);
  }
  return { transfer: "basic", objects };
}

/** Where a batch answer says to download `oid`, if it says so plainly. */
export function lfsDownloadHref(answer: unknown, oid: string): URL | null {
  if (!isRecord(answer) || !Array.isArray(answer.objects)) return null;
  const object = answer.objects.find(
    (candidate) => isRecord(candidate) && candidate.oid === oid,
  );
  const download =
    isRecord(object) && isRecord(object.actions)
      ? object.actions.download
      : undefined;
  if (!isRecord(download) || typeof download.href !== "string") return null;
  const href = URL.parse(download.href);
  return href !== null &&
    (href.protocol === "https:" || href.protocol === "http:") &&
    href.username === "" &&
    href.password === ""
    ? href
    : null;
}

export type McpCall = { method: string | null; tool: string | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A key another parser could read as one of these (a case-insensitive
// one, say) would let the upstream act on a method the authorizer never saw.
function hasLookalike(record: Record<string, unknown>, keys: string[]) {
  return Object.keys(record).some((key) => {
    const lower = key.toLowerCase();
    return keys.includes(lower) && key !== lower;
  });
}

/**
 * What the authorizer is shown of an MCP POST, and the body sent upstream:
 * re-serialized, so a duplicate key the authorizer's parse dropped never
 * reaches a parser that keeps the other one. One message only; a batch
 * could hide a refused call among allowed ones. A response to the server
 * (no method) passes as nulls. null for a body that is none of these.
 */
export function mcpCallOf(
  body: Uint8Array,
): { call: McpCall; body: Uint8Array } | null {
  let message: unknown;
  try {
    message = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(body),
    );
  } catch {
    return null;
  }
  if (!isRecord(message) || hasLookalike(message, ["method", "params"])) {
    return null;
  }
  const { method, params } = message;
  const canonical = new TextEncoder().encode(JSON.stringify(message));
  if (method === undefined) {
    return { call: { method: null, tool: null }, body: canonical };
  }
  if (typeof method !== "string" || method === "") return null;
  if (method !== "tools/call") {
    return { call: { method, tool: null }, body: canonical };
  }
  if (!isRecord(params) || hasLookalike(params, ["name"])) return null;
  const { name } = params;
  return typeof name === "string" && name !== ""
    ? { call: { method, tool: name }, body: canonical }
    : null;
}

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

/** Who a grant's use is charged to, as the API's usage report names it. */
function chargedOf(grant: EgressGrant): Record<string, string | null> {
  if (grant.judgmentId !== null) return { judgment_id: grant.judgmentId };
  if (grant.conversationCallId !== null) {
    return { conversation_call_id: grant.conversationCallId };
  }
  return { session_id: grant.sessionId, attempt_id: grant.attemptId };
}

export type EgressGrant = {
  /** A session route's grant: the attempt its use is charged to. */
  sessionId: string | null;
  attemptId: string | null;
  /** The judgment route's grant: the judgment its use is charged to. */
  judgmentId: string | null;
  /**
   * A conversation call's grant: the call its use is charged to, which no
   * session or judgment pays. Always with the request's limits.
   */
  conversationCallId: string | null;
  upstream: URL;
  headers: Array<[string, string]>;
  /**
   * The object store route's request line as signed, path and query; null
   * for the other routes, whose path comes from the route itself.
   */
  target: string | null;
  /** The upstream was a `/mcp/<name>` path on the authorizer's listener. */
  builtin: boolean;
  /**
   * The authorizer's mark on what a workspace registered: judge its one
   * host:port by the address rules of its kind, not by the operator's list.
   * `public_https` is a remote MCP server on public addresses; `private`
   * is a model endpoint or MCP server an admin opened inside the private
   * plane. Absent when not sent or not understood.
   */
  allow?: "public_https" | "private";
  /**
   * The installation's own hosts as the authorizer names them, each in the
   * spelling `hostKey` gives. Never dialled. Always with `private`; on a
   * grant dialled under the public rules, when the authorizer sends one.
   */
  deny?: readonly string[];
  /**
   * On a `private` grant, the authorizer's word that it tells its own
   * hosts again when asked: they are then asked for once the connection to
   * the upstream stands, before the request is written. Absent from an
   * authorizer before that, which is asked nothing more.
   */
  recheck?: true;
  /**
   * The one request the grant covers (a session title call or a
   * conversation call), when it says.
   */
  requestLimits?: RequestLimits;
  /**
   * A public registry's grant: hold back releases younger than this many
   * days (package-age.ts). Absent, the registry is relayed as it answers.
   */
  minReleaseAgeDays?: number;
  /**
   * A model call's grade in its provider's line (provider-line-hold.ts):
   * its 429 is then kept from the engine and the call asked for again.
   */
  providerLine?: LineGrade;
};

/**
 * The grant marks this proxy keeps to, one token each, comma separated:
 * `upstream.allow: "public_https"`, `upstream.allow: "private"`, and
 * `upstream.deny` on a grant dialled under the public rules; and that it
 * hands on at once a wait whose caller waits itself (LINE_CALLER_WAITS).
 */
const EGRESS_FEATURES = `registered-upstream,registered-private-upstream,registered-public-deny,${LINE_CALLER_WAITS}`;

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;
const REQUEST_TARGET = /^\/[!-~]*$/;

/**
 * The authorizer's answer, checked field by field: the proxy has no schema
 * library, and it is about to put these bytes on the wire with a credential
 * in them.
 */
export function parseGrant(
  body: unknown,
  /**
   * The authorizer asked. An MCP upstream given as a `/mcp/<name>` path is a
   * server the API serves itself on that listener, which no worker reaches.
   */
  authorizer?: URL,
): EgressGrant | null {
  if (typeof body !== "object" || body === null) return null;
  const {
    session_id,
    attempt_id,
    judgment_id,
    conversation_call_id,
    upstream,
    request_limits,
    min_release_age_days,
    provider_line,
  } = body as Record<string, unknown>;
  const requestLimits =
    request_limits === undefined ? undefined : requestLimitsOf(request_limits);
  // A limit it cannot read is a grant it cannot keep to.
  if (requestLimits === null) return null;
  if (
    min_release_age_days !== undefined &&
    (!Number.isSafeInteger(min_release_age_days) ||
      (min_release_age_days as number) < 1)
  ) {
    return null;
  }
  const session =
    typeof session_id === "string" &&
    typeof attempt_id === "string" &&
    judgment_id === undefined &&
    conversation_call_id === undefined;
  const judgment =
    typeof judgment_id === "string" &&
    session_id === undefined &&
    attempt_id === undefined &&
    conversation_call_id === undefined;
  // A call no one but its account pays is held to its one request.
  const conversationCall =
    typeof conversation_call_id === "string" &&
    session_id === undefined &&
    attempt_id === undefined &&
    judgment_id === undefined &&
    requestLimits?.maxRequestBytes !== undefined;
  if (!session && !judgment && !conversationCall) return null;
  if (typeof upstream !== "object" || upstream === null) return null;
  const { url, headers, target, allow, deny, recheck } = upstream as Record<
    string,
    unknown
  >;
  if (typeof url !== "string" || !Array.isArray(headers)) return null;
  // A private mark without a deny list it can read is a grant it cannot
  // keep to, and so is any other grant with a list it cannot read. A list
  // only ever holds off more: it opens nothing.
  const denied =
    allow === "private" || deny !== undefined ? denyOf(deny) : undefined;
  if (denied === null) return null;
  if (
    target !== undefined &&
    (typeof target !== "string" || !REQUEST_TARGET.test(target))
  ) {
    return null;
  }
  const builtin = authorizer !== undefined && MCP_PATH.test(url);
  let parsed: URL;
  try {
    parsed = builtin ? new URL(url, authorizer) : new URL(url);
  } catch {
    return null;
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return null;
  }
  const pairs: Array<[string, string]> = [];
  for (const entry of headers) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== "string" ||
      typeof entry[1] !== "string" ||
      !HEADER_NAME.test(entry[0]) ||
      !HEADER_VALUE.test(entry[1])
    ) {
      return null;
    }
    pairs.push([entry[0].toLowerCase(), entry[1]]);
  }
  return {
    sessionId: session ? (session_id as string) : null,
    attemptId: session ? (attempt_id as string) : null,
    judgmentId: judgment ? (judgment_id as string) : null,
    conversationCallId: conversationCall
      ? (conversation_call_id as string)
      : null,
    upstream: parsed,
    headers: pairs,
    target: target ?? null,
    builtin,
    ...(allow === "public_https" || allow === "private" ? { allow } : {}),
    ...(denied === undefined ? {} : { deny: denied }),
    ...(allow === "private" && recheck === true
      ? { recheck: true as const }
      : {}),
    ...(requestLimits === undefined ? {} : { requestLimits }),
    ...(min_release_age_days === undefined
      ? {}
      : { minReleaseAgeDays: min_release_age_days as number }),
    ...(provider_line === "first" || provider_line === "second"
      ? { providerLine: provider_line }
      : {}),
  };
}

function portOf(upstream: URL): number {
  if (upstream.port !== "") return Number(upstream.port);
  return upstream.protocol === "https:" ? 443 : 80;
}

const MAX_DENIED_HOSTS = 256;
const AUTHORIZER_ADDRESS_MEMORY_MS = 5 * 60_000;
const MAX_AUTHORIZER_ADDRESSES = 64;

export { hostKey };

export function denyOf(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_DENIED_HOSTS) return null;
  const hosts: string[] = [];
  for (const entry of value) {
    const key = typeof entry === "string" ? hostKey(entry) : null;
    if (key === null) return null;
    hosts.push(key);
  }
  return hosts;
}

/** The routes whose upstream a workspace's admin registers: models and MCP. */
const PRIVATE_MARK_ROUTES: ReadonlySet<EgressPurpose> = new Set<EgressPurpose>([
  "mcp",
  "provider",
  "judgment",
]);

/** Whether the grant's upstream is dialled under the registered private rules. */
export function registeredPrivate(
  purpose: EgressPurpose,
  grant: EgressGrant,
): boolean {
  return (
    grant.allow === "private" &&
    !grant.builtin &&
    PRIVATE_MARK_ROUTES.has(purpose)
  );
}

/**
 * Whether the grant's upstream, if it is dialled under the public rules, is
 * held off the installation's own hosts its grant names: an API judged the name
 * before it granted, and the name may answer this proxy with another address.
 */
export function registeredPublicDeny(
  purpose: EgressPurpose,
  grant: EgressGrant,
): boolean {
  return (
    grant.allow !== "private" &&
    grant.deny !== undefined &&
    !grant.builtin &&
    PRIVATE_MARK_ROUTES.has(purpose)
  );
}

/**
 * Why an upstream under the public rules is not dialled at `addresses`: its
 * name or one of them is in `installation`, in any spelling. Null when none is.
 */
export function installationRefusal(
  host: string,
  addresses: readonly string[],
  installation: ReadonlySet<string>,
): string | null {
  if (installation.has(hostKey(host) ?? host)) {
    return `${host} is the installation's own`;
  }
  for (const address of addresses) {
    const keys = [addressKey(address), nat64Ipv4(address)];
    if (keys.some((key) => key !== null && installation.has(key))) {
      return `${address} is the installation's own`;
    }
  }
  return null;
}

/**
 * The policy a grant's upstream is dialled under. An upstream the authorizer
 * marked as registered gets a policy of its own host:port alone: a remote
 * MCP server marked `public_https` is held to the public address rules, a
 * model endpoint or MCP server marked `private` to the private ones, with
 * `privateRefusal` on top. A mark on anything else (another route, the
 * built-in server, `public_https` on plain http) changes nothing, and the
 * operator's list decides as it did before the marks existed.
 */
export function upstreamPolicy(
  purpose: EgressPurpose,
  grant: EgressGrant,
  policy: EgressPolicy,
): EgressPolicy {
  const only = [
    {
      host: normalizeHost(grant.upstream.hostname),
      port: portOf(grant.upstream),
    },
  ];
  if (registeredPrivate(purpose, grant)) {
    return { allow: [], allowPrivate: only };
  }
  if (
    purpose !== "mcp" ||
    grant.builtin ||
    grant.allow !== "public_https" ||
    grant.upstream.protocol !== "https:"
  ) {
    return policy;
  }
  return { allow: only, allowPrivate: [] };
}

/**
 * What a registered private upstream may never be, as host keys: the hosts
 * its grant denies, the authorizer's host, and `addresses`, which are this
 * proxy's own and the ones the authorizer's name resolves to.
 */
export function installationHosts(
  denied: readonly string[],
  authorizerHost: string,
  addresses: readonly string[],
): ReadonlySet<string> {
  return new Set([...denied, authorizerHost, ...addressKeys(addresses)]);
}

/** The keys of the addresses among `answers`; what is no address is dropped. */
export function addressKeys(answers: readonly string[]): string[] {
  return answers.flatMap((answer) => {
    const key = classifyAddress(answer) === null ? null : addressKey(answer);
    return key === null ? [] : [key];
  });
}

/**
 * What a name resolved to, kept for `memoryMs`: a request to it may still
 * ride a connection to an address the name no longer answers with. Holds
 * `max` at most, and is null for as long as one it could not hold would
 * have been kept: a set with a hole is no answer.
 */
export function addressMemory(
  memoryMs: number,
  max: number,
  now: () => number = () => performance.now(),
): (resolved: readonly string[]) => string[] | null {
  const until = new Map<string, number>();
  let holeUntil = Number.NEGATIVE_INFINITY;
  return (resolved) => {
    const at = now();
    for (const [address, end] of until) if (end <= at) until.delete(address);
    for (const address of resolved) {
      if (until.has(address) || until.size < max) {
        until.set(address, at + memoryMs);
      } else {
        holeUntil = at + memoryMs;
      }
    }
    return at < holeUntil ? null : [...until.keys()];
  };
}

/**
 * Why a registered private upstream is not dialled at `address`; null when
 * it may be. On top of what `decideEgress` refuses under every list
 * (metadata, link-local, multicast, reserved, unspecified): the address is
 * private as written, so neither loopback nor IPv4 carried inside IPv6, and
 * it is nothing of the installation's own.
 */
export function privateRefusal(
  address: string,
  installation: ReadonlySet<string>,
): string | null {
  const key = addressKey(address);
  if (key !== null && installation.has(key)) {
    return `${address} is the installation's own`;
  }
  const kind = classifyAddress(address);
  if (kind !== "private") return `${address} is ${kind}, not private`;
  if (key === null) return `${address} has no spelling to compare`;
  if (!isPrivateAddress(address)) {
    return `${address} carries an IPv4 address, and is not private as written`;
  }
  return null;
}

/**
 * What of an S3 request the authorizer is shown, to judge and sign: the
 * standard headers that change what S3 does, and every `x-amz-` header but
 * the ones a signature is made of, which it replaces. The rest (the SDK's
 * user agent and invocation ids) is dropped. The authorizer refuses any
 * header it does not know, so a copy source or an Object Lock header is a
 * refusal, not a header quietly lost on the way.
 */
const OBJECT_REQUEST_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "content-md5",
  "content-type",
  "if-match",
  "if-modified-since",
  "if-none-match",
  "if-unmodified-since",
  "range",
]);
const SIGNATURE_HEADERS = new Set([
  "x-amz-content-sha256",
  "x-amz-date",
  "x-amz-security-token",
  "x-amz-user-agent",
]);

type ObjectRequest = {
  method: string;
  target: string;
  headers: Array<[string, string]>;
};

function objectRequestOf(
  method: string,
  target: string,
  incoming: Headers,
): ObjectRequest {
  const headers: Array<[string, string]> = [];
  incoming.forEach((value, name) => {
    if (
      OBJECT_REQUEST_HEADERS.has(name) ||
      (name.startsWith("x-amz-") && !SIGNATURE_HEADERS.has(name))
    ) {
      headers.push([name, value]);
    }
  });
  return { method, target, headers };
}

/**
 * The credentials in an object store grant, for the echo checks: the API's
 * access key id inside the signature, and a session token if it signs with
 * one. The rest of what it adds (a date, a length, a signature good for one
 * request) is not worth withholding a response over.
 */
function objectStoreSecrets(grant: EgressGrant): string[] {
  const found: string[] = [];
  for (const [name, value] of grant.headers) {
    if (name === "x-amz-security-token") found.push(value);
    if (name === "authorization") {
      const keyId = /Credential=([^/,\s]+)\//.exec(value)?.[1];
      if (keyId !== undefined) found.push(keyId);
    }
  }
  return found;
}

/** Headers that describe this hop, or that this proxy sets itself. */
const DROPPED_REQUEST_HEADERS = new Set([
  "accept-encoding",
  "authorization",
  "connection",
  "cookie",
  "expect",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "x-api-key",
  // The injected key reaches whatever organization or project the worker
  // names here, so the connection's own default is the only one.
  "openai-organization",
  "openai-project",
]);

const DROPPED_RESPONSE_HEADERS = new Set([
  "connection",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-connection",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function nominated(headers: Headers): Set<string> {
  return new Set(
    (headers.get("connection") ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ""),
  );
}

export function upstreamRequestHeaders(
  incoming: Headers,
  grant: EgressGrant,
): Headers {
  const byConnection = nominated(incoming);
  const outgoing = new Headers();
  incoming.forEach((value, name) => {
    if (DROPPED_REQUEST_HEADERS.has(name) || byConnection.has(name)) return;
    outgoing.append(name, value);
  });
  outgoing.set("host", grant.upstream.host);
  // Identity so an error body can be checked for the credential below; a
  // compressed one could carry it unseen.
  outgoing.set("accept-encoding", "identity");
  for (const [name, value] of grant.headers) outgoing.set(name, value);
  return outgoing;
}

/**
 * A header that echoes the injected credential, in its value or its name
 * (which arrives lowercased), is dropped, not relayed.
 */
export function responseHeaders(
  incoming: Headers,
  secrets: readonly string[],
): Headers {
  const byConnection = nominated(incoming);
  const outgoing = new Headers();
  incoming.forEach((value, name) => {
    if (DROPPED_RESPONSE_HEADERS.has(name) || byConnection.has(name)) return;
    if (
      secrets.some(
        (secret) =>
          value.includes(secret) || name.includes(secret.toLowerCase()),
      )
    ) {
      return;
    }
    outgoing.append(name, value);
  });
  return outgoing;
}

/**
 * Shortest injected value a streamed body is checked for. A pack file is
 * arbitrary bytes, and a four-byte password would turn up in a large one by
 * chance; at eight the odds are nil. A catalog credential shorter than that
 * is still kept out of headers and error bodies, just not out of a stream.
 */
const MIN_STREAMED_SECRET_BYTES = 8;

/** Length of the longest tail of `window` that some needle starts with. */
function pendingPrefix(window: Buffer, needles: readonly Buffer[]): number {
  let longest = 0;
  for (const needle of needles) {
    const most = Math.min(needle.byteLength - 1, window.byteLength);
    for (let size = most; size > longest; size--) {
      if (
        window
          .subarray(window.byteLength - size)
          .equals(needle.subarray(0, size))
      ) {
        longest = size;
        break;
      }
    }
  }
  return longest;
}

/**
 * Passes a successful body through unless it contains the credential: the
 * tail that could be the start of one is held back until the next chunk
 * shows it is not, and a match errors the stream before any of its bytes
 * are written. The worker sees a broken response, never the value.
 */
export function secretGuard(
  secrets: readonly string[],
  onMatch: () => void = () => {},
): TransformStream<Uint8Array, Uint8Array> {
  const needles = secrets
    .map((secret) => Buffer.from(secret, "utf8"))
    .filter((needle) => needle.byteLength >= MIN_STREAMED_SECRET_BYTES);
  let carry = Buffer.alloc(0);
  return new TransformStream({
    transform(chunk, controller) {
      if (needles.length === 0) {
        controller.enqueue(chunk);
        return;
      }
      const window = Buffer.concat([carry, chunk]);
      if (needles.some((needle) => window.includes(needle))) {
        onMatch();
        controller.error(new Error("upstream body echoed the credential"));
        return;
      }
      // Only a tail that could still become a value waits; anything else,
      // like the blank line closing an event, goes out now.
      const cut = window.byteLength - pendingPrefix(window, needles);
      if (cut > 0) controller.enqueue(new Uint8Array(window.subarray(0, cut)));
      carry = window.subarray(cut);
    },
    flush(controller) {
      if (carry.byteLength > 0) controller.enqueue(new Uint8Array(carry));
    },
  });
}

/** Every spelling of the injected credential an upstream might echo. */
export function secretsOf(grant: EgressGrant): string[] {
  const found = new Set<string>();
  for (const [, value] of grant.headers) {
    found.add(value);
    const [scheme, rest] = value.split(" ", 2);
    if (rest === undefined) continue;
    found.add(rest);
    if (scheme?.toLowerCase() === "basic") {
      const decoded = Buffer.from(rest, "base64").toString("utf8");
      found.add(decoded);
      const colon = decoded.indexOf(":");
      if (colon >= 0) found.add(decoded.slice(colon + 1));
    }
  }
  return [...found].filter((secret) => secret.length >= 4);
}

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

  function reply(
    status: number,
    message: string,
    purpose?: EgressPurpose,
  ): Response {
    if (purpose === "object_store") return s3Error(status, message);
    return new Response(`${message}\n`, {
      status,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  // Retryable, and said so: the client's own retry sends the same request.
  function retryLater(purpose: EgressPurpose, message: string): Response {
    const response = reply(503, message, purpose);
    response.headers.set("retry-after", String(UNDECIDED_RETRY_AFTER_SECONDS));
    return response;
  }

  function undecidedReply(
    purpose: EgressPurpose,
    answer: { reasonCode?: string; retryAfterSeconds?: number } = {},
  ): Response {
    // The operator's status names the cause.
    const response = retryLater(purpose, undecidedMessage(answer.reasonCode));
    const after = answer.retryAfterSeconds;
    if (after !== undefined) response.headers.set("retry-after", `${after}`);
    return response;
  }

  function stalledReply(
    purpose: EgressPurpose,
    fields: Record<string, unknown>,
  ): Response {
    logger.warn("Credential route request body stalled", fields);
    const response = retryLater(
      purpose,
      "request body stalled; retry in a few seconds",
    );
    // The rest of that body is still owed on this connection: a request
    // sent after it would be read as the body's remainder.
    response.headers.set("connection", "close");
    return response;
  }

  function crowded(purpose: EgressPurpose, fields: Record<string, unknown>) {
    logger.warn("Credential exchange answered 503: body bytes in flight", {
      purpose,
      ...fields,
    });
    const answer = retryLater(purpose, "too many request bytes in flight");
    // Given up unread or half read: the rest of the body may still be on its
    // way, and a request sent after it would be read as its remainder.
    answer.headers.set("connection", "close");
    return answer;
  }

  /** The answer to a body given up for its own size or for its room's. */
  function bodyRefused(
    error: unknown,
    purpose: EgressPurpose,
    fields: Record<string, unknown>,
  ): Response | null {
    if (error instanceof BodyTooLargeError) {
      return reply(413, "request body too large", purpose);
    }
    return error instanceof BodyCrowdedError ? crowded(purpose, fields) : null;
  }

  function builtinUnavailable(): Response {
    return new Response(
      "the control plane is unreachable, probably restarting; retry the tool call in a few seconds\n",
      {
        status: 503,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "retry-after": String(BUILTIN_RETRY_AFTER_SECONDS),
        },
      },
    );
  }

  // A refusal in the called API's error shape, so the engine shows why. Its
  // cause is named in `details.error_code`: the engine reads a 403 that names
  // none as a gateway refusing its safety-check beta, sends the call again
  // without it, and that engine process stops asking the server to judge
  // auto mode's actions.
  function messagesRefusal(message: string, errorCode: string): Response {
    return Response.json(
      {
        type: "error",
        error: {
          type: "permission_error",
          message,
          details: { error_code: errorCode },
        },
      },
      { status: 403 },
    );
  }

  // The turn's reason comes from the session's spend at finalize, not from
  // this text.
  function budgetExceededReply(): Response {
    return messagesRefusal(
      `${BUDGET_EXCEEDED}: a cost or token limit, or a cost that cannot be counted, refused the call`,
      BUDGET_EXCEEDED_ERROR_CODE,
    );
  }

  // The worker reads nothing from it.
  function turnStoppedReply(purpose: EgressPurpose): Response {
    const message = `${TURN_STOPPED}: the turn this call is for was stopped`;
    if (purpose !== "provider") return reply(403, message, purpose);
    return messagesRefusal(message, TURN_STOPPED);
  }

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

  async function authorizerDestination(host: string): Promise<EgressDecision> {
    try {
      const addresses = await resolve(host);
      if (addresses.length === 0) {
        return {
          allowed: false,
          failure: "unresolved",
          reason: "host does not resolve",
        };
      }
      // The API's own name, but what it resolves to is judged all the same.
      for (const address of addresses) {
        const refused = refusedAddress(address);
        if (refused !== null) {
          return { allowed: false, failure: "denied", reason: refused };
        }
      }
      return { allowed: true, scope: "private", addresses };
    } catch {
      return {
        allowed: false,
        failure: "unresolved",
        reason: "host does not resolve",
      };
    }
  }

  /**
   * Looks the authorizer's name up into the memory of its addresses, and
   * answers what it found; null when the answer has none to tell it by.
   */
  async function authorizerLookedUp(): Promise<string[] | null> {
    if (isIP(authorizerHost) !== 0) return [];
    let answers: string[];
    try {
      // The name as the control requests look it up, trailing dot and all.
      answers = await resolve(authorizeUrl.hostname);
    } catch {
      return null;
    }
    const now = addressKeys(answers);
    if (now.length === 0) return null;
    authorizerSeen(now);
    return now;
  }

  /** The authorizer's addresses as remembered this instant; null with a hole. */
  function authorizerNow(): string[] | null {
    return isIP(authorizerHost) === 0 ? authorizerSeen([]) : [];
  }

  /**
   * Why a registered private upstream is not dialled at `addresses`, by
   * what is known this instant: nothing is awaited, so what another
   * exchange has just learnt of the authorizer counts. `known` is what an
   * earlier judgment of the same upstream went by. null if it may be.
   */
  function privateVerdict(
    denied: readonly string[],
    host: string,
    addresses: readonly string[],
    known: readonly string[] = [],
  ): PrivateVerdict | null {
    const authorizer = authorizerNow();
    if (authorizer === null) return UNKNOWN_AUTHORIZER;
    const installation = installationHosts(denied, authorizerHost, [
      ...selfAddresses(),
      ...authorizer,
      ...known,
    ]);
    if (installation.has(hostKey(host) ?? host)) {
      return { status: 403, reason: `${host} is the installation's own` };
    }
    for (const address of addresses) {
      const reason = privateRefusal(address, installation);
      if (reason !== null) return { status: 403, reason };
    }
    return null;
  }

  function refusedPrivate(
    verdict: PrivateVerdict,
    fields: Readonly<Record<string, unknown>>,
    purpose: EgressPurpose,
  ): Response {
    if (verdict.status === 502) {
      logger.warn("Credential route lookup failed", {
        ...fields,
        reason: verdict.reason,
      });
      return reply(502, "host does not resolve", purpose);
    }
    logger.warn("Credential route denied", {
      ...fields,
      reason: verdict.reason,
    });
    return reply(403, PRIVATE_UPSTREAM_REFUSED, purpose);
  }

  /**
   * Why an upstream under the public rules is not dialled at `addresses`,
   * by its grant's deny list and the authorizer's addresses as known this
   * instant. Not knowing them refuses nothing: the list names the API's own
   * addresses already, and only a list the grant could not carry is no
   * grant at all. `known` is what an earlier judgment went by.
   */
  function publicVerdict(
    denied: readonly string[],
    host: string,
    addresses: readonly string[],
    known: readonly string[] = [],
  ): PrivateVerdict | null {
    const installation = installationHosts(denied, authorizerHost, [
      ...(authorizerNow() ?? []),
      ...known,
    ]);
    const reason = installationRefusal(host, addresses, installation);
    return reason === null ? null : { status: 403, reason };
  }

  function refusedInstallation(
    verdict: PrivateVerdict,
    fields: Readonly<Record<string, unknown>>,
    purpose: EgressPurpose,
  ): Response {
    logger.warn("Credential route denied", {
      ...fields,
      reason: verdict.reason,
    });
    return reply(403, INSTALLATION_REFUSED, purpose);
  }

  /** Why one of `addresses` may not be dialled as this proxy's own, or null. */
  function ownVerdict(
    addresses: readonly string[],
  ): { status: 403 | 503; reason: string } | null {
    let mine: readonly string[];
    try {
      mine = addressKeys(selfAddresses());
    } catch {
      return {
        status: 503,
        reason: "this proxy's own addresses could not be read",
      };
    }
    const self = addresses.find((address) =>
      addressKeys([address]).some((key) => mine.includes(key)),
    );
    return self === undefined
      ? null
      : { status: 403, reason: `${self} is this proxy's own` };
  }

  function refusedOwn(
    verdict: { status: 403 | 503; reason: string },
    fields: Readonly<Record<string, unknown>>,
    purpose: EgressPurpose,
  ): Response {
    logger.warn("Credential route denied", {
      ...fields,
      reason: verdict.reason,
    });
    return verdict.status === 503
      ? reply(503, verdict.reason, purpose)
      : reply(403, "egress denied: the destination is this proxy", purpose);
  }

  /** Where `upstream` may be dialled under `policy`, or the refusal to send. */
  async function dialable(
    upstream: URL,
    // null: the API's own built-in MCP server, on the authorizer's listener.
    policy: EgressPolicy | null,
    purpose: EgressPurpose,
    who: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    // A registered private upstream's deny list as its newest grant gives
    // it, read at each judgment; null for anything else.
    denied: (() => readonly string[]) | null = null,
    // The same for a grant dialled under the public rules that carries one.
    publicDenied: (() => readonly string[]) | null = null,
  ): Promise<Dialable | Response> {
    const host = normalizeHost(upstream.hostname);
    const port = portOf(upstream);
    const fields = { ...who, host, port };
    // The authorizer's addresses by this exchange's own lookup: its for
    // the whole judgment, however long the upstream's lookup then takes.
    let own: readonly string[] = [];
    if (denied !== null) {
      const looked = await untilEnded(authorizerLookedUp(), signal);
      // Before the name is looked up, and before the private rules pass it.
      const early =
        looked === null
          ? UNKNOWN_AUTHORIZER
          : privateVerdict(denied(), host, [], looked);
      if (early !== null) return refusedPrivate(early, fields, purpose);
      own = looked ?? [];
    }
    // Under the public rules the authorizer's addresses count once its name has
    // answered, by the judgment or by the time the connection starts; not
    // knowing them refuses nothing, so a lookup that hangs holds nothing up.
    let lookedUp: readonly string[] = [];
    if (publicDenied !== null) {
      void authorizerLookedUp().then(
        (found) => {
          lookedUp = found ?? [];
        },
        () => {},
      );
    }
    const decision = await untilEnded(
      policy === null
        ? authorizerDestination(host)
        : decideEgress(policy, { host, port }, resolve),
      signal,
    );
    if (!decision.allowed) {
      if (decision.failure === "unresolved") {
        logger.warn("Credential route lookup failed", {
          ...fields,
          reason: decision.reason,
        });
        return reply(502, decision.reason, purpose);
      }
      logger.warn("Credential route denied", {
        ...fields,
        reason: decision.reason,
      });
      return reply(403, `egress denied: ${decision.reason}`, purpose);
    }
    // A privately listed name may resolve publicly for a worker's own
    // traffic, but a name that carries a login stays inside: an internal git
    // host whose DNS now points outside must not be handed the password.
    const outside = decision.addresses.find(
      (address) => classifyAddress(address) === "public",
    );
    if (decision.scope === "private" && outside !== undefined) {
      logger.warn("Credential route denied", {
        ...fields,
        reason: `${outside} is public, and ${host} is listed as private`,
      });
      return reply(
        403,
        "egress denied: a private upstream resolved publicly",
        purpose,
      );
    }
    // Under the public rules this proxy is never its own upstream: a public
    // name may answer with one of its interfaces (one on a public network),
    // which no public rule holds off and the API may not have judged
    // against. The forward listener refuses the same. A host on a private
    // list is held by that list (and a marked one by its deny list).
    const publicRules = policy !== null && decision.scope === "public";
    if (publicRules) {
      const self = ownVerdict(decision.addresses);
      if (self !== null) return refusedOwn(self, fields, purpose);
    }
    // Its name and every address it answered with, not only the one
    // dialled: the API judged its own lookup, and this one may differ. The
    // authorizer's addresses by this exchange's own lookup when it has
    // answered. A host on a private list is held by that list, not by this.
    const fenced = publicRules ? publicDenied : null;
    if (fenced !== null) {
      const judged = publicVerdict(
        fenced(),
        host,
        decision.addresses,
        lookedUp,
      );
      if (judged !== null) return refusedInstallation(judged, fields, purpose);
    }
    // Read afresh now that the lookup has been waited for: another exchange
    // may have learnt a new address of the authorizer meanwhile.
    const late =
      denied === null
        ? null
        : privateVerdict(denied(), host, decision.addresses, own);
    if (late !== null) return refusedPrivate(late, fields, purpose);
    // A certificate is checked for a name; an address would have to be checked
    // for itself, which the upstream client does not do. Nothing in the catalog
    // needs it: trigger to add, an https upstream only reachable by IP.
    if (upstream.protocol === "https:" && isIP(host) !== 0) {
      logger.warn("Credential route denied", {
        ...fields,
        reason: "an https upstream must be named, not an address",
      });
      return reply(502, "an https upstream must be named", purpose);
    }
    // The address that was judged, and only it. A POST is never retried
    // against a second address: its body may already have reached the first.
    const address = decision.addresses[0] ?? "";
    if (denied === null) {
      // Read again where the connection starts: an interface may have taken
      // one of the addresses while the body was waited for, and a regrant
      // may have named one meanwhile.
      const known = authorizerNow() ?? [];
      return publicRules
        ? {
            address,
            host,
            port,
            own: () => ownVerdict(decision.addresses),
            ...(fenced === null
              ? {}
              : {
                  installation: () =>
                    publicVerdict(fenced(), host, decision.addresses, [
                      ...lookedUp,
                      ...known,
                    ]),
                }),
          }
        : { address, host, port };
    }
    // And read once more where the connection starts, on top of this.
    const known = [...own, ...(authorizerNow() ?? [])];
    return {
      address,
      host,
      port,
      refusal: () => privateVerdict(denied(), host, decision.addresses, known),
    };
  }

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

  /**
   * A registry's redirect, followed here rather than relayed, and only to a
   * host on the packages redirect list: a relayed one would send the worker to
   * a host it cannot reach, and one followed anywhere would make the route an
   * open fetcher. Nothing the grant added goes along, so a credential put on
   * the registry request never reaches the host it redirected to.
   */
  async function followRedirects(
    first: Response,
    from: URL,
    request: Request,
    grant: EgressGrant,
    who: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<{ response: Response } | { refused: Response }> {
    let response = first;
    let at = from;
    for (let hop = 0; REDIRECT_STATUSES.has(response.status); hop++) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      const next = location === null ? null : URL.parse(location, at);
      const unusable =
        next === null
          ? "no usable location"
          : hop >= MAX_PACKAGE_REDIRECTS
            ? "too many redirects"
            : (next.protocol !== "https:" && next.protocol !== "http:") ||
                next.username !== "" ||
                next.password !== ""
              ? "the location is not a plain http(s) URL"
              : null;
      if (next === null || unusable !== null) {
        logger.warn("Credential route redirect refused", {
          ...who,
          status: response.status,
          reason: unusable,
        });
        return { refused: reply(502, "upstream redirected", "packages") };
      }
      const judged = await dialable(
        next,
        packagesRedirect,
        "packages",
        { ...who, redirect: true },
        signal,
      );
      if (judged instanceof Response) {
        await judged.body?.cancel();
        return {
          refused: reply(
            502,
            "upstream redirected to a host the packages route does not follow",
            "packages",
          ),
        };
      }
      const self = judged.own?.();
      if (self != null) {
        await refusedOwn(
          self,
          { ...who, redirect: true },
          "packages",
        ).body?.cancel();
        return {
          refused: reply(
            502,
            "upstream redirected to a host the packages route does not follow",
            "packages",
          ),
        };
      }
      logger.info("Credential route redirect followed", {
        ...who,
        status: response.status,
        to_host: judged.host,
        to_port: judged.port,
      });
      try {
        response = await send(next, judged, {
          method: request.method,
          target: `${next.pathname}${next.search}`,
          headers: [
            ...upstreamRequestHeaders(request.headers, {
              ...grant,
              upstream: next,
              headers: [],
            }),
          ],
          body: null,
          signal,
        });
      } catch (error) {
        logger.warn("Credential route upstream failed", {
          ...who,
          host: judged.host,
          port: judged.port,
          error: messageOf(error),
        });
        return {
          refused: reply(502, "upstream connection failed", "packages"),
        };
      }
      at = next;
    }
    return { response };
  }

  /**
   * One LFS object, from where the repository's batch answer put it: a
   * storage host on the packages redirect list, asked with nothing the grant
   * added, as a followed redirect is. The location never reaches the worker.
   */
  async function lfsObject(
    href: URL,
    request: Request,
    grant: EgressGrant,
    who: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<{ response: Response } | { refused: Response }> {
    const judged = await dialable(
      href,
      packagesRedirect,
      "repository",
      { ...who, lfs_object: true },
      signal,
    );
    if (judged instanceof Response) {
      await judged.body?.cancel();
      return {
        refused: reply(
          502,
          "the LFS object is on a host this route does not reach",
        ),
      };
    }
    const self = judged.own?.();
    if (self != null) {
      await refusedOwn(
        self,
        { ...who, lfs_object: true },
        "repository",
      ).body?.cancel();
      return {
        refused: reply(
          502,
          "the LFS object is on a host this route does not reach",
        ),
      };
    }
    logger.info("Credential route LFS object", {
      ...who,
      to_host: judged.host,
      to_port: judged.port,
    });
    let response: Response;
    try {
      response = await send(href, judged, {
        method: "GET",
        target: `${href.pathname}${href.search}`,
        headers: [
          ...upstreamRequestHeaders(request.headers, {
            ...grant,
            upstream: href,
            headers: [],
          }),
        ],
        body: null,
        signal,
      });
    } catch (error) {
      logger.warn("Credential route upstream failed", {
        ...who,
        host: judged.host,
        port: judged.port,
        error: messageOf(error),
      });
      return { refused: reply(502, "upstream connection failed") };
    }
    const fetched = REDIRECT_STATUSES.has(response.status)
      ? await followRedirects(response, href, request, grant, who, signal)
      : { response };
    if ("refused" in fetched) return fetched;
    // A storage answer may echo a presigned location, the first or one it
    // redirected to; only the object and its length, type and encoding go
    // back, the encoding so the encoded-body check below still sees it.
    const answer = fetched.response;
    if (!answer.ok) {
      await answer.body?.cancel();
      logger.warn("Credential route LFS object refused", {
        ...who,
        status: answer.status,
      });
      return {
        refused: reply(502, `the LFS storage answered ${answer.status}`),
      };
    }
    const headers = new Headers();
    for (const name of ["content-length", "content-type", "content-encoding"]) {
      const value = answer.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    return {
      response: new Response(answer.body, { status: answer.status, headers }),
    };
  }

  /**
   * A listing with the releases younger than `cutoff` taken out, read whole
   * to be filtered; one too large or unreadable is refused, never relayed
   * unchecked. Its validator (and for RubyGems, the digest Bundler checks)
   * is the filtered body's own.
   */
  async function listingForWorker(
    response: Response,
    headers: Headers,
    request: Request,
    read: AgedRead,
    wait: { cutoff: number; days: number } | null,
    // Bun reads tarball addresses from the document.
    bunClient: boolean,
    fields: Readonly<Record<string, unknown>>,
    lookup: (version: string) => Promise<Map<string, number> | null>,
  ): Promise<Response> {
    const body = await readAtMost(response, MAX_PACKUMENT_BYTES);
    const filtered =
      body === null
        ? null
        : wait === null
          ? { body, held: [], times: null }
          : await withheldListing(read, body, wait.cutoff, lookup);
    if (body === null || filtered === null) {
      logger.warn("Credential route package document unusable", {
        ...fields,
        package: read.name,
        too_large: body === null,
      });
      return reply(
        502,
        "the registry's package document could not be checked for release ages",
        "packages",
      );
    }
    if (filtered.times !== null) {
      releaseTimes.remember(read.registry, read.name, filtered.times);
    }
    if (filtered.held.length > 0) {
      logger.info("Credential route releases withheld", {
        ...fields,
        package: read.name,
        min_release_age_days: wait?.days,
        withheld: filtered.held.length,
        versions: filtered.held.slice(0, 20).map((held) => held.version),
      });
    }
    let out = filtered.held.length === 0 ? body : filtered.body;
    if (bunClient) {
      out = addressedForBun(out);
      headers.append("vary", "user-agent");
    }
    const etag = etagOf(out);
    headers.delete("last-modified");
    headers.set("etag", etag);
    if (read.registry === "npm")
      headers.set("content-type", "application/json");
    if (read.registry === "rubygems") {
      const digest = infoDigest(out);
      headers.set("repr-digest", digest);
      headers.set("digest", digest);
      headers.delete("accept-ranges");
      headers.delete("content-range");
    }
    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(out, { status: 200, headers });
  }

  /** npm's document with its public tarball addresses taken out, for Bun. */
  function addressedForBun(
    body: Uint8Array<ArrayBuffer>,
  ): Uint8Array<ArrayBuffer> {
    let doc: unknown = null;
    try {
      doc = JSON.parse(new TextDecoder().decode(body));
    } catch {}
    return tarballsUnaddressed(doc)
      ? new TextEncoder().encode(JSON.stringify(doc))
      : body;
  }

  /** A listing body filtered as its registry spells it; null if unreadable. */
  async function withheldListing(
    read: AgedRead,
    body: Uint8Array,
    cutoff: number,
    lookup: (version: string) => Promise<Map<string, number> | null>,
  ): Promise<{
    body: Uint8Array<ArrayBuffer>;
    held: HeldRelease[];
    times: ReadonlyMap<string, number>;
  } | null> {
    const text = new TextDecoder().decode(body);
    if (read.registry === "npm") {
      let doc: unknown = null;
      try {
        doc = JSON.parse(text);
      } catch {}
      const times = releaseTimesOf(doc);
      const filtered = withholdYoung(doc, cutoff);
      if (times === null || filtered === null) return null;
      return {
        body: new TextEncoder().encode(JSON.stringify(filtered.doc)),
        held: filtered.held,
        times,
      };
    }
    if (read.registry === "rubygems") {
      const filtered = withholdYoungInfo(text, cutoff);
      return filtered === null
        ? null
        : { ...filtered, body: new TextEncoder().encode(filtered.body) };
    }
    const versions = goListVersions(text);
    const times = new Map<string, number>();
    const unknown: string[] = [];
    for (const version of goVersionsToCheck(versions)) {
      const at = releaseTimes.get("go", read.name, version);
      if (at === undefined) unknown.push(version);
      else times.set(version, at);
    }
    const found = await Promise.all(unknown.map((version) => lookup(version)));
    for (const one of found) for (const [v, at] of one ?? []) times.set(v, at);
    const filtered = withholdYoungList(versions, times, cutoff);
    return {
      body: new TextEncoder().encode(filtered.body),
      held: filtered.held,
      times,
    };
  }

  /**
   * The release times a registry document gives, asked of the registry the
   * request went to, at the address judged for it; null if none could be had.
   */
  async function releaseTimesAt(
    upstream: URL,
    at: Dialable,
    target: string,
    accept: string,
    parse: (body: Uint8Array) => Map<string, number> | null,
    grant: EgressGrant,
    signal: AbortSignal,
  ): Promise<Map<string, number> | null> {
    if (
      at.refusal?.() != null ||
      at.own?.() != null ||
      at.installation?.() != null
    ) {
      return null;
    }
    try {
      const answer = await send(upstream, at, {
        method: "GET",
        target,
        headers: [
          ["host", upstream.host],
          ["accept", accept],
          ["accept-encoding", "identity"],
          ...grant.headers,
        ],
        body: null,
        signal,
      });
      const encoding = answer.headers.get("content-encoding") ?? "identity";
      if (!answer.ok || encoding.toLowerCase() !== "identity") {
        await answer.body?.cancel();
        return null;
      }
      const body = await readAtMost(answer, MAX_PACKUMENT_BYTES);
      return body === null ? null : parse(body);
    } catch {
      return null;
    }
  }

  /** Logs and reports a release refused for its age, and the refusal. */
  function refuseHeld(
    read: { registry: string; name: string },
    version: string,
    at: number,
    days: number,
    fields: Readonly<Record<string, unknown>>,
    onHeld?: (hold: Omit<PackageHold, "token" | "attemptId">) => void,
  ): Response {
    const publishedAt = new Date(at).toISOString();
    logger.info("Credential route release held", {
      ...fields,
      package: read.name,
      version,
      published_at: publishedAt,
      min_release_age_days: days,
    });
    onHeld?.({
      registry: read.registry,
      package: read.name,
      version,
      publishedAt,
      minReleaseAgeDays: days,
    });
    return heldReply(read.name, version, at, days, read.registry);
  }

  /**
   * The refusal a download gets when its release is younger than `cutoff`,
   * or when its age cannot be told; null when it is old enough.
   */
  async function refusedYoung(
    read: { registry: string; name: string; version: string },
    response: Response,
    cutoff: number,
    days: number,
    fields: Readonly<Record<string, unknown>>,
    lookup: () => Promise<Map<string, number> | null>,
    onHeld?: (hold: Omit<PackageHold, "token" | "attemptId">) => void,
  ): Promise<Response | null> {
    if (oldEnoughByDate(response.headers.get("last-modified"), cutoff)) {
      return null;
    }
    let at = releaseTimes.get(read.registry, read.name, read.version);
    if (at === undefined) {
      const times = await lookup();
      if (times !== null) {
        releaseTimes.remember(read.registry, read.name, times);
        at = times.get(read.version);
      }
    }
    if (at === undefined) {
      logger.warn("Credential route release age unknown", {
        ...fields,
        package: read.name,
        version: read.version,
      });
      return reply(
        502,
        `the release age of ${read.name}@${read.version} could not be confirmed`,
        "packages",
      );
    }
    if (at <= cutoff) return null;
    return refuseHeld(read, read.version, at, days, fields, onHeld);
  }

  /**
   * An npm version document, which names its version but not when it was
   * published: refused while that release is young, as its tarball is,
   * relayed as it came otherwise.
   */
  async function manifestForWorker(
    response: Response,
    headers: Headers,
    read: { registry: "npm"; name: string },
    cutoff: number,
    days: number,
    fields: Readonly<Record<string, unknown>>,
    timesOf: (version: string) => Promise<Map<string, number> | null>,
    onHeld?: (hold: Omit<PackageHold, "token" | "attemptId">) => void,
  ): Promise<Response> {
    const body = await readAtMost(response, MAX_PACKUMENT_BYTES);
    let version: unknown = null;
    try {
      if (body !== null) {
        version = (
          JSON.parse(new TextDecoder().decode(body)) as Record<
            string,
            unknown
          > | null
        )?.version;
      }
    } catch {}
    if (body === null || typeof version !== "string" || version === "") {
      logger.warn("Credential route package document unusable", {
        ...fields,
        package: read.name,
        too_large: body === null,
      });
      return reply(
        502,
        "the registry's package document could not be checked for release ages",
        "packages",
      );
    }
    const refused = await refusedYoung(
      { registry: read.registry, name: read.name, version },
      response,
      cutoff,
      days,
      fields,
      () => timesOf(version),
      onHeld,
    );
    return refused ?? new Response(body, { status: response.status, headers });
  }

  /**
   * A Go `.info` or `@latest` answer, which names its own release time:
   * refused while that release is young, relayed as it came otherwise.
   */
  async function datedForWorker(
    response: Response,
    headers: Headers,
    read: GoRead,
    cutoff: number,
    days: number,
    fields: Readonly<Record<string, unknown>>,
    onHeld?: (hold: Omit<PackageHold, "token" | "attemptId">) => void,
  ): Promise<Response> {
    const body = await readAtMost(response, MAX_GO_INFO_BYTES);
    const info = body === null ? null : goInfoOf(body);
    if (body === null || info === null) {
      logger.warn("Credential route package document unusable", {
        ...fields,
        package: read.name,
        too_large: body === null,
      });
      return reply(
        502,
        "the registry's package document could not be checked for release ages",
        "packages",
      );
    }
    releaseTimes.remember("go", read.name, new Map([[info.version, info.at]]));
    if (info.at > cutoff) {
      return refuseHeld(read, info.version, info.at, days, fields, onHeld);
    }
    return new Response(body, { status: response.status, headers });
  }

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
        const relayed = new Response(tracked(response.body, release), {
          status: response.status,
          headers: response.headers,
        });
        answered = true;
        if (ends.aborted) release();
        return relayed;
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

type PrivateVerdict = { status: 403 | 502; reason: string };

const UNKNOWN_AUTHORIZER: PrivateVerdict = {
  status: 502,
  reason: "the authorizer's addresses are unknown",
};

type Dialable = {
  address: string;
  host: string;
  port: number;
  /** A registered private upstream's: why it is not dialled after all. */
  refusal?: () => PrivateVerdict | null;
  /** Under the public rules: why it is this proxy's own after all. */
  own?: () => { status: 403 | 503; reason: string } | null;
  /** Under the public rules with a deny list: why it is the installation's. */
  installation?: () => PrivateVerdict | null;
};

/** To the worker; which rule and which address stay in the proxy's log. */
const PRIVATE_UPSTREAM_REFUSED =
  "egress denied: a registered private upstream may not be this address";
const INSTALLATION_REFUSED =
  "egress denied: the destination is one of the installation's own";

/** `work`, or the signal's reason if it fires first: a hung lookup too. */
function untilEnded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * What an admitted request may make Bun hold: its declared length, or for a
 * body sent chunked nothing yet, since it reserves as it arrives. An object
 * store body has to declare its length, since that length is what the
 * authorizer signs.
 */
export function bodyReservation(
  headers: Headers,
  purpose: EgressPurpose,
): { bytes: number; chunked?: true } | { refused: 411 | 413 } {
  const cap =
    purpose === "object_store" ? MAX_OBJECT_BODY_BYTES : MAX_REQUEST_BODY_BYTES;
  if (headers.has("transfer-encoding")) {
    return purpose === "object_store"
      ? { refused: 411 }
      : { bytes: 0, chunked: true };
  }
  const declared = Number(headers.get("content-length") ?? "0");
  return Number.isSafeInteger(declared) && declared >= 0 && declared <= cap
    ? { bytes: declared }
    : { refused: 413 };
}

/**
 * An object store PUT's body, streamed upstream at the length the authorizer
 * signed. Bun already holds the worker to the length it declared, and the
 * authorizer signed that same declaration; the upstream client checks the
 * stream against it again as it writes.
 */
function objectBody(
  streamed: ReadableStream<Uint8Array> | null,
  grant: EgressGrant,
): UpstreamBody {
  const declared = grant.headers.find(([name]) => name === "content-length");
  if (declared === undefined || streamed === null) return null;
  return { stream: streamed, length: Number(declared[1]) };
}

/**
 * A request body taken off the request as it arrives, from admission on and
 * whatever the pace of what reads the stream. Bun holds what a client sent
 * either way, inside the reservation made for it; taken this way, a gap
 * between chunks is the client's own silence, and it is seen while the
 * authorizer is asked, a name is looked up or a write upstream is not
 * draining. `stalled` hears of a gap of `idleMs`, the first counted from
 * now. The stream fails when `signal` fires, which is how a stall that ends
 * the exchange reaches whoever reads it.
 */
function arrivingBody(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
  idleMs: number,
  stalled: (error: BodyStalledError) => void,
): ReadableStream<Uint8Array> | null {
  if (body === null) return null;
  const reader = body.getReader();
  let over = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const stop = () => {
        over = true;
        reader.cancel(signal.reason).catch(() => {});
        controller.error(signal.reason);
      };
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      void (async () => {
        try {
          for (;;) {
            const next = await arrivingWithin(reader.read(), idleMs);
            if (over) return;
            if (next.done) return controller.close();
            controller.enqueue(next.value);
          }
        } catch (error) {
          if (over) return;
          if (!(error instanceof BodyStalledError)) {
            return controller.error(error);
          }
          // Ends the exchange, and through `signal` this stream. Unless the
          // upstream has answered: then the rest is no longer waited on, and
          // the stream fails here, which only stops the upload.
          stalled(error);
          if (over) return;
          over = true;
          reader.cancel(error).catch(() => {});
          controller.error(error);
        } finally {
          signal.removeEventListener("abort", stop);
        }
      })();
    },
    cancel(reason) {
      over = true;
      return reader.cancel(reason);
    },
  });
}

const S3_ERROR_CODES: Record<number, string> = {
  401: "InvalidAccessKeyId",
  403: "AccessDenied",
  409: "AccessDenied",
  413: "EntityTooLarge",
  502: "BadGateway",
  503: "ServiceUnavailable",
};

/**
 * A refusal an S3 client can read: its SDK reports the code as the error's
 * name (`AccessDenied`), and retries the ones S3 itself would have it retry.
 */
function s3Error(status: number, message: string): Response {
  const code = S3_ERROR_CODES[status] ?? "InternalError";
  const escaped = message.replace(
    /[<>&]/g,
    (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[char] ?? char,
  );
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${escaped}</Message></Error>\n`,
    { status, headers: { "content-type": "application/xml" } },
  );
}

/** A body that frees its slot once it ends, errors or is cancelled. */
function tracked(
  body: ReadableStream<Uint8Array> | null,
  done: () => void,
): ReadableStream<Uint8Array> | null {
  if (body === null) {
    done();
    return null;
  }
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

/** A batch answer's JSON; null for one too large, encoded or not JSON. */
async function lfsAnswer(response: Response): Promise<unknown> {
  const encoding = response.headers.get("content-encoding");
  if (encoding !== null && encoding.toLowerCase() !== "identity") {
    await response.body?.cancel();
    return null;
  }
  const body = await readAtMost(response, MAX_LFS_BATCH_ANSWER_BYTES);
  if (body === null) return null;
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
}

async function readAtMost(
  response: Response,
  max: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > max) {
        await reader.cancel();
        return null;
      }
      chunks.push(next.value);
    }
  } catch {
    return null;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
