import {
  type BudgetRootKind,
  type ConversationAuditReadResponse,
  type ConversationInputId,
  type ConversationKind,
  type ConversationTurnItem,
  type ConversationTurnRequester,
  slackMessageUrl,
} from "@werft-ai/contracts";
import {
  budgetLinePercent,
  type ConversationTurnListStore,
  type StoredConversationTurn,
  type StoredConversationTurnAsked,
  type StoredConversationTurnDetail,
  type StoredTaskProposal,
  taskProposalView,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { conversationSeenBy, namedPeople } from "../access-control/index.ts";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import { closedCallCost } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  auditSlackTextHidden,
  sessionCleanupHid,
  turnToldOfUpdate,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  cameInLate,
  mentionOf,
  retryLineWritten,
} from "../surface/ports/mentions-waiting.ts";
import {
  sessionHiddenAt,
  topicHiddenAt,
  topicIdHidden,
} from "./hidden-conversations.ts";
import { inputTexts, turnAnswerTexts } from "./input-texts.ts";
import { turnProposal } from "./task-proposals.ts";
import { turnChannelReads } from "./turn-channel-reads.ts";
import { turnRepositoryReads } from "./turn-repository-reads.ts";

// A turn's Slack channel: its topic's, or a channel conversation's for a
// web topic Slack has not placed. Null for a web topic of a DM.
const FROM_TURNS = sql`
  FROM conversation_turns ct
  JOIN conversations c ON c.id = ct.conversation_id
  LEFT JOIN conversation_topics tp ON tp.id = ct.topic_id
  CROSS JOIN LATERAL (
    SELECT COALESCE(tp.slack_team_id, c.team_id) AS team_id,
      COALESCE(tp.slack_channel_id, c.channel_id) AS channel_id
  ) place`;

// The turns `ct` a list shows and counts.
export const listedTurns = (workspaceId: string) => sql`
  ct.workspace_id = ${workspaceId}::uuid
  -- A web input's holder row never runs; its turn is a row of its own.
  AND ct.origin = 'm2'
  -- An unasked message the agent stepped in for and then left unanswered is
  -- the judgments' list's, by its link alone. A proposal it posted answered.
  AND NOT (ct.requester_kind = 'agent' AND ct.state <> 'running'
    AND ct.decision IS DISTINCT FROM 'reply'
    AND NOT (ct.decision = 'propose_task' AND ct.task_effect = 'proposed'))`;

/**
 * When an owner hid what row `t` of the audit list names, its session or its
 * thread or topic; null while it is not hidden, and for what is in none.
 */
export const auditRowHiddenAt = sql`CASE WHEN t.conversation_kind IS NULL
  THEN ${sessionHiddenAt(sql`t.id`)} ELSE ${topicHiddenAt(sql`t.topic_id`)} END`;

const agentTurns = (workspaceId: string, agentId: string) => sql`
  ${listedTurns(workspaceId)}
  AND ct.agent_id = ${agentId}::uuid
  AND c.agent_id = ${agentId}::uuid
  AND NOT ${topicIdHidden(sql`ct.topic_id`)}`;

const olderThan = (cursor: string | undefined) => {
  if (cursor === undefined) return sql``;
  const { created_at, id } = decodeCreatedAtCursor(cursor);
  return sql`AND (ct.created_at, ct.id) < (${created_at}::timestamptz, ${id}::uuid)`;
};

type PageRow = {
  id: ConversationTurnItem["id"];
  cursor_at: string;
  created_at: Date | string;
  ended_at: Date | string | null;
  state: ConversationTurnItem["state"];
  waiting: "retrying" | "late" | null;
  limit_reached: NonNullable<ConversationTurnItem["limit"]>["reached"] | null;
  limit_reached_by: NonNullable<ConversationTurnItem["limit"]>["by"] | null;
  refusal: ConversationTurnItem["refusal"];
  refusal_reserve_cost_usd: string | null;
  budget_left_usd: string | null;
  budget_root_kind: BudgetRootKind | null;
  budget_held: boolean | null;
  end_reason: ConversationTurnItem["end_reason"];
  end_detail: string | null;
  requester_kind: string;
  requester_id: string;
  decision: ConversationTurnItem["decision"];
  decision_reason: string | null;
  read_tools: string[] | null;
  conversation_id: string;
  conversation_kind: ConversationKind;
  team_id: string | null;
  channel_id: string | null;
  thread_ts: string | null;
  models: string[] | null;
  input_tokens: string | number;
  output_tokens: string | number;
  cost_usd: string;
  unpriced_calls: string | number;
  session_id: string | null;
};

const iso = (value: Date | string) => new Date(value).toISOString();

function requesterOf(row: PageRow): ConversationTurnRequester {
  return row.requester_kind === "user"
    ? { kind: "user", user_id: row.requester_id }
    : { kind: row.requester_kind };
}

// A call whose unknown end was closed costs what the usage reads count for it;
// its tokens are not split into input and output, so none are added.
const closedCall = closedCallCost({ id: sql`cc.id`, state: sql`cc.state` });

const turnRows = (where: SQL, tail: SQL) => sql`
  SELECT ct.id, ct.created_at::text AS cursor_at, ct.created_at,
    ct.ended_at, ct.state, ct.limit_reached, ct.limit_reached_by,
    CASE WHEN ct.state = 'running' THEN (
      SELECT CASE
        WHEN q.attempt > 1 AND ${retryLineWritten(sql`q.input_id`)}
          THEN 'retrying'
        WHEN q.state = 'queued' AND ${mentionOf(sql`ct.id`)}
          AND ${cameInLate(sql`q.input_id`)} THEN 'late'
      END
      FROM conversation_turn_queue q WHERE q.turn_id = ct.id
    ) END AS waiting,
    -- An older image keeps no refused_by: its budget refusal was the
    -- account's.
    (SELECT COALESCE(p.refused_by, 'budget')
      FROM conversation_turn_permits p
      WHERE p.turn_id = ct.id AND p.refusal = 'budget'
        AND ct.state = 'no_decision') AS refusal,
    -- Only the call's reserve took the account over its line, as the
    -- thread's notice tells it: not with a model of unknown price beside.
    (SELECT p.refused_reserve_cost_usd::text
      FROM conversation_turn_permits p
      WHERE p.turn_id = ct.id AND p.refusal = 'budget'
        AND p.refused_by = 'budget'
        AND NOT coalesce(p.unknown_price_too, false)
        AND ct.state = 'no_decision') AS refusal_reserve_cost_usd,
    -- Kept beside that cost alone.
    (SELECT p.refused_budget_left_usd::text
      FROM conversation_turn_permits p
      WHERE p.turn_id = ct.id) AS budget_left_usd,
    (SELECT p.root_kind FROM conversation_turn_permits p
      WHERE p.turn_id = ct.id) AS budget_root_kind,
    (SELECT p.refused_budget_held
      FROM conversation_turn_permits p
      WHERE p.turn_id = ct.id) AS budget_held,
    ct.end_reason, ct.end_detail,
    ct.requester_kind, ct.requester_id, ct.decision, ct.decision_reason,
    (SELECT p.read_tools FROM conversation_turn_permits p
      WHERE p.turn_id = ct.id) AS read_tools,
    ct.conversation_id, c.kind AS conversation_kind,
    place.team_id, place.channel_id, tp.slack_thread_ts AS thread_ts,
    calls.models, calls.input_tokens, calls.output_tokens,
    calls.cost_usd, calls.unpriced_calls,
    -- A turn that handed its message to a task names that task.
    CASE WHEN ct.decision = 'route_to_task'
        AND ct.task_effect = 'routed'
      THEN ct.routed_session_id ELSE link.session_id
    END AS session_id
  ${FROM_TURNS}
  CROSS JOIN LATERAL (
    SELECT
      (SELECT array_agg(m.model ORDER BY m.first_at, m.model)
        FROM (SELECT model, min(created_at) AS first_at
          FROM conversation_calls
          -- A released token's request was never sent.
          WHERE conversation_turn_id = ct.id AND state <> 'released'
          GROUP BY model) m
      ) AS models,
      COALESCE(sum((cc.usage->>'inputTokens')::bigint)
        FILTER (WHERE cc.state = 'settled'), 0) AS input_tokens,
      COALESCE(sum((cc.usage->>'outputTokens')::bigint)
        FILTER (WHERE cc.state = 'settled'), 0) AS output_tokens,
      COALESCE(sum(COALESCE(cc.cost_usd, ${closedCall.costUsd}))
        FILTER (WHERE cc.state = 'settled' OR ${closedCall.known}),
        0)::text AS cost_usd,
      count(*) FILTER (
        WHERE cc.state IN ('reserved', 'in_flight', 'resolved')
          AND NOT ${closedCall.known}
      ) AS unpriced_calls
    FROM conversation_calls cc ${closedCall.join}
    WHERE cc.conversation_turn_id = ct.id
  ) calls
  LEFT JOIN LATERAL (
    SELECT sl.session_id FROM session_links sl
    WHERE sl.workspace_id = ct.workspace_id
      AND sl.agent_id = ct.agent_id
      AND sl.channel_id = tp.slack_channel_id
      AND sl.thread_id = tp.slack_thread_ts
      AND sl.session_id IS NOT NULL
      AND sl.closed_at IS NULL AND sl.revoked_at IS NULL
    ORDER BY sl.created_at DESC, sl.id DESC LIMIT 1
  ) link ON true
  WHERE ${where}
  ${tail}`;

function storedOf(row: PageRow): StoredConversationTurn {
  return {
    conversationId: row.conversation_id,
    channelId: row.conversation_kind === "channel" ? row.channel_id : null,
    item: {
      id: row.id,
      started_at: iso(row.created_at),
      ended_at: row.ended_at === null ? null : iso(row.ended_at),
      state: row.state,
      waiting: row.waiting,
      limit:
        row.limit_reached === null || row.limit_reached_by === null
          ? null
          : { reached: row.limit_reached, by: row.limit_reached_by },
      refusal: row.refusal,
      refusal_reserve_cost_usd: row.refusal_reserve_cost_usd,
      budget_left_usd:
        row.refusal_reserve_cost_usd === null ? null : row.budget_left_usd,
      ...(row.refusal_reserve_cost_usd !== null &&
      row.budget_left_usd !== null &&
      row.budget_root_kind !== null
        ? { budget_line_percent: budgetLinePercent(row.budget_root_kind) }
        : {}),
      ...(row.refusal_reserve_cost_usd !== null && row.budget_held === true
        ? { budget_held: true }
        : {}),
      end_reason: row.end_reason,
      end_detail: row.end_detail,
      requester: requesterOf(row),
      decision: row.decision,
      models: row.models ?? [],
      input_tokens: Number(row.input_tokens),
      output_tokens: Number(row.output_tokens),
      cost_usd: row.cost_usd,
      unpriced_calls: Number(row.unpriced_calls),
      slack_thread:
        row.team_id === null ||
        row.channel_id === null ||
        row.thread_ts === null
          ? null
          : {
              team_id: row.team_id,
              channel_id: row.channel_id,
              thread_ts: row.thread_ts,
              url: slackMessageUrl(row.channel_id, row.thread_ts),
            },
      thread_task_session_id: row.session_id,
      place: row.conversation_kind,
      decision_reason: row.decision_reason,
      read_tools: row.read_tools,
    },
  };
}

type MessageRow = {
  turn_id: string;
  input_id: ConversationInputId | null;
  web: boolean | null;
  received_at: Date | string | null;
  slack_channel_id: string | null;
  slack_ts: string | null;
  thread_team_id: string | null;
  thread_channel_id: string | null;
  thread_ts: string | null;
  proposal: {
    id: string | null;
    effect: StoredTaskProposal["effect"];
    state: StoredTaskProposal["state"];
    task_closed_reason: StoredTaskProposal["taskClosedReason"];
    unanswered: boolean;
  } | null;
  from_slack: boolean;
  source_channel_id: string | null;
  source_ts: string | null;
};

export function createPostgresConversationTurnListStore(
  db: Database,
): ConversationTurnListStore {
  async function pageOf(where: SQL, limit: number) {
    const rows = rowsOf<PageRow>(
      await db
        .execute(
          turnRows(
            where,
            sql`ORDER BY ct.created_at DESC, ct.id DESC LIMIT ${limit + 1}`,
          ),
        )
        .catch(rethrowCursorCastError),
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      rows: page,
      nextCursor:
        rows.length > limit && last
          ? encodeCreatedAtCursor({ created_at: last.cursor_at, id: last.id })
          : null,
    };
  }

  // The sessions each turn's thread opened or handed its message to, but not
  // those the cleanup of unused sessions hid.
  async function sessionIdsOf(turnIds: readonly string[]) {
    const byTurn = new Map<string, string[]>();
    if (turnIds.length === 0) return byTurn;
    const ids = sql.join(
      turnIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const rows = rowsOf<{ turn_id: string; session_id: string }>(
      await db.execute(sql`
        SELECT found.turn_id, found.session_id FROM (
          SELECT ct.id AS turn_id, sl.session_id
          FROM conversation_turns ct
          JOIN conversation_topics tp ON tp.id = ct.topic_id
          JOIN session_links sl ON sl.workspace_id = ct.workspace_id
            AND sl.agent_id = ct.agent_id
            AND sl.channel_id = tp.slack_channel_id
            AND sl.thread_id = tp.slack_thread_ts
          WHERE ct.id IN (${ids}) AND sl.session_id IS NOT NULL
          UNION
          SELECT opened.turn_id, opened.session_id
          FROM conversation_turn_sessions opened
          WHERE opened.turn_id IN (${ids})
          UNION
          SELECT ct.id, ct.routed_session_id FROM conversation_turns ct
          WHERE ct.id IN (${ids}) AND ct.task_effect = 'routed'
            AND ct.routed_session_id IS NOT NULL
        ) found
        -- The audit view alone reads this, one an owner hid as well.
        WHERE NOT ${sessionCleanupHid(sql`found.session_id`)}
        ORDER BY found.turn_id, found.session_id`),
    );
    for (const row of rows) {
      const known = byTurn.get(row.turn_id);
      if (known) known.push(row.session_id);
      else byTurn.set(row.turn_id, [row.session_id]);
    }
    return byTurn;
  }

  // The input each turn's queue entry names, when it is a message: an
  // operator's is in no input row. A Slack turn's row may be gone since
  // (a buffered message's goes at its end); its own Slack message is
  // then the first direct source with a place, its queued input first.
  async function messagesOf(turnIds: readonly string[], proposals: boolean) {
    if (turnIds.length === 0) return new Map<string, MessageRow>();
    const rows = rowsOf<MessageRow>(
      await db.execute(sql`
          SELECT ct.id AS turn_id, i.id AS input_id, i.client_message_id IS NOT NULL AS web,
            i.received_at, i.slack_channel_id, i.slack_ts,
            tp.slack_team_id AS thread_team_id,
            tp.slack_channel_id AS thread_channel_id,
            tp.slack_thread_ts AS thread_ts,
            ${
              proposals
                ? sql`(SELECT row_to_json(proposal)
              FROM ${turnProposal(sql`ct.id`)} proposal)`
                : sql`NULL`
            } AS proposal,
            ct.slack_installation_id IS NOT NULL AS from_slack,
            src.channel_id AS source_channel_id, src.ts AS source_ts
          FROM conversation_turns ct
          LEFT JOIN conversation_topics tp ON tp.id = ct.topic_id
          LEFT JOIN conversation_turn_queue q ON q.turn_id = ct.id
          LEFT JOIN conversation_inputs i ON i.id = q.input_id
            AND i.agent_id = ct.agent_id AND i.topic_id = ct.topic_id
          LEFT JOIN LATERAL (
            SELECT k.value ->> 'channel_id' AS channel_id,
              k.value ->> 'ts' AS ts
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(ct.sources -> 'direct') = 'array'
                THEN ct.sources -> 'direct' ELSE '[]'::jsonb END
            ) WITH ORDINALITY AS k(value, n)
            WHERE k.value ->> 'ts' IS NOT NULL
              AND k.value ->> 'channel_id' IS NOT NULL
            ORDER BY (k.value ->> 'input_id') IS NOT DISTINCT FROM q.input_id::text DESC,
              k.n
            LIMIT 1
          ) src ON true
          WHERE ct.id = ANY(${`{${turnIds.join(",")}}`}::uuid[])`),
    );
    return new Map(rows.map((row) => [row.turn_id, row]));
  }

  function askedOf(
    row: PageRow,
    message: MessageRow | undefined,
  ): StoredConversationTurnAsked {
    return {
      ...storedOf(row),
      thread:
        message?.thread_team_id &&
        message.thread_channel_id &&
        message.thread_ts
          ? {
              teamId: message.thread_team_id,
              channelId: message.thread_channel_id,
              ts: message.thread_ts,
            }
          : null,
      message:
        message?.input_id && message.received_at !== null
          ? {
              id: message.input_id,
              source: message.web ? "web" : "slack",
              sentAt: iso(message.received_at),
              post:
                message.slack_channel_id && message.slack_ts
                  ? {
                      channelId: message.slack_channel_id,
                      ts: message.slack_ts,
                    }
                  : null,
            }
          : null,
      slackOnly:
        message?.from_slack && message.input_id === null
          ? {
              post:
                message.source_channel_id && message.source_ts
                  ? {
                      channelId: message.source_channel_id,
                      ts: message.source_ts,
                    }
                  : null,
            }
          : null,
    };
  }

  async function detailsOf(
    rows: readonly PageRow[],
  ): Promise<StoredConversationTurnDetail[]> {
    const messages = await messagesOf(
      rows.map((row) => row.id),
      true,
    );
    return rows.map((row) => {
      const message = messages.get(row.id);
      const proposal = message?.proposal ?? null;
      return {
        ...askedOf(row, message),
        proposal: proposal && {
          ...(proposal.id === null ? {} : { id: proposal.id }),
          ...taskProposalView({
            effect: proposal.effect,
            state: proposal.state,
            taskClosedReason: proposal.task_closed_reason,
            unanswered: proposal.unanswered,
          }),
        },
      };
    });
  }

  return {
    async page(input) {
      const { rows, nextCursor } = await pageOf(
        sql`${agentTurns(input.workspaceId, input.agentId)}
          AND ${conversationSeenBy(input.viewer, sql`c`)}
          ${
            input.viewer.guest === undefined
              ? sql``
              : sql`AND NOT (ct.decision IS NOT DISTINCT FROM 'propose_routine'
                  AND ${turnToldOfUpdate(sql`ct.id`)})`
          }
          ${
            input.rootKinds === null
              ? sql``
              : sql`AND EXISTS (
                  SELECT 1 FROM conversation_turn_permits p
                  WHERE p.turn_id = ct.id
                    AND p.root_kind IN (${sql.join(
                      input.rootKinds.map((kind) => sql`${kind}`),
                      sql`, `,
                    )}))`
          }
          ${olderThan(input.cursor)}`,
        input.limit,
      );
      const messages = await messagesOf(
        rows.map((row) => row.id),
        false,
      );
      return {
        items: rows.map((row) => askedOf(row, messages.get(row.id))),
        nextCursor,
        people: await namedPeople(
          db,
          input.workspaceId,
          rows.map((row) =>
            row.requester_kind === "user" ? row.requester_id : null,
          ),
        ),
      };
    },

    async turn(input) {
      const [row] = rowsOf<PageRow>(
        await db.execute(
          turnRows(
            sql`${agentTurns(input.workspaceId, input.agentId)}
              AND ct.id = ${input.turnId}::uuid`,
            sql``,
          ),
        ),
      );
      if (row === undefined) return null;
      const [detail] = await detailsOf([row]);
      if (detail === undefined) return null;
      const [told] = rowsOf<{ of_update: boolean }>(
        await db.execute(
          sql`SELECT ${turnToldOfUpdate(sql`ct.id`)} AS of_update
            FROM conversation_turns ct WHERE ct.id = ${row.id}::uuid`,
        ),
      );
      return { ...detail, toldOfUpdate: told?.of_update !== false };
    },

    async conversationPage(input) {
      const [conversation] = rowsOf<{
        id: ConversationAuditReadResponse["conversation"]["id"];
        kind: ConversationKind;
        agent_id: ConversationAuditReadResponse["conversation"]["agent_id"];
      }>(
        await db.execute(sql`
          SELECT id, kind, agent_id FROM conversations
          WHERE workspace_id = ${input.workspaceId}::uuid
            AND id = ${input.conversationId}::uuid`),
      );
      if (conversation === undefined) return null;
      const { rows, nextCursor } = await pageOf(
        sql`${listedTurns(input.workspaceId)}
          AND ct.conversation_id = ${conversation.id}::uuid
          AND ct.agent_id = c.agent_id
          AND ct.topic_id IS NOT DISTINCT FROM ${input.topicId}::uuid
          ${olderThan(input.cursor)}`,
        input.limit,
      );
      const sessionIds = await sessionIdsOf(rows.map((row) => row.id));
      return {
        conversation,
        items: (await detailsOf(rows)).map((detail) => ({
          ...detail,
          sessionIds: sessionIds.get(detail.item.id) ?? [],
        })),
        nextCursor,
        slackTextHidden: await auditSlackTextHidden(db, input.workspaceId),
      };
    },

    repositoryReads(turnId) {
      return turnRepositoryReads(db, turnId);
    },

    channelReads(turnId, viewer) {
      return turnChannelReads(db, turnId, viewer);
    },

    async texts(input) {
      const inputs = await inputTexts(db, input.inputIds);
      if (input.turnId === null) return { inputs, answer: null };
      const answers = await turnAnswerTexts(db, [input.turnId]);
      return { inputs, answer: answers.get(input.turnId)?.text ?? null };
    },
  };
}
