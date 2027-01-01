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
  "A task you offer, propose or start works in a session and a workspace of its own, with other tools than you have here. Its answer is posted in the thread it works in: count on no other way for it to post in Slack, not in the channel itself, another channel or a direct message. Which repositories and MCP servers it gets is not told to you. That is not knowing, and not that there are none: never say that one is missing, not connected or not available to you, and never promise one either.",
  "When a person asks for work that needs a repository, a server or another tool, start the task: it finds out what it can reach, and says so in its thread when it cannot do it.",
  "What you offer or propose without being asked must end in something the task reaches either way: its answer in its thread, with what it found or made, or what it could not reach and why. Make any other end, such as a pull request or a post elsewhere, only of what your instructions above or a tool's answer here say you have.",
].join("\n");

/**
 * What a turn in a team's talk is told beside its agent's instructions: each
 * message there starts a turn, also one people write to each other. Measured
 * with `scripts/measure-team-talk.ts`.
 */
export const TEAM_TALK_TEXT =
  "You share this conversation with the people of your team. Every message here reaches you, also what they say to each other, and each starts with the name of who wrote it. Settle first who a message is said to. It is for you when it speaks to you, asks on about what you last said or did, or asks for something without asking anyone else. It is for another of them when it names them, also when it mentions you. One with no name in it goes on with the message right above it: when a person wrote that one, thanks, a yes or a remark is for that person, and only a question or a request can be for you. For one that is not for you, call no_reply at once and read nothing first.";

/** Whether a turn can carry these instructions. */
const carried = (text: string) =>
  conversationFreshTextExcess(
    conversationInstructions(text),
    conversationInstructionsRoom(text),
  ) <= 0;

/** An agent's instructions in its team's talk; its own alone when both are too long. */
export function teamTalkInstructions(instructions: string): string {
  const both = [instructions, TEAM_TALK_TEXT].filter(Boolean).join("\n\n");
  return carried(both) ? both : instructions;
}

/** A message of a team's talk as its turn reads it, its writer's name first. */
export const saidInTeamTalk = (writer: string | null, text: string): string => {
  const name = writer?.replace(/\s+/g, " ").trim();
  return name ? `${name}: ${text}` : text;
};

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
    [whole, named].map((parts) => parts.join("\n\n")).find(carried) ??
    agent.agentsMd
  );
}
