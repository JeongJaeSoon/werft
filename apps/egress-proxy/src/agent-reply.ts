/** The forward proxy's refusals, each as the agent behind the request reads it. */
import {
  type AgentError,
  agentError,
  agentErrorJson,
} from "@werft-ai/contracts/agent-error";
import {
  PUBLIC_PACKAGE_HOSTS,
  PYPI_HOSTS,
} from "./package-security/registry-hosts.ts";
import { NOT_ALLOWLISTED } from "./policy.ts";
import { describe, reportable } from "./proxy-words.ts";
import type { UnlistedReply } from "./unlisted.ts";

/** What was asked for; a tunnel has no path. */
type Asked = { host: string; path?: string };

// An Enterprise Server's API is told by where it stands.
const isGitHubApi = ({ host, path = "" }: Asked): boolean =>
  host === "api.github.com" || /^\/api\/(v3\/|graphql$)/.test(path);

/** GitHub's GraphQL, which takes a read as a POST too. */
export const isGitHubGraphql = ({ host, path }: Asked): boolean =>
  path === (host === "api.github.com" ? "/graphql" : "/api/graphql");

/**
 * The error as the answer's body. GitHub's clients say why they were refused
 * only from a JSON `message`: `gh --jq` reports a body it cannot parse, and
 * `gh issue view` shows the status line in its place.
 */
export function agentReply(
  status: number,
  error: AgentError,
  {
    asked,
    head = "",
    ...rest
  }: { asked?: Asked; head?: string; unanswered?: true } = {},
): UnlistedReply {
  return {
    kind: "reply",
    status,
    message:
      asked !== undefined && isGitHubApi(asked)
        ? JSON.stringify({ message: error.message, error })
        : agentErrorJson(error),
    head: `${head}content-type: application/json; charset=utf-8\r\n`,
    error,
    ...rest,
  };
}

/** The errors of a request no connection was made for. */
export const NOT_CONNECTED: ReadonlySet<string> = new Set([
  "address_certificate_unverified",
  "address_not_connected",
  "address_not_resolved",
]);

/** The status line's words, for a client that shows no more than that line. */
function toldPhrase(status: number, error?: AgentError): string | undefined {
  if (error === undefined) return undefined;
  if (NOT_CONNECTED.has(error.code)) return "Could not connect";
  return status === 403 ? "Blocked by Werft" : undefined;
}

/** What `plainReply` sends of it. */
export const toldWords = ({ status, message, head, error }: UnlistedReply) =>
  [status, message, head, toldPhrase(status, error)] as const;

export const SOON = "retry-after: 1\r\n";

/** The host as an error names it: with its port where that is not the usual. */
export const toldHost = (to: { host: string; port: number }): string =>
  reportable(to.host) && to.port > 0
    ? describe(to).replace(/:(443|80)$/, "")
    : "this address";

/** The lists' refusal of a destination, by the decision's reason. */
export function refusedDestination(
  to: { host: string; port: number },
  reason: string,
): AgentError {
  const host = toldHost(to);
  if (reason !== NOT_ALLOWLISTED) {
    return agentError("ADDRESS_RESERVED", { fill: { host } });
  }
  if (!PUBLIC_PACKAGE_HOSTS.has(to.host)) {
    return agentError("ADDRESS_NOT_ALLOWED", { fill: { host } });
  }
  const uv = PYPI_HOSTS.has(to.host)
    ? " uv follows those settings from version 0.13.13, and `pip install --upgrade uv` installs a new one."
    : "";
  return agentError("PACKAGE_HOST_DIRECT", { fill: { host, uv } });
}

/** Whether the destination is open could not be told: worth asking again. */
export const uncheckedReply = (
  to: { host: string; port: number },
  options: { asked?: Asked; unanswered?: true } = {},
): UnlistedReply =>
  agentReply(
    503,
    agentError("ADDRESS_NOT_CHECKED", { fill: { host: toldHost(to) } }),
    { ...options, head: SOON },
  );

/** No connection was made, for a certificate not verified or for any fault. */
export const unconnectedReply = (
  to: Asked & { port: number },
  unverified: boolean,
): UnlistedReply =>
  agentReply(
    502,
    agentError(
      unverified ? "ADDRESS_CERTIFICATE_UNVERIFIED" : "ADDRESS_NOT_CONNECTED",
      { fill: { host: toldHost(to) } },
    ),
    { asked: to },
  );

/** The answer broke off before its head was whole, or was cut for a key in it. */
export const cutReply = (
  to: Asked & { port: number },
  heldKey: boolean,
): UnlistedReply =>
  agentReply(
    502,
    agentError(heldKey ? "ANSWER_HELD_SECRET" : "ADDRESS_UNREACHED", {
      fill: { host: toldHost(to) },
    }),
    { asked: to },
  );

/** The name led to no address, or its lookup did not end in time. */
export const unresolvedReply = (
  status: 502 | 504,
  to: { host: string; port: number },
): UnlistedReply =>
  agentReply(
    status,
    agentError("ADDRESS_NOT_RESOLVED", {
      fill: { host: toldHost({ ...to, port: 443 }) },
      next: status === 504 ? "retry_later" : "fix_call",
    }),
  );
