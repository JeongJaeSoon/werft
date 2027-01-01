import { agentError } from "@werft-ai/contracts/agent-error";
import type { Reply } from "./credential-replies.ts";
import { isOwnServer, saidOf, toldIn } from "./credential-told.ts";
import type { EgressPurpose } from "./purposes.ts";

/**
 * What the worker is told when an MCP server a workspace registered answers
 * 401. Only the fact goes on: the server's words and headers may name its
 * account or what it was sent.
 */
export async function serverUnauthorized(
  response: Response,
  reply: Reply,
): Promise<Response> {
  await response.body?.cancel();
  return reply(401, agentError("MCP_ACCOUNT_REFUSED"), "mcp");
}

/**
 * A built-in server's refusal on the MCP route. Its 401 is the API's own and
 * passes on as a 403: a 401 would send the worker's client after a login it
 * cannot finish. Where it failed, that is Werft's to say.
 */
export async function builtinRefusal(
  relayed: Response,
  route: { purpose: EgressPurpose; server?: string },
  reply: Reply,
): Promise<Response> {
  if (route.purpose !== "mcp") return relayed;
  if (relayed.status === 401) {
    return new Response(relayed.body, {
      status: 403,
      headers: relayed.headers,
    });
  }
  if (relayed.status < 500 || !isOwnServer(route) || toldIn(relayed)) {
    return relayed;
  }
  await relayed.body?.cancel();
  return reply(relayed.status, saidOf("unanswered", route, ""), "mcp");
}
