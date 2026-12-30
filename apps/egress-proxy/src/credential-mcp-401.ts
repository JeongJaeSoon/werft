import { agentError } from "@werft-ai/contracts/agent-error";
import type { Reply } from "./credential-replies.ts";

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
 * A built-in server's 401 is the API's own and passes on as a 403: a 401 would
 * send the worker's client after a login it cannot finish.
 */
export function builtinRefusal(relayed: Response): Response {
  return relayed.status === 401
    ? new Response(relayed.body, { status: 403, headers: relayed.headers })
    : relayed;
}
