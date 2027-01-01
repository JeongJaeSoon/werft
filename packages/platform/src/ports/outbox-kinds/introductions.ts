import type { TaskProposalId } from "@werft-ai/contracts";
import type { SurfaceOutboxKindRows } from "./kind.ts";

export const introductionKinds = {
  /**
   * A deployment's one message in the agent's home channel, outside any thread
   * (`threadTs` is "").
   */
  welcome: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "agent",
    underStop: "ends",
  },
  /**
   * The agent's one introduction to a channel a person invited it to, the
   * effect of its turn's "introduce" decision, with no session: its turn
   * (`conversationTurnId`) names it, keyed once per turn. It goes at the top of
   * the channel (`threadTs` ""), and its post's ts becomes its topic's thread.
   * Ends with the AI line.
   */
  channel_introduction: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "agent",
    underStop: "ends",
  },
  /**
   * The one card telling the team that manages an agent, in the channel the
   * team named for it, that the agent is published: with no session, at the top
   * of the channel (`threadTs` ""), keyed once per agent (`publishNoticeKey`).
   * Ends with the AI line.
   */
  publish_notice: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "werft",
    underStop: "ends",
  },
  /**
   * The card telling the person who first published an agent that it is
   * published, in their direct message with the agent (`channelId` is their
   * Slack user id, `threadTs` ""), with no session. Keyed once per agent
   * (`publishDmKey`). Ends with the AI line.
   */
  publish_dm: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "werft",
    underStop: "ends",
  },
} as const satisfies SurfaceOutboxKindRows;

export type IntroductionBody = {
  /**
   * On a `channel_introduction`: the tasks it offers, each with the proposal
   * its [Start] names, in the order they were offered. The proposals are
   * written once the post has its ts; `text` is the agent's words above them.
   */
  proposals?: { proposal_id: TaskProposalId; title: string; goal: string }[];
  /** On a `channel_introduction`: the line the card ends with, if it owes one. */
  notice?: string;
  /**
   * On a `channel_introduction` that carries the agent's publish notice, in
   * the channel its team named: what the card's publish part says, which the
   * card draws above and below the agent's words and tasks.
   */
  publish?: {
    agent_name: string;
    agent_summary: string | null;
    /** The agent's app hears an emoji put on a message. */
    emoji?: true;
    publisher_name: string | null;
    team_name: string;
  };
};
