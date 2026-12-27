import type { StarterQuestion } from "@werft-ai/platform";
import { jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { slackApps } from "./schema.ts";

/**
 * The questions an agent's app offers whoever opens a direct message with it,
 * made of its public introduction alone, and how far Slack has them
 * (StarterQuestionStore). Introductions are kept as their md5.
 */
export const slackAppQuestions = pgTable("slack_app_questions", {
  slackAppId: uuid("slack_app_id")
    .primaryKey()
    .references(() => slackApps.id, { onDelete: "cascade" }),
  /** The introduction last tried, and when. */
  triedOf: text("tried_of").notNull(),
  triedAt: timestamp("tried_at", { withTimezone: true }).notNull(),
  /** The introduction `questions` were asked of; null before an answer. */
  madeOf: text("made_of"),
  /** Empty when nothing came of it. */
  questions: jsonb().$type<StarterQuestion[]>(),
  /** The introduction and the questions Slack last took, as one md5. */
  sent: text(),
});
