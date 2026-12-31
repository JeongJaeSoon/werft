import type {
  ConversationDecision,
  ConversationTurnDecision,
  ConversationTurnId,
  ConversationTurnState,
  LookAroundChannelSkip,
} from "@werft-ai/contracts";
import type {
  ChannelFinding,
  LookAroundChannel,
  LookAroundChannelState,
  LookAroundChannelStore,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  insertOwnTurn,
  insertTurnPermitIn,
  shareAgentRow,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

type Row = {
  run_id: string;
  source_id: string;
  channel_id: string;
  channel_name: string | null;
  state: LookAroundChannelState;
  reason: LookAroundChannelSkip | null;
  attempt: number;
  turn_id: ConversationTurnId | null;
  posts: number;
  findings: ChannelFinding[];
  created_at: Date | string;
  changed_at: Date | string;
};

const channelOf = (row: Row): LookAroundChannel => ({
  runId: row.run_id,
  sourceId: row.source_id,
  channelId: row.channel_id,
  name: row.channel_name,
  state: row.state,
  reason: row.reason,
  attempt: row.attempt,
  turnId: row.turn_id,
  posts: row.posts,
  findings: row.findings,
  createdAt: new Date(row.created_at).getTime(),
  changedAt: new Date(row.changed_at).getTime(),
});

// The row still as the pass read it.
const asRead = (channel: LookAroundChannel): SQL => sql`
  run_id = ${channel.runId}::uuid AND source_id = ${channel.sourceId}::uuid
  AND state = ${channel.state} AND attempt = ${channel.attempt}`;

/**
 * Keeps what a turn reported of its channel on the run's row, in the
 * transaction that records the turn's decision: while its run still waits for
 * it, and nothing after. The run is locked first, as what ends it locks it, so
 * one of the two sees the other.
 */
export async function recordChannelFindings(
  tx: Database,
  turnId: ConversationTurnId,
  findings: Extract<
    ConversationDecision,
    { tool: "report_channel" }
  >["findings"],
): Promise<void> {
  const waiting = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM routine_runs
      WHERE id IN (SELECT run_id FROM look_around_channels
          WHERE turn_id = ${turnId}::uuid)
        AND state = 'open' AND session_id IS NULL
      FOR SHARE`),
  );
  if (waiting.length === 0) return;
  await tx.execute(sql`
    UPDATE look_around_channels
    SET findings = ${JSON.stringify(findings)}::jsonb
    WHERE turn_id = ${turnId}::uuid AND state = 'turn_queued'`);
}

/**
 * The turns that read the channels of the routines' runs whose session is not
 * there yet: what they came to is told to that session.
 */
export async function turnsOfRunsReads(
  tx: Database,
  routineIds: readonly string[],
): Promise<string[]> {
  if (routineIds.length === 0) return [];
  return rowsOf<{ turn_id: string }>(
    await tx.execute(sql`
      SELECT c.turn_id::text AS turn_id
      FROM routine_runs run JOIN look_around_channels c ON c.run_id = run.id
      WHERE run.routine_id IN (SELECT asked.id::uuid
          FROM jsonb_array_elements_text(
            ${JSON.stringify(routineIds)}::jsonb) AS asked(id))
        AND run.state = 'open' AND run.session_id IS NULL
        AND c.turn_id IS NOT NULL`),
  ).map((row) => row.turn_id);
}

/**
 * Lets go of what a run's channels came to. A statement of its own after the
 * run's row moved in `tx`: one that waited for a report to commit reads it.
 */
export async function emptyFindings(
  tx: Database,
  runId: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE look_around_channels SET findings = '[]'::jsonb
    WHERE run_id = ${runId}::uuid AND findings <> '[]'::jsonb`);
}

export function createPostgresLookAroundChannels(
  db: Database,
): LookAroundChannelStore {
  return {
    async channels(run, watched) {
      if (watched.length === 0) return [];
      await db.execute(sql`
        INSERT INTO look_around_channels (run_id, source_id, channel_id)
        VALUES ${sql.join(
          watched.map(
            ({ id, channelId }) =>
              sql`(${run.id}::uuid, ${id}::uuid, ${channelId})`,
          ),
          sql`, `,
        )}
        ON CONFLICT DO NOTHING`);
      const rows = rowsOf<Row>(
        await db.execute(sql`
          SELECT c.run_id, c.source_id, c.channel_id, c.channel_name, c.state,
            c.reason, c.attempt, c.turn_id, c.posts, c.created_at,
            c.changed_at,
            COALESCE((
              SELECT jsonb_agg(f.value ORDER BY f.ordinality)
              FROM jsonb_array_elements(c.findings) WITH ORDINALITY f
              WHERE NOT EXISTS (
                SELECT 1 FROM deleted_sources d
                WHERE d.workspace_id = ${run.workspaceId}::uuid
                  AND d.team_id = ${run.teamId}
                  AND d.channel_id = c.channel_id
                  AND f.value -> 'posts' ? d.ts)
                AND NOT f.value -> 'posts' ?| hidden.posts
            ), '[]'::jsonb) AS findings
          FROM look_around_channels c
          -- The posts of the threads an owner hid, read once a channel
          -- (OFFSET 0) and not again for each finding.
          CROSS JOIN LATERAL (
            SELECT ARRAY(
              SELECT hc.slack_thread_ts FROM hidden_conversations hc
              WHERE hc.workspace_id = ${run.workspaceId}::uuid
                AND hc.slack_team_id = ${run.teamId}
                AND hc.slack_channel_id = c.channel_id
              UNION ALL
              SELECT i.slack_ts FROM conversation_turns t
              JOIN conversation_topics tp ON tp.agent_id = t.agent_id
                AND tp.slack_team_id = ${run.teamId}
                AND tp.slack_channel_id = c.channel_id
              JOIN hidden_conversations hc
                ON hc.workspace_id = tp.workspace_id
                AND hc.slack_team_id = tp.slack_team_id
                AND hc.slack_channel_id = tp.slack_channel_id
                AND hc.slack_thread_ts = tp.slack_thread_ts
              JOIN conversation_inputs i ON i.topic_id = tp.id
              WHERE t.id = c.turn_id AND i.slack_ts IS NOT NULL
            ) AS posts OFFSET 0
          ) hidden
          WHERE c.run_id = ${run.id}::uuid`),
      );
      const found = new Map(rows.map((row) => [row.source_id, channelOf(row)]));
      return watched.flatMap(({ id }) => found.get(id.toLowerCase()) ?? []);
    },

    wakeAtomic: ({ channel, turn, ...place }) =>
      db.transaction(async (tx) => {
        const agent = await shareAgentRow(tx, place.agentId);
        const held = rowsOf(
          await tx.execute(sql`
            SELECT 1 FROM look_around_channels
            WHERE ${asRead(channel)} FOR UPDATE`),
        );
        if (agent.stopped || held.length === 0) return { outcome: "moved" };
        const scope = {
          workspaceId: place.workspaceId,
          agentId: place.agentId,
          conversationId: place.conversationId,
        };
        const topicId = await insertOwnTurn(tx, {
          ...scope,
          turnId: turn.turnId,
          releaseId: turn.releaseId,
          installationId: place.installationId,
        });
        const issued = await insertTurnPermitIn(
          tx,
          { ...turn, ...scope, topicId },
          { kind: "none" },
        );
        if (issued.outcome !== "issued") {
          throw new Error(
            `channel report's permit not written: ${issued.outcome}`,
          );
        }
        await tx.execute(sql`
          UPDATE look_around_channels
          SET state = 'turn_queued', turn_id = ${turn.turnId}::uuid,
            attempt = attempt + 1, changed_at = now()
          WHERE ${asRead(channel)}`);
        return { outcome: "issued", expiresAt: issued.expiresAt, topicId };
      }),

    async turnOf(turnId) {
      const [row] = rowsOf<{
        state: ConversationTurnState;
        decision: ConversationTurnDecision | null;
        name: string | null;
        posts: number | null;
      }>(
        await db.execute(sql`
          SELECT t.state, t.decision, r.channel_name AS name, r.posts
          FROM conversation_turns t
          LEFT JOIN conversation_turn_channel_reads r ON r.turn_id = t.id
            AND r.refused IS NULL
          WHERE t.id = ${turnId}::uuid`),
      );
      if (row === undefined) return null;
      const { state, decision, name, posts } = row;
      return { state, decision, read: posts === null ? null : { name, posts } };
    },

    async requeue(channel) {
      await db.execute(sql`
        UPDATE look_around_channels SET state = 'queued', changed_at = now()
        WHERE ${asRead(channel)}`);
    },

    async finish(channel, to) {
      await db.execute(
        to.state === "read"
          ? sql`
            UPDATE look_around_channels
            SET state = 'read', channel_name = ${to.name}, posts = ${to.posts},
              changed_at = now()
            WHERE ${asRead(channel)}`
          : sql`
            UPDATE look_around_channels
            SET state = 'skipped', reason = ${to.reason},
              findings = '[]'::jsonb, changed_at = now()
            WHERE ${asRead(channel)}`,
      );
    },
  };
}
