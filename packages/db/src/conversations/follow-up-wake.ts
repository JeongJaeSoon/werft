import {
  type BindingListen,
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  SCHEDULED_TURN_GRACE_MS,
} from "@werft-ai/contracts";
import { FOLLOW_UP_NOTE_KEPT } from "@werft-ai/contracts/follow-ups";
import {
  type BudgetRoot,
  type DueFollowUp,
  type FollowUpAskedBy,
  type FollowUpCancel,
  type FollowUpDropReason,
  type FollowUpLine,
  type FollowUpRecord,
  type FollowUpStore,
  type FollowUpTryRead,
  type FollowUpTurnWrite,
  type FollowUpWake,
  type FollowUpWakeInput,
  followUpHold,
  mergeSources,
  placeSource,
  type StoredSourceSet,
  sourceSetOf,
  storedSourceSet,
  turnSources,
} from "@werft-ai/platform";
import { eq, type SQL, sql } from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import { fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { conversationTurnPermits, conversationTurns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { heardListen, sharedAfterTurn } from "../surface/index.ts";
import { foundBySearchOf } from "./answer-channels.ts";
import {
  insertTurnPermitIn,
  shareAgentRow,
} from "./conversation-call-store.ts";
import {
  CONVERSATION_TURN_QUEUE_CHANNEL,
  lockTurnTopic,
} from "./conversation-turn-queue.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";
import { askedByPerson, followUpAskerReaches } from "./follow-up-asker.ts";
import { followUpChain } from "./follow-up-chain.ts";
import {
  decisionUnderWay,
  followUpWaitsForWord,
  releaseHeldFollowUps,
  toldForGood,
} from "./follow-up-rest.ts";
import { lockedTopicHidden } from "./hidden-conversations.ts";
import { leftForLaterTurns } from "./input-texts.ts";
import {
  threadWorkGone,
  threadWorkHere,
  threadWorkOver,
  threadWorkSession,
} from "./session-work.ts";
import { followUpClosedToAsker } from "./turn-asker.ts";
import { wokenTurns } from "./turn-asks.ts";
import { conversationTurnHoldsPlace } from "./turn-sources.ts";
import { anyHeardUnknown } from "./work-reads.ts";

// How a due follow-up wakes: the one place its conditions are judged, and
// the writes that end one with no turn (a deleted post, a closed app).

/**
 * Whether a follow-up or a wait woke the turn, in SQL: the turn it names, or
 * a follow-up's try in the thread's line that a later try took its place on
 * the row.
 */
export const turnWoken = (turnId: SQL) => sql`(EXISTS (
    SELECT 1 FROM ${wokenTurns} woke WHERE woke.turn_id = ${turnId})
  OR EXISTS (
    SELECT 1 FROM conversation_turn_queue tried
    JOIN conversation_follow_ups woke ON woke.id = tried.input_id
    WHERE tried.turn_id = ${turnId}))`;

const ended = (
  state: "dropped" | "cancelled",
  reason: FollowUpDropReason | "cancelled_by_person",
  at: SQL = sql`now()`,
) =>
  sql`state = ${state}, ended_at = ${at}, held_at = NULL, end_reason = ${reason}
    ${FOLLOW_UP_NOTE_KEPT.some((kept) => kept === reason) ? sql`` : sql`, note = NULL`}`;

export const dropped = (reason: FollowUpDropReason, at?: SQL) =>
  ended("dropped", reason, at);

/** What a follow-up's end does to its try that has not started. */
export const CANCELLED_TRY = "interrupted";

/**
 * Ends the try of a follow-up that has not started: one waiting in its
 * thread's line, or written and not queued yet, which the queue then finds
 * ended. One a runtime holds is left to run. Under the queue's shared lock
 * and the topic's, as a lease takes a turn, so a turn is ended here or
 * handed out, never both; its permit before the turn, as a turn's end takes
 * them. The follow-up's row is the caller's, locked before.
 */
export async function stopUnstartedTry(
  tx: Database,
  followUp: { id: string; topic_id: string; woken_turn_id: string | null },
): Promise<FollowUpCancel["turn"]> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock_shared(hashtext('conversation_turn_queue'))`,
  );
  await lockTurnTopic(tx, followUp.topic_id);
  const [open] = rowsOf<{ turn_id: string; state: string }>(
    await tx.execute(sql`
      SELECT turn_id::text AS turn_id, state FROM conversation_turn_queue
      WHERE input_id = ${followUp.id}::uuid AND state IN ('queued', 'leased')
      ORDER BY attempt DESC
      LIMIT 1`),
  );
  if (open?.state === "leased") return "already_started";
  const [unqueued] =
    open !== undefined || followUp.woken_turn_id === null
      ? []
      : rowsOf<{ id: string }>(
          await tx.execute(sql`
            SELECT t.id::text AS id FROM conversation_turns t
            WHERE t.id = ${followUp.woken_turn_id}::uuid
              AND t.state = 'running'
              AND NOT EXISTS (SELECT 1 FROM conversation_turn_queue q
                WHERE q.turn_id = t.id)`),
        );
  const turnId = open?.turn_id ?? unqueued?.id;
  if (turnId === undefined) return "none";
  await tx.execute(sql`
    SELECT 1 FROM conversation_turn_permits
    WHERE turn_id = ${turnId}::uuid FOR UPDATE`);
  await tx.execute(sql`
    UPDATE conversation_turns SET state = 'no_decision',
      ended_at = clock_timestamp(), end_reason = ${CANCELLED_TRY}
    WHERE id = ${turnId}::uuid AND state = 'running'`);
  await tx.execute(sql`
    UPDATE conversation_turn_permits
    SET expires_at = LEAST(expires_at, clock_timestamp())
    WHERE turn_id = ${turnId}::uuid`);
  const left = rowsOf(
    await tx.execute(sql`
      UPDATE conversation_turn_queue SET state = 'ended',
        outcome = ${JSON.stringify({ outcome: "failed", reason: CANCELLED_TRY })}::jsonb,
        ended_at = clock_timestamp(), turn_nonce = NULL,
        turn_ciphertext = NULL
      WHERE turn_id = ${turnId}::uuid AND state = 'queued'
      RETURNING turn_id`),
  );
  if (left.length > 0) {
    await notifyAfterCommit(tx, CONVERSATION_TURN_QUEUE_CHANNEL, turnId);
  }
  return "stopped";
}

type Opened = { id: string; topic_id: string; woken_turn_id: string | null };

/**
 * Ends the open follow-ups, pending or held, that `which` (SQL over `f`)
 * names, as `end` sets them, and with each its try that has not started, as
 * a cancel ends one. All their rows in id order before any try's locks: one
 * open per thread, so two that meet on a topic meet on its row first and
 * wait there. Answers how many it ended.
 */
export async function endOpen(
  tx: Database,
  which: SQL,
  end: SQL,
): Promise<number> {
  const open = rowsOf<Opened>(
    await tx.execute(sql`
      SELECT f.id::text AS id, f.topic_id::text AS topic_id,
        f.woken_turn_id::text AS woken_turn_id
      FROM conversation_follow_ups f
      WHERE f.state IN ('pending', 'held') AND ${which}
      ORDER BY f.id
      FOR UPDATE`),
  );
  if (open.length === 0) return 0;
  // One never woken has no try to end, and takes no queue lock.
  for (const followUp of open) {
    if (followUp.woken_turn_id !== null) await stopUnstartedTry(tx, followUp);
  }
  const ids = `{${open.map((followUp) => followUp.id).join(",")}}`;
  await tx.execute(sql`
    UPDATE conversation_follow_ups SET ${end}
    WHERE id = ANY(${ids}::uuid[])`);
  return open.length;
}

/**
 * Deletes the notes of those that are over: what a restart left for whoever
 * sets their follow-up again, or a close for whoever asks anew, and what a
 * session's turn was told.
 * Before the open ones are dropped: one being set again holds its old row,
 * so it is waited for here and the new one is among those open after.
 */
const forgetKeptNotes = (tx: Database, which: SQL) =>
  tx.execute(sql`
    UPDATE conversation_follow_ups f SET note = NULL
    WHERE f.state IN ('dropped', 'woken') AND f.note IS NOT NULL AND ${which}`);

/** Cancels the open follow-ups of the topics an owner hides. */
export async function cancelFollowUpsOfTopics(
  tx: Database,
  topicIds: SQL,
): Promise<void> {
  const theirs = sql`f.topic_id IN (${topicIds})`;
  await forgetKeptNotes(tx, theirs);
  await endOpen(tx, theirs, ended("cancelled", "cancelled_by_person"));
}

/** Whether follow-up `f`, or wait `w`, is of a thread the session was linked to. */
const ofLinkedThread = (
  row: "f" | "w",
  sessionId: string | SQL,
  which: SQL = sql`true`,
) => sql`(
  (${sql.raw(row)}.agent_id, ${sql.raw(row)}.topic_id) IN (
    SELECT own.agent_id, own.id FROM session_links sl
    JOIN conversation_topics own ON own.agent_id = sl.agent_id
      AND own.slack_channel_id = sl.channel_id
      AND own.slack_thread_ts = sl.thread_id
    WHERE sl.session_id = ${sessionId}::uuid AND ${which}))`;

/**
 * Whether session `s` is the work of a thread its agent is still to look at
 * again. One held for a person has no time, and one past the grace of its
 * time wakes no more.
 */
export const sessionLookedBackAt = (session: "s"): SQL<boolean> =>
  sql<boolean>`EXISTS (
    SELECT 1 FROM conversation_follow_ups f
    WHERE f.state = 'pending'
      AND f.due_at > now() - ${sql.raw(String(SCHEDULED_TURN_GRACE_MS))} * interval '1 millisecond'
      AND ${ofSessionThread("f", sql.raw(`${session}.id`))})`;

/**
 * Whether follow-up `f`, or wait `w`, is of the thread the session is the work
 * of. No follow-up is of one hidden or out of its thread (`threadWorkHere`).
 */
export const ofSessionThread = (row: "f" | "w", sessionId: string | SQL) => {
  const workOf = row === "f" ? threadWorkHere : threadWorkSession;
  return ofLinkedThread(
    row,
    sessionId,
    sql`${workOf(sql`own.agent_id`, sql`own.id`)} = ${sessionId}::uuid`,
  );
};

/**
 * Whether follow-up `f`, or wait `w` of a thread, ended as the session was
 * started over, whose time it has then; whatever is the thread's work since.
 */
export const endedByRestartOf = (row: "f" | "w", sessionId: string) => sql`(
  ${sql.raw(row)}.end_reason = 'restarted'
  AND ${ofLinkedThread(row, sessionId)}
  AND EXISTS (SELECT 1 FROM session_stops over
    WHERE over.session_id = ${sessionId}::uuid AND over.kind = 'restart'
      AND over.created_at = ${sql.raw(row)}.ended_at))`;

/**
 * Ends the open follow-up of the session's own thread as its person starts
 * the session over, at the time of the restart; under the session's lock.
 */
export async function dropFollowUpsOfRestart(
  tx: Database,
  { sessionId, now }: { sessionId: string; now: Date },
): Promise<void> {
  await endOpen(
    tx,
    ofSessionThread("f", sessionId),
    dropped("restarted", sql`${now.toISOString()}::timestamptz`),
  );
}

/**
 * Deletes the kept notes that no one may use any more: of one a restart ended,
 * once its time has come or the thread's session closed; of one told to a
 * session's turn, once that turn has had it. One that ended as its stopped work
 * closed keeps its note, for whoever reads what was to be looked at. Answers
 * how many.
 */
export async function forgetFollowUpNotes(db: Database): Promise<number> {
  return rowsOf(
    await db.execute(sql`
      UPDATE conversation_follow_ups f SET note = NULL
      WHERE f.note IS NOT NULL AND ((f.state = 'dropped'
          AND f.end_reason = 'restarted'
          AND (f.due_at <= now()
            OR ${threadWorkOver(sql`f.agent_id`, sql`f.topic_id`)}))
        OR (f.state = 'woken' AND ${toldForGood()}))
      RETURNING f.id`),
  ).length;
}

/**
 * Drops the open follow-ups, pending or held, that rest on a post Slack
 * deleted: the post their arming turn answered, or one it read. In the
 * mark's transaction, before it takes any outbox or buffer row: the queue's
 * lock comes before those, as a channel's emergency stop takes them.
 */
export async function dropFollowUpsOfSource(
  tx: Database,
  mark: { workspaceId: string; teamId: string; channelId: string; ts: string },
): Promise<void> {
  const resting = sql`f.workspace_id = ${mark.workspaceId}::uuid
      AND EXISTS (SELECT 1 FROM conversations c
        WHERE c.id = f.conversation_id AND c.team_id = ${mark.teamId}
          AND c.channel_id = ${mark.channelId})
      AND (f.source_ts = ${mark.ts} OR EXISTS (
        SELECT 1 FROM conversation_turns ct
        WHERE ct.id = f.armed_turn_id AND ct.sources IS NOT NULL
          AND ${conversationTurnHoldsPlace(mark)}))`;
  await forgetKeptNotes(tx, resting);
  await endOpen(tx, resting, dropped("source_deleted"));
}

/**
 * Drops an agent's open follow-ups, pending or held, once it is deleted
 * (`agent_stopped`) or its Slack app is closed, with no channel left to wake
 * in (`channel_unreachable`): their notes go now, not at their time. Before
 * the caller takes any outbox or buffer row: the queue's lock comes before
 * those, as a channel's emergency stop takes them.
 */
export async function dropFollowUpsOfAgent(
  tx: Database,
  agent: { workspaceId: string; agentId: string },
  reason: Extract<FollowUpDropReason, "agent_stopped" | "channel_unreachable">,
): Promise<number> {
  const theirs = sql`f.workspace_id = ${agent.workspaceId}::uuid
      AND f.agent_id = ${agent.agentId}::uuid`;
  await forgetKeptNotes(tx, theirs);
  return endOpen(tx, theirs, dropped(reason));
}

/** Drops the open follow-ups a person asked for, as they are disabled. */
export async function dropFollowUpsOfPerson(
  tx: Database,
  person: { workspaceId: string; userId: string },
): Promise<void> {
  const theirs = sql`f.workspace_id = ${person.workspaceId}::uuid
      AND ${askedByPerson(sql`f.asked_by_kind`, sql`f.asked_by_id`, person)}`;
  await forgetKeptNotes(tx, theirs);
  await endOpen(tx, theirs, dropped("asker_gone"));
}

/** What a follow-up rests on: all its arming turn read, and the post at `ts` it answered. */
export function followUpSources(
  stored: unknown,
  post: { teamId: string | null; channelId: string | null; ts: string },
) {
  const read = sourceSetOf(stored);
  const answered =
    post.teamId === null || post.channelId === null
      ? null
      : placeSource({
          teamId: post.teamId,
          channelId: post.channelId,
          ts: post.ts,
        });
  return storedSourceSet({
    ...read,
    direct:
      answered === null
        ? read.direct
        : mergeSources([read.direct, [answered]], Number.POSITIVE_INFINITY)
            .keys,
  });
}

/**
 * Where something armed in a thread wakes the agent, and what it rests on. A
 * DM's team and channel are its thread's.
 */
export type WokenPlace = {
  agent_id: string;
  conversation_id: ConversationId;
  topic_id: ConversationTopicId;
  armed_turn_id: string;
  source_ts: string;
  kind: string;
  channel_state: string;
  team_id: string | null;
  channel_id: string | null;
};

type Seen = WokenPlace & {
  asked_by_kind: FollowUpAskedBy["kind"];
  asked_by_id: string;
  rearmed_from: string | null;
  thread_ts: string | null;
};

type Binding = {
  installation_id: string;
  listen: BindingListen;
  live: boolean;
  status: string;
  mode: string;
  surface_kind: string | null;
  membership: string | null;
  /** Another organization came into the channel after the arming turn began. */
  shared_since: boolean;
  stopped: boolean;
  install: string;
};

/**
 * Reads what a woken turn's place is judged by, held as the agent's own turn
 * of a judgment takes them: the agent's row, the posts' marks, then the
 * channel's bindings, or the DM's. `sources` is what the turn starts from,
 * the posts behind what it is told (`told`) among them; `live` is the
 * binding it would answer through, null where the agent is in the channel no
 * more; `stopped`, an emergency stop of the agent, its workspace or the
 * channel.
 */
export async function lockWokenPlace(
  tx: Database,
  workspaceId: string,
  seen: WokenPlace,
  told: readonly unknown[] = [],
) {
  const agentRow = await shareAgentRow(tx, seen.agent_id);
  const [armed] = rowsOf<{ state: string; sources: StoredSourceSet | null }>(
    await tx.execute(sql`
      SELECT state, sources FROM conversation_turns
      WHERE id = ${seen.armed_turn_id}::uuid`),
  );
  const own = followUpSources(armed?.sources ?? null, {
    teamId: seen.team_id,
    channelId: seen.channel_id,
    ts: seen.source_ts,
  });
  const { direct, ...earlier } = sourceSetOf(own);
  const sources =
    told.length === 0
      ? own
      : storedSourceSet(
          turnSources({
            direct,
            earlier: [{ ...earlier, direct: [] }, ...told.map(sourceSetOf)],
          }),
        );
  const deleted = await lockedDeletedSource(tx, {
    workspaceId,
    sessionId: null,
    sources,
    throughTurn: null,
  });
  const [agent] = rowsOf<{ status: string; rollout: string }>(
    await tx.execute(sql`
      SELECT status, conversation_rollout AS rollout FROM agents
      WHERE id = ${seen.agent_id}::uuid
        AND workspace_id = ${workspaceId}::uuid`),
  );
  // Held as an owner's change of one waits: the live one, and one a stop
  // still holds.
  const bindings = rowsOf<Binding>(
    await tx.execute(sql`
      SELECT b.installation_id, ${heardListen("b")} AS listen,
        b.revoked_at IS NULL AS live,
        b.status,
        b.mode, b.surface_kind, b.membership,
        ${sharedAfterTurn("b", sql`${seen.armed_turn_id}::uuid`)} AS shared_since,
        b.emergency_stopped_at IS NOT NULL AS stopped, i.status AS install
      FROM surface_bindings b
      JOIN slack_installations i ON i.id = b.installation_id
      WHERE b.agent_id = ${seen.agent_id}::uuid AND b.surface = 'slack'
        AND ${
          seen.kind === "dm"
            ? sql`b.surface_kind = 'dm'`
            : sql`b.external_surface_id = ${seen.channel_id}`
        }
        AND i.team_id = ${seen.team_id}
        AND (b.revoked_at IS NULL OR b.emergency_stopped_at IS NOT NULL)
      ORDER BY b.id
      FOR SHARE OF b`),
  );
  const live = bindings.find((binding) => binding.live);
  const reached =
    seen.channel_state === "active" &&
    live?.status === "ready" &&
    live.mode === "on" &&
    live.install !== "revoked" &&
    (live.membership === null || live.membership === "joined");
  return {
    armedState: armed?.state,
    sources,
    deleted: deleted !== null,
    active: agent?.status === "active",
    rollout: agent?.rollout,
    stopped: agentRow.stopped || bindings.some((binding) => binding.stopped),
    live: reached ? live : null,
  };
}

/**
 * Writes the turn something armed in the thread wakes, with its permit. No
 * one asks now: the agent's own turn, charged as root none unless it carries
 * on what `root` asked for. What a search found for the turn that armed it
 * stands behind this one's words too.
 */
export async function writeWokenTurn(
  tx: Database,
  scope: Pick<WokenPlace, "agent_id" | "conversation_id" | "topic_id"> & {
    workspaceId: string;
  },
  from: {
    armedTurnId: string;
    sources: StoredSourceSet | null;
    live: Binding;
  },
  turn: FollowUpTurnWrite,
  root: BudgetRoot = { kind: "none" },
): Promise<Extract<FollowUpWake, { outcome: "issued" }>> {
  const place = {
    workspaceId: scope.workspaceId,
    agentId: scope.agent_id,
    conversationId: scope.conversation_id,
    topicId: scope.topic_id,
  };
  await tx.insert(conversationTurns).values({
    id: turn.turnId,
    ...place,
    origin: "m2",
    state: "running",
    requesterKind: "agent",
    requesterId: scope.agent_id,
    sources: from.sources,
    foundBySearch: await foundBySearchOf(
      tx,
      from.armedTurnId as ConversationTurnId,
    ),
    // It goes on from what that turn wrote.
    callerUnknown: (await anyHeardUnknown(tx, [from.armedTurnId])) || null,
    releaseId: turn.releaseId,
    slackInstallationId: from.live.installation_id,
    // Its writer's until queued: no pass ends it in between.
    slackStatusClaimedAt: sql`now()`,
  });
  const issued = await insertTurnPermitIn(tx, { ...turn, ...place }, root);
  if (issued.outcome !== "issued") {
    throw new Error(`woken turn permit not written: ${issued.outcome}`);
  }
  return {
    outcome: "issued",
    turnId: turn.turnId,
    expiresAt: issued.expiresAt,
    place: issued.place,
    listen: from.live.listen,
  };
}

function wake(db: Database, input: FollowUpWakeInput): Promise<FollowUpWake> {
  return db.transaction(async (tx): Promise<FollowUpWake> => {
    // Read unlocked, for what the locks below are of. Its own row is locked
    // last and judged again there: a deleted post's mark and a closing app
    // hold theirs before they reach a follow-up.
    const [seen] = rowsOf<Seen>(
      await tx.execute(sql`
        SELECT f.agent_id, f.conversation_id, f.topic_id, f.armed_turn_id,
          f.asked_by_kind, f.asked_by_id, f.rearmed_from, f.source_ts, c.kind, c.channel_state, c.team_id, c.channel_id,
          tp.slack_thread_ts AS thread_ts
        FROM conversation_follow_ups f
        JOIN conversations c ON c.id = f.conversation_id
        JOIN conversation_topics tp ON tp.id = f.topic_id
        WHERE f.id = ${input.id}::uuid
          AND f.workspace_id = ${input.workspaceId}::uuid
          AND f.state = 'pending' AND f.due_at <= now()`),
    );
    if (seen === undefined) return { outcome: "gone" };
    const place = await lockWokenPlace(tx, input.workspaceId, seen);
    const { live } = place;
    // The session that is the thread's work before the follow-up, as a stop of
    // it takes them: whichever has it first, the other sees what it did.
    await tx.execute(sql`
      SELECT 1 FROM sessions
      WHERE id = ${threadWorkSession(
        sql`${seen.agent_id}::uuid`,
        sql`${seen.topic_id}::uuid`,
      )}
      FOR SHARE`);
    const [mine] = rowsOf<{ woken_turn_id: ConversationTurnId | null }>(
      await tx.execute(sql`
        SELECT woken_turn_id FROM conversation_follow_ups
        WHERE id = ${input.id}::uuid AND state = 'pending'
          AND due_at <= now()
        FOR UPDATE`),
    );
    if (mine === undefined) return { outcome: "gone" };
    // A turn written for it and not queued is its writer's while that
    // writer's claim holds; past it the writer is gone. Read at once with the
    // line's tries: queueing takes no lock of this row, and between two reads
    // the turn would be in neither.
    const [inLine] = rowsOf<{
      tried: number;
      unqueued: boolean;
      held: boolean | null;
    }>(
      await tx.execute(sql`
        SELECT (SELECT coalesce(max(q.attempt), 0)::int
            FROM conversation_turn_queue q
            WHERE q.input_id = ${input.id}::uuid) AS tried,
          t.id IS NOT NULL AS unqueued,
          t.slack_status_claimed_at >=
            now() - ${input.claimMs} * interval '1 millisecond' AS held
        FROM (SELECT ${mine.woken_turn_id}::uuid AS id) woke
        LEFT JOIN conversation_turns t ON t.id = woke.id
          AND t.state = 'running'
          AND NOT EXISTS (SELECT 1 FROM conversation_turn_queue q
            WHERE q.turn_id = t.id)`),
    );
    if (inLine === undefined) throw new Error("the thread's line read no row");
    // Since the caller read the line, another pass queued this very try.
    if (inLine.tried !== input.attempt - 1 || inLine.held === true) {
      return { outcome: "wait", on: "writer" };
    }

    const drop = async (
      reason: FollowUpDropReason,
      line: FollowUpLine | null = null,
    ): Promise<FollowUpWake> => {
      if (!input.dryRun) {
        await tx.execute(sql`
          UPDATE conversation_follow_ups SET ${dropped(reason)}
          WHERE id = ${input.id}::uuid`);
      }
      return { outcome: "dropped", reason, line };
    };
    // Read after its row is had: what a cleanup or a share did by then counts.
    const [at] = rowsOf<{
      before_waking: boolean;
      waits: boolean;
      gone: boolean | null;
    }>(
      await tx.execute(sql`
        SELECT f.due_at <= f.wakes_since AS before_waking,
          ${followUpWaitsForWord(tx)} AS waits,
          ${threadWorkGone(sql`f.agent_id`, sql`f.topic_id`, sql`f.created_at`)}
            AS gone
        FROM conversation_follow_ups f WHERE f.id = ${input.id}::uuid`),
    );
    if (at === undefined) throw new Error("the locked follow-up is gone");
    // Its time passed before any was woken: nobody waits for it by now, so its
    // thread is told nothing.
    if (at.before_waking) return drop("server_down");
    // What may yet change is waited for while the follow-up is in time.
    const waitOr = (
      on: "arming_turn" | "sharing" | "asker" | "connection",
      reason: FollowUpDropReason,
    ): Promise<FollowUpWake> | FollowUpWake =>
      input.late ? drop(reason) : { outcome: "wait", on };

    // It lives only once its arming turn ended with a decision.
    const { armedState } = place;
    if (armedState === "running" || armedState === "received") {
      return waitOr("arming_turn", "arming_turn_unfinished");
    }
    if (armedState !== "decided") return drop("arming_turn_unfinished");
    if (place.deleted) return drop("source_deleted");
    // Its topic after its own row, as a hide takes them.
    if (at.gone || (await lockedTopicHidden(tx, seen.topic_id))) {
      return drop("thread_left");
    }
    if (!place.active || place.stopped || input.block === "agent_stopped") {
      return drop("agent_stopped");
    }
    if (input.block === "no_admin") return drop("no_admin");
    if (live === null) return drop("channel_unreachable");
    if (live.shared_since || input.sharing === "external") {
      return drop("channel_shared");
    }
    // One whose work was stopped says nothing there: what may yet change is
    // not waited for.
    if (input.sharing === null && !at.waits) {
      return waitOr("sharing", "sharing_unconfirmed");
    }
    // A private channel's wakes for one who is in it now, and never on a
    // guess: a caller that asked no one wakes none there.
    if (
      live.surface_kind === "private_channel" &&
      input.asker !== "member" &&
      !(at.waits && input.asker === null)
    ) {
      return input.asker === "not_member"
        ? drop("asker_gone")
        : waitOr("asker", "channel_unreachable");
    }
    // Nor for a guest once guests are let in no more, or for anyone who could
    // not call the agent themselves now.
    if (
      (await followUpClosedToAsker(tx, input.workspaceId, seen)) ||
      !(await followUpAskerReaches(tx, {
        workspaceId: input.workspaceId,
        agentId: seen.agent_id,
        askedBy: { kind: seen.asked_by_kind, id: seen.asked_by_id },
      }))
    ) {
      return drop("asker_gone");
    }
    const hold = async (
      held: Extract<FollowUpWake, { outcome: "held" }>,
    ): Promise<FollowUpWake> => {
      if (!input.dryRun) {
        await tx.execute(sql`
          UPDATE conversation_follow_ups
          SET state = 'held', end_reason = ${held.reason}, held_at = now()
          WHERE id = ${input.id}::uuid`);
      }
      return held;
    };
    // It starts nothing, so what a turn of its own needs is not asked. Its
    // thread is told nothing: what is there says how it stands.
    if (at.waits) {
      return hold({ outcome: "held", reason: "work_stopped", line: null });
    }
    if (place.rollout !== "on") return drop("conversation_off");
    if (input.block === "budget_refused") return drop("budget_refused");
    // Said on the console's list alone: its people cannot mend a connection.
    if (input.block === "provider_refused") {
      return waitOr("connection", "provider_refused");
    }
    const line =
      seen.channel_id === null || !seen.thread_ts
        ? null
        : {
            installationId: live.installation_id,
            channelId: seen.channel_id,
            threadTs: seen.thread_ts,
          };
    // One already judged to wake keeps its wake, however its tries go.
    if (mine.woken_turn_id === null) {
      const [clock] = rowsOf<{ now: number; woken: boolean }>(
        await tx.execute(sql`
          SELECT (extract(epoch FROM now()) * 1000)::float8 AS now,
            ${turnWoken(sql`${seen.armed_turn_id}::uuid`)} AS woken`),
      );
      if (clock === undefined) throw new Error("the clock read no row");
      const reason = followUpHold({
        // One set again after a restart was set by who pressed for it.
        armedBy: clock.woken && seen.rearmed_from === null ? "woken" : "person",
        ...(await followUpChain(tx, {
          agentId: seen.agent_id,
          topicId: seen.topic_id,
        })),
        now: clock.now,
      });
      if (reason !== null) return hold({ outcome: "held", reason, line });
    }
    if (input.late) return drop("server_down", line);
    const { turn } = input;
    if (input.dryRun || turn === null) return { outcome: "would_wake" };

    if (inLine.unqueued && mine.woken_turn_id !== null) {
      // Taken over: the same turn under this writer's permit and claim, so
      // the token its writer minted opens nothing.
      const turnId = mine.woken_turn_id;
      await tx
        .update(conversationTurns)
        .set({ releaseId: turn.releaseId, slackStatusClaimedAt: sql`now()` })
        .where(eq(conversationTurns.id, turnId));
      const [permit] = await tx
        .update(conversationTurnPermits)
        .set({
          tokenHash: turn.tokenHash,
          connectionId: turn.connectionId,
          model: turn.model,
          maxTokens: turn.maxTokens,
          maxRequestBytes: turn.maxRequestBytes,
          expiresAt: fromDbNow(turn.ttlMs),
        })
        .where(eq(conversationTurnPermits.turnId, turnId))
        .returning({ expiresAt: conversationTurnPermits.expiresAt });
      if (!permit) throw new Error("turn permit row missing on take-over");
      return {
        outcome: "issued",
        turnId,
        expiresAt: permit.expiresAt,
        place: "channel",
        listen: live.listen,
      };
    }
    const issued = await writeWokenTurn(
      tx,
      { ...seen, workspaceId: input.workspaceId },
      { armedTurnId: seen.armed_turn_id, sources: place.sources, live },
      turn,
    );
    await tx.execute(sql`
      UPDATE conversation_follow_ups SET woken_turn_id = ${turn.turnId}::uuid
      WHERE id = ${input.id}::uuid`);
    return issued;
  });
}

/**
 * The live binding of the agent (`agentId`) in the channel of conversation
 * `c`, to join LATERAL as `b` where what is due in a thread is read.
 */
export const bindingInChannel = (agentId: SQL) => sql`LATERAL (
  SELECT b.installation_id AS binding_installation_id,
    b.surface_kind = 'private_channel' AS binding_private,
    b.external_shared, b.external_shared_at
  FROM surface_bindings b
  JOIN slack_installations i ON i.id = b.installation_id
  WHERE b.agent_id = ${agentId} AND b.surface = 'slack'
    AND b.external_surface_id = c.channel_id
    AND i.team_id = c.team_id AND b.revoked_at IS NULL
  ORDER BY b.id
  LIMIT 1) b ON true`;

export type BoundRow = {
  channel_id: string | null;
  binding_installation_id: string | null;
  binding_private: boolean | null;
  external_shared: boolean | null;
  external_shared_at: Date | string | null;
};

export const boundOf = (
  row: BoundRow,
): Pick<DueFollowUp, "channelId" | "binding"> => ({
  channelId: row.channel_id,
  binding:
    row.binding_installation_id === null
      ? null
      : {
          installationId: row.binding_installation_id,
          private: row.binding_private === true,
          externalShared: row.external_shared === true,
          sharingObservedAt:
            row.external_shared_at === null
              ? null
              : new Date(row.external_shared_at),
        },
});

/** The store's half that wakes: `recordOf` reads a follow-up's row. */
export function followUpWakes<Row>(
  db: Database,
  recordOf: (row: Row) => FollowUpRecord,
): Pick<FollowUpStore, "due" | "tryOf" | "wakeAtomic" | "wokenAtomic"> {
  return {
    async due(limit, after) {
      if (after === undefined) await releaseHeldFollowUps(db);
      // By the millisecond a record keeps of its time, so a page's last
      // record says where the next begins.
      const from =
        after === undefined
          ? sql``
          : sql`AND (date_trunc('milliseconds', f.due_at), f.id) > (
              timestamptz 'epoch' + ${after.dueAt} * interval '1 millisecond',
              ${after.id}::uuid)`;
      const rows = rowsOf<Row & BoundRow & { note_handed: string | null }>(
        await db.execute(sql`
          SELECT f.*, ${leftForLaterTurns(sql`f.note`)} AS note_handed,
            c.channel_id, b.*
          FROM conversation_follow_ups f
          JOIN conversations c ON c.id = f.conversation_id
          JOIN conversation_turns ct ON ct.id = f.armed_turn_id
          LEFT JOIN ${bindingInChannel(sql`f.agent_id`)}
          WHERE f.state = 'pending' AND f.due_at <= now() ${from}
          ORDER BY date_trunc('milliseconds', f.due_at), f.id
          LIMIT ${limit}`),
      );
      return rows.map(
        (row): DueFollowUp => ({
          // Read for the turn it wakes: the note as that one may have it.
          followUp: { ...recordOf(row), note: row.note_handed },
          ...boundOf(row),
        }),
      );
    },

    async tryOf(id) {
      const [row] = rowsOf<{
        turn_id: ConversationTurnId;
        attempt: number;
        queue_state: string;
        state: string;
        end_reason: string | null;
        under_way: boolean;
      }>(
        await db.execute(sql`
          SELECT q.turn_id::text AS turn_id, q.attempt, q.state AS queue_state,
            t.state, ${decisionUnderWay(sql.raw("t"))} AS under_way,
            CASE WHEN t.state = 'voided_by_delete' THEN 'voided_by_delete'
              ELSE coalesce(t.end_reason, q.outcome->>'reason') END AS end_reason
          FROM conversation_turn_queue q
          JOIN conversation_turns t ON t.id = q.turn_id
          WHERE q.input_id = ${id}::uuid
          ORDER BY q.attempt DESC
          LIMIT 1`),
      );
      if (row === undefined) return null;
      const state: FollowUpTryRead["state"] =
        row.state === "decided"
          ? "decided"
          : row.state === "running" || row.state === "received"
            ? "running"
            : "no_decision";
      return {
        turnId: row.turn_id,
        attempt: Number(row.attempt),
        state,
        // Waiting there, or out to a runtime: either way the line holds it.
        queued: row.queue_state === "queued" || row.queue_state === "leased",
        endReason: row.end_reason,
        ...(row.under_way ? { underWay: true as const } : {}),
      };
    },

    wakeAtomic: (input) => wake(db, input),

    async wokenAtomic(input) {
      const woken = rowsOf(
        await db.execute(sql`
          UPDATE conversation_follow_ups
          SET state = 'woken', note = NULL, ended_at = now(),
            woken_turn_id = ${input.turnId}::uuid
          WHERE id = ${input.id}::uuid AND state = 'pending'
          RETURNING id`),
      );
      return woken.length > 0;
    },
  };
}
