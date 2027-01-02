import type { ConversationTurnId } from "@werft-ai/contracts";
import type {
  FollowUpAskedBy,
  FollowUpRecord,
  StoredSourceSet,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { followUpSources, turnWoken } from "./follow-up-wake.ts";
import { leftForLaterTurns } from "./input-texts.ts";

export type FollowUpMissed = {
  followUp: Pick<
    FollowUpRecord,
    "id" | "workspaceId" | "agentId" | "topicId" | "armedTurnId" | "askedBy"
  >;
  /** Its note, as its thread may have it; null for one that may say of elsewhere. */
  name: string | null;
  /** Whether a person asked for it; the agent set it itself otherwise. */
  asked: boolean;
  /** What the name rests on. */
  sources: StoredSourceSet | null;
};

/**
 * What a line on a follow-up not done says of it. Read before it ends: its
 * note goes with it.
 */
export async function followUpMissed(
  tx: Database,
  id: string,
): Promise<FollowUpMissed | null> {
  const [row] = rowsOf<
    Omit<FollowUpMissed["followUp"], "askedBy"> & {
      asked_by_kind: FollowUpAskedBy["kind"];
      asked_by_id: string;
      name: string | null;
      asked: boolean;
      sources: unknown;
      team_id: string | null;
      channel_id: string | null;
      source_ts: string;
    }
  >(
    await tx.execute(sql`
      SELECT f.id, f.workspace_id AS "workspaceId", f.agent_id AS "agentId",
        f.topic_id AS "topicId", f.armed_turn_id AS "armedTurnId",
        f.asked_by_kind, f.asked_by_id,
        ${leftForLaterTurns(sql`f.note`)} AS name,
        -- One set again after a restart was set by who pressed for it.
        NOT (${turnWoken(sql`f.armed_turn_id`)} AND f.rearmed_from IS NULL)
          AS asked,
        ct.sources, c.team_id, c.channel_id, f.source_ts
      FROM conversation_follow_ups f
      JOIN conversations c ON c.id = f.conversation_id
      JOIN conversation_turns ct ON ct.id = f.armed_turn_id
      WHERE f.id = ${id}::uuid AND f.state = 'pending'`),
  );
  if (row === undefined) return null;
  const { id: followUpId, workspaceId, agentId, topicId, armedTurnId } = row;
  return {
    followUp: {
      id: followUpId,
      workspaceId,
      agentId,
      topicId,
      armedTurnId,
      askedBy: { kind: row.asked_by_kind, id: row.asked_by_id },
    },
    name: row.name,
    asked: row.asked,
    sources: followUpSources(row.sources, {
      teamId: row.team_id,
      channelId: row.channel_id,
      ts: row.source_ts,
    }),
  };
}

/**
 * How the agent's budget kept a woken turn from an answer: the month's is
 * `spent`, or what is left is too `short` for the call. Null for a turn it
 * did not keep, and for one other calls held what is left from.
 */
export async function budgetEndOfWokenTurn(
  tx: Database,
  turnId: ConversationTurnId,
): Promise<"spent" | "short" | null> {
  const [row] = rowsOf<{ short: boolean }>(
    await tx.execute(sql`
      SELECT p.refused_by = 'budget_zero'
          OR p.refused_reserve_cost_usd IS NOT NULL AS short
      FROM conversation_turns t
      JOIN conversation_turn_permits p ON p.turn_id = t.id
      WHERE t.id = ${turnId}::uuid AND t.state <> 'decided'
        AND p.refusal = 'budget'
        AND p.refused_by IN ('budget', 'budget_zero')
        AND NOT coalesce(p.refused_budget_held, false)`),
  );
  return row === undefined ? null : row.short ? "short" : "spent";
}
