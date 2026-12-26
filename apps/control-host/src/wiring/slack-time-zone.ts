import { type Database, slackAskerOf, slackIdOfWaitAsker } from "@werft-ai/db";
import type {
  ConversationToolTurn,
  WaitAskerTimeZone,
} from "@werft-ai/platform";
import { agentSlackBotToken, type SlackTimeZoneApi } from "./chat-slack.ts";
import type { SecretStoreSource } from "./slack-api.ts";

export type SlackTimeZoneDeps = {
  db: Database;
  appStore: Parameters<typeof agentSlackBotToken>[0]["apps"];
  secrets: SecretStoreSource;
  slack: SlackTimeZoneApi;
  logger: { warn(message: string, fields: Record<string, unknown>): void };
};

/** The zone in the person's Slack profile; null when Slack does not say. */
async function profileTimeZone(
  deps: SlackTimeZoneDeps,
  { workspaceId, agentId }: { workspaceId: string; agentId: string },
  slackUserIdOf: () => Promise<string | null>,
  failed: { message: string; fields: Record<string, unknown> },
): Promise<string | null> {
  const slackUserId = await slackUserIdOf();
  if (slackUserId === null) return null;
  try {
    const token = await agentSlackBotToken(
      { apps: deps.appStore, secrets: deps.secrets() },
      workspaceId,
      agentId,
    );
    return token === null
      ? null
      : await deps.slack.timeZoneOf(token, slackUserId);
  } catch (error) {
    deps.logger.warn(failed.message, {
      ...failed.fields,
      error: error instanceof Error ? error.name : "error",
    });
    return null;
  }
}

/**
 * The time zone in the Slack profile of whoever a turn answers; null for a
 * turn no Slack message asked for, and when Slack does not say.
 */
export const slackTimeZoneOf =
  (deps: SlackTimeZoneDeps) =>
  (turn: ConversationToolTurn): Promise<string | null> =>
    profileTimeZone(deps, turn, () => slackAskerOf(deps.db, turn.turnId), {
      message: "Slack time zone not read for a routine",
      fields: { turn_id: turn.turnId },
    });

/** The same of the person a wait or a follow-up is for, by their linked Slack account. */
export const waitAskerTimeZoneOf =
  (deps: SlackTimeZoneDeps): WaitAskerTimeZone =>
  (asker) =>
    profileTimeZone(deps, asker, () => slackIdOfWaitAsker(deps.db, asker), {
      message: "Slack time zone not read for a wait or a reminder",
      fields: { agent_id: asker.agentId },
    });
