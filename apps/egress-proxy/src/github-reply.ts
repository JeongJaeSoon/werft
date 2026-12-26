import type { UnlistedReply } from "./unlisted.ts";

type Asked = { host: string; path: string };

// An Enterprise Server's API is told by where it stands.
const isGitHubApi = ({ host, path }: Asked): boolean =>
  host === "api.github.com" || /^\/api\/(v3\/|graphql$)/.test(path);

/** GitHub's GraphQL, which takes a read as a POST too. */
export const isGitHubGraphql = ({ host, path }: Asked): boolean =>
  path === (host === "api.github.com" ? "/graphql" : "/api/graphql");

/**
 * GitHub's clients say why they were refused only from a JSON `message`:
 * `gh --jq` reports a body it cannot parse, and `gh issue view` shows the
 * status line in its place.
 */
export function readableByGitHubClients(
  asked: Asked,
  reply: UnlistedReply,
): UnlistedReply {
  if (!isGitHubApi(asked)) return reply;
  return {
    ...reply,
    message: JSON.stringify({ message: reply.message }),
    head: `${reply.head ?? ""}content-type: application/json; charset=utf-8\r\n`,
  };
}
