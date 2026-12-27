import type { UserLocale } from "@werft-ai/contracts";

/**
 * A published agent whose first publisher is still owed the direct message
 * that says so: its own Slack app is installed in the Slack team the
 * publisher's account is linked in. Everything the card says and the send
 * needs, read at one time.
 */
export type PublishDmTarget = {
  workspaceId: string;
  agentId: string;
  agentName: string;
  /** The agent's own one-line description; null when it has none. */
  agentSummary: string | null;
  /** Its app hears an emoji put on a message. */
  emoji: boolean;
  teamName: string;
  /** The agent's Slack app (its row id) and the install it posts through. */
  appId: string;
  installationId: string;
  /** The publisher's Slack user id in that install's team. */
  slackUserId: string;
  /** The card's fixed language, else the publisher's, else the default. */
  locale: UserLocale;
};

/** The key of an agent's one publish DM, whoever is told. */
export const publishDmKey = (agentId: string) =>
  `publish-dm:${agentId.toLowerCase()}`;

/** How long after its first publish an agent's publisher can still be told. */
export const PUBLISH_DM_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The publish DMs that are owed, read from the database alone: the person who
 * first published a live, published agent (not whoever saved it last), once
 * per agent, until `PUBLISH_DM_WINDOW_MS` after that first publish.
 */
export type PublishDmStore = {
  /** Up to `limit` such agents in id order after `after` (the first page when null). */
  due(
    limit: number,
    after: string | null,
    now: Date,
  ): Promise<PublishDmTarget[]>;
};
