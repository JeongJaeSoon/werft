import type { SlackNoticeName, UserLocale } from "@werft-ai/contracts";
import type { Notice } from "@werft-ai/contracts/notices";

export type SurfacePersonNotice = {
  /** The person it is to. */
  to: string;
  /** Kept with ids alone: a claim fills in what they are called then. */
  said: Notice;
  /** From here on, what is put in for the post as it is sent. */
  workspace?: string;
  /** The Slack accounts of the people it names, by their ids. */
  accounts?: Readonly<Record<string, string>>;
  /** The console its link opens; without it, the post has none. */
  origin?: string;
};

export type SurfaceApprovalCalls = {
  people: {
    user_id: string;
    slack_user_id: string;
    name: string;
    as: "requester" | "agent_admin";
    /** The direct message that calls them where the thread does not. */
    dm: {
      tells: SlackNoticeName;
      text: string;
      person_notice?: SurfacePersonNotice;
      locale: UserLocale;
    };
  }[];
  /** The private channels the work is kept to; empty for none. */
  kept_to: { agent_id: string; channel_id: string }[];
};
