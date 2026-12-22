import {
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, catalogRepositories } from "../schema.ts";

// An open row is also the standing console notice. Clearing retains the
// previous commit until the next time the file enables Docker.
export const repositoryDockerNotices = pgTable(
  "repository_docker_notices",
  {
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => catalogRepositories.id, { onDelete: "cascade" }),
    configCommit: text("config_commit").notNull(),
    notifiedAt: timestamp("notified_at", { withTimezone: true }).notNull(),
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.repositoryId] })],
);
