import type { SlackNoticeName, UserLocale } from "@werft-ai/contracts";
import type { SurfaceOutboxKindRows } from "./kind.ts";

export const approvalKinds = {
  /** A request the session waits on, with the buttons that settle it. */
  input_notice: {
    send: "decision",
    aiLabelled: true,
    look: "answer",
    from: "werft",
    underStop: "ends",
  },
  /**
   * A parked turn's approval wait told to one approver in their direct message
   * with the agent (`channelId` is their Slack user id, `threadTs` ""), with a
   * link to the session. Sent only while the turn's group is open, its session
   * paused waiting on it, and that person may still answer it.
   */
  approval_dm: {
    send: "notify",
    aiLabelled: true,
    look: "notice",
    underStop: "ends",
  },
} as const satisfies SurfaceOutboxKindRows;

export type ApprovalBody = {
  /**
   * On an `approval_dm`: whether its person was told as the requester or as
   * one of the agent's managers, which is checked again before it goes.
   */
  approver_as?: "requester" | "agent_admin";
  /**
   * On an `approval_dm` or `agent_admin_dm` about work of private channels: the
   * sender asks Slack before it goes and sends only to a member of every one.
   * Without it, no such message about work of a private channel goes.
   */
  member_of?: {
    user_id: string;
    channels: { agent_id: string; channel_id: string }[];
  };
  /**
   * On a thread's line or a direct message calling people to a request: once
   * the request takes no answer any more, the line goes and the message says so.
   */
  called?: true;
  /**
   * On a thread's line about a request that never got to its thread: those it
   * was for were turned to in direct messages.
   */
  moved_to_dm?: true;
  /** On such a line: who it calls (`approvalCallReach`), read as it is sent. */
  calls?: SurfaceApprovalCalls;
  /**
   * On such a direct message: the channel of the work, which it opens with
   * while Slack says the channel is public.
   */
  called_in?: string;
};

export type SurfaceApprovalCalls = {
  people: {
    user_id: string;
    slack_user_id: string;
    name: string;
    as: "requester" | "agent_admin";
    /** The direct message that calls them where the thread does not. */
    dm: { tells: SlackNoticeName; text: string; locale: UserLocale };
  }[];
  /** The private channels the work is kept to; empty for none. */
  kept_to: { agent_id: string; channel_id: string }[];
};
