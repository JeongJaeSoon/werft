import { failing } from "./forward-allow.ts";
import { readableByGitHubClients } from "./github-reply.ts";
import type { ProxyLogger } from "./logger.ts";
import { maskedTarget } from "./masked-target.ts";
import { messageOf } from "./message-of.ts";
import { parseField } from "./request.ts";
import type { UnlistedReply } from "./unlisted.ts";

/**
 * A request on a connection to an API connection's address: the authorizer is
 * asked about each one, and the head that goes upstream carries only the key
 * headers it answers with. The usual credential headers are dropped; a
 * client's credential under another name, or in the query, goes as sent.
 */

/** Dropped from every such request, whatever the connection names. */
const DROPPED = [
  "accept-encoding",
  "api-key",
  "authorization",
  "cookie",
  "openai-organization",
  "openai-project",
  "private-token",
  "x-access-token",
  "x-api-key",
  "x-auth-token",
  "x-goog-api-key",
];

const ASK_TIMEOUT_MS = 5_000;

const REFUSALS: Record<string, string> = {
  stale: "this session can no longer use its connections",
  not_connected: "no API connection is on for this address",
  foreign_key: "this address takes only the key Werft gave the session",
  keyless:
    "this address is open only to requests that carry the key Werft gave the session",
  key_rules: "the key of this address is set not to go with this request",
  look_around: "no key is used in a look-around run",
  two_connections: "the request names the keys of two connections",
  method: "this method is not allowed for this address",
  path: "this path is not allowed for this address",
  traversal:
    "the path has a dot or empty segment, a backslash or an encoded separator",
  place: "no key is used where guests or other organizations take part",
  no_key: "no key is stored for this connection",
  key_unusable: "the stored key cannot be used",
  github_read_only:
    "this session's GitHub token only reads; push with git, and use the github tools for pull requests, reviews, merges and workflow runs",
  github_api_only:
    "only API requests with the token Werft gave the session go out to this GitHub server; use the gh command",
  github_unavailable:
    "no GitHub App token could be issued for this session's repositories; an agent administrator can check the GitHub App and its installation",
  access_lost: "whoever asked for this work can no longer use this session",
  budget_spent: "this agent's monthly budget is 0 or spent",
};

export type ConnectionQuestion = {
  token: string;
  client: string;
  request: {
    host: string;
    port: number;
    methods: readonly string[];
    path: string;
    rawPath: string;
  };
  /** The request head as it would go upstream. */
  head: string;
  /** The address's rules leave it out: told, so an older API refuses it. */
  beyondRules?: boolean;
};

export type ConnectionAnswer =
  /**
   * `secrets` are the key values the head now carries; `requestId` names the
   * row the request's end is filled into, absent from an older API.
   */
  | { kind: "send"; head: string; secrets: string[]; requestId?: string }
  | UnlistedReply;

export type ConnectionRequests = (
  question: ConnectionQuestion,
  slots: readonly string[],
) => Promise<ConnectionAnswer>;

const unread: UnlistedReply = {
  kind: "reply",
  status: 503,
  message: "the connection could not be checked, so the request was not sent",
  head: "retry-after: 1\r\n",
};

/** For a proxy with no authorizer to ask. */
export const unchecked: ConnectionRequests = async () => ({
  kind: "reply",
  status: 503,
  message: "egress denied: the connection is not checked here",
});

/** The answer's key headers; null unless every one is a slot's one line. */
function keyHeadersOf(
  value: unknown,
  slots: readonly string[],
): Array<[string, string]> | null {
  if (typeof value !== "object" || value === null) return null;
  const headers = Object.entries(value);
  return headers.every(
    ([name, sent]) =>
      slots.includes(name) && typeof sent === "string" && !/[\r\n]/.test(sent),
  )
    ? (headers as Array<[string, string]>)
    : null;
}

export function createConnectionRequests(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
}): ConnectionRequests {
  const url = new URL("/connection-request", options.authorizerUrl);
  return async (question, slots) => {
    const { token, client, request, head } = question;
    const { host, port, methods, path, rawPath } = request;
    const [line = "", ...rest] = head.slice(0, -4).split("\r\n");
    const fields = rest.map((text) => ({ text, field: parseField(text) }));
    const values: Record<string, string> = {};
    for (const { field } of fields) {
      if (field === undefined || !slots.includes(field.name)) continue;
      // Sent twice, it is no one stand-in, and the authorizer refuses it.
      const before = values[field.name];
      values[field.name] =
        before === undefined ? field.value : `${before}, ${field.value}`;
    }
    const where = { host, port };
    let body: {
      decision?: unknown;
      reason?: unknown;
      headers?: unknown;
      request_id?: unknown;
    };
    let judged = false;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          token,
          client,
          host,
          port,
          methods,
          path,
          raw_path: rawPath,
          recorded_path: maskedTarget(host, rawPath, line.split(" ")[1] ?? ""),
          headers: values,
          ...(question.beyondRules ? { beyond_rules: true } : {}),
        }),
        redirect: "error",
        signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        judged = !failing(response.status);
        throw new Error(`the authorizer answered ${response.status}`);
      }
      body = (await response.json()) as typeof body;
    } catch (error) {
      options.logger.warn("A connection request could not be checked", {
        ...where,
        reason: messageOf(error),
      });
      return readableByGitHubClients(
        request,
        judged ? unread : { ...unread, unanswered: true },
      );
    }
    if (body.decision === "deny" && typeof body.reason === "string") {
      options.logger.info("Egress denied", {
        ...where,
        method: methods[0],
        reason: `connection_${body.reason}`,
      });
      return readableByGitHubClients(request, {
        kind: "reply",
        status: 403,
        message: `egress denied: ${REFUSALS[body.reason] ?? "the connection refused it"}`,
      });
    }
    const keys =
      body.decision === "allow" ? keyHeadersOf(body.headers, slots) : null;
    if (keys === null) return readableByGitHubClients(request, unread);
    const lines = [
      line,
      ...fields
        .filter(
          ({ field }) =>
            field === undefined ||
            !(DROPPED.includes(field.name) || slots.includes(field.name)),
        )
        .map(({ text }) => text),
      // Identity, so the answer can be read for the key coming back.
      "accept-encoding: identity",
      ...keys.map(([name, value]) => `${name}: ${value}`),
    ];
    const secrets = keys.flatMap(([, value]) => {
      const bare = value.replace(/^Bearer /, "");
      return [bare, encodeURIComponent(bare)];
    });
    return {
      kind: "send",
      head: `${lines.join("\r\n")}\r\n\r\n`,
      secrets: [...new Set(secrets)],
      ...(typeof body.request_id === "string"
        ? { requestId: body.request_id }
        : {}),
    };
  };
}
