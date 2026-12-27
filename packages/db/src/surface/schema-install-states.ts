import {
  SLACK_APP_APPROVAL_RETURN_VALUES,
  type SlackAppApprovalReturn,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "../schema.ts";
import { bytea, sqlList } from "../schema-shared.ts";
import { slackApps } from "./schema.ts";

/**
 * Install links in flight: the sha256 of each OAuth `state`, never the
 * value, with who may complete it for which agent's app, or with no agent
 * for the workspace's own. A row is deleted when the link is completed,
 * whatever the outcome, or once it expired.
 */
export const slackInstallStates = pgTable(
  "slack_install_states",
  {
    stateHash: bytea("state_hash").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id"),
    slackAppId: uuid("slack_app_id")
      .notNull()
      .references(() => slackApps.id),
    actorUserId: uuid("actor_user_id").notNull(),
    teamId: text("team_id").notNull(),
    redirectUrl: text("redirect_url").notNull(),
    /** The screen an approval was started from; null for a first install. */
    returnTo: text("return_to").$type<SlackAppApprovalReturn>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("slack_install_states_expires_idx").on(table.expiresAt),
    check(
      "slack_install_states_return_to_check",
      sql`${table.returnTo} IS NULL OR ${table.returnTo} IN (${sql.raw(sqlList(SLACK_APP_APPROVAL_RETURN_VALUES))})`,
    ),
  ],
);
