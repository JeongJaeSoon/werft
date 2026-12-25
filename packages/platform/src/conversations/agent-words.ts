import {
  conversationFreshTextExcess,
  conversationInstructions,
  conversationInstructionsRoom,
  type UserLocale,
} from "@werft-ai/contracts";
import { agentNameLine, LANGUAGE_NAMES } from "../agents/index.ts";

/** What a task of an agent may use past its own workspace. */
export type AgentReach = {
  /** How many repositories it may use on GitHub; zero for none. */
  repositories: number;
  /** The workspace's MCP servers it has on, by name. */
  servers: readonly string[];
};

/**
 * What a task started from a conversation can do. A conversation's turn has
 * none of those tools itself, so without this it offers what no task can end.
 */
export function taskReachText({ repositories, servers }: AgentReach): string {
  const names = [...servers].sort();
  return [
    "What a task you offer, propose or start works with:",
    "- a workspace of its own, where it reads and changes files and runs commands",
    repositories === 0
      ? "- no GitHub repository"
      : `- GitHub, for the ${repositories === 1 ? "one repository" : `${repositories} repositories`} you may use`,
    names.length === 0
      ? "- no MCP server of the workspace's"
      : `- the MCP servers ${names.map((name) => JSON.stringify(name)).join(", ")}`,
    "- its answer, which is posted in the Slack thread the task works in. It has no other way to post in Slack: not in the channel itself, another channel or a direct message, unless one of those servers does that",
    "Its goal and its end must be reachable with these. When the point is to tell people something, it ends once the task has answered in its thread.",
  ].join("\n");
}

/**
 * An agent's instructions as a new conversation session reads them first: its
 * name, its own text, the language its release fixed, what its tasks can use.
 * Its own text comes first when they are together too long for a turn.
 */
export function conversationAgentText(agent: {
  name: string;
  agentsMd: string;
  /** The language its release fixed; null when it follows the person. */
  language: UserLocale | null;
  reach: AgentReach;
}): string {
  const own = agent.agentsMd === "" ? [] : [agent.agentsMd];
  const named = [agentNameLine(agent.name), ...own];
  const whole = [
    ...named,
    ...(agent.language === null
      ? []
      : [
          `Write everything people read in ${LANGUAGE_NAMES[agent.language]}, whatever language they write in.`,
        ]),
    taskReachText(agent.reach),
  ];
  return (
    [whole, named]
      .map((parts) => parts.join("\n\n"))
      .find(
        (text) =>
          conversationFreshTextExcess(
            conversationInstructions(text),
            conversationInstructionsRoom(text),
          ) <= 0,
      ) ?? agent.agentsMd
  );
}
