import { type SlackFeature, slackAppCan } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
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
