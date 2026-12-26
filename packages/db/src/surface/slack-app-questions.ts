import type {
  IntroducedApp,
  StarterQuestion,
  StarterQuestionStore,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { workspaceStopped } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** How long one that did not come up to date waits for its next try. */
const TRY_AGAIN = sql`interval '1 hour'`;

const trimmed = (text: SQL) => sql`btrim(${text}, E' \\t\\r\\n')`;

/**
 * What people read of an agent before they use it: its card's role, else its
 * description. Empty when it has neither.
 */
export const introductionOf = (card: SQL, description: SQL): SQL<string> =>
  sql<string>`COALESCE(NULLIF(${trimmed(sql`(${card} ->> 'role')`)}, ''), ${trimmed(description)}, '')`;

/** The questions made of this introduction for the agent's app; else null. */
export const questionsOf = (agentId: string, introduction: SQL) =>
  sql<StarterQuestion[] | null>`(
    SELECT q.questions FROM slack_app_questions q
    JOIN slack_apps app ON app.id = q.slack_app_id
    WHERE app.agent_id = ${agentId}::uuid AND app.state <> 'deleted'
      AND q.made_of = md5(${introduction}))`;

/** The introduction with the questions `q` holds for it: what Slack is to have. */
const wholeOf = (introduction: SQL) =>
  sql`md5(${introduction} || CASE WHEN q.made_of = md5(${introduction})
    THEN COALESCE(q.questions::text, '') ELSE '' END)`;

export function createPostgresStarterQuestions(
  db: Database,
): StarterQuestionStore {
  return {
    async claim() {
      const introduction = introductionOf(sql`v.card`, sql`a.description`);
      const [row] = rowsOf<{
        slack_app_id: string;
        workspace_id: string;
        agent_id: string;
        introduction: string;
        unmade: boolean;
      }>(
        await db.execute(sql`
          WITH due AS (
            SELECT app.id, app.workspace_id, app.agent_id,
              ${introduction} AS introduction
            FROM slack_apps app
            JOIN agents a ON a.id = app.agent_id
            JOIN workspaces w ON w.id = app.workspace_id
            JOIN agent_releases r ON r.id = a.active_release_id
            JOIN agent_versions v ON v.id = r.version_id
            LEFT JOIN slack_app_questions q ON q.slack_app_id = app.id
            WHERE app.kind = 'agent' AND app.state = 'created'
              -- Slack has its manifest whole: Finalize sent it.
              AND app.events_state = 'verified'
              AND a.status = 'active'
              AND NOT ${workspaceStopped(sql`w.settings`)}
              AND (q.made_of IS DISTINCT FROM md5(${introduction})
                OR q.sent IS DISTINCT FROM ${wholeOf(introduction)})
              AND (q.tried_of IS DISTINCT FROM md5(${introduction})
                OR q.tried_at < now() - ${TRY_AGAIN})
            ORDER BY q.tried_at NULLS FIRST, app.id
            LIMIT 1
            FOR UPDATE OF app SKIP LOCKED
          ), taken AS (
            INSERT INTO slack_app_questions AS q
              (slack_app_id, tried_of, tried_at)
            SELECT id, md5(introduction), now() FROM due
            ON CONFLICT (slack_app_id) DO UPDATE
              SET tried_of = excluded.tried_of, tried_at = excluded.tried_at
              -- Another replica may have taken it since this one looked.
              WHERE q.tried_of <> excluded.tried_of
                OR q.tried_at < now() - ${TRY_AGAIN}
            RETURNING slack_app_id, made_of
          )
          SELECT taken.slack_app_id, due.workspace_id, due.agent_id,
            due.introduction,
            taken.made_of IS DISTINCT FROM md5(due.introduction) AS unmade
          FROM taken JOIN due ON due.id = taken.slack_app_id`),
      );
      return row === undefined
        ? null
        : {
            appId: row.slack_app_id,
            workspaceId: row.workspace_id,
            agentId: row.agent_id,
            introduction: row.introduction,
            unmade: row.unmade,
          };
    },

    async keep({ appId, introduction }, questions) {
      await db.execute(sql`
        UPDATE slack_app_questions
        SET made_of = md5(${introduction}),
          questions = ${JSON.stringify(questions)}::jsonb
        WHERE slack_app_id = ${appId}::uuid`);
    },

    async unsent({ appId, introduction }: IntroducedApp) {
      return (
        rowsOf(
          await db.execute(sql`
            SELECT 1 FROM slack_app_questions q
            WHERE q.slack_app_id = ${appId}::uuid
              AND q.sent IS DISTINCT FROM ${wholeOf(sql`${introduction}::text`)}`),
        ).length > 0
      );
    },

    async markSent({ appId, introduction }) {
      await db.execute(sql`
        UPDATE slack_app_questions q
        SET sent = ${wholeOf(sql`${introduction}::text`)}
        WHERE q.slack_app_id = ${appId}::uuid`);
    },
  };
}
