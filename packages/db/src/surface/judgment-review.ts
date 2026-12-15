import {
  JUDGMENT_REASON_VALUES,
  type JudgmentReason,
  type JudgmentRecordReason,
} from "@werft-ai/contracts";
import type {
  DroppedTallyRow,
  JudgmentReviewItem,
  JudgmentReviewStore,
  JudgmentTallyRow,
  StoredTaskProposal,
  TaskProposalTallyRow,
} from "@werft-ai/platform";
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { turnProposal } from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  conversationEngagements,
  conversationInputs,
  conversationJudgments,
  conversationTopics,
  conversationTurns,
  judgmentChannelTallies,
  surfaceBindings,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

type ProposalColumns = {
  effect: StoredTaskProposal["effect"];
  state: StoredTaskProposal["state"];
  task_closed_reason: StoredTaskProposal["taskClosedReason"];
  unanswered: boolean;
};

// A voided record has no result to show: its decision went with the message it
// read.
const resultReason = (
  reason: JudgmentRecordReason | null,
): reason is JudgmentReason =>
  reason !== null &&
  (JUDGMENT_REASON_VALUES as readonly string[]).includes(reason);

/** M1's judged records for the agent's admins: codes, ids and Slack ts. */
export function createPostgresJudgmentReviewStore(
  db: Database,
): JudgmentReviewStore {
  const judged = (input: {
    workspaceId: string;
    agentId: string;
    since: Date;
  }) =>
    and(
      eq(conversationJudgments.workspaceId, input.workspaceId),
      eq(conversationJudgments.agentId, input.agentId),
      isNotNull(conversationJudgments.outcome),
      ne(conversationJudgments.outcome, "voided"),
      gt(conversationJudgments.judgedAt, input.since),
    );

  return {
    now: () => dbNow(db),

    async droppedTallies(input) {
      const rows = rowsOf<{
        teamId: string;
        channelId: string;
        kind: DroppedTallyRow["channelKind"];
        cap: number | null;
        unlistened: number | string;
        unjudged: number | string;
      }>(
        await db.execute(sql`
          SELECT t.slack_team_id AS "teamId", t.slack_channel_id AS "channelId",
            b.surface_kind AS kind, b.m1_judgments_per_hour AS cap,
            t.unlistened_count AS unlistened, t.unjudged_count AS unjudged
          FROM ${judgmentChannelTallies} t
          LEFT JOIN LATERAL (
            SELECT sb.surface_kind, sb.m1_judgments_per_hour
            FROM ${surfaceBindings} sb
            WHERE sb.workspace_id = t.workspace_id
              AND sb.agent_id = t.agent_id AND sb.surface = 'slack'
              AND sb.revoked_at IS NULL
              AND sb.external_surface_id = t.slack_channel_id
            -- The newest live binding, as tallies reads it.
            ORDER BY sb.created_at DESC LIMIT 1
          ) b ON true
          WHERE t.workspace_id = ${input.workspaceId}::uuid
            AND t.agent_id = ${input.agentId}::uuid
            AND (t.unlistened_count > 0 OR t.unjudged_count > 0)`),
      );
      return rows.map((row) => ({
        teamId: row.teamId,
        channelId: row.channelId,
        channelKind: row.kind,
        m1JudgmentsPerHour: row.cap,
        unlistened: Number(row.unlistened),
        unjudged: Number(row.unjudged),
      }));
    },

    async tallies(input) {
      const counted = await db
        .select({
          teamId: conversationJudgments.slackTeamId,
          channelId: conversationJudgments.slackChannelId,
          reason: conversationJudgments.reason,
          decision: conversationJudgments.decision,
          count: sql<number>`count(*)::int`,
        })
        .from(conversationJudgments)
        .where(judged(input))
        .groupBy(
          conversationJudgments.slackTeamId,
          conversationJudgments.slackChannelId,
          conversationJudgments.reason,
          conversationJudgments.decision,
        );
      const channelIds = [...new Set(counted.map((row) => row.channelId))];
      const bindings =
        channelIds.length === 0
          ? []
          : await db
              .select({
                channelId: surfaceBindings.externalSurfaceId,
                kind: surfaceBindings.surfaceKind,
                cap: surfaceBindings.m1JudgmentsPerHour,
              })
              .from(surfaceBindings)
              .where(
                and(
                  eq(surfaceBindings.workspaceId, input.workspaceId),
                  eq(surfaceBindings.agentId, input.agentId),
                  eq(surfaceBindings.surface, "slack"),
                  isNull(surfaceBindings.revokedAt),
                  inArray(surfaceBindings.externalSurfaceId, channelIds),
                ),
              )
              // The cap reads the newest live binding of a channel; so does this.
              .orderBy(desc(surfaceBindings.createdAt));
      const live = new Map<
        string,
        { kind: JudgmentTallyRow["channelKind"]; cap: number }
      >();
      for (const binding of bindings) {
        if (binding.channelId !== null && !live.has(binding.channelId)) {
          live.set(binding.channelId, { kind: binding.kind, cap: binding.cap });
        }
      }
      const rows: JudgmentTallyRow[] = [];
      for (const row of counted) {
        // A judged record always has both (conversation_judgments_verdict_check).
        if (!resultReason(row.reason) || row.decision === null) continue;
        const binding = live.get(row.channelId);
        rows.push({
          teamId: row.teamId,
          channelId: row.channelId,
          channelKind: binding?.kind ?? null,
          m1JudgmentsPerHour: binding?.cap ?? null,
          reason: row.reason,
          decision: row.decision,
          count: Number(row.count),
        });
      }
      return rows;
    },

    async recent(input) {
      if (input.channels.length === 0) return [];
      const rows = await db
        .select({
          id: conversationJudgments.id,
          grade: conversationJudgments.grade,
          teamId: conversationJudgments.slackTeamId,
          channelId: conversationJudgments.slackChannelId,
          ts: sql<string>`${conversationJudgments.refs}[cardinality(${conversationJudgments.refs})]`,
          outcome: conversationJudgments.outcome,
          decision: conversationJudgments.decision,
          reason: conversationJudgments.reason,
          answer: conversationJudgments.answer,
          proposal: sql<ProposalColumns | null>`(
            SELECT row_to_json(proposal)
            FROM ${turnProposal(sql`${conversationJudgments.turnId}`)} proposal)`,
          judgedAt: conversationJudgments.judgedAt,
        })
        .from(conversationJudgments)
        .where(
          and(
            judged(input),
            input.reason === undefined
              ? undefined
              : eq(conversationJudgments.reason, input.reason),
            input.answer === undefined
              ? undefined
              : eq(conversationJudgments.answer, input.answer),
            or(
              ...input.channels.map((channel) =>
                and(
                  eq(conversationJudgments.slackTeamId, channel.teamId),
                  eq(conversationJudgments.slackChannelId, channel.channelId),
                ),
              ),
            ),
          ),
        )
        .orderBy(
          desc(conversationJudgments.judgedAt),
          desc(conversationJudgments.id),
        )
        .limit(input.limit);
      const items: JudgmentReviewItem[] = [];
      for (const row of rows) {
        if (
          row.outcome === null ||
          row.outcome === "voided" ||
          row.decision === null ||
          !resultReason(row.reason) ||
          row.judgedAt === null
        ) {
          continue;
        }
        items.push({
          id: row.id,
          grade: row.grade,
          teamId: row.teamId,
          channelId: row.channelId,
          ts: row.ts,
          outcome: row.outcome,
          decision: row.decision,
          reason: row.reason,
          answer: row.answer,
          proposal: row.proposal && {
            effect: row.proposal.effect,
            state: row.proposal.state,
            taskClosedReason: row.proposal.task_closed_reason,
            unanswered: row.proposal.unanswered,
          },
          judgedAt: row.judgedAt,
        });
      }
      return items;
    },

    async proposalTallies(input) {
      const rows = rowsOf<{
        state: TaskProposalTallyRow["state"];
        task_closed_reason: TaskProposalTallyRow["taskClosedReason"];
        unanswered: boolean;
        count: number;
      }>(
        await db.execute(sql`
          SELECT proposal.state, proposal.task_closed_reason,
            proposal.unanswered, count(*)::int AS count
          FROM ${conversationJudgments}
          CROSS JOIN LATERAL ${turnProposal(sql`${conversationJudgments.turnId}`)} proposal
          WHERE ${judged(input)} AND proposal.state IS NOT NULL
          GROUP BY proposal.state, proposal.task_closed_reason,
            proposal.unanswered`),
      );
      return rows.map((row) => ({
        state: row.state,
        taskClosedReason: row.task_closed_reason,
        unanswered: row.unanswered,
        count: Number(row.count),
      }));
    },

    async shadowSpeech(input) {
      // A speak that made no turn and had none refused says nothing of why:
      // that is the shadow rollout's. A mention's thread is its turn's topic,
      // or, on the path before the layer (as under shadow), its input's. A
      // shadow speak keeps no topic, so its thread is the one its message
      // starts.
      const [row] = rowsOf<{
        speak: number | string;
        speak_called: number | string;
        quiet_called: number | string;
      }>(
        await db.execute(sql`
          SELECT
            count(*) FILTER (WHERE j.decision = 'speak') AS speak,
            count(*) FILTER (WHERE j.decision = 'speak' AND c.called)
              AS speak_called,
            count(*) FILTER (WHERE j.decision = 'quiet' AND c.called)
              AS quiet_called
          FROM ${conversationJudgments} j
          CROSS JOIN LATERAL (SELECT EXISTS (
            SELECT 1 FROM ${conversationEngagements} e
            JOIN ${conversationTopics} tp ON tp.agent_id = e.agent_id
              AND tp.id = COALESCE(
                (SELECT t.topic_id FROM ${conversationTurns} t
                  WHERE t.id = e.conversation_turn_id),
                (SELECT i.topic_id FROM ${conversationInputs} i
                  WHERE i.agent_id = e.agent_id AND i.slack_team_id = e.team_id
                    AND i.slack_channel_id = e.channel_id AND i.slack_ts = e.ts))
            WHERE e.agent_id = j.agent_id AND e.team_id = j.slack_team_id
              AND e.channel_id = j.slack_channel_id AND e.kind = 'mention'
              AND e.created_at > j.judged_at
              AND e.created_at <= j.judged_at
                + make_interval(secs => ${input.calledWithinMs / 1000})
              AND tp.slack_thread_ts = ANY(CASE WHEN j.decision = 'speak'
                THEN ARRAY[j.target_ts] ELSE j.refs END)) AS called) c
          WHERE j.workspace_id = ${input.workspaceId}::uuid
            AND j.agent_id = ${input.agentId}::uuid
            AND j.outcome = 'judged'
            AND j.judged_at > ${input.since.toISOString()}::timestamptz
            AND j.judged_at <= ${input.settledBefore.toISOString()}::timestamptz
            AND (j.decision = 'quiet' OR (j.target_ts IS NOT NULL
              AND j.turn_id IS NULL AND j.answer IS NULL))`),
      );
      return {
        speak: Number(row?.speak ?? 0),
        speakCalled: Number(row?.speak_called ?? 0),
        quietCalled: Number(row?.quiet_called ?? 0),
      };
    },
  };
}
