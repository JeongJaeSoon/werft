import {
  foreignKey,
  index,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { egressAllowRequestAgents } from "./schema-egress-records.ts";

// Whoever asked for the same address for the same agent after its first
// asker, who is on the ask itself: its answer is told to all of them.
export const egressAllowRequestCoAskers = pgTable(
  "egress_allow_request_co_askers",
  {
    requestId: uuid("request_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    userId: uuid("user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.requestId, table.agentId, table.userId] }),
    index("egress_allow_request_co_askers_user_idx").on(
      table.workspaceId,
      table.userId,
    ),
    // An ask cancelled apart from other agents' moves to a request of its own.
    foreignKey({
      name: "egress_allow_request_co_askers_ask_fk",
      columns: [table.requestId, table.agentId],
      foreignColumns: [
        egressAllowRequestAgents.requestId,
        egressAllowRequestAgents.agentId,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
  ],
);
