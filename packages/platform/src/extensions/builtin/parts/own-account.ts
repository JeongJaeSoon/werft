import { agentError } from "@werft-ai/contracts/agent-error";
import { z } from "zod";
import type { AccountNeedStore } from "../../ports/account-need-store.ts";
import {
  errorResult,
  type WerftMcpPart,
  type WerftMcpToolResult,
  werftTool,
} from "../part.ts";

export const OWN_ACCOUNT_TOOL = "needs_own_account";

const DESCRIPTION = [
  "Use this when what the person asked for needs a service you have no tools for here, such as their calendar or mail. Some MCP servers can be used in this channel only with the account of the person asking.",
  "Call it without `server` to see which ones, then again with the one you need. After this turn Werft asks that person privately. Do not call it for work you can do with the tools you have.",
  "In your answer, name only the service you needed, never the others, and do not say whether the person has connected an account.",
].join("\n\n");

// What the model is told. The same whether or not the person has connected an
// account, and whatever they chose before: the thread reads the answer.
const NOTED =
  "Noted. Werft takes it up with the person privately after this turn. Now finish the turn: say in one line that you cannot see it from this channel, and do not promise a result.";
const NONE = "No MCP server can be used that way in this turn.";
const NOT_ONE_OF_THEM = agentError("NOT_FOUND", {
  fill: {
    what: "MCP server of that name on the list this tool gives without `server`",
  },
});

const said = (text: string): WerftMcpToolResult => ({
  content: [{ type: "text", text }],
});

/**
 * The tool a turn in a channel's thread says with that the work needs an
 * account of the person who asked. A session answering in no channel finds
 * no such tool; whether a person asked this turn is judged at each call.
 */
export function ownAccountPart(deps: {
  needs: AccountNeedStore;
}): WerftMcpPart {
  return {
    tools: [
      {
        ...werftTool({
          name: OWN_ACCOUNT_TOOL,
          description: DESCRIPTION,
          input: z.strictObject({
            server: z
              .string()
              .min(1)
              .max(64)
              .optional()
              .describe(
                "The name of the one MCP server the work needs, from the list this returns without it.",
              ),
          }),
          async call({ server }, call) {
            if (server !== undefined) {
              return (await deps.needs.note({ ...call, server }))
                ? said(NOTED)
                : errorResult(NOT_ONE_OF_THEM);
            }
            const names = await deps.needs.servers(call);
            return names.length === 0
              ? said(NONE)
              : {
                  ...said(
                    `MCP servers usable here only with the account of the person asking: ${names.join(", ")}`,
                  ),
                  structuredContent: { servers: names },
                };
          },
        }),
        writes: true,
        availableTo: ({ sessionId }) => deps.needs.inChannelThread(sessionId),
      },
    ],
  };
}
