import {
  CONVERSATION_REPOSITORY_READ_TOOL_VALUES,
  type ConversationRepositoryReadTool,
  REPOSITORY_READ_OUTCOME_VALUES,
  type RepositoryReadOutcome,
} from "@werft-ai/contracts/repository-reads";
import { sql } from "drizzle-orm";
import { bigint, check, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { sqlList } from "../schema-shared.ts";

// Counts span all agents and survive deletion, so a tally only grows.
export const conversationRepositoryReadTallies = pgTable(
  "conversation_repository_read_tallies",
  {
    tool: text().$type<ConversationRepositoryReadTool>().notNull(),
    outcome: text().$type<RepositoryReadOutcome>().notNull(),
    count: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "conversation_repository_read_tallies_pk",
      columns: [table.tool, table.outcome],
    }),
    check(
      "conversation_repository_read_tallies_tool_check",
      sql`${table.tool} IN (${sql.raw(sqlList(CONVERSATION_REPOSITORY_READ_TOOL_VALUES))})`,
    ),
    check(
      "conversation_repository_read_tallies_outcome_check",
      sql`${table.outcome} IN (${sql.raw(sqlList(REPOSITORY_READ_OUTCOME_VALUES))})`,
    ),
    check(
      "conversation_repository_read_tallies_count_check",
      sql`${table.count} > 0`,
    ),
  ],
);
