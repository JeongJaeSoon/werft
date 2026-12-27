import {
  LOOK_AROUND_MARK_KINDS,
  type LookAroundMarkKind,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  check,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { catalogRepositories, workspaces } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";

/**
 * The last mark of change the api role read of a repository a look-around
 * routine watches. The slack role, which holds no GitHub credential, compares
 * it with the one the routine's last run kept.
 */
export const lookAroundMarks = pgTable(
  "look_around_marks",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => catalogRepositories.id, { onDelete: "cascade" }),
    kind: text().$type<LookAroundMarkKind>().notNull(),
    /** Null: the last read failed. */
    mark: text(),
    /** When a replica last took the read, whether or not it finished. */
    askedAt: timestamp("asked_at", { withTimezone: true }).notNull(),
    /** When a read last finished, failed or not; null before one did. */
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: "look_around_marks_pkey",
      columns: [table.workspaceId, table.repositoryId, table.kind],
    }),
    check(
      "look_around_marks_kind_check",
      sql`${table.kind} IN (${sqlLiterals(LOOK_AROUND_MARK_KINDS)})`,
    ),
    check(
      "look_around_marks_read_check",
      sql`${table.mark} IS NULL OR ${table.readAt} IS NOT NULL`,
    ),
  ],
);
