import type { ConversationViewer } from "../../access-control/ports/conversation-access.ts";

/** An agent whose first day ended lately and that speaks first now. */
export type ShadowDayAgent = {
  agentId: string;
  name: string;
  startedAt: Date;
  endedAt: Date;
};

/** One message the agent would have answered, with where it was. */
export type ShadowDayExample = {
  channelId: string;
  ts: string;
  judgedAt: Date;
};

/** The agent's first day, in the conversations `viewer` may see. */
export type ShadowDaySeen = {
  workspaceId: string;
  agentId: string;
  startedAt: Date;
  endedAt: Date;
  viewer: ConversationViewer;
};

export interface ShadowDayResultStore {
  /** The database's clock. */
  now(): Promise<Date>;
  /**
   * The workspace's agents whose first day ended less than `withinMs` before
   * `now`, that speak first and are on, latest end first.
   */
  agents(input: {
    workspaceId: string;
    now: Date;
    withinMs: number;
  }): Promise<ShadowDayAgent[]>;
  /**
   * What the agent judged from `startedAt` up to, not including, `endedAt`:
   * the messages its judgments read, and how many judged `speak`.
   */
  tally(input: ShadowDaySeen): Promise<{ judged: number; wouldSpeak: number }>;
  /** The latest `speak` judgments of the same span, newest first. */
  examples(
    input: ShadowDaySeen & { limit: number },
  ): Promise<ShadowDayExample[]>;
}
