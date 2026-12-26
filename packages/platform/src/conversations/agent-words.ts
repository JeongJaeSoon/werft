import {
  conversationFreshTextExcess,
  conversationInstructions,
  conversationInstructionsRoom,
  type UserLocale,
} from "@werft-ai/contracts";
import { agentNameLine, LANGUAGE_NAMES } from "../agents/index.ts";

/**
 * What holds of every task started from a conversation. A conversation's turn
 * has none of a task's tools itself, so without this it offers what no task
 * can end. It names no repository or server, nor how many there are: what a
 * session gets is settled as it starts, by who starts it and where.
 */
export const TASK_REACH_TEXT = [
  "A task you offer, propose or start does its work in a session of its own, with other tools than you have here:",
  "- It has a workspace of its own to work in.",
  "- Its answer is posted in the thread it works in. Do not count on any other way for it to post in Slack: not in the channel itself, another channel or a direct message.",
  "- Which repositories and MCP servers it gets is not told to you. That is not knowing, and not that there are none: never say that one is missing, not connected or not available to you, and never promise one either.",
  "When a person asks for work that needs a repository, a server or another tool, start the task: it finds out what it can reach, and says so in its thread when it cannot do it.",
  "What you offer or propose without being asked may need one of them too, but its end must be one the task reaches either way: its answer in its thread, with what it found or made, or what it could not reach and why. Make any other end, such as a pull request or a post elsewhere, only of what your instructions above or a tool's answer here say you have.",
].join("\n");

/**
 * An agent's instructions as a new conversation session reads them first: its
 * name, its own text, the language its release fixed, what holds of its tasks.
 * Its own text comes first when they are together too long for a turn.
 */
export function conversationAgentText(agent: {
  name: string;
  agentsMd: string;
  /** The language its release fixed; null when it follows the person. */
  language: UserLocale | null;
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
    TASK_REACH_TEXT,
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
