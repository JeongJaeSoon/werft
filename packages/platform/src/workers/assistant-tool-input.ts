import {
  EGRESS_TOOL_INPUT_REQUIRED_REASON,
  WEB_READ_TOOL,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import type { McpEgressRequest } from "./mcp-egress/mcp-egress.ts";
import type { AssistantWebAddresses } from "./ports/web-addresses.ts";
import { mcpRefused, unanswerable } from "./worker-gateway-heartbeat.ts";

/**
 * Whatever the assistant puts into a tool is kept before it leaves. An
 * exchange under way kept its own when it began. The page reader judges the
 * address it is given, and tells it to no one.
 *
 * Refuses a call that does not say what goes into the tool, and gives back
 * what keeps it, to run once the call is granted.
 */
export function assistantToolInput(
  addresses: Pick<AssistantWebAddresses, "keepGiven"> | undefined,
  session: { sessionId: string; ofAssistant?: true },
  { given, regrant, rpc, server, toolInput }: McpEgressRequest,
): () => Promise<void> {
  const builtin = server === WERFT_MCP_SERVER;
  const puts =
    session.ofAssistant === true &&
    rpc.method === "tools/call" &&
    !(builtin && rpc.tool === WEB_READ_TOOL) &&
    !regrant;
  // One that cannot say is refused by the server's own route, which tells
  // of a proxy to be upgraded; the built-in one's has nothing to tell.
  if (puts && given === undefined && (toolInput === true || builtin)) {
    throw mcpRefused({
      kind: "refused",
      status: 403,
      code: "FORBIDDEN",
      message: "The call does not say what goes into the tool",
      reasonCode: EGRESS_TOOL_INPUT_REQUIRED_REASON,
    });
  }
  return async () => {
    // A workspace server's was kept with the call's receipt.
    if (!puts || given === undefined || !builtin) return;
    if (addresses === undefined) {
      throw unanswerable(
        "This gateway keeps no web addresses",
        "web_addresses_unserved",
      );
    }
    await addresses.keepGiven({ sessionId: session.sessionId, given });
  };
}
