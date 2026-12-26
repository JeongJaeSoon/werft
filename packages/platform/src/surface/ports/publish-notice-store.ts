import type { UserLocale } from "@werft-ai/contracts";
import type { SurfaceOutboxEntry } from "../../ports/surface-outbox-store.ts";

/**
 * A published agent whose publish notice is still owed: its team named a Slack
 * channel for it, and its own Slack app is installed. Everything the card says
 * and everything the send needs, read at one time.
 */
export type PublishNoticeTarget = {
  workspaceId: string;
  agentId: string;
  agentName: string;
  /** The agent's own one-line description; null when it has none. */
  agentSummary: string | null;
  /** Its app hears an emoji put on a message. */
  emoji: boolean;
  /** Who published it, by their Werft name; null when no one is known. */
  publisherName: string | null;
  teamId: string;
  teamName: string;
  /** The channel the team named. */
  channelId: string;
  /** The agent's Slack app (its row id) and the install it posts through. */
  appId: string;
  installationId: string;
  /** The Slack team of the install. */
  slackTeamId: string;
  /** The card's fixed language, else the publisher's, else the default. */
  locale: UserLocale;
};

/** The key of an agent's one publish notice, whatever channel it goes to. */
export const publishNoticeKey = (agentId: string) =>
  `publish-notice:${agentId.toLowerCase()}`;

/** Why the notice waits on the channel, where a person can act on it. */
export type PublishNoticeHold = "invite_needed";

/**
 * The agents whose publish notice is owed, and the mark of why one waits.
 * What is owed is read from the database alone: a published agent of a team
 * with a channel, with its app installed, and no notice sent for it.
 */
export type PublishNoticeStore = {
  /**
   * Up to `limit` such agents in id order after `after` (the first page when
   * null): the agent must be live and published, and its team's channel set.
   */
  due(limit: number, after: string | null): Promise<PublishNoticeTarget[]>;
  /**
   * Puts the notice's row in the outbox, unless the agent's notice is not
   * owed any more when the check is made under the app's lock: a row stands
   * under its key (`duplicate`), or a channel introduction carries it
   * (`carried`) and that row is not `failed` or `voided_by_delete`. The
   * introduction that would carry it takes the same lock, so of the two only
   * one puts the card up.
   */
  enqueueAtomic(
    entry: SurfaceOutboxEntry,
  ): Promise<"enqueued" | "duplicate" | "carried">;
  /**
   * Marks that the agent's app cannot post in `channelId` until it is invited
   * (the mark the agent list shows), or with null takes the mark off. A mark
   * for a channel other than the team's now is no mark.
   */
  hold(
    appId: string,
    channelId: string,
    hold: PublishNoticeHold | null,
  ): Promise<void>;
};
