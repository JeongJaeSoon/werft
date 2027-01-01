import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agents, users, workspaces } from "../schema.ts";

// What owners wrote for auto mode, kept as written. A rule with no agent is
// the workspace's own, for every agent in it.
export const autoModeAllowRules = pgTable(
  "auto_mode_allow_rules",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").references(() => agents.id, {
      onDelete: "cascade",
    }),
    text: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    updatedBy: uuid("updated_by")
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    index("auto_mode_allow_rules_place_idx").on(
      table.workspaceId,
      table.agentId,
    ),
  ],
);
