import { agentError } from "@werft-ai/contracts/agent-error";
import { z } from "zod";
import type {
  AccountNeedStore,
  Connects,
} from "../../ports/account-need-store.ts";
import {
  errorResult,
  type WerftMcpPart,
  type WerftMcpToolResult,
  werftTool,
} from "../part.ts";

export const OWN_ACCOUNT_TOOL = "needs_own_account";
export const CONNECTION_TOOL = "needs_connection";

const CONNECTION_DESCRIPTION = [
  "Use this when what the person asked for needs an MCP server that is set up for you but not connected, so you have none of its tools here. Call it before you say that you cannot reach something, and only when the work stops without that server.",
  "Call it without `server` to see which ones, then again with the one you need. Werft then tells the person privately, and says here whether it goes on with this work by itself once the server is connected.",
].join("\n\n");

const CONNECTS: Record<Connects, string> = {
  asker:
    "the person who asked has to connect their own account, under My account",
  manager:
    "an agent manager has to connect an account for you, on this agent's MCP servers tab; an account of the person who asked does not help",
};

const waits = (connects: Connects) =>
  `Noted. Werft tells the person privately how to have it connected, and goes on with this work when it is, within a day. Finish the turn: give them what you could do, and say in one short line, in their language, that the rest waits for a connection and who makes it: ${CONNECTS[connects]}. Do not tell them to ask again, and in a channel do not name the server.`;

const askedAgain = (connects: Connects) =>
  `Noted. Werft tells the person privately that it is not connected. This work does not go on by itself once it is. Finish the turn: give them what you could do, and say in one short line, in their language, that the rest needs a connection, who makes it (${CONNECTS[connects]}), and that they can ask again then. In a channel do not name the server.`;

const DESCRIPTION = [
  "Use this when what the person asked for needs a service you have no tools for here, such as their calendar, mail, notes or documents. Some MCP servers can be used here only with the account of the person asking. Call it before you say that you cannot reach something of theirs or did not find it, and also when they ask for the same thing again.",
  "Call it without `server` to see which ones, then again with the one you need. After this turn Werft asks that person privately, does the work with their account and shows them the answer. Do not call it for work you can do with the tools you have.",
  "Others read your answer here too: everyone in the channel, or whoever the session is shared with. Never name the service there, and say that an account, a connection or a confirmation is needed only when this tool tells you to: Werft tells them whom it waits for.",
].join("\n\n");

// What the model is told. The same whether or not the person has connected an
// account, and whatever they chose before: the thread reads the answer.
const NOTED =
  "Noted. Werft takes it up with the person privately after this turn, and their answer comes separately.";
const FINISH = {
  rest: "Now finish the turn: answer only the other part of what they asked, and say nothing of this part.",
  alone:
    "Now finish the turn with one short line, in their language, that this goes on separately. Werft tells those who read this whom it waits for.",
};
// Where someone from outside the company may read the answer, or nobody knows
// who does: that much may be said there, and never which service it is.
const FINISH_OUTSIDE = {
  rest: "Now finish the turn: answer the other part of what they asked, and",
  alone: "Now finish the turn:",
};
const SAY_OUTSIDE =
  "say in one short line, in their language, that the rest needs an account connection and that they have been sent the guidance privately. People from outside the company may read this: do not name or hint at the service, even if they named it themselves.";
const SLACK_UNLINKED =
  "Not asked: this session answers in a Slack channel too, and the person asking has not linked their Slack account, so they cannot be asked to use an account of their own here. Nothing goes on by itself. Finish the turn: give them what you could do, and say in one short line, in their language, that the rest needs an account of their own, that they have to link their Slack account first, in Werft under My account, and that they can ask again then. Others read this: do not name or hint at the service.";
// What a session's events know the list by, to leave it out. It is given
// without structured content, which an engine keeps in place of the text.
export const OWN_ACCOUNT_SERVERS_LISTED =
  "MCP servers usable here only with the account of the person asking:";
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
 * The tools a turn says with that the work needs an account it has none of.
 * Where others read the answer, in a channel's thread or on the web, one of
 * the person who asked; anywhere in Slack, a server nobody connected. An
 * engine reads its tools once, before its first turn begins, so they are
 * given to every session that may come to need them; who asked the turn, who
 * reads it and which servers it lacks is judged at each call.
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
            other_part: z
              .boolean()
              .default(false)
              .describe(
                "With `server`: true only when they also asked for something else that your answer gives them. Left out, your answer is not shown.",
              ),
          }),
          async call({ server, other_part: answeredRest }, call) {
            if (server !== undefined) {
              const noted = await deps.needs.note({
                ...call,
                server,
                answeredRest,
              });
              if (noted === false) return errorResult(NOT_ONE_OF_THEM);
              if (noted === "slack_unlinked") return said(SLACK_UNLINKED);
              const part = answeredRest ? "rest" : "alone";
              return said(
                noted.insideOnly
                  ? `${NOTED} ${FINISH[part]}`
                  : `${NOTED} ${FINISH_OUTSIDE[part]} ${SAY_OUTSIDE}`,
              );
            }
            const names = await deps.needs.servers(call);
            return names.length === 0
              ? said(NONE)
              : said(`${OWN_ACCOUNT_SERVERS_LISTED} ${names.join(", ")}`);
          },
        }),
        writes: true,
        availableTo: ({ sessionId }) => deps.needs.inChannelThread(sessionId),
      },
      {
        ...werftTool({
          name: CONNECTION_TOOL,
          description: CONNECTION_DESCRIPTION,
          input: z.strictObject({
            server: z
              .string()
              .min(1)
              .max(64)
              .optional()
              .describe(
                "The name of the one MCP server the work stops without, from the list this returns without it.",
              ),
          }),
          async call({ server }, call) {
            if (server !== undefined) {
              const noted = await deps.needs.waitFor({ ...call, server });
              return noted === false
                ? errorResult(NOT_ONE_OF_THEM)
                : said((noted.goesOn ? waits : askedAgain)(noted.connects));
            }
            const servers = (await deps.needs.unconnected(call)).map(
              ({ name, connects }) => ({ name, needs: CONNECTS[connects] }),
            );
            return servers.length === 0
              ? said("This turn waits for no connection of an MCP server.")
              : {
                  ...said(
                    `MCP servers not connected:\n${servers.map(({ name, needs }) => `- ${name}: ${needs}`).join("\n")}`,
                  ),
                  structuredContent: { servers },
                };
          },
        }),
        writes: true,
        availableTo: ({ sessionId }) => deps.needs.inSlack(sessionId),
      },
    ],
  };
}
