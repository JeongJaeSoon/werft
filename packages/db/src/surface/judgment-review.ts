import {
  JUDGMENT_REASON_VALUES,
  type JudgmentReason,
  type JudgmentRecordReason,
} from "@werft-ai/contracts";
import type {
  DroppedTallyRow,
  JudgmentReviewItem,
  JudgmentReviewStore,
  JudgmentsSeen,
  JudgmentTallyRow,
  StoredTaskProposal,
  TaskProposalTallyRow,
} from "@werft-ai/platform";
import { and, desc, eq, gt, isNotNull, ne, not, sql } from "drizzle-orm";
import { channelKindOf, conversationsSeenBy } from "../access-control/index.ts";
import { judgmentHidden, turnProposal } from "../conversations/index.ts";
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

// The channel of conversation `c`, and the hourly cap of its newest live
// binding to the agent, the one the cap itself reads.
const channelColumns = sql`
  c.team_id AS "teamId", c.channel_id AS "channelId",
  ${channelKindOf(sql`c`)} AS "channelKind",
  (SELECT sb.m1_judgments_per_hour FROM ${surfaceBindings} sb
    WHERE sb.workspace_id = c.workspace_id AND sb.agent_id = c.agent_id
      AND sb.surface = 'slack' AND sb.revoked_at IS NULL
      AND sb.external_surface_id = c.channel_id
    ORDER BY sb.created_at DESC LIMIT 1) AS "m1JudgmentsPerHour"`;

/** M1's judged records for the agent's admins: codes, ids and Slack ts. */
export function createPostgresJudgmentReviewStore(
  db: Database,
): JudgmentReviewStore {
  const judged = (input: JudgmentsSeen & { since: Date }) =>
    and(
      eq(conversationJudgments.workspaceId, input.workspaceId),
      eq(conversationJudgments.agentId, input.agentId),
      sql`${conversationJudgments.conversationId} IN ${conversationsSeenBy(input)}`,
      isNotNull(conversationJudgments.outcome),
      ne(conversationJudgments.outcome, "voided"),
      gt(conversationJudgments.judgedAt, input.since),
      not(judgmentHidden("conversation_judgments")),
    );

  return {
    now: () => dbNow(db),

    async droppedTallies(input) {
      const rows = rowsOf<{
        teamId: string;
        channelId: string;
        channelKind: DroppedTallyRow["channelKind"];
        m1JudgmentsPerHour: number | null;
        unlistened: number | string;
        unjudged: number | string;
      }>(
        await db.execute(sql`
          SELECT ${channelColumns}, t.unlistened_count AS unlistened,
            t.unjudged_count AS unjudged
          FROM ${judgmentChannelTallies} t
          JOIN conversations c ON c.workspace_id = t.workspace_id
            AND c.agent_id = t.agent_id AND c.team_id = t.slack_team_id
            AND c.channel_id = t.slack_channel_id
          WHERE c.id IN ${conversationsSeenBy(input)}
            AND (t.unlistened_count > 0 OR t.unjudged_count > 0)`),
      );
      return rows.map((row) => ({
        ...row,
        unlistened: Number(row.unlistened),
        unjudged: Number(row.unjudged),
      }));
    },

    async tallies(input) {
      const counted = rowsOf<
        Omit<JudgmentTallyRow, "reason" | "decision"> & {
          reason: JudgmentRecordReason | null;
          decision: JudgmentTallyRow["decision"] | null;
        }
      >(
        await db.execute(sql`
          SELECT ${channelColumns}, j.reason, j.decision, j.count
          FROM (
            SELECT conversation_id, reason, decision, count(*)::int AS count
            FROM ${conversationJudgments}
            WHERE ${judged(input)}
            GROUP BY conversation_id, reason, decision
          ) j JOIN conversations c ON c.id = j.conversation_id`),
      );
      return counted.flatMap(({ reason, decision, ...row }) =>
        // A judged record always has both (conversation_judgments_verdict_check).
        resultReason(reason) && decision !== null
          ? [{ ...row, reason, decision, count: Number(row.count) }]
          : [],
      );
    },

    async recent(input) {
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
          // The turn that answered a later unread reply read this one too.
          answeredWithLater: sql<boolean>`(${conversationJudgments.outcome} = 'failed'
            AND ${conversationJudgments.decision} = 'quiet'
            AND ${conversationJudgments.reason} = 'malformed'
            AND EXISTS (
              SELECT 1 FROM conversation_judgments later
              JOIN conversation_turns answered ON answered.id = later.turn_id
              WHERE later.agent_id = conversation_judgments.agent_id
                AND later.slack_team_id = conversation_judgments.slack_team_id
                AND later.slack_channel_id = conversation_judgments.slack_channel_id
                AND later.outcome = 'failed' AND later.answer = 'replied'
                AND answered.sources @> jsonb_build_object('direct',
                  jsonb_build_array(jsonb_build_object(
                    'team_id', conversation_judgments.slack_team_id,
                    'channel_id', conversation_judgments.slack_channel_id,
                    'ts', conversation_judgments.refs[1])))))`,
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
          answeredWithLater: row.answeredWithLater,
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
            AND j.conversation_id IN ${conversationsSeenBy(input)}
            AND j.outcome = 'judged'
            AND NOT ${judgmentHidden("j")}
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
