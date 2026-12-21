/** An agent whose home channel may still be owed its welcome. */
export type WelcomeDueTarget = {
  workspaceId: string;
  agentId: string;
  installationId: string;
  /** The Slack team of the install. */
  slackTeamId: string;
};

/**
 * The agents whose home channel may be owed a welcome, read from the database
 * alone: a live agent with a release, whose ready home the bot is in, and no
 * welcome row under the home's key. The welcome itself decides the rest.
 */
export type WelcomeDueStore = {
  /** Up to `limit` such agents in id order after `after` (the first page when null). */
  due(limit: number, after: string | null): Promise<WelcomeDueTarget[]>;
};
