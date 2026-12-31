import {
  SLACK_ASSISTANT_SETTING,
  SLACK_FEATURES,
  type SlackFeature,
  slackAppCan,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { agentsWithChannelSearch, assistantsAmong } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { textArrayLiteral } from "../schema-shared.ts";

/**
 * `slackAppCan` for a query: whether the grant in `botScopes`, a
 * `slack_apps.bot_scopes` that may be null, holds all the feature needs.
 */
export function slackAppCanSql(botScopes: SQL, feature: SlackFeature): SQL {
  // Held, a feature stays off whatever was granted.
  if (!slackAppCan({ botScopes: feature.scopes }, feature)) return sql`false`;
  return sql`COALESCE(${botScopes} @> ${textArrayLiteral(feature.scopes)}, false)`;
}

/**
 * The `setting`s of `SLACK_FEATURES` that are on for each of the agents, or
 * that it is the assistant: what decides, beside its grant, which permissions
 * its Slack app is asked to hold.
 */
export async function slackFeatureSettings(
  db: Database,
  agentIds: readonly string[],
): Promise<(agentId: string | null) => readonly string[]> {
  const searching = new Set(await agentsWithChannelSearch(db, agentIds));
  const assistants = new Set(await assistantsAmong(db, agentIds));
  return (agentId) => {
    if (agentId === null) return [];
    if (assistants.has(agentId)) return [SLACK_ASSISTANT_SETTING];
    return searching.has(agentId)
      ? [SLACK_FEATURES.channel_search.setting]
      : [];
  };
}
