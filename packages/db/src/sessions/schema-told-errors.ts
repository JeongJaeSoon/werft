import type { AgentError } from "@werft-ai/contracts/agent-error";
import { sql } from "drizzle-orm";
import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea } from "../schema-shared.ts";
import { sessions } from "./schema.ts";
import { attempts } from "./schema-executions.ts";

/**
 * What Werft stopped in a session, as its agent was told of it: one row for
 * an error however often it came, with the attempt and the time of the last.
 * For the agent alone, to go on by; the audit tables hold what happened. Its
 * words go with the session's.
 */
export const toldErrors = pgTable(
  "told_errors",
  {
    id: uuid().primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    /** Of its code, its message and what it is about. */
    digest: bytea().notNull(),
    error: jsonb().$type<AgentError>().notNull(),
    names: text().array().notNull().default(sql`'{}'`),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("told_errors_session_idx").on(table.sessionId, table.digest),
    index("told_errors_attempt_idx").on(table.attemptId, table.at),
  ],
);
