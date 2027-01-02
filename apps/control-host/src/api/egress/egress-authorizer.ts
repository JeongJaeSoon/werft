import {
  ADDITIONAL_REPOSITORY_ID_PATTERN,
  mcpServerIdSchema,
  sha256HexSchema,
} from "@werft-ai/contracts";
import {
  GITHUB_MCP_UPSTREAM_PATH,
  InstallationConfigUnavailableError,
  PACKAGE_REGISTRY_NAMES,
  type SecretBox,
  WERFT_MCP_UPSTREAM_PATH,
} from "@werft-ai/platform";
import { z } from "zod";
import { asFinishing } from "../line-ranks.ts";
import { problemResponse } from "../listener-problem.ts";
import { answerWithinDeadline } from "./answer.ts";
import { BILLING_REF, withBillingRef } from "./billing-ref.ts";
import { serveBuiltinMcp } from "./builtin-mcp.ts";
import type { EgressAuthorizerDeps } from "./deps.ts";
import {
  exchangeRequestSchema,
  recordExchange,
  recordJudgmentExchange,
} from "./exchanges.ts";
import {
  EGRESS_BUDGET_WAIT_HEADER,
  EGRESS_EXCHANGE_CALL_HEADER,
  EGRESS_MCP_SESSION_ACCOUNT_HEADER,
  EGRESS_PROVIDER_STATUS_HEADER,
  EGRESS_TOOL_FOLDER_HEADER,
  EGRESS_TOOL_INPUT_HEADER,
  exchangeIdOf,
  headerOf,
  proxyKeepsTo,
  REGISTERED_REDIRECTS,
  REGISTERED_UPSTREAM_ROUTES,
  TOOL_FILES,
  TOOL_FOLDER,
  TOOL_INPUT,
} from "./headers.ts";
import { problem, readAtMost, undecided } from "./http.ts";
import {
  answerMcpServerRefusal,
  EGRESS_MCP_SERVER_REFUSALS_PATH,
} from "./mcp-server-refusals.ts";
import {
  answerMcpToolList,
  EGRESS_MCP_TOOL_LISTS_PATH,
  MAX_TOOL_LIST_BYTES,
} from "./mcp-tool-lists.ts";
import { answerModelCall, EGRESS_MODEL_CALLS_PATH } from "./model-calls.ts";
import { authorizeObjectStore } from "./object-store.ts";
import { authorizeProvider, lineFailedFor } from "./provider.ts";
import { type ProxyToken, proxyBearer } from "./proxy-bearer.ts";
import { noteRefusal } from "./refusal.ts";
import { noteThrottle } from "./throttle.ts";
import { endedCallOf, recordUsage, usageReportSchema } from "./usage.ts";
import {
  answerWebAddresses,
  EGRESS_WEB_ADDRESSES_PATH,
  MAX_REPORT_BODY_BYTES,
} from "./web-addresses.ts";
import { grantWebRead, webReadRequestSchema } from "./web-read.ts";

export type { EgressAuthorizerDeps } from "./deps.ts";
export {
  EGRESS_ASK_AGAIN_HEADER,
  EGRESS_BUDGET_WAIT_HEADER,
  EGRESS_EXCHANGE_CALL_HEADER,
  EGRESS_EXCHANGE_ID_HEADER,
  EGRESS_FEATURES_HEADER,
  EGRESS_LINE_CALLER_WAITS,
  EGRESS_LINE_CALLER_WAITS_HEADER,
  EGRESS_PROVIDER_ASKED_AGAIN_HEADER,
  EGRESS_PROVIDER_ERROR_TYPE_HEADER,
  EGRESS_PROVIDER_LINE_HEADER,
  EGRESS_PROVIDER_MINUTE_INPUT_TOKENS_HEADER,
  EGRESS_PROVIDER_RETRY_AFTER_HEADER,
  EGRESS_PROVIDER_STATUS_HEADER,
  EGRESS_UNCACHED_REQUEST_BYTES_HEADER,
} from "./headers.ts";
export { PROVIDER_REQUEST_TOO_LARGE } from "./provider.ts";
export { throttleSecondsOf } from "./throttle.ts";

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
// A token, a purpose and, for the object store, one S3 request line and its
// headers; anything bigger is not a request from the proxy, but for a report
// of what came out of a tool.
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
  token: ProxyToken;
};

/**
 * Both variables or neither. Neither leaves the listener off, and then no
 * worker can reach its provider or repository: the claim carries no
 * credential of its own to fall back on. `EGRESS_AUTHORIZER_TOKEN_PREVIOUS`
 * is set beside them only while the token is being changed.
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
  // Compose passes an unset variable on as empty.
  const previous = env.EGRESS_AUTHORIZER_TOKEN_PREVIOUS || undefined;
  for (const [name, value] of [
    ["EGRESS_AUTHORIZER_TOKEN", token],
    ["EGRESS_AUTHORIZER_TOKEN_PREVIOUS", previous],
  ] as const) {
    if (value !== undefined && value.length < MIN_TOKEN_LENGTH) {
      throw new Error(
        `${name} must be at least ${MIN_TOKEN_LENGTH} characters`,
      );
    }
  }
  return {
    hostname: env.EGRESS_AUTHORIZER_HOST ?? "0.0.0.0",
    port: parsed,
    token: previous === undefined ? token : [token, previous],
  };
}

/**
 * The key the built-in `github` MCP server's grants are signed with. It comes
 * of the master key, which every API replica holds and the proxy that carries
 * the grants does not.
 */
export const githubMcpGrantKeyOf = (box: SecretBox) => () =>
  box.useKey("github-mcp-grant");

/**
 * The key the built-in `werft` MCP server's grants are signed with, derived
 * the same way for its own use: a grant for one built-in server does not open
 * the other.
 */
export const werftMcpGrantKeyOf = (box: SecretBox) => () =>
  box.useKey("werft-mcp-grant");

const tokenSchema = z.string().min(1).max(512);

/**
 * A packages or repository grant with the hosts its redirects and LFS
 * objects are followed to, for a proxy that follows only those. A list a
 * saved value blocks, or one that cannot be read, is followed to nowhere.
 */
async function withRedirectHosts<Grant extends object>(
  deps: Pick<EgressAuthorizerDeps, "packagesRedirectHosts">,
  request: Request,
  grant: Grant,
): Promise<Grant | (Grant & { redirect_hosts: readonly string[] })> {
  if (
    deps.packagesRedirectHosts === undefined ||
    !proxyKeepsTo(request, REGISTERED_REDIRECTS)
  ) {
    return grant;
  }
  const hosts = await deps
    .packagesRedirectHosts()
    .catch((error: unknown): readonly string[] => {
      if (error instanceof InstallationConfigUnavailableError) return [];
      throw error;
    });
  return { ...grant, redirect_hosts: hosts };
}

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
      // repository only: a push, answered with a grant for git-push.ts.
      push: z.literal(true).optional(),
    })
    .strict(),
  // One page of the assistant's: the token stands for its address.
  webReadRequestSchema,
  // The judge's own calls: a judgment token, never a session's.
  z
    .object({ token: tokenSchema, purpose: z.literal("judgment") })
    .strict(),
  z
    .object({
      token: tokenSchema,
      purpose: z.literal("packages"),
      registry: z.enum(PACKAGE_REGISTRY_NAMES),
      // Path and query below the registry; nothing is judged on it.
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
      part: z.string().min(1).max(32).optional(),
      rpc: z
        .object({
          method: z.string().min(1).max(128).nullable(),
          tool: z.string().min(1).max(128).nullable(),
        })
        .strict(),
      // Only a tool call that answers what its server asked carries one, so
      // a proxy newer than the API is refused no other call.
      confirm: z
        .object({
          key: z.string().max(4096),
          field: z.string().max(4096),
          choice: z.string().max(4096),
          state_sha256: sha256HexSchema.nullable(),
          call_sha256: sha256HexSchema,
        })
        .strict()
        .optional(),
      regrant: z.boolean().default(false),
    })
    .strict(),
]);

/**
 * The egress proxy's credential listener, where the API sends a session's
 * title call so the proxy meters it like the engine's own. Unset, no
 * achievement is judged, and no model names a session until an owner turns
 * that on.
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

/**
 * What applies while no owner saved whether a model names sessions: an
 * installation that left the address out had none, and still has none.
 */
export const sessionTitleDefaults = (
  env: Record<string, string | undefined>,
) => ({ session_title_by_model: sessionTitleEgressUrlFromEnv(env) !== null });

/**
 * Where a title call goes once an owner turned it on. Both name the same
 * listener, and the chart sets only where the proxies tell their addresses.
 */
export function sessionTitleUrl(
  egressUrl: string | null,
  proxyAddresses: { host: string; port: number } | null,
): string | null {
  if (egressUrl !== null || proxyAddresses === null) return egressUrl;
  return `http://${proxyAddresses.host}:${proxyAddresses.port}/`;
}

export function createEgressAuthorizer(
  deps: EgressAuthorizerDeps,
): (request: Request) => Promise<Response> {
  const fromProxy = proxyBearer(deps.token);
  const deadlineMs = deps.deadlineMs ?? AUTHORIZE_DEADLINE_MS;
  const lineFailed = lineFailedFor(deps.logger);
  const answerWithin = (
    work: () => Promise<unknown>,
    fields: Record<string, string | undefined>,
    // The answer as the asking proxy reads it.
    read: (outcome: unknown) => unknown = (outcome) => outcome,
  ) =>
    answerWithinDeadline(
      deps,
      deadlineMs,
      async () => read(await work()),
      fields,
    );
  const authorize = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === GITHUB_MCP_UPSTREAM_PATH) {
      return serveBuiltinMcp(deps.logger, request, deps.githubMcp, "GitHub");
    }
    if (url.pathname === WERFT_MCP_UPSTREAM_PATH) {
      return serveBuiltinMcp(deps.logger, request, deps.werftMcp, "Werft");
    }
    const { exchanges } = deps;
    if (
      request.method !== "POST" ||
      (url.pathname !== EGRESS_AUTHORIZER_PATH &&
        url.pathname !== EGRESS_USAGE_PATH &&
        (url.pathname !== EGRESS_MCP_SERVER_REFUSALS_PATH ||
          deps.gateway.recordMcpServerRefusal === undefined) &&
        (url.pathname !== EGRESS_MCP_TOOL_LISTS_PATH ||
          deps.gateway.recordMcpToolList === undefined) &&
        (url.pathname !== EGRESS_MODEL_CALLS_PATH ||
          deps.modelCalls === undefined) &&
        (url.pathname !== EGRESS_EXCHANGES_PATH || exchanges === undefined) &&
        (url.pathname !== EGRESS_WEB_ADDRESSES_PATH ||
          deps.webAddresses === undefined) &&
        (url.pathname !== EGRESS_PRIVATE_DENY_PATH ||
          deps.privateDeny === undefined))
    ) {
      return problem(404, "NOT_FOUND", "Not found");
    }
    if (!fromProxy(request)) {
      // Named, so the proxy tells it from a refusal of the worker's token.
      return problemResponse(
        401,
        "UNAUTHORIZED",
        "Egress authorizer token required",
        { details: { reason_code: "proxy_token_refused" } },
      );
    }
    const most =
      url.pathname === EGRESS_MCP_TOOL_LISTS_PATH
        ? MAX_TOOL_LIST_BYTES
        : url.pathname === EGRESS_WEB_ADDRESSES_PATH
          ? MAX_REPORT_BODY_BYTES
          : MAX_BODY_BYTES;
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (!Number.isFinite(declared) || declared > most) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    const bytes = await readAtMost(request, most);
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
          deps,
          request.headers,
          { conversationCallId: report.conversation_call_id },
          report.usage.model,
          report.exchange_id,
        );
        await noteRefusal(deps, request.headers, {
          conversationCallId: report.conversation_call_id,
        });
      }
      const status = request.headers.get(EGRESS_PROVIDER_STATUS_HEADER);
      if (status === null && !report.usage.estimated) {
        await deps.providerCallWorked?.(endedCallOf(report)).catch(lineFailed);
      }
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
      return answerWithin(() => recordUsage(deps, report), {
        purpose: "usage",
      });
    }
    if (url.pathname === EGRESS_MCP_SERVER_REFUSALS_PATH) {
      return answerMcpServerRefusal(deps, text, answerWithin);
    }
    if (url.pathname === EGRESS_MCP_TOOL_LISTS_PATH) {
      return answerMcpToolList(deps, text, answerWithin);
    }
    if (url.pathname === EGRESS_MODEL_CALLS_PATH && deps.modelCalls) {
      return answerModelCall(deps.modelCalls, text, answerWithin);
    }
    if (url.pathname === EGRESS_WEB_ADDRESSES_PATH && deps.webAddresses) {
      return answerWebAddresses(deps.webAddresses, text, answerWithin);
    }
    if (url.pathname === EGRESS_EXCHANGES_PATH && exchanges !== undefined) {
      let body: z.infer<typeof exchangeRequestSchema>;
      try {
        body = exchangeRequestSchema.parse(JSON.parse(text));
      } catch {
        return problem(
          400,
          "BAD_REQUEST",
          "Expected {op: open | release | cut, exchange_id, session_id, attempt_id, reserve}, {op: open | release | cut, exchange_id, judgment_id, reserve} or {op: renew, exchange_id}",
        );
      }
      if ("judgment_id" in body) {
        const judgment = body;
        if (judgment.op === "release") {
          await noteRefusal(deps, request.headers, {
            exchangeId: judgment.exchange_id,
            judgmentId: judgment.judgment_id,
          });
        }
        return answerWithin(
          () => recordJudgmentExchange(deps, deps.judgmentExchanges, judgment),
          { purpose: "exchange" },
        );
      }
      if (body.op === "release") {
        noteThrottle(
          deps,
          request.headers,
          { sessionId: body.session_id },
          body.reserve.model,
          body.exchange_id,
        );
        void noteRefusal(deps, request.headers, {
          exchangeId: body.exchange_id,
          sessionId: body.session_id,
        });
      }
      const asked = {
        title: request.headers.get(EGRESS_EXCHANGE_CALL_HEADER) === "title",
        waitsForBudget: request.headers.get(EGRESS_BUDGET_WAIT_HEADER) !== null,
      };
      const session = body;
      return answerWithin(() => recordExchange(exchanges, session, asked), {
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
    const sessionAccount = request.headers.get(
      EGRESS_MCP_SESSION_ACCOUNT_HEADER,
    );
    return answerWithin(
      () => {
        switch (body.purpose) {
          case "object_store":
            return authorizeObjectStore(
              deps,
              body.token,
              body,
              proxyKeepsTo(request, REGISTERED_UPSTREAM_ROUTES),
            );
          case "mcp":
            return deps.gateway.authorizeMcpEgress({
              ...body,
              ...(sessionAccount === null ? {} : { sessionAccount }),
              toolInput: proxyKeepsTo(request, TOOL_INPUT),
              inputHash: headerOf(
                request,
                EGRESS_TOOL_INPUT_HEADER,
                sha256HexSchema,
              ),
              ...(proxyKeepsTo(request, TOOL_FOLDER)
                ? {
                    toolFolder: request.headers.get(EGRESS_TOOL_FOLDER_HEADER),
                  }
                : {}),
              exchangeId: exchangeIdOf(request),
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
            return deps.gateway
              .authorizePackagesEgress({
                ...body,
                toolFiles: proxyKeepsTo(request, TOOL_FILES),
                registeredPublicDeny: proxyKeepsTo(
                  request,
                  "registered-public-deny",
                ),
                registeredUpstreamRoutes: proxyKeepsTo(
                  request,
                  REGISTERED_UPSTREAM_ROUTES,
                ),
              })
              .then((grant) => withRedirectHosts(deps, request, grant));
          case "web_read":
            return grantWebRead(deps.webReads, body.token);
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
              registeredUpstreamRoutes: proxyKeepsTo(
                request,
                REGISTERED_UPSTREAM_ROUTES,
              ),
            });
          default:
            return body.purpose === "provider"
              ? authorizeProvider(deps, body, request)
              : deps.gateway
                  .authorizeEgress({
                    ...body,
                    registeredPrivateUpstream: proxyKeepsTo(
                      request,
                      "registered-private-upstream",
                    ),
                    registeredPublicDeny: proxyKeepsTo(
                      request,
                      "registered-public-deny",
                    ),
                    registeredUpstreamRoutes: proxyKeepsTo(
                      request,
                      REGISTERED_UPSTREAM_ROUTES,
                    ),
                  })
                  .then((grant) => withRedirectHosts(deps, request, grant));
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
      proxyKeepsTo(request, BILLING_REF) ? withBillingRef : undefined,
    );
  };
  return asFinishing(authorize);
}
