import {
  type AnswerChannelsRead,
  CONVERSATION_TURN_OUTPUT_BLOCKED,
  type ConversationDeletion,
  type ConversationId,
  type ConversationInputId,
  type ConversationInputSlackMirror,
  type ConversationTopicId,
  type ConversationTurnDecision,
  type ConversationTurnId,
  type ConversationTurnState,
  DM_TOPIC_PREVIEW_CHARS,
  type DmHiddenTopic,
  type DmMessage,
  type DmNotStartedReason,
  type DmTaskRefused,
  type DmTopicItem,
  type DmTurn,
  type DmTurnEndReason,
  SLACK_CHANNEL_THREAD_TS,
  slackMessageUrl,
} from "@werft-ai/contracts";
import type {
  DirectMessageReadStore,
  DirectMessageTopicPlace,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { sessionVisibleTo } from "../access-control/index.ts";
import { rolloutOf } from "../agents/index.ts";
import {
  decodeCreatedAtCursor,
  decodeMicrosCursor,
  encodeCreatedAtCursor,
  encodeMicrosCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { openedByPersonRoutine } from "../routines/index.ts";
import { readReason } from "../schema-shared.ts";
import {
  filesOfInputs,
  fromSessions,
  sessionAlias,
  sessionCleanedUp,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { replyLate } from "../surface/index.ts";
import { answerChannelsRead } from "./answer-channels.ts";
import { hiddenInSlack } from "./hidden-conversation-rows.ts";
import {
  hidesTopic,
  topicHidden,
  wentToHidden,
} from "./hidden-conversations.ts";
import { inputTexts, turnAnswerTexts } from "./input-texts.ts";
import { threadWorkSession } from "./session-work.ts";

type TurnRow = {
  id: ConversationTurnId;
  created_at: Date | string;
  ended_at: Date | string | null;
  state: ConversationTurnState;
  decision: ConversationTurnDecision | null;
  end_reason: string | null;
  end_detail: string | null;
  limit_reached: DmTurnEndReason | null;
  refusal: DmTurnEndReason | null;
  input_id: ConversationInputId | null;
  attempt: number | null;
  queue_state: string | null;
  queued_at: Date | string | null;
  outcome: unknown;
};

// One conversation turn `ct` that ran (never a web input's holder row), with
// its queue entry, which names the input it answers and which try it was.
const TURN_COLUMNS = sql`ct.id, ct.created_at, ct.ended_at, ct.state,
  ct.decision, ct.end_reason, ct.end_detail, ct.limit_reached,
  -- An older image keeps no refused_by: its budget refusal was the account's.
  (SELECT COALESCE(p.refused_by, 'budget') FROM conversation_turn_permits p
    WHERE p.turn_id = ct.id AND p.refusal = 'budget'
      AND ct.state = 'no_decision') AS refusal,
  q.input_id, q.attempt, q.state AS queue_state, q.created_at AS queued_at,
  q.outcome`;
export const TURN_FROM = sql`conversation_turns ct
  LEFT JOIN conversation_turn_queue q ON q.turn_id = ct.id`;
// A turn whose input is no web message: a Slack message's, or one queued
// before the queue kept its input.
export const notWebTurn = (input: SQL) => sql`NOT EXISTS (
  SELECT 1 FROM conversation_inputs w
  WHERE w.id = ${input} AND w.client_message_id IS NOT NULL)`;

/**
 * The topic `tp`'s first Slack message is in no row of its own: no turn took
 * a Slack message of it and its thread is no web message's mirror. An agent
 * whose conversations were not on hands such a message to a task session. The
 * agent's own line over a run of the person's routine is no such message.
 */
export const SLACK_ROOT_ONLY = sql`(tp.slack_thread_ts IS NOT NULL
  AND NOT ${openedByPersonRoutine(sql`tp.session_id`)}
  AND NOT EXISTS (SELECT 1 FROM ${TURN_FROM}
    WHERE ct.topic_id = tp.id AND ct.origin = 'm2'
      AND ${notWebTurn(sql`q.input_id`)})
  AND NOT EXISTS (SELECT 1 FROM conversation_inputs w
    WHERE w.topic_id = tp.id AND w.client_message_id IS NOT NULL
      AND w.slack_ts = tp.slack_thread_ts))`;
// Of a topic in SLACK_ROOT_ONLY alone: the session its thread opened, named
// only when the DM's person sees it and the cleanup of unused sessions did
// not hide it, whoever reads the DM. The subquery names
// its own `tp`, so the topic comes in as `own`; sessionVisibleTo reads the
// table by its own name. No agent is named to it: the session is the DM's,
// and a DM's door is its person alone.
const taskSession = (db: Database, person: string | null) => {
  if (person === null) return sql`NULL::uuid`;
  const s = sessionAlias("sessions");
  return sql`CASE WHEN ${SLACK_ROOT_ONLY} THEN (SELECT ${s}.id
  ${fromSessions("sessions")}
  WHERE ${s}.id = ${threadWorkSession(sql`own.agent_id`, sql`own.topic_id`)}
    AND ${sessionVisibleTo(db, { userId: person, apiKeyId: null, agentIds: [] })}
    AND NOT ${sessionCleanedUp(sql`${s}.id`)}) END`;
};

export async function dmPerson(
  db: Database,
  workspaceId: string,
  conversationId: ConversationId,
): Promise<string | null> {
  const [row] = rowsOf<{ person_user_id: string | null }>(
    await db.execute(sql`
      SELECT person_user_id FROM conversations
      WHERE id = ${conversationId}::uuid
        AND workspace_id = ${workspaceId}::uuid`),
  );
  return row?.person_user_id ?? null;
}

const OWN_TOPIC = sql`CROSS JOIN LATERAL
  (SELECT tp.id AS topic_id, tp.agent_id) own`;

export const iso = (value: Date | string) => new Date(value).toISOString();

const QUEUE_FAILURES: Record<string, DmTurnEndReason> = {
  not_taken: "not_taken",
  stale: "not_taken",
  lease_expired: "lease_expired",
  emergency_stopped: "stopped",
  rollout_lowered: "stopped",
  dm_turned_off: "dm_turned_off",
};

/** What refused a message that waited, as the server kept it on its turn. */
const REFUSALS: Record<string, DmTurnEndReason> = {
  requester_not_allowed: "no_right",
  requester_unconfirmed: "unconfirmed",
  agent_inactive: "stopped",
  rollout_off: "stopped",
  dm_off: "dm_turned_off",
};

function endReasonOf(row: TurnRow): DmTurnEndReason | null {
  switch (row.state) {
    case "running":
    case "received":
      return null;
    case "decided":
      return "decided";
    case "voided_by_delete":
      return "deleted";
  }
  if (row.refusal !== null) return row.refusal;
  if (row.limit_reached !== null) return row.limit_reached;
  const refused =
    row.end_detail === null ? undefined : REFUSALS[row.end_detail];
  if (refused !== undefined) return refused;
  // The queue's word on it, while the queue still keeps it.
  const outcome = row.outcome as {
    outcome?: unknown;
    reason?: unknown;
    detail?: unknown;
  } | null;
  if (outcome?.outcome === "failed" && typeof outcome.reason === "string") {
    if (outcome.detail === CONVERSATION_TURN_OUTPUT_BLOCKED)
      return CONVERSATION_TURN_OUTPUT_BLOCKED;
    return QUEUE_FAILURES[outcome.reason] ?? "failed";
  }
  // Ended before it was queued, the queue never holding it.
  if (row.queue_state === null && row.end_reason === "dm_turned_off") {
    return "dm_turned_off";
  }
  return "failed";
}

function turnStateOf(row: TurnRow): DmTurn["state"] {
  if (row.state !== "running") return "ended";
  return row.queue_state === "queued" ? "waiting" : "running";
}

function turnOf(
  row: TopicTurnRow,
  answers: Awaited<ReturnType<typeof turnAnswerTexts>>,
  reads: Map<ConversationTurnId, AnswerChannelsRead>,
): DmTurn {
  const state = turnStateOf(row);
  const endReason = endReasonOf(row);
  const reserveCost =
    endReason === "budget" ? row.refusal_reserve_cost_usd : null;
  return {
    id: row.id,
    attempt: row.attempt,
    state,
    waiting:
      state === "waiting" && row.queued_at !== null
        ? { since: iso(row.queued_at), reason: "queued" }
        : null,
    started_at: iso(row.created_at),
    ended_at: row.ended_at === null ? null : iso(row.ended_at),
    decision: row.decision,
    end_reason: endReason,
    ...(reserveCost === null ? {} : { budget_short: true }),
    ...(reserveCost !== null && row.budget_held === true
      ? { budget_held: true }
      : {}),
    refusal_reserve_cost_usd: reserveCost,
    budget_left_usd: reserveCost === null ? null : row.budget_left_usd,
    answer:
      row.decision === "reply" ? (answers.get(row.id)?.text ?? null) : null,
    channels_read: reads.get(row.id) ?? null,
    ...(row.slack_late === true && { slack_late: true as const }),
    ...(row.task_refused === null ? {} : { task_refused: row.task_refused }),
    ...draftOf(row),
  };
}

function draftOf(
  row: TopicTurnRow,
): Pick<DmTurn, "task_refused" | "task_draft"> {
  if (row.draft_text === null) return {};
  if (row.draft_source_deleted === true) return { task_refused: "unclear" };
  return {
    task_draft: {
      text: row.draft_text,
      repository: row.draft_repository,
      state: row.draft_accepted ? "accepted" : "open",
    },
  };
}

export const slackThreadOf = (channelId: string | null, ts: string | null) =>
  channelId === null || ts === null
    ? null
    : { url: slackMessageUrl(channelId, ts) };

/** A web message's first line with text, cut to the preview's length. */
function previewOf(text: string): string {
  const line = text.split(/\r?\n/).find((part) => part.trim() !== "") ?? "";
  return Array.from(line.trim()).slice(0, DM_TOPIC_PREVIEW_CHARS).join("");
}

type TopicRow = {
  id: ConversationTopicId;
  cursor_at: string;
  created_at: Date | string;
  last_activity_at: Date | string;
  slack_channel_id: string | null;
  slack_thread_ts: string | null;
  first_web_id: ConversationInputId | null;
  first_web_at: Date | string | null;
  first_other_at: Date | string | null;
  task_session_id: string | null;
  open: boolean;
} & { [K in keyof TurnRow as `last_${K}`]: TurnRow[K] | null };

function lastTurnOf(row: TopicRow): DmTopicItem["last_turn"] {
  if (row.last_id === null || row.last_state === null) return null;
  const turn: TurnRow = {
    id: row.last_id,
    created_at: row.last_created_at ?? row.created_at,
    ended_at: row.last_ended_at,
    state: row.last_state,
    decision: row.last_decision,
    end_reason: row.last_end_reason,
    end_detail: row.last_end_detail,
    limit_reached: row.last_limit_reached,
    refusal: row.last_refusal,
    input_id: row.last_input_id,
    attempt: row.last_attempt,
    queue_state: row.last_queue_state,
    queued_at: row.last_queued_at,
    outcome: row.last_outcome,
  };
  return {
    state: turnStateOf(turn),
    decision: turn.decision,
    end_reason: endReasonOf(turn),
  };
}

export function firstMessageOf(
  row: Pick<TopicRow, "first_web_id" | "first_web_at" | "first_other_at">,
  texts: Map<ConversationInputId, string>,
): DmTopicItem["first_message"] {
  const web = row.first_web_at === null ? null : new Date(row.first_web_at);
  const other =
    row.first_other_at === null ? null : new Date(row.first_other_at);
  if (
    web !== null &&
    row.first_web_id !== null &&
    (other === null || web <= other)
  ) {
    const text = texts.get(row.first_web_id);
    return text === undefined
      ? { source: "web", preview: null, body_state: "unavailable" }
      : { source: "web", preview: previewOf(text), body_state: null };
  }
  if (other === null) return null;
  // The list never reads Slack.
  return { source: "slack", preview: null, body_state: "not_loaded" };
}

type WebInputRow = {
  id: ConversationInputId;
  topic_id: ConversationTopicId;
  us: string;
  received_at: Date | string;
  slack_channel_id: string | null;
  slack_ts: string | null;
  slack_mirror: ConversationInputSlackMirror;
  not_started_reason: string | null;
};

type TopicTurnRow = TurnRow & {
  // Set only when the call's reserve alone took the budget over its line.
  refusal_reserve_cost_usd: string | null;
  budget_left_usd: string | null;
  budget_held: boolean | null;
  task_refused: DmTaskRefused | null;
  draft_text: string | null;
  draft_repository: string | null;
  draft_accepted: boolean;
  draft_source_deleted: boolean | null;
  slack_late: boolean | null;
  topic_id: ConversationTopicId;
  us: string;
  engaged_channel_id: string | null;
  engaged_ts: string | null;
  engaged_deleted: boolean;
};

type Placed = {
  topicId: ConversationTopicId;
  us: bigint;
  key: string;
  message: DmMessage;
};

type TopicHead = {
  id: ConversationTopicId;
  created_at: Date | string;
  agent_id: string;
  conversation_kind: string;
  slack_team_id: string | null;
  slack_channel_id: string | null;
  slack_thread_ts: string | null;
  floor: boolean;
  us: string;
  slack_root: boolean;
  task_session_id: string | null;
  open: boolean;
};

export const microsOf = (at: SQL) =>
  sql`floor(extract(epoch FROM ${at}) * 1000000)::bigint`;

// The conversation's topics `tp`, but not one an owner hid.
export const shownTopic = (input: {
  workspaceId: string;
  conversationId: ConversationId;
}) => sql`tp.workspace_id = ${input.workspaceId}::uuid
  AND tp.conversation_id = ${input.conversationId}::uuid
  AND NOT ${topicHidden("tp")}`;

const WEB_TURN = sql`ct.slack_installation_id IS NULL AND ct.requester_kind = 'user'`;

/**
 * The web turn `ct` gave its message to a session, a new one or one there is,
 * with no word yet of what came of it.
 */
const TASK_UNSETTLED = sql`(ct.state = 'decided'
  AND ct.decision IN ('spawn_task', 'route_to_task')
  AND ${WEB_TURN} AND ct.task_effect IS NULL
  -- A draft waits on its person, however long.
  AND NOT EXISTS (SELECT 1 FROM web_task_drafts wd
    WHERE wd.turn_id = ct.id AND wd.accepted_body IS NULL))`;

/** A pass is still to look at turn `ct`, and does what it decided. */
const PASS_DUE = sql`(ct.slack_status_reset_at IS NULL
  OR ct.web_effects_due IS TRUE)`;

/**
 * The turn `ct` has something still to come: its answer, or the session a web
 * message's decision asked for, or why there is none.
 */
const TURN_OPEN = sql`(ct.origin = 'm2' AND (ct.state = 'running'
  OR (${TASK_UNSETTLED} AND ${PASS_DUE})))`;

/** Why no session has the message, or that no pass is to give it one. */
const TASK_REFUSED = sql`CASE
  WHEN ${TASK_UNSETTLED} AND NOT ${PASS_DUE} THEN 'failed'
  WHEN ct.decision = 'route_to_task' AND ${WEB_TURN}
    AND ct.task_effect IN ('refused', 'failed')
    THEN coalesce(ct.task_refused, 'failed')
  ELSE ct.task_refused END AS task_refused`;

/**
 * The draft `wd` of turn `ct` that its person may still start, or whose
 * session is about to open. One made of a message deleted since is not told:
 * what stands in its place is that there is none.
 */
const DRAFT_COLUMNS = sql`COALESCE(wd.accepted_body, wd.body) AS draft_text,
  wd.repository AS draft_repository,
  wd.accepted_body IS NOT NULL AS draft_accepted,
  wd.accepted_body IS NULL AND EXISTS (
    SELECT 1 FROM jsonb_path_query(wd.sources, '$.*[*]') k
    LEFT JOIN conversation_inputs ki ON ki.id = (k ->> 'input_id')::uuid
    JOIN deleted_sources ds ON ds.workspace_id = ct.workspace_id
      AND ds.team_id = COALESCE(k ->> 'team_id', ki.slack_team_id)
      AND ds.channel_id = COALESCE(k ->> 'channel_id', ki.slack_channel_id)
      AND ds.ts = COALESCE(k ->> 'ts', ki.slack_ts)) AS draft_source_deleted`;
const DRAFT_FROM = sql`LEFT JOIN web_task_drafts wd
  ON wd.turn_id = ct.id AND ct.task_effect IS NULL
    AND (wd.accepted_body IS NULL OR ${PASS_DUE})`;

/** Those of `topicIds` that are the conversation's. */
export async function topicHeads(
  db: Database,
  input: { workspaceId: string; conversationId: ConversationId },
  topicIds: readonly ConversationTopicId[],
): Promise<TopicHead[]> {
  if (topicIds.length === 0) return [];
  const person = await dmPerson(db, input.workspaceId, input.conversationId);
  return rowsOf<TopicHead>(
    await db.execute(sql`
      SELECT tp.id, tp.created_at, tp.agent_id, tp.conversation_kind,
        tp.slack_team_id,
        tp.slack_channel_id, tp.slack_thread_ts, tp.floor,
        ${microsOf(sql`tp.created_at`)}::text AS us,
        ${SLACK_ROOT_ONLY} AS slack_root,
        ${taskSession(db, person)} AS task_session_id,
        EXISTS (SELECT 1 FROM conversation_turns ct
          WHERE ct.topic_id = tp.id AND ${TURN_OPEN}) AS open
      FROM conversation_topics tp
      ${OWN_TOPIC}
      WHERE tp.id = ANY(${`{${topicIds.join(",")}}`}::uuid[])
        AND ${shownTopic(input)}`),
  );
}

export const placeOf = (topic: TopicHead): DirectMessageTopicPlace => {
  // The talk's own messages are in no thread of the DM.
  const ts = topic.floor ? SLACK_CHANNEL_THREAD_TS : topic.slack_thread_ts;
  return {
    agentId: topic.agent_id,
    thread:
      topic.slack_team_id === null ||
      topic.slack_channel_id === null ||
      ts === null
        ? null
        : {
            teamId: topic.slack_team_id,
            channelId: topic.slack_channel_id,
            ts,
          },
    dm: topic.conversation_kind === "dm",
  };
};

/**
 * A web message `i`, or turn `ct`'s Slack message `engaged`, went to no thread
 * an owner hid.
 */
export const shownWebMessage = sql`NOT ${wentToHidden({
  id: sql`i.id`,
  workspaceId: sql`i.workspace_id`,
  teamId: sql`i.slack_team_id`,
  channelId: sql`i.slack_channel_id`,
  ts: sql`i.slack_ts`,
})}`;
export const shownSlackMessage = sql`NOT ${wentToHidden({
  id: sql`q.input_id`,
  workspaceId: sql`ct.workspace_id`,
  teamId: sql`engaged.team_id`,
  channelId: sql`engaged.channel_id`,
  ts: sql`engaged.ts`,
})}`;
/** The post turn `ct` took, as `engaged`. */
export const ENGAGED = sql`LEFT JOIN LATERAL (
  SELECT e.team_id, e.channel_id, e.ts FROM conversation_engagements e
  WHERE e.conversation_turn_id = ct.id
  ORDER BY e.ts LIMIT 1
) engaged ON true`;

/**
 * The messages of the topics, or those of them `keys` names, in time order;
 * web bodies are not read yet.
 */
export async function placedMessages(
  db: Database,
  topics: readonly TopicHead[],
  keys?: readonly string[],
): Promise<Placed[]> {
  const topicIds = `{${topics.map((topic) => topic.id).join(",")}}`;
  const named = keys && `{${keys.join(",")}}`;
  const webRows = rowsOf<WebInputRow>(
    await db.execute(sql`
      SELECT i.id, i.topic_id, ${microsOf(sql`i.received_at`)}::text AS us,
        i.received_at, i.slack_channel_id, i.slack_ts, i.slack_mirror,
        i.not_started_reason
      FROM conversation_inputs i
      WHERE i.topic_id = ANY(${topicIds}::uuid[])
        ${named === undefined ? sql`` : sql`AND i.id = ANY(${named}::uuid[])`}
        AND i.client_message_id IS NOT NULL AND ${shownWebMessage}`),
  );
  const turnRows = rowsOf<TopicTurnRow>(
    await db.execute(sql`
      SELECT ${TURN_COLUMNS}, ct.topic_id, ${TASK_REFUSED}, ${DRAFT_COLUMNS},
        ct.decision = 'reply' AND ${replyLate(sql`ct.id`)} AS slack_late,
        (SELECT p.refused_reserve_cost_usd::text
          FROM conversation_turn_permits p
          WHERE p.turn_id = ct.id AND p.refusal = 'budget'
            AND p.refused_by = 'budget'
            AND p.unknown_price_too IS NOT TRUE
            AND ct.state = 'no_decision') AS refusal_reserve_cost_usd,
        (SELECT p.refused_budget_left_usd::text
          FROM conversation_turn_permits p
          WHERE p.turn_id = ct.id) AS budget_left_usd,
        (SELECT p.refused_budget_held
          FROM conversation_turn_permits p
          WHERE p.turn_id = ct.id) AS budget_held,
        ${microsOf(sql`ct.created_at`)}::text AS us,
        engaged.channel_id AS engaged_channel_id, engaged.ts AS engaged_ts,
        EXISTS (SELECT 1 FROM deleted_sources d
          WHERE d.workspace_id = ct.workspace_id
            AND d.team_id = engaged.team_id
            AND d.channel_id = engaged.channel_id
            AND d.ts = engaged.ts) AS engaged_deleted
      FROM ${TURN_FROM}
      ${DRAFT_FROM}
      ${ENGAGED}
      WHERE ct.topic_id = ANY(${topicIds}::uuid[]) AND ct.origin = 'm2'
        AND ${shownSlackMessage}
        ${named === undefined ? sql`` : sql`AND COALESCE(q.input_id, ct.id) = ANY(${named}::uuid[])`}
      ORDER BY q.attempt NULLS FIRST, ct.created_at, ct.id`),
  );
  // A message is the input its tries share; a turn the queue never named
  // an input for is one of its own.
  const tries = new Map<string, TopicTurnRow[]>();
  for (const row of turnRows) {
    const key = row.input_id ?? row.id;
    tries.set(key, [...(tries.get(key) ?? []), row]);
  }
  const replied = turnRows.flatMap((row) =>
    row.decision === "reply" ? [row.id] : [],
  );
  const answers = await turnAnswerTexts(db, replied);
  const reads = await answerChannelsRead(db, replied);
  const placed: Placed[] = [];
  for (const web of webRows) {
    const turns = tries.get(web.id) ?? [];
    tries.delete(web.id);
    placed.push({
      topicId: web.topic_id,
      us: BigInt(web.us),
      key: web.id,
      message: {
        id: web.id,
        source: "web",
        sent_at: iso(web.received_at),
        body: null,
        body_state: null,
        slack:
          web.slack_channel_id === null || web.slack_ts === null
            ? null
            : {
                ts: web.slack_ts,
                url: slackMessageUrl(web.slack_channel_id, web.slack_ts),
              },
        mirror: web.slack_ts === null ? web.slack_mirror : "posted",
        // A turn it got since answers for it instead.
        not_started:
          turns.length > 0 || web.not_started_reason === null
            ? null
            : {
                reason: readReason<DmNotStartedReason>(web.not_started_reason),
              },
        turns: turns.map((row) => turnOf(row, answers, reads)),
      },
    });
  }
  for (const [key, rows] of tries) {
    const [first] = rows;
    if (first === undefined) continue;
    const earliest = rows.reduce((a, b) =>
      BigInt(b.us) < BigInt(a.us) ? b : a,
    );
    const engaged = rows.find((row) => row.engaged_ts !== null);
    placed.push({
      topicId: first.topic_id,
      us: BigInt(earliest.us),
      key,
      message: {
        id: first.input_id,
        source: "slack",
        sent_at: iso(earliest.created_at),
        body: null,
        body_state: engaged?.engaged_deleted ? "deleted" : "not_loaded",
        slack:
          engaged?.engaged_channel_id == null || engaged.engaged_ts === null
            ? null
            : {
                ts: engaged.engaged_ts,
                url: slackMessageUrl(
                  engaged.engaged_channel_id,
                  engaged.engaged_ts,
                ),
              },
        mirror: null,
        not_started: null,
        turns: rows.map((row) => turnOf(row, answers, reads)),
      },
    });
  }
  for (const topic of topics) {
    if (
      !topic.slack_root ||
      (keys !== undefined && !keys.includes(topic.id)) ||
      topic.slack_channel_id === null ||
      topic.slack_thread_ts === null
    ) {
      continue;
    }
    placed.push({
      topicId: topic.id,
      us: BigInt(topic.us),
      key: topic.id,
      message: {
        id: null,
        source: "slack",
        sent_at: iso(topic.created_at),
        body: null,
        body_state: "not_loaded",
        slack: {
          ts: topic.slack_thread_ts,
          url: slackMessageUrl(topic.slack_channel_id, topic.slack_thread_ts),
        },
        mirror: null,
        not_started: null,
        turns: [],
      },
    });
  }
  return placed.sort(compare);
}

/** The page's messages, each web one with its text and files. */
export async function withBodies(
  db: Database,
  page: readonly Placed[],
): Promise<DmMessage[]> {
  const web = page.flatMap(({ message }) =>
    message.source === "web" && message.id !== null ? [message.id] : [],
  );
  const texts = await inputTexts(db, web);
  const sent = await filesOfInputs(db, web);
  return page.map(({ message }) => {
    if (message.source !== "web" || message.id === null) return message;
    const body = texts.get(message.id);
    const files = sent.get(message.id);
    return {
      ...message,
      ...(body === undefined ? { body_state: "unavailable" } : { body }),
      ...(files && { files }),
    };
  });
}

/** The conversation's topics an owner hid, oldest first. */
export async function hiddenTopics(
  db: Database,
  input: { workspaceId: string; conversationId: ConversationId },
): Promise<DmHiddenTopic[]> {
  const rows = rowsOf<{
    id: ConversationTopicId;
    created_at: Date | string;
    hidden_at: Date | string;
    deletion: ConversationDeletion | null;
    in_slack: boolean;
  }>(
    await db.execute(sql`
      SELECT tp.id, tp.created_at, h.hidden_at, h.deletion, h.in_slack
      FROM conversation_topics tp
      CROSS JOIN LATERAL (
        SELECT hc.hidden_at, ${hiddenInSlack} AS in_slack,
          CASE WHEN hc.state IN ('deleting', 'deleted') THEN hc.state END
            AS deletion
        FROM hidden_conversations hc WHERE ${hidesTopic}
        ORDER BY hc.state = 'deleted', hc.hidden_at LIMIT 1) h
      WHERE tp.workspace_id = ${input.workspaceId}::uuid
        AND tp.conversation_id = ${input.conversationId}::uuid
      ORDER BY tp.created_at, tp.id`),
  );
  return rows.map((row) => ({
    topic_id: row.id,
    started_at: iso(row.created_at),
    hidden_at: iso(row.hidden_at),
    deletion: row.deletion,
    in_slack: row.in_slack,
  }));
}

/** Whether a turn of the conversation has something still to come. */
export async function turnOpen(
  db: Database,
  input: { workspaceId: string; conversationId: ConversationId },
): Promise<boolean> {
  const [row] = rowsOf<{ open: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (SELECT 1 FROM conversation_turns ct
        WHERE ct.workspace_id = ${input.workspaceId}::uuid
          AND ct.conversation_id = ${input.conversationId}::uuid
          AND ${TURN_OPEN}) AS open`),
  );
  return row?.open ?? false;
}

/**
 * The sessions each turn opened that the DM's person sees now, whoever reads
 * the DM, in the order they opened.
 */
async function openedSessions(
  db: Database,
  person: string | null,
  turnIds: readonly ConversationTurnId[],
): Promise<{ turn_id: ConversationTurnId; session_id: string }[]> {
  if (person === null || turnIds.length === 0) return [];
  const s = sessionAlias("sessions");
  return rowsOf(
    await db.execute(sql`
      SELECT o.turn_id, o.session_id
      ${fromSessions("sessions")}
      JOIN conversation_turn_sessions o ON o.session_id = ${s}.id
      WHERE o.turn_id = ANY(${`{${turnIds.join(",")}}`}::uuid[])
        AND ${sessionVisibleTo(db, { userId: person, apiKeyId: null, agentIds: [] })}
        AND NOT ${sessionCleanedUp(sql`${s}.id`)}
      ORDER BY o.created_at, o.session_id`),
  );
}

function compare(
  a: { us: bigint; key: string },
  b: { us: bigint; key: string },
) {
  if (a.us !== b.us) return a.us < b.us ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

export function createPostgresDirectMessageReadStore(
  db: Database,
): DirectMessageReadStore {
  return {
    async dmConversation(input) {
      const [row] = rowsOf<{ id: ConversationId }>(
        await db.execute(sql`
          SELECT id FROM conversations
          WHERE workspace_id = ${input.workspaceId}::uuid
            AND agent_id = ${input.agentId}::uuid
            AND kind = 'dm' AND person_user_id = ${input.personUserId}::uuid`),
      );
      return row?.id ?? null;
    },

    async topics(input) {
      const cursor = input.cursor ? decodeCreatedAtCursor(input.cursor) : null;
      const person = await dmPerson(
        db,
        input.workspaceId,
        input.conversationId,
      );
      const rows = rowsOf<TopicRow>(
        await db
          .execute(
            sql`
            SELECT tp.id, tp.created_at::text AS cursor_at, tp.created_at,
              tp.slack_channel_id, tp.slack_thread_ts,
              GREATEST(tp.created_at,
                (SELECT max(i.received_at) FROM conversation_inputs i
                  WHERE i.topic_id = tp.id AND i.client_message_id IS NOT NULL),
                (SELECT max(COALESCE(ct.ended_at, ct.created_at))
                  FROM conversation_turns ct
                  WHERE ct.topic_id = tp.id AND ct.origin = 'm2')
              ) AS last_activity_at,
              first_web.id AS first_web_id,
              first_web.received_at AS first_web_at,
              COALESCE((SELECT min(ct.created_at) FROM ${TURN_FROM}
                WHERE ct.topic_id = tp.id AND ct.origin = 'm2'
                  AND ${notWebTurn(sql`q.input_id`)}),
                CASE WHEN ${SLACK_ROOT_ONLY} THEN tp.created_at END
              ) AS first_other_at,
              ${taskSession(db, person)} AS task_session_id,
              EXISTS (SELECT 1 FROM conversation_turns ct
                WHERE ct.topic_id = tp.id AND ${TURN_OPEN}) AS open,
              lt.id AS last_id, lt.created_at AS last_created_at,
              lt.ended_at AS last_ended_at, lt.state AS last_state,
              lt.decision AS last_decision, lt.end_reason AS last_end_reason,
              lt.end_detail AS last_end_detail,
              lt.limit_reached AS last_limit_reached,
              lt.refusal AS last_refusal, lt.input_id AS last_input_id,
              lt.attempt AS last_attempt, lt.queue_state AS last_queue_state,
              lt.queued_at AS last_queued_at, lt.outcome AS last_outcome
            FROM conversation_topics tp
            ${OWN_TOPIC}
            LEFT JOIN LATERAL (
              SELECT i.id, i.received_at FROM conversation_inputs i
              WHERE i.topic_id = tp.id AND i.client_message_id IS NOT NULL
              ORDER BY i.seq LIMIT 1
            ) first_web ON true
            LEFT JOIN LATERAL (
              SELECT ${TURN_COLUMNS} FROM ${TURN_FROM}
              WHERE ct.topic_id = tp.id AND ct.origin = 'm2'
              ORDER BY ct.created_at DESC, ct.id DESC LIMIT 1
            ) lt ON true
            WHERE ${shownTopic(input)}
              ${
                cursor === null
                  ? sql``
                  : sql`AND (tp.created_at, tp.id) < (${cursor.created_at}::timestamptz, ${cursor.id}::uuid)`
              }
            ORDER BY tp.created_at DESC, tp.id DESC
            LIMIT ${input.limit + 1}`,
          )
          .catch(rethrowCursorCastError),
      );
      const page = rows.slice(0, input.limit);
      const texts = await inputTexts(
        db,
        page.flatMap((row) =>
          row.first_web_id === null ? [] : [row.first_web_id],
        ),
      );
      const last = page[page.length - 1];
      return {
        items: page.map((row) => ({
          id: row.id,
          started_at: iso(row.created_at),
          last_activity_at: iso(row.last_activity_at),
          first_message: firstMessageOf(row, texts),
          open: row.open,
          last_turn: lastTurnOf(row),
          slack_thread: slackThreadOf(
            row.slack_channel_id,
            row.slack_thread_ts,
          ),
          task_session_id: row.task_session_id,
        })),
        nextCursor:
          rows.length > input.limit && last
            ? encodeCreatedAtCursor({ created_at: last.cursor_at, id: last.id })
            : null,
      };
    },

    async topic(input) {
      const cursor = input.cursor ? decodeMicrosCursor(input.cursor) : null;
      const [topic] = await topicHeads(db, input, [input.topicId]);
      if (topic === undefined) return null;
      const placed = await placedMessages(db, [topic]);
      const before =
        cursor === null
          ? placed
          : placed.filter(
              (item) =>
                compare(item, { us: BigInt(cursor.us), key: cursor.id }) < 0,
            );
      const page = before.slice(-input.limit);
      const [oldest] = page;
      return {
        ...placeOf(topic),
        topic: {
          id: topic.id,
          started_at: iso(topic.created_at),
          open: topic.open,
          slack_thread: slackThreadOf(
            topic.slack_channel_id,
            topic.slack_thread_ts,
          ),
          task_session_id: topic.task_session_id,
        },
        messages: await withBodies(db, page),
        nextCursor:
          before.length > page.length && oldest !== undefined
            ? encodeMicrosCursor({ us: oldest.us.toString(), id: oldest.key })
            : null,
      };
    },

    async messages(input) {
      const cursor = input.cursor ? decodeMicrosCursor(input.cursor) : null;
      // The page's messages by the same time and key `placedMessages` gives
      // them; only they are then read.
      const keys = rowsOf<{ topic_id: ConversationTopicId; key: string }>(
        await db.execute(sql`
          WITH own_topics AS (
            SELECT tp.* FROM conversation_topics tp
            WHERE ${shownTopic(input)}
          ), placed AS (
            SELECT i.topic_id, i.id AS key, ${microsOf(sql`i.received_at`)} AS us
            FROM own_topics tp
            JOIN conversation_inputs i ON i.topic_id = tp.id
            WHERE i.client_message_id IS NOT NULL AND ${shownWebMessage}
            UNION ALL
            SELECT ct.topic_id, COALESCE(q.input_id, ct.id),
              min(${microsOf(sql`ct.created_at`)})
            FROM ${TURN_FROM}
            JOIN own_topics tp ON tp.id = ct.topic_id
            ${ENGAGED}
            WHERE ct.origin = 'm2' AND ${notWebTurn(sql`q.input_id`)}
              AND ${shownSlackMessage}
            GROUP BY 1, 2
            UNION ALL
            SELECT tp.id, tp.id, ${microsOf(sql`tp.created_at`)}
            FROM own_topics tp WHERE ${SLACK_ROOT_ONLY}
          )
          SELECT topic_id, key FROM placed
          ${
            cursor === null
              ? sql``
              : sql`WHERE (us, key) < (${cursor.us}::numeric, ${cursor.id}::uuid)`
          }
          ORDER BY us DESC, key DESC
          LIMIT ${input.limit + 1}`),
      );
      const shown = keys.slice(0, input.limit);
      const topics = await topicHeads(db, input, [
        ...new Set(shown.map((row) => row.topic_id)),
      ]);
      const page = await placedMessages(
        db,
        topics,
        shown.map((row) => row.key),
      );
      const bodies = await withBodies(db, page);
      const opened = await openedSessions(
        db,
        await dmPerson(db, input.workspaceId, input.conversationId),
        page.flatMap(({ message }) => message.turns.map((turn) => turn.id)),
      );
      const taskOf = new Map(
        topics.map((topic) => [topic.id as string, topic.task_session_id]),
      );
      const [oldest] = page;
      return {
        places: new Map(topics.map((topic) => [topic.id, placeOf(topic)])),
        messages: page.map(({ topicId, key }, index) => {
          const message = bodies[index] as DmMessage;
          // A topic's Slack first message, whose key is the topic itself.
          const task = taskOf.get(key);
          return {
            ...message,
            topic_id: topicId,
            session_ids: task
              ? [task]
              : opened.flatMap((row) =>
                  message.turns.some((turn) => turn.id === row.turn_id)
                    ? [row.session_id]
                    : [],
                ),
          };
        }),
        nextCursor:
          keys.length > input.limit && oldest !== undefined
            ? encodeMicrosCursor({ us: oldest.us.toString(), id: oldest.key })
            : null,
        hiddenTopics: await hiddenTopics(db, input),
        open: await turnOpen(db, input),
      };
    },

    rollout(input) {
      return rolloutOf(db, input);
    },
  };
}
