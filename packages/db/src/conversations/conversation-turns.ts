import { createHash, randomUUID } from "node:crypto";
import type {
  ConversationId,
  ConversationProposalEffect,
  ConversationRouteEffect,
  ConversationRoutineProposalEffect,
  ConversationTaskEffect,
  ConversationTopicId,
  ConversationTurnId,
  DmTaskRefused,
  EngagementKind,
} from "@werft-ai/contracts";
import {
  placeSource,
  type RequesterRefusal,
  type StoredSourceSet,
  sourceSetOf,
  storedSourceSet,
} from "@werft-ai/platform";
import { eq, type SQL, sql } from "drizzle-orm";
import { madeBy } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { conversationTopics, conversationTurns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import type { StoppedScope } from "./channel-turn-stops.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";
import { lockSlackChannelMarks } from "./source-mark-lock.ts";

// A conversation turn has no state past these.
const ENDED_CONVERSATION_TURN = [
  "decided",
  "no_decision",
  "voided_by_delete",
] as const;

/** True where the conversation turn `turnId` names has ended. */
export const conversationTurnEnded = (turnId: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${conversationTurns} et WHERE et.id = ${turnId} AND et.state IN (${sql.join(
    ENDED_CONVERSATION_TURN.map((state) => sql`${state}`),
    sql`, `,
  )}))`;

/** The SHA-256 a web input's retry is compared on, of its text as UTF-8. */
export function webInputBodyHash(body: string): Buffer {
  return createHash("sha256").update(body, "utf8").digest();
}

/**
 * Writes a web input's turn row, which holds its text, for the input row
 * about to point at it. `received`, with no decision, until a turn runs on it.
 */
export async function insertWebInputTurn(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    conversationId: ConversationId;
    topicId: ConversationTopicId;
    requesterUserId: string;
    body: string;
    /** A timestamptz's text, kept to the microsecond. */
    receivedAt?: string;
  },
): Promise<ConversationTurnId> {
  const id = randomUUID() as ConversationTurnId;
  await tx.execute(sql`
    INSERT INTO conversation_turns (
      id, workspace_id, agent_id, conversation_id, topic_id, origin, state,
      requester_kind, requester_id, input_text, created_at
    ) VALUES (
      ${id}::uuid, ${input.workspaceId}::uuid, ${input.agentId}::uuid,
      ${input.conversationId}::uuid, ${input.topicId}::uuid, 'web_input',
      'received', 'user', ${input.requesterUserId}, ${input.body},
      COALESCE(${input.receivedAt ?? null}::timestamptz, now())
    )`);
  return id;
}

/**
 * Writes a running turn no one asked for, the agent's own and charged as root
 * none, under a channel topic of its own: no other turn goes on from what this
 * one read. Its topic's id.
 */
export async function insertOwnTurn(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    conversationId: ConversationId;
    turnId: ConversationTurnId;
    releaseId: string | null;
    installationId: string;
  },
): Promise<ConversationTopicId> {
  const { workspaceId, agentId, conversationId } = input;
  const place = { workspaceId, agentId, conversationId };
  const topicId = randomUUID() as ConversationTopicId;
  await tx
    .insert(conversationTopics)
    .values({ id: topicId, ...place, conversationKind: "channel" });
  await tx.insert(conversationTurns).values({
    id: input.turnId,
    ...place,
    topicId,
    origin: "m2",
    state: "running",
    requesterKind: "agent",
    requesterId: agentId,
    releaseId: input.releaseId,
    slackInstallationId: input.installationId,
  });
  return topicId;
}

/**
 * Writes on a try ended with no decision that its input's tries were given up
 * with it, over the reason it ended for.
 */
export async function markTurnGaveUp(
  tx: Database,
  turnId: ConversationTurnId,
): Promise<void> {
  await tx.execute(sql`
    UPDATE conversation_turns SET end_reason = 'gave_up_after_retries'
    WHERE id = ${turnId}::uuid AND state = 'no_decision'`);
}

/**
 * Writes on a try ended with no decision the server's own word for why its
 * message goes unanswered, over the engine's: its provider refused its call,
 * or a word of who asked. A turn with no reason kept may hold no detail.
 */
export async function markTurnEndDetail(
  tx: Database,
  turnId: ConversationTurnId,
  detail: "provider_refused" | RequesterRefusal,
): Promise<void> {
  await tx.execute(sql`
    UPDATE conversation_turns SET end_detail = ${detail}
    WHERE id = ${turnId}::uuid AND state = 'no_decision'
      AND end_reason IS NOT NULL`);
}

/** Keeps the memory folders the turn was handed a file of. */
export async function recordTurnMemoryFolders(
  db: Database,
  turnId: ConversationTurnId,
  folderIds: readonly string[],
): Promise<void> {
  await db
    .update(conversationTurns)
    .set({ memoryFolderIds: [...folderIds] })
    .where(eq(conversationTurns.id, turnId));
}

type ProposalEffect =
  | ConversationProposalEffect
  | ConversationRoutineProposalEffect;

// The caller holds the turn lock and has checked the decision and task_effect IS NULL.
export function proposalEffectWriter(tx: Database, turnId: ConversationTurnId) {
  return async <E extends ProposalEffect>(effect: E): Promise<E> => {
    await tx.execute(sql`
      UPDATE conversation_turns SET task_effect = ${effect}
      WHERE id = ${turnId}::uuid`);
    return effect;
  };
}

/**
 * The turn a route's or a task's effect was recorded on, and what was stopped
 * when an emergency stop met it first; null for no stop. `told_late`: its
 * conversation was told before that it is not begun, by `markWorkLate`.
 */
type EffectRecorded = {
  id: ConversationTurnId;
  stopped_by: StoppedScope | null;
  told_late: boolean;
};

const markedLate = (turn: SQL) =>
  sql`${turn}.task_refused IS NOT DISTINCT FROM 'late'`;

/** The turn, as `before`, held as it was before its effect is written. */
const turnBefore = (turnId: ConversationTurnId) => sql`(
  SELECT b.id, b.task_refused FROM conversation_turns b
  WHERE b.id = ${turnId}::uuid FOR NO KEY UPDATE) before`;

const refusedAs = (refused: DmTaskRefused | null) => sql`
  CASE WHEN ${markedLate(sql`before`)} THEN 'late' ELSE ${refused} END`;

/**
 * Marks work the turn decided on as not to begin, for whoever tells of it
 * ahead of its own effect: from then on nothing is begun for the turn
 * (`workTurnEnded`). False when it has an effect, was stopped or marked
 * already, or is being begun or settled right now.
 */
export async function markWorkLate(
  tx: Database,
  turnId: ConversationTurnId,
  begun: () => Promise<boolean>,
): Promise<boolean> {
  const held = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM conversation_turns t
      WHERE t.id = ${turnId}::uuid AND t.task_effect IS NULL
        AND t.given_up_at IS NULL AND NOT ${markedLate(sql`t`)}
      FOR UPDATE OF t SKIP LOCKED`),
  );
  if (held.length === 0 || (await begun())) return false;
  await tx.execute(sql`
    UPDATE conversation_turns SET task_refused = 'late'
    WHERE id = ${turnId}::uuid`);
  return true;
}

/**
 * Whether the work the turn decided on has ended other than `begun`, is marked
 * not to begin, or was given up by an emergency stop: such a turn opens and
 * hands on nothing. Holds the turn's row against whoever settles it, for its
 * key alone, so an emergency stop marks it with no wait.
 */
export async function workTurnEnded(
  tx: Database,
  turnId: string,
  begun: "opened" | "routed",
): Promise<boolean> {
  const [turn] = rowsOf<{ ended: boolean }>(
    await tx.execute(sql`
      SELECT t.given_up_at IS NOT NULL OR ${markedLate(sql`t`)}
        OR (t.task_effect IS NOT NULL AND t.task_effect <> ${begun}) AS ended
      FROM conversation_turns t
      WHERE t.id = ${turnId}::uuid FOR KEY SHARE OF t`),
  );
  return turn?.ended === true;
}

export async function recordRouteEffect(
  tx: Database,
  turnId: ConversationTurnId,
  effect: ConversationRouteEffect,
  handedInput: SQL,
  refused: DmTaskRefused | null = null,
) {
  return rowsOf<EffectRecorded>(
    await tx.execute(sql`
      UPDATE conversation_turns t
      SET task_effect = ${effect}, task_refused = ${refusedAs(refused)}
      FROM ${turnBefore(turnId)}
      WHERE t.id = before.id AND t.decision = 'route_to_task'
        AND t.task_effect IS NULL
        AND (${effect} = 'routed' OR NOT ${handedInput})
        -- No other end for a turn whose input its task took.
      RETURNING t.id, t.given_up_by AS stopped_by,
        ${markedLate(sql`before`)} AS told_late`),
  );
}

export async function recordTaskEffect(
  tx: Database,
  turnId: ConversationTurnId,
  effect: ConversationTaskEffect,
  refused: DmTaskRefused | null = null,
) {
  return rowsOf<EffectRecorded>(
    await tx.execute(sql`
      UPDATE conversation_turns t
      SET task_effect = ${effect}, task_refused = ${refusedAs(refused)}
      FROM ${turnBefore(turnId)}
      WHERE t.id = before.id AND t.decision = 'spawn_task'
        AND t.task_effect IS NULL
      RETURNING t.id, t.given_up_by AS stopped_by,
        ${markedLate(sql`before`)} AS told_late`),
  );
}

/**
 * Turns a spawn_task decision with no effect yet into a hand-off to the
 * session, its draft gone with it.
 */
export async function handSpawnTo(
  db: Database,
  turnId: ConversationTurnId,
  sessionId: string,
): Promise<void> {
  await db.execute(sql`
    UPDATE conversation_turns SET decision = 'route_to_task',
      routed_session_id = ${sessionId}::uuid, task_draft = NULL
    WHERE id = ${turnId}::uuid AND decision = 'spawn_task'
      AND task_effect IS NULL`);
}

export async function countTaskOpenFailure(
  db: Database,
  turnId: ConversationTurnId,
  limit: { tries: number; afterMs: number },
) {
  const [tried] = rowsOf<{ spent: boolean }>(
    await db.execute(sql`
      UPDATE conversation_turns
      SET task_failures = task_failures + 1,
        task_failed_at = coalesce(task_failed_at, now())
      WHERE id = ${turnId}::uuid AND decision = 'spawn_task'
        AND task_effect IS NULL
      RETURNING task_failures >= ${limit.tries}
        AND task_failed_at <= now()
          - ${limit.afterMs} * interval '1 millisecond' AS spent`),
  );
  return tried;
}

/**
 * The turns, as `ct`, that go with their conversation's records. A routine
 * run that has not opened its session yet keeps its turn: without it the run
 * would queue another.
 */
export const runtimeTurnsOf = (conversationId: string, upTo: string) => sql`
  conversation_turns ct
  WHERE ct.conversation_id = ${conversationId}::uuid
    AND (ct.origin = 'm2' OR (ct.origin = 'routine_run' AND NOT EXISTS (
      SELECT 1 FROM conversation_turn_queue q
      JOIN routine_runs r ON r.id = q.input_id
      WHERE q.turn_id = ct.id AND r.state = 'open' AND r.session_id IS NULL)))
    ${madeBy("ct.created_at", upTo)}`;

/**
 * Deletes the conversation's routine turns that were over by `at`, with their
 * place in the line and their run. `which` narrows them, as `ct`.
 */
export const deleteRoutineTurnsOverBy = (
  tx: Database,
  conversationId: string,
  at: string,
  which: SQL,
) =>
  tx.execute(sql`
    DELETE FROM conversation_turns ct
    USING conversation_turn_queue q, routine_runs r
    WHERE ct.conversation_id = ${conversationId}::uuid
      AND ct.origin = 'routine_run'
      AND q.turn_id = ct.id AND r.id = q.input_id
      ${madeBy("ct.ended_at", at)} ${madeBy("q.ended_at", at)}
      ${madeBy("r.ended_at", at)} ${which}`);

export async function deleteRuntimeTurns(
  tx: Database,
  conversationId: string,
  upTo: string,
) {
  return rowsOf<{ sources: StoredSourceSet | null }>(
    await tx.execute(sql`
      DELETE FROM ${runtimeTurnsOf(conversationId, upTo)}
      RETURNING ct.sources`),
  );
}

const BEGUN_REQUESTER_KINDS: readonly string[] = [
  "user",
  "slack_user",
  "slack_bot",
];

export type BeginConversationTurn = {
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  /** The server's value for whom the turn serves. */
  requester: { kind: "user" | "slack_user" | "slack_bot"; id: string };
  /** What the turn starts from: its input message, and what it inherits. */
  sources: StoredSourceSet | null;
  releaseId: string | null;
  slackInstallationId: string | null;
  /** The Slack message the agent takes part in by this turn, if any. */
  engagement: {
    teamId: string;
    channelId: string;
    ts: string;
    kind: EngagementKind;
  } | null;
};

export type BegunConversationTurn =
  | { outcome: "begun"; turnId: ConversationTurnId }
  // A message among its sources, or the one it engages, is marked deleted.
  | { outcome: "source_deleted" };

/**
 * Writes a conversation turn `running`, and the engagement row pointing at
 * it, together or not at all. Each source's mark lock is taken first, so a
 * delete under way is waited for and refuses the turn, and one after it finds
 * the turn holding the message.
 */
export function beginConversationTurn(
  db: Database,
  input: BeginConversationTurn,
): Promise<BegunConversationTurn> {
  const agentId = input.agentId.toLowerCase();
  // An operator's turn is the operator command's alone: its kind is given
  // every decision tool, which no Slack or user path may reach.
  if (!BEGUN_REQUESTER_KINDS.includes(input.requester.kind)) {
    throw new RangeError(
      `A conversation turn's requester is not of kind ${input.requester.kind}`,
    );
  }
  return db.transaction(async (tx) => {
    const set = sourceSetOf(input.sources);
    const engaged = input.engagement;
    const judged = storedSourceSet({
      ...set,
      direct:
        engaged === null
          ? set.direct
          : [
              ...set.direct,
              placeSource({
                teamId: engaged.teamId,
                channelId: engaged.channelId,
                ts: engaged.ts,
              }),
            ],
    });
    const deleted = await lockedDeletedSource(tx, {
      workspaceId: input.workspaceId,
      sessionId: null,
      sources: judged,
      throughTurn: null,
    });
    if (deleted !== null) return { outcome: "source_deleted" };
    const [topic] = rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM conversation_topics t
        JOIN conversations c ON c.id = t.conversation_id
        WHERE t.id = ${input.topicId}::uuid
          AND c.id = ${input.conversationId}::uuid
          AND c.workspace_id = ${input.workspaceId}::uuid
          AND c.agent_id = ${agentId}::uuid`),
    );
    if (topic === undefined) {
      throw new Error(
        `topic ${input.topicId} is no topic of conversation ${input.conversationId} of agent ${agentId}`,
      );
    }
    const turnId = randomUUID() as ConversationTurnId;
    await tx.execute(sql`
      INSERT INTO conversation_turns (
        id, workspace_id, agent_id, conversation_id, topic_id, origin, state,
        requester_kind, requester_id, sources, release_id,
        slack_installation_id
      ) VALUES (
        ${turnId}::uuid, ${input.workspaceId}::uuid, ${agentId}::uuid,
        ${input.conversationId}::uuid, ${input.topicId}::uuid, 'm2',
        'running', ${input.requester.kind}, ${input.requester.id},
        ${input.sources === null ? null : JSON.stringify(input.sources)}::jsonb,
        ${input.releaseId}, ${input.slackInstallationId}::uuid
      )`);
    if (engaged !== null) {
      await tx.execute(sql`
        INSERT INTO conversation_engagements (
          workspace_id, agent_id, team_id, channel_id, ts, kind,
          conversation_turn_id
        ) VALUES (
          ${input.workspaceId}::uuid, ${agentId}::uuid, ${engaged.teamId},
          ${engaged.channelId}, ${engaged.ts}, ${engaged.kind},
          ${turnId}::uuid
        )
        ON CONFLICT DO NOTHING`);
    }
    return { outcome: "begun", turnId };
  });
}

/**
 * The check of a conversation turn's decision against deletes: the mark lock of
 * every message the turn read, held to the end of the caller's transaction, and
 * whether one was deleted. A turn whose sources overflowed is held as well to
 * every delete since it began in the channels those past the cut can be of: its
 * own, each one its conversation's turns read the posts of, and the DM its web
 * inputs were mirrored in; any channel once it was told of the agent's works.
 * Takes no row lock: a caller locks the turn after, as a delete takes marks
 * before the rows holding them. `sources` is the set as checked, for a caller
 * to see it unchanged.
 */
export async function lockedTurnReadDeleted(
  tx: Database,
  turnId: ConversationTurnId,
): Promise<{ deleted: boolean; sources: unknown } | null> {
  const [turn] = rowsOf<{
    workspace_id: string;
    sources: unknown;
    created_at: string;
  }>(
    await tx.execute(sql`
      SELECT workspace_id, sources, created_at::text AS created_at
      FROM conversation_turns
      WHERE id = ${turnId}::uuid AND origin = 'm2'`),
  );
  if (turn === undefined) return null;
  const { sources } = turn;
  const workspaceId = turn.workspace_id;
  const { overflow } = sourceSetOf(sources);
  const cutOf = overflow
    ? rowsOf<{ team_id: string; channel_id: string }>(
        await tx.execute(sql`
          SELECT team_id, channel_id FROM (
            SELECT COALESCE(tp.slack_team_id, c.team_id) AS team_id,
              COALESCE(tp.slack_channel_id, c.channel_id) AS channel_id
            FROM conversation_turns ct
            JOIN conversations c ON c.id = ct.conversation_id
            LEFT JOIN conversation_topics tp ON tp.id = ct.topic_id
            WHERE ct.id = ${turnId}::uuid
            UNION
            SELECT r.team_id, r.channel_id
            FROM conversation_turns ct
            JOIN conversation_turns o ON o.conversation_id = ct.conversation_id
            JOIN conversation_turn_channel_reads r ON r.turn_id = o.id
            WHERE ct.id = ${turnId}::uuid AND r.method = 'history'
            UNION
            SELECT c.team_id, unnest(w.channel_ids)
            FROM agent_work_reads w
            JOIN conversation_turns ct ON ct.id = w.turn_id
            JOIN conversations c ON c.id = ct.conversation_id
            WHERE w.turn_id = ${turnId}::uuid
            UNION
            SELECT i.slack_team_id, i.slack_channel_id
            FROM conversation_turns ct
            JOIN conversation_inputs i ON i.topic_id = ct.topic_id
            WHERE ct.id = ${turnId}::uuid
          ) channels
          WHERE team_id IS NOT NULL AND channel_id IS NOT NULL
          ORDER BY team_id, channel_id`),
      )
    : [];
  for (const { team_id: teamId, channel_id: channelId } of cutOf) {
    await tx.execute(
      lockSlackChannelMarks({ workspaceId, teamId, channelId }, "exclusive"),
    );
  }
  const named = await lockedDeletedSource(tx, {
    workspaceId,
    sessionId: null,
    sources,
    throughTurn: null,
  });
  if (named !== null || !overflow) {
    return { deleted: named !== null, sources };
  }
  const since = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM deleted_sources
      WHERE workspace_id = ${workspaceId}::uuid
        AND (${
          cutOf.length === 0
            ? sql`false`
            : sql`(team_id, channel_id) IN (${sql.join(
                cutOf.map(
                  (of) => sql`(${of.team_id}::text, ${of.channel_id}::text)`,
                ),
                sql`, `,
              )})`
        }
          -- What a work it was told of came from can be of any channel, for
          -- a turn that knows of none too.
          OR EXISTS (SELECT 1 FROM agent_work_reads w
            WHERE w.turn_id = ${turnId}::uuid))
        AND marked_at >= ${turn.created_at}::timestamptz
      LIMIT 1`),
  );
  return { deleted: since.length > 0, sources };
}

/** A Slack thread some of the turns were in, by the first of them there. */
export type TurnThread = {
  turnId: ConversationTurnId;
  workspaceId: string;
  agentId: string;
  sources: StoredSourceSet | null;
  installationId: string;
  channelId: string;
  threadTs: string;
};

/**
 * The Slack threads of the turns, one each: the turns grouped by install,
 * channel and thread ts, each group by its first turn. A turn with no install,
 * channel or thread ts is in none.
 */
export async function turnThreads(
  db: Database,
  turnIds: readonly string[],
): Promise<TurnThread[]> {
  if (turnIds.length === 0) return [];
  return rowsOf<{
    turn_id: ConversationTurnId;
    workspace_id: string;
    agent_id: string;
    sources: StoredSourceSet | null;
    installation_id: string;
    channel_id: string;
    thread_ts: string;
  }>(
    await db.execute(sql`
      SELECT DISTINCT ON (t.slack_installation_id, tp.slack_channel_id, tp.slack_thread_ts)
        t.id::text AS turn_id, t.workspace_id, t.agent_id, t.sources,
        t.slack_installation_id AS installation_id,
        tp.slack_channel_id AS channel_id, tp.slack_thread_ts AS thread_ts
      FROM conversation_turns t
      JOIN conversation_topics tp ON tp.id = t.topic_id
      WHERE t.id IN (${sql.join(
        turnIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
        AND t.slack_installation_id IS NOT NULL
        AND tp.slack_channel_id IS NOT NULL
        AND coalesce(tp.slack_thread_ts, '') <> ''
      ORDER BY t.slack_installation_id, tp.slack_channel_id, tp.slack_thread_ts,
        t.created_at, t.id`),
  ).map((row) => ({
    turnId: row.turn_id,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    sources: row.sources,
    installationId: row.installation_id,
    channelId: row.channel_id,
    threadTs: row.thread_ts,
  }));
}
