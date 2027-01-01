import type { SurfaceOutboxKind } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { TURN_OF_POST } from "./input-texts.ts";

// Whose words the agent's own posts in Slack hold, so that whoever reads one is
// told what its writer was. Every kind of post says here where that is kept:
// one that does not say so does not compile.

/** The id the key of the outbox row `o` has after `prefix`. */
const idAfter = (prefix: string): SQL =>
  sql`substring(o.dedupe_key FROM ${sql.raw(
    `'^(?:${prefix}):([0-9a-f-]{36})(?::|$)'`,
  )})::uuid`;

/**
 * `row`: the session or the conversation turn the row itself names, in a column
 * or its key. `werft`: words of Werft's or a person's; one that does name such
 * a writer is read as `row` still. Else a statement of the rows (session, turn,
 * routine) that wrote the outbox rows `o` of the kind, with no WHERE.
 */
export const POST_WRITERS: Record<SurfaceOutboxKind, "row" | "werft" | SQL> = {
  instruction: "row",
  reply: "row",
  notice: "row",
  failure_notice: "row",
  input_notice: "row",
  welcome: "row",
  action_notice: "row",
  model_notice: "werft",
  input_mirror: "row",
  channel_notice: "werft",
  progress: "row",
  reaction: "row",
  conversation_reply: "row",
  emergency_stop_notice: "werft",
  approval_dm: "row",
  task_proposal: "row",
  // It names the routine, by its button or by the run it is of, or has the note
  // of a look back, which the turn that set it wrote.
  routine_notice: sql`
    SELECT NULL, set_it.armed_turn_id::text, named.id FROM o
    LEFT JOIN conversation_follow_ups set_it ON set_it.id = coalesce(
      (o.body ->> 'stop_follow_up_id')::uuid, ${idAfter("follow-up-stopped")})
    LEFT JOIN routine_runs run
      ON run.id = ${idAfter("routine-(?:run|run-down|run-held|paused)")}
    CROSS JOIN LATERAL (VALUES (run.routine_id::text),
      (o.body ->> 'routine_id'), (o.body ->> 'resume_routine_id')) AS named(id)`,
  routine_proposal: "row",
  channel_introduction: "row",
  publish_notice: "werft",
  channel_scope_notice: "werft",
  agent_admin_dm: "werft",
  listen_change: "werft",
  publish_dm: "werft",
  // The session of the look-around's run wrote what its list says; the line of
  // places it could not read is Werft's, and names the routine alone.
  look_around_post: sql`
    SELECT CASE WHEN starts_with(o.dedupe_key, 'look_around_post:')
      THEN run.session_id::text END, NULL, run.routine_id::text
    FROM o JOIN routine_runs run
      ON run.id = ${idAfter("look_around_post|look_around_unread")}`,
  look_around_proposal: sql`
    SELECT run.session_id::text, NULL, run.routine_id::text
    FROM o JOIN task_proposals p ON p.id = ${idAfter("look_around_proposal")}
    JOIN routine_runs run ON run.id = p.routine_run_id`,
  budget_notice: "werft",
  finish_dm: "row",
  thread_post: "row",
  // Its words are the giver's, and those of the sessions it shows.
  handoff_line: sql`
    SELECT said.id::text, line.giver_turn_id::text, NULL
    FROM o JOIN handoff_lines line ON line.id = ${idAfter("handoff_line")}
    CROSS JOIN LATERAL unnest(line.giver_session_id || line.shown) AS said(id)`,
  file_post: "row",
};

/** The rows (session_id, turn_id, routine_id) that wrote the outbox rows `o`. */
export const writersOfPosts = (): SQL =>
  sql.join(
    [
      sql`SELECT o.session_id::text AS session_id, ${TURN_OF_POST} AS turn_id,
        NULL AS routine_id FROM o`,
      sql`SELECT NULL, o.conversation_turn_id::text, NULL FROM o`,
      ...Object.entries(POST_WRITERS).flatMap(([kind, writers]) =>
        typeof writers === "string"
          ? []
          : [sql`${writers} WHERE o.kind = ${kind}`],
      ),
    ],
    sql` UNION `,
  );
