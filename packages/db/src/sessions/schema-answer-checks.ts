import {
  ANSWER_CHECK_OUTCOME_VALUES,
  type AnswerCheckOutcome,
  type AnswerMismatch,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sqlLiterals } from "../sql-literals.ts";
import { sessions, turns } from "./schema.ts";

// What comparing a finished turn's answer with its own tool calls found, one
// row a turn that made a tool call. The row is written when an API server
// takes the turn, so no turn is checked twice, and `outcome` when the check
// ends. One whose server died in between keeps none.
export const answerChecks = pgTable(
  "answer_checks",
  {
    turnId: bigint("turn_id", { mode: "number" })
      .primaryKey()
      .references(() => turns.id),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    outcome: text().$type<AnswerCheckOutcome>(),
    // Short quotes of the answer or the request, secret-shaped values masked.
    mismatches: jsonb().$type<AnswerMismatch[]>().notNull().default([]),
    // What the model answered that was left out: a quote found nowhere, or a
    // tool call the turn did not make.
    discarded: integer().notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
  },
  (table) => [
    index("answer_checks_session_idx").on(table.sessionId),
    check(
      "answer_checks_outcome_check",
      sql`${table.outcome} IN (${sqlLiterals(ANSWER_CHECK_OUTCOME_VALUES)})`,
    ),
    check(
      "answer_checks_finished_check",
      sql`(${table.outcome} IS NULL) = (${table.checkedAt} IS NULL) AND (${table.outcome} IS NOT DISTINCT FROM 'differs') = (${table.mismatches} <> '[]'::jsonb)`,
    ),
  ],
);
