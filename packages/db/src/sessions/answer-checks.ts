import { AFTER_TURN_FIELD, withStoredNeutralFields } from "@werft-ai/contracts";
import type { AnswerCheckStore } from "@werft-ai/platform";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { workspaceStoppedOf } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { answerChecks, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

/** How long after a turn ended its answer is still checked. */
const CHECKED_WITHIN = sql`interval '1 hour'`;
/** The newest events read of a turn; a turn has more only after some 200 tool calls. */
const EVENTS_READ = 400;

/**
 * The answer checks. `sources` is the surface's part in what a deleted
 * message withholds: such a turn is not checked, and its check is not shown.
 */
export function createPostgresAnswerCheckStore(
  db: Database,
  sources: Pick<SessionSourceParticipation, "directSourceDeletedAt">,
): AnswerCheckStore {
  const messageKept = (turn: "t" | "a") =>
    sql`${sources.directSourceDeletedAt(sql.raw(`${turn}.sources`), sql`s.workspace_id`)} IS NULL`;
  // What the turn's agent said and called, and what the calls gave back: not
  // a subagent's, nor what the engine said after the turn ended.
  const ofTurn = sql`e.session_id = t.session_id AND e.turn_id = t.id
    AND e.payload ->> 'parent_tool_use_id' IS NULL
    AND e.neutral ->> ${AFTER_TURN_FIELD} IS NULL`;

  return {
    async claim(workspaceIds) {
      const [claimed] = rowsOf<{ turn_id: string | number }>(
        await db.execute(sql`
          INSERT INTO answer_checks (turn_id, session_id)
          SELECT t.id, t.session_id FROM turns t
          JOIN sessions s ON s.id = t.session_id
          JOIN agent_releases r ON r.id = s.agent_release_id
          WHERE t.ended_at > now() - ${CHECKED_WITHIN}
            AND t.status = 'completed'
            AND s.workspace_id = ANY(${sql.param([...workspaceIds])}::uuid[])
            AND NOT EXISTS (
              SELECT 1 FROM answer_checks c WHERE c.turn_id = t.id)
            AND NOT ${sessionCleanedUp(sql`s.id`)}
            AND NOT ${workspaceStoppedOf(sql`s.workspace_id`, sql`r.agent_id`)}
            AND ${messageKept("t")}
            AND EXISTS (SELECT 1 FROM events e
              WHERE ${ofTurn} AND e.type = 'tool_use')
          ORDER BY t.ended_at LIMIT 1
          ON CONFLICT DO NOTHING
          RETURNING turn_id`),
      );
      if (claimed === undefined) return null;
      const rowId = Number(claimed.turn_id);
      const [turn] = rowsOf<{
        session_id: string;
        workspace_id: string;
        agent_id: string;
        asked: string[];
        tool_calls: number;
      }>(
        await db.execute(sql`
          SELECT t.session_id, s.workspace_id, r.agent_id,
            -- With its own message, those that were put before it or went
            -- along with it, and the one whose work it goes on with.
            ARRAY(SELECT a.message FROM turns a
              WHERE a.session_id = t.session_id AND ${messageKept("a")}
                AND (a.id = t.id OR a.sequence = t.asked_sequence
                  OR a.taken_along_by = t.sequence
                  OR (a.sequence = t.prepended_turn
                    AND t.prepend_skip_reason IS NULL))
              ORDER BY a.sequence) AS asked,
            (SELECT count(*)::int FROM events e
              WHERE ${ofTurn} AND e.type = 'tool_use') AS tool_calls
          FROM turns t
          JOIN sessions s ON s.id = t.session_id
          JOIN agent_releases r ON r.id = s.agent_release_id
          WHERE t.id = ${rowId}`),
      );
      if (turn === undefined) return null;
      const newest = rowsOf<{
        type: string;
        payload: unknown;
        neutral: unknown;
      }>(
        await db.execute(sql`
          SELECT e.type, e.payload, e.neutral
          FROM turns t JOIN events e ON ${ofTurn}
          WHERE t.id = ${rowId}
            AND e.type IN ('assistant', 'tool_use', 'tool_result')
          ORDER BY e.id DESC LIMIT ${EVENTS_READ}`),
      );
      return {
        rowId,
        sessionId: turn.session_id,
        workspaceId: turn.workspace_id,
        agentId: turn.agent_id,
        asked: turn.asked,
        events: newest.reverse().map(({ payload, neutral }) => ({
          payload: withStoredNeutralFields(payload, neutral),
        })),
        earlierToolCalls:
          turn.tool_calls -
          newest.filter(({ type }) => type === "tool_use").length,
      };
    },

    async finish(turn, result) {
      await db.execute(sql`
        UPDATE answer_checks c SET outcome = ${result.outcome},
          mismatches = ${JSON.stringify(result.mismatches)}::jsonb,
          discarded = ${result.discarded}, checked_at = now()
        FROM turns t JOIN sessions s ON s.id = t.session_id
        WHERE c.turn_id = ${turn.rowId} AND t.id = c.turn_id
          AND NOT ${sessionCleanedUp(sql`s.id`)}
          AND ${messageKept("t")}`);
    },

    async list(sessionId) {
      const rows = await db
        .select({
          sequence: turns.sequence,
          outcome: answerChecks.outcome,
          mismatches: answerChecks.mismatches,
          checkedAt: answerChecks.checkedAt,
        })
        .from(answerChecks)
        .innerJoin(turns, eq(turns.id, answerChecks.turnId))
        .innerJoin(sessions, eq(sessions.id, answerChecks.sessionId))
        .where(
          and(
            eq(answerChecks.sessionId, sessionId),
            isNotNull(answerChecks.outcome),
            sql`${sources.directSourceDeletedAt(sql`${turns.sources}`, sql`${sessions.workspaceId}`)} IS NULL`,
          ),
        )
        .orderBy(asc(turns.sequence));
      return rows.flatMap(({ sequence, outcome, mismatches, checkedAt }) =>
        outcome === null || checkedAt === null
          ? []
          : [
              {
                turn_id: String(sequence),
                outcome,
                mismatches,
                checked_at: checkedAt.toISOString(),
              },
            ],
      );
    },
  };
}
