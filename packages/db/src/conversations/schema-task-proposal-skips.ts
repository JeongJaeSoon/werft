import type { TaskProposalId } from "@werft-ai/contracts";
import {
  foreignKey,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "../schema.ts";
import { taskProposals } from "./schema-task-proposals.ts";

/**
 * A person passed over an open task proposal in their own inbox. The
 * proposal, its Slack card and everyone else's list stay as they are. Goes
 * with its proposal.
 */
export const taskProposalSkips = pgTable(
  "task_proposal_skips",
  {
    proposalId: uuid("proposal_id").$type<TaskProposalId>().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    userId: uuid("user_id").notNull(),
    skippedAt: timestamp("skipped_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "task_proposal_skips_pkey",
      columns: [table.proposalId, table.userId],
    }),
    foreignKey({
      name: "task_proposal_skips_proposal_fk",
      columns: [table.proposalId],
      foreignColumns: [taskProposals.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_proposal_skips_user_fk",
      columns: [table.userId],
      foreignColumns: [users.id],
    }),
  ],
);
