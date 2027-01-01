import { randomUUID } from "node:crypto";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationRuntimeTurn,
  type ConversationTopicId,
  type ConversationTurnId,
  type ConversationTurnPriorityClass,
  conversationTurnLeaseIdSchema,
  conversationTurnResultSchema,
} from "@werft-ai/contracts";
import {
  assertAttempt,
  type ConversationRuntimeReport,
  type ConversationTurnOutcome,
  type ConversationTurnQueue,
  ENDED_TURN_KEPT_MS,
  holderGoesFirst,
  holdsLease,
  JUDGMENT_BATCH_DEADLINE_MS,
  type LeaseCandidate,
  leaseClassRank,
  leaseOrder,
  leaseRequester,
  MENTION_TURN_OUTSIDE_REASONS,
  openWithKey,
  PERSON_TURN_TAKE_MS,
  PERSON_TURN_WAIT_RENEW_MS,
  type QueuedConversationTurn,
  type SecretBox,
  sameResult,
  sealWithKey,
} from "@werft-ai/platform";
import {
  and,
  count,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import { madeBy } from "../deletion-records.ts";
import { closeTurnCalls, topicCallInProgress } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  conversationRuntimeReports,
  conversationTurns,
  conversationTurnQueue as queue,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { repliesJudgedOnTopic } from "../surface/index.ts";
import { keepAskedAddresses } from "./assistant-words.ts";
import {
  queuedTurnSchema,
  readTurn,
  UNREAD_TURN_WAIT_MS,
  writtenTurn,
} from "./queued-turn-fields.ts";
import {
  leaseHeldUnder,
  leaseSucceededBy,
  runtimeTokenStands,
} from "./runtime-tokens.ts";
import { tellTalkOfTurn } from "./talk-notices.ts";
import { headStartEnds, topicHolder } from "./topic-holder.ts";
import { turnClosedToAsker } from "./turn-asker.ts";

// `usable_until` holds a turn's `leaseBy` and a lease's length after it, the
// way an older image wrote its permit's end there: a lease taken now would
// come after `leaseBy`.
const tooLate = (usableUntil: Date | null, now: Date) =>
  usableUntil !== null &&
  now.getTime() + CONVERSATION_TURN_LEASE_MS > usableUntil.getTime();

// A row's place in a lease's order.
const candidateOf = (row: {
  priorityClass: ConversationTurnPriorityClass | null;
  requesterKind: string | null;
  requesterId: string | null;
  seq: number | string;
}): LeaseCandidate => ({
  priorityClass: row.priorityClass,
  // A row from before they were kept has neither.
  requester:
    row.requesterKind === null || row.requesterId === null
      ? null
      : leaseRequester(row.requesterKind, row.requesterId),
  // An int8 comes back as text.
  seq: Number(row.seq),
});

// settleTopic's take time as a time, for the waiting row aliased `w`; null
// while its clock stands. An m2 turn waits it from its topic's last turn
// out, while none is out; a turn of any other origin from when it came to
// the front of its topic's line, and only there.
const untakenAt = (w: SQL) => sql`CASE
  WHEN EXISTS (SELECT 1 FROM ${conversationTurns} t
    WHERE t.id = ${w}.turn_id AND t.origin = 'm2')
  THEN CASE WHEN NOT EXISTS (
      SELECT 1 FROM ${queue} leased
      WHERE leased.state = 'leased' AND leased.topic_id = ${w}.topic_id)
    THEN greatest(${w}.take_by,
      (SELECT max(ended.ended_at) FROM ${queue} ended
        WHERE ended.topic_id = ${w}.topic_id
          AND ended.state IN ('ended', 'forgotten')
          AND ended.lease_id IS NOT NULL
      ) + ${w}.take_ms * interval '1 millisecond') END
  WHEN NOT EXISTS (
      SELECT 1 FROM ${queue} ahead
      WHERE ahead.topic_id = ${w}.topic_id AND ahead.seq < ${w}.seq
        AND ahead.state IN ('queued', 'leased'))
  THEN greatest(${w}.take_by, greatest(${w}.created_at,
      (SELECT max(earlier.ended_at) FROM ${queue} earlier
        WHERE earlier.topic_id = ${w}.topic_id AND earlier.seq < ${w}.seq
          AND earlier.state IN ('ended', 'forgotten'))
    ) + ${w}.take_ms * interval '1 millisecond')
END`;

/** The use a queued turn is sealed for. */
export const CONVERSATION_TURN_QUEUE_KEY_USE = "conversation-turn-queue";

/** The key a queued turn is sealed under: had before the transaction it is for. */
export const conversationTurnQueueKey = (box: SecretBox): Promise<Buffer> =>
  box.useKey(CONVERSATION_TURN_QUEUE_KEY_USE);

// The sealed turn opens under its own row alone.
export const conversationTurnQueueAad = (turnId: string) =>
  Buffer.from(`conversation_turn_queue|${turnId}`, "utf8");
const aadOf = conversationTurnQueueAad;

/**
 * Where the queue tells what changed, for a waiting poll to look at once:
 * `queued` for a new turn, a turn's id when it ended.
 */
export const CONVERSATION_TURN_QUEUE_CHANNEL = "conversation_turn_queue";

// Told for each turn a statement wrote, once `tx` has committed.
const told = (tx: Database, ...payloads: string[]) =>
  notifyAfterCommit(tx, CONVERSATION_TURN_QUEUE_CHANNEL, ...payloads);

/**
 * Tells a lease waiting on a topic's one call place that it may have freed (a
 * judgment of the topic's replies ended or gave it back, a call of unknown
 * end was settled or resolved), so it looks again then and not at its
 * fallback poll. Sent once `tx` has committed. The payload stays
 * `slot_freed`: during a rolling upgrade an older process listens for that
 * name.
 */
export async function tellPlaceFreed(tx: Database): Promise<void> {
  await told(tx, "slot_freed");
}

/** Tells the judge of replies that one waits, once `tx` has committed. */
export async function tellReplyWaiting(tx: Database): Promise<void> {
  await told(tx, "reply_waiting");
}

const notTaken = { outcome: "failed", reason: "not_taken" } as const;
const stale = { outcome: "failed", reason: "stale" } as const;
const closed = { outcome: "failed", reason: "rollout_lowered" } as const;
const unread = {
  outcome: "failed",
  reason: "engine_failed",
  detail: "turn_unread",
} as const;

const topicLockOf = (topicId: string) =>
  sql`hashtext('conversation_turn_queue'), hashtext(${topicId}::text)`;

/**
 * The lock a topic's turns change under, held to the end of `tx`. Whoever
 * else takes the topic's one call place (M1's judgment of its replies) takes
 * it too, so that and a lease of the topic's turn never both go ahead.
 */
export async function lockTurnTopic(
  tx: Database,
  topicId: string,
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${topicLockOf(topicId)})`);
}

/**
 * Whether nothing is due on the queue's row `q` at `at`, in SQL: its turn
 * waits with take time left and is not too late to hand out, or is out with
 * its lease running. Such a turn needs no look until that changes.
 */
export const nothingDueOn = (q: SQL, at: SQL) => sql`(
  (${q}.state = 'queued' AND ${q}.take_by > ${at}
    AND (${q}.usable_until IS NULL OR ${q}.usable_until >=
      ${at} + ${CONVERSATION_TURN_LEASE_MS}::int * interval '1 millisecond'))
  OR (${q}.state = 'leased' AND ${q}.lease_expires_at > ${at}))`;

/** Whether a turn of the topic is out to a runtime at `at`, in SQL. */
export const turnOutOnTopic = (topicId: SQL, at: SQL) => sql`EXISTS (
  SELECT 1 FROM conversation_turn_queue out_turn
  WHERE out_turn.topic_id = ${topicId} AND out_turn.state = 'leased'
    AND out_turn.lease_expires_at > ${at})`;

/**
 * Whether a turn of the topic was handed out and is out still, or ended
 * after `since`, in SQL: asked of a time no turn of the topic was out at, a
 * turn handed out since then.
 */
export const turnOutOnTopicSince = (topicId: SQL, since: SQL) => sql`EXISTS (
  SELECT 1 FROM conversation_turn_queue since_turn
  WHERE since_turn.topic_id = ${topicId} AND since_turn.lease_id IS NOT NULL
    AND (since_turn.state = 'leased' OR since_turn.ended_at > ${since}))`;

/**
 * How long a turn that ended on spawn_task, or on route_to_task, keeps its
 * request for its task's effect: the effect pass's window to try again. Past it
 * the request is let go, and the effect fails without it.
 */
export const SPAWN_INPUT_KEPT_MS = 60 * 60_000;

/**
 * Whether a try its permit `cp` holds was refused for want of a place (a
 * concurrency limit), or ended waiting on its provider (told to wait its turn
 * in the provider's line, or answered 429), in SQL; null with no permit.
 */
export const placeRefusedTry = (cp: SQL) => sql`(${cp}.refusal = 'concurrency'
  OR ${cp}.waited_on_provider IS TRUE)`;
/** Whether the try of turn `t` ended outside the model, in SQL. */
export const outsideTry = (t: SQL) =>
  sql`${t}.end_reason IN (${sql.join(
    MENTION_TURN_OUTSIDE_REASONS.map((reason) => sql`${reason}`),
    sql`, `,
  )})`;

/**
 * How many tries of an input count, up to the given attempt: one refused a
 * place or that ended waiting on its provider is waited out, not counted, and
 * one that ended outside the model is tried again by time instead. A try's
 * permit kept with its turn, as every try's is.
 */
export const countedTries = (inputId: SQL, attempt: SQL) => sql`(
  SELECT count(*)::int FROM conversation_turn_queue c
  LEFT JOIN conversation_turn_permits cp ON cp.turn_id = c.turn_id
  LEFT JOIN conversation_turns ct ON ct.id = c.turn_id
  WHERE c.input_id = ${inputId} AND c.attempt <= ${attempt}
    AND NOT coalesce(${placeRefusedTry(sql`cp`)}, false)
    AND NOT coalesce(${outsideTry(sql`ct`)}, false))`;

// A turn ending keeps its sealed input only when what is sealed is the input
// alone (a lease seals it so; an end before one reseals it right after) and it
// decided a task with no effect yet, or it is a Slack try with no decision,
// whose next try may take the input from here: the ending pass lets it go
// when none follows, by time or by its tries, which the end does not know.
const keepsInput = sql`((${queue.leaseId} IS NOT NULL AND EXISTS (
  SELECT 1 FROM conversation_turns t
  WHERE t.id = ${queue.turnId}
    AND t.decision IN ('spawn_task', 'route_to_task')
    AND t.task_effect IS NULL)) OR EXISTS (SELECT 1 FROM conversation_turns t
    WHERE t.id = ${queue.turnId} AND t.origin = 'm2'
      AND t.slack_installation_id IS NOT NULL AND t.decision IS NULL))`;
const keptInputAt = (now: Date) => ({
  searchPass: null,
  turnNonce: sql`CASE WHEN ${keepsInput} THEN ${queue.turnNonce} END`,
  turnCiphertext: sql`CASE WHEN ${keepsInput} THEN ${queue.turnCiphertext} END`,
  inputKeptUntil: sql`CASE WHEN ${keepsInput} THEN ${new Date(now.getTime() + SPAWN_INPUT_KEPT_MS).toISOString()}::timestamptz END`,
});
const OPEN = ["queued", "leased"] as const;

/**
 * A lease's topic pass: a turn, none, or `denied` when it stopped short of a
 * lower class whose held topic leased nothing, to read the order again, or
 * `holder_first` for a turn left to the runtime with its topic's engine.
 */
type Leased = ConversationRuntimeTurn | null | "denied" | "holder_first";
// Passes a lease makes before it answers none: each "denied" is a race lost.
const LEASE_PICKS = 3;

function outcomeOf(stored: unknown): ConversationTurnOutcome {
  if (
    typeof stored === "object" &&
    stored !== null &&
    "outcome" in stored &&
    "reason" in stored &&
    stored.outcome === "failed" &&
    (stored.reason === "not_taken" ||
      stored.reason === "stale" ||
      stored.reason === "lease_expired" ||
      stored.reason === "emergency_stopped" ||
      stored.reason === "rollout_lowered" ||
      stored.reason === "dm_turned_off") &&
    Object.keys(stored).length === 2
  ) {
    return { outcome: "failed", reason: stored.reason };
  }
  return conversationTurnResultSchema.parse(stored);
}

/**
 * The request a turn that ended on spawn_task or route_to_task kept for its
 * task, or a mention's try kept for its next try: its input as its runtime
 * was given it, the one place a turn's input is read from.
 * Null once it was let go, past its deadline, or when it cannot be opened.
 */
export async function keptTurnRequest(
  db: Database,
  box: SecretBox,
  turnId: ConversationTurnId,
): Promise<string | null> {
  const [row] = await db
    .select({ nonce: queue.turnNonce, ciphertext: queue.turnCiphertext })
    .from(queue)
    .where(
      and(
        eq(queue.turnId, turnId),
        sql`${queue.inputKeptUntil} > clock_timestamp()`,
        // Given up: kept to be seen, never for a try after it.
        isNull(queue.inputUnansweredAt),
      ),
    );
  if (row?.nonce == null || row.ciphertext == null) return null;
  const key = await conversationTurnQueueKey(box);
  try {
    const opened = JSON.parse(
      openWithKey(key, aadOf(turnId), {
        nonce: Buffer.from(row.nonce),
        ciphertext: Buffer.from(row.ciphertext),
      }),
    ) as { input?: { text?: unknown } };
    return typeof opened.input?.text === "string" ? opened.input.text : null;
  } catch {
    return null;
  }
}

/** Who waits on a turn, as its queue row reads; null for none. */
export async function turnPriorityClassOf(
  db: Database,
  turnId: ConversationTurnId,
): Promise<ConversationTurnPriorityClass | null> {
  const [row] = await db
    .select({ priorityClass: queue.priorityClass })
    .from(queue)
    .where(eq(queue.turnId, turnId));
  return row?.priorityClass ?? null;
}

/** Lets go of the request a turn kept, whatever its task's effect did. */
export async function releaseKeptTurnRequest(
  tx: Database,
  turnId: ConversationTurnId,
): Promise<void> {
  await tx
    .update(queue)
    .set({ turnNonce: null, turnCiphertext: null, inputKeptUntil: null })
    .where(and(eq(queue.turnId, turnId), isNotNull(queue.inputKeptUntil)));
}

/** How long the input of a message never answered is kept after its tries. */
export const UNANSWERED_INPUT_KEPT_DAYS = 7;

/**
 * Keeps the input of a try whose retries were given up with no answer for
 * UNANSWERED_INPUT_KEPT_DAYS from `at`, in place of letting it go. No next
 * try reads it. A try that kept none, or one already kept so, is left as it is.
 */
export async function keepUnansweredInput(
  tx: Database,
  turnId: ConversationTurnId,
  at: Date,
): Promise<void> {
  await tx.execute(sql`
    UPDATE conversation_turn_queue
    SET input_unanswered_at = ${at.toISOString()}::timestamptz,
      input_kept_until = ${at.toISOString()}::timestamptz
        + make_interval(days => ${UNANSWERED_INPUT_KEPT_DAYS}::int)
    WHERE turn_id = ${turnId}::uuid AND turn_ciphertext IS NOT NULL
      AND input_unanswered_at IS NULL`);
}

/**
 * Whether the topic of a Slack thread still keeps the input of a message
 * never answered (boolean SQL): its mark, not its days, so one past its days
 * holds until the pass that lets it go has.
 */
export const threadTopicKeepsUnansweredInput = (thread: {
  agentId: SQL;
  teamId: SQL;
  channelId: SQL;
  threadTs: SQL;
}) => sql`EXISTS (
  SELECT 1 FROM conversation_topics tp
  JOIN conversation_turn_queue q ON q.topic_id = tp.id
  WHERE tp.agent_id = ${thread.agentId}
    AND tp.slack_team_id = ${thread.teamId}
    AND tp.slack_channel_id = ${thread.channelId}
    AND tp.slack_thread_ts = ${thread.threadTs}
    AND q.input_unanswered_at IS NOT NULL)`;

export async function clearInstallTurnInputs(
  tx: Database,
  installationId: string,
  upTo?: string,
) {
  const installTurns = sql`
    SELECT id FROM conversation_turns
    WHERE slack_installation_id = ${installationId}::uuid
      ${madeBy("created_at", upTo)}`;
  const sealedInputs = rowsOf(
    await tx.execute(sql`
      UPDATE conversation_turn_queue
      SET search_pass = NULL, turn_nonce = NULL, turn_ciphertext = NULL,
        input_kept_until = NULL, input_unanswered_at = NULL
      WHERE turn_id IN (${installTurns}) AND state <> 'queued'
        AND turn_nonce IS NOT NULL
      RETURNING turn_id`),
  ).length;
  // A queued turn may not be emptied; the queue ends it on its own.
  const queued = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM conversation_turn_queue
      WHERE turn_id IN (${installTurns}) AND state = 'queued' LIMIT 1`),
  ).length;
  return { sealedInputs, queued };
}

/** Lets go at once of the unanswered inputs of a message Slack deleted. */
export async function dropUnansweredInputsOf(
  tx: Database,
  message: {
    workspaceId: string;
    teamId: string;
    channelId: string;
    ts: string;
  },
): Promise<void> {
  await tx.execute(sql`
    UPDATE conversation_turn_queue q
    SET turn_nonce = NULL, turn_ciphertext = NULL,
      input_kept_until = NULL, input_unanswered_at = NULL
    FROM conversation_inputs i
    WHERE i.id = q.input_id AND q.input_unanswered_at IS NOT NULL
      AND i.workspace_id = ${message.workspaceId}::uuid
      AND i.slack_team_id = ${message.teamId}
      AND i.slack_channel_id = ${message.channelId}
      AND i.slack_ts = ${message.ts}`);
}

/**
 * Lets go of up to `limit` unanswered inputs kept past their days by `at`;
 * answers how many. A try still queued, running or waiting for its next try
 * holds no mark, so none of those goes here.
 */
export async function forgetUnansweredInputs(
  tx: Database,
  at: Date,
  limit: number,
): Promise<number> {
  return rowsOf(
    await tx.execute(sql`
      UPDATE conversation_turn_queue
      SET turn_nonce = NULL, turn_ciphertext = NULL,
        input_kept_until = NULL, input_unanswered_at = NULL
      WHERE turn_id IN (
        SELECT turn_id FROM conversation_turn_queue
        WHERE input_unanswered_at IS NOT NULL
          AND input_kept_until <= ${at.toISOString()}::timestamptz
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED)
      RETURNING turn_id`),
  ).length;
}

/**
 * Whether no runtime can take turn `turnId` (SQL) now, though none took it, in
 * SQL: it was queued and ended untaken or is too late to hand out, or it ended
 * before it was queued, which its enqueue then refuses.
 */
export const turnGoneUntaken = (turnId: SQL) => sql`(
  NOT EXISTS (
    SELECT 1 FROM conversation_turn_queue alive
    WHERE alive.turn_id = ${turnId} AND (alive.lease_id IS NOT NULL
      OR (alive.state = 'queued' AND (alive.usable_until IS NULL
        OR alive.usable_until >= clock_timestamp()
          + ${CONVERSATION_TURN_LEASE_MS}::int * interval '1 millisecond'))))
  AND (EXISTS (
      SELECT 1 FROM conversation_turn_queue gone
      WHERE gone.turn_id = ${turnId})
    OR EXISTS (
      SELECT 1 FROM conversation_turns t
      WHERE t.id = ${turnId} AND t.ended_at IS NOT NULL)))`;

/**
 * Keeps a turn its asker stopped waiting for from any runtime, if none took it
 * yet: under the queue's lock and its topic's, a turn still queued and never
 * handed out is made too late to hand out, so a lease passes it by and the
 * queue ends it `stale`. `withdrawn`: no runtime takes it now
 * (`turnGoneUntaken`); `taken`: a runtime took it, and its end answers;
 * `pending`: written, but neither queued nor ended yet.
 */
export async function withdrawUntakenTurn(
  tx: Database,
  turnId: ConversationTurnId,
): Promise<"withdrawn" | "taken" | "pending"> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock_shared(hashtext('conversation_turn_queue'))`,
  );
  const [turn] = await tx
    .select({ topicId: conversationTurns.topicId })
    .from(conversationTurns)
    .where(eq(conversationTurns.id, turnId));
  if (turn?.topicId == null) return "pending";
  await lockTurnTopic(tx, turn.topicId);
  const [row] = await tx
    .select({ leaseId: queue.leaseId, state: queue.state })
    .from(queue)
    .where(eq(queue.turnId, turnId));
  if (row === undefined) {
    // An enqueue under the topic's lock refuses a turn that ended.
    const [ended] = await tx
      .select({ id: conversationTurns.id })
      .from(conversationTurns)
      .where(
        and(
          eq(conversationTurns.id, turnId),
          isNotNull(conversationTurns.endedAt),
        ),
      );
    return ended === undefined ? "pending" : "withdrawn";
  }
  if (row.leaseId !== null) return "taken";
  if (row.state === "queued") {
    await tx
      .update(queue)
      .set({ usableUntil: sql`clock_timestamp()` })
      .where(and(eq(queue.turnId, turnId), eq(queue.state, "queued")));
  }
  return "withdrawn";
}

export type PostgresConversationTurnQueue = ConversationTurnQueue & {
  /**
   * `endHeldByToken` inside the caller's transaction, which took the queue's
   * shared lock and then the token's row before this takes any topic's.
   */
  endHeldByTokenIn(
    tx: Database,
    tokenId: string,
    now: Date,
  ): Promise<ConversationTurnId[]>;
};

/**
 * How many turns each runtime holds: those whose lease runs past `liveAt`,
 * or every leased one without it.
 */
export async function turnsHeldByToken(
  db: Database,
  liveAt?: Date,
): Promise<Map<string, number>> {
  const held = await db
    .select({ tokenId: queue.runtimeTokenId, turns: count() })
    .from(queue)
    .where(
      and(
        eq(queue.state, "leased"),
        isNotNull(queue.runtimeTokenId),
        liveAt === undefined ? undefined : gt(queue.leaseExpiresAt, liveAt),
      ),
    )
    .groupBy(queue.runtimeTokenId);
  return new Map(
    held.flatMap((row) =>
      row.tokenId === null ? [] : [[row.tokenId, row.turns]],
    ),
  );
}

/**
 * The last report a conversation runtime made when it asked for a turn; null
 * when none ever asked, as on an install that runs no runtime.
 */
export async function conversationRuntimeReport(
  db: Database,
): Promise<ConversationRuntimeReport | null> {
  const [row] = await db
    .select({
      turnsAtOnce: conversationRuntimeReports.turnsAtOnce,
      reportedAt: conversationRuntimeReports.reportedAt,
    })
    .from(conversationRuntimeReports);
  return row ?? null;
}

/**
 * The turn queue in the database: what is queued outlives a restart, and
 * every API process sees the same turns. A topic's turns change under that
 * topic's lock alone, so a turn is leased to one runtime once and a topic has
 * one turn out at a time across processes, while calls on other topics go
 * on beside it. Every call holds the whole queue's lock shared, which an
 * emergency stop takes alone. How many turns are out at once is the
 * runtime's: it asks only while it has room. Times are the caller's `now`,
 * as in the memory queue.
 */
export function createPostgresConversationTurnQueue(
  db: Database,
  box: SecretBox,
  /** The turns it reads; an older server's, where a test stands in for one. */
  reads = queuedTurnSchema,
): PostgresConversationTurnQueue {
  const inQueue = <T>(work: (tx: Database) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock_shared(hashtext('conversation_turn_queue'))`,
      );
      return work(tx);
    });

  // The topic's lock, waited for; or, with `wait` false, taken only when no
  // other call holds it.
  async function lockTopic(
    tx: Database,
    topicId: string,
    wait = true,
  ): Promise<boolean> {
    if (wait) {
      await lockTurnTopic(tx, topicId);
      return true;
    }
    const [taken] = rowsOf<{ taken: boolean }>(
      await tx.execute(
        sql`SELECT pg_try_advisory_xact_lock(${topicLockOf(topicId)}) AS taken`,
      ),
    );
    return taken?.taken === true;
  }

  // Works on each item's topic in its own transaction until one answers:
  // first those no other call holds, then, one at a time, the ones another
  // call held, waited for. A transaction holds one topic's lock and no more,
  // so no two calls wait on each other.
  async function firstOnTopics<I, T>(
    items: readonly I[],
    topicOf: (item: I) => ConversationTopicId,
    work: (tx: Database, item: I) => Promise<T | null>,
  ): Promise<T | null> {
    const held: I[] = [];
    for (const item of items) {
      const done = await inQueue(async (tx) => {
        if (!(await lockTopic(tx, topicOf(item), false))) {
          held.push(item);
          return null;
        }
        return work(tx, item);
      });
      if (done !== null) return done;
    }
    for (const item of held) {
      const done = await inQueue(async (tx) => {
        await lockTopic(tx, topicOf(item));
        return work(tx, item);
      });
      if (done !== null) return done;
    }
    return null;
  }

  // A mention turn's end is the Slack role's to act on: its answer, its
  // retry or its failure line, and its thread set back.
  async function end(
    tx: Database,
    turnId: ConversationTurnId,
    outcome: ConversationTurnOutcome,
    now: Date,
  ) {
    const ended = await tx
      .update(queue)
      .set({
        state: "ended",
        outcome,
        endedAt: now,
        ...keptInputAt(now),
      })
      .where(eq(queue.turnId, turnId))
      .returning({ turnId: queue.turnId });
    await told(tx, ...ended.map((row) => row.turnId));
    if (ended.length > 0) await wakeSlack(tx, "turn_ended");
  }

  // A turn that ended before a lease took its permit's token out (untaken,
  // or not a turn this key opens) keeps, for a try again, its input alone,
  // or nothing when it cannot be opened. Run after its end: a queued row
  // always holds its turn sealed.
  async function keepInputAlone(
    tx: Database,
    turnId: ConversationTurnId,
    key: Buffer,
  ) {
    const [sealed] = await tx
      .select({ nonce: queue.turnNonce, ciphertext: queue.turnCiphertext })
      .from(queue)
      .where(eq(queue.turnId, turnId));
    if (sealed?.nonce == null || sealed.ciphertext == null) return;
    let input: ReturnType<typeof sealWithKey> | null = null;
    try {
      const turn = JSON.parse(
        openWithKey(key, aadOf(turnId), {
          nonce: Buffer.from(sealed.nonce),
          ciphertext: Buffer.from(sealed.ciphertext),
        }),
      ) as { input?: unknown };
      input = sealWithKey(
        key,
        aadOf(turnId),
        JSON.stringify({ input: turn.input }),
      );
    } catch {
      // Sealed under another key: nothing of it can be tried again.
    }
    await tx
      .update(queue)
      .set(
        input === null
          ? { turnNonce: null, turnCiphertext: null, inputKeptUntil: null }
          : { turnNonce: input.nonce, turnCiphertext: input.ciphertext },
      )
      .where(eq(queue.turnId, turnId));
  }

  // Ends the topic's leased turns `which` picks as `lease_expired`, each
  // one's calls in flight with it; answers the runtime each was leased to.
  async function expireLeased(
    tx: Database,
    topicId: ConversationTopicId,
    now: Date,
    which: SQL,
  ) {
    const expired = await tx
      .update(queue)
      .set({
        state: "ended",
        outcome: { outcome: "failed", reason: "lease_expired" },
        endedAt: now,
        ...keptInputAt(now),
      })
      .where(and(eq(queue.topicId, topicId), eq(queue.state, "leased"), which))
      .returning({ turnId: queue.turnId, runtimeId: queue.runtimeId });
    if (expired.length === 0) return expired;
    const turnIds = expired.map((row) => row.turnId);
    const ids = sql.join(
      turnIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    // Expire permits first so a call granted while this waited for its
    // permit is in flight by the time we read the calls.
    await tx.execute(sql`
      UPDATE conversation_turn_permits
      SET expires_at = LEAST(expires_at, clock_timestamp())
      WHERE turn_id IN (${ids})`);
    await closeTurnCalls(tx, turnIds);
    await told(tx, ...turnIds);
    await wakeSlack(tx, "turn_ended");
    return expired;
  }

  // The turns leased under one token ended, topic by topic in one order, in
  // a transaction that holds the queue's shared lock.
  async function endHeldByTokenIn(tx: Database, tokenId: string, now: Date) {
    const underToken = eq(queue.runtimeTokenId, tokenId);
    const held = await tx
      .selectDistinct({ topicId: queue.topicId })
      .from(queue)
      .where(and(eq(queue.state, "leased"), underToken))
      .orderBy(queue.topicId);
    const ended: ConversationTurnId[] = [];
    for (const { topicId } of held) {
      await lockTopic(tx, topicId);
      const expired = await expireLeased(tx, topicId, now, underToken);
      ended.push(...expired.map((row) => row.turnId));
    }
    return ended;
  }

  /** When the front turn of its topic's line came there, in epoch milliseconds. */
  async function atFrontSince(
    tx: Database,
    topicId: ConversationTopicId,
    row: { seq: number; createdAt: Date },
  ): Promise<number> {
    const [ahead] = await tx
      .select({ at: max(queue.endedAt) })
      .from(queue)
      .where(
        and(
          eq(queue.topicId, topicId),
          lt(queue.seq, row.seq),
          inArray(queue.state, ["ended", "forgotten"]),
        ),
      );
    return Math.max(row.createdAt.getTime(), ahead?.at?.getTime() ?? 0);
  }

  // A turn no runtime was there to take, one too late to hand out, or one
  // whose holder went quiet, ends here: never requeued, since its permit may
  // already be spent. Answers the topic's turns still open, oldest first.
  async function settleTopic(
    tx: Database,
    topicId: ConversationTopicId,
    now: Date,
    key: Buffer,
  ) {
    await expireLeased(
      tx,
      topicId,
      now,
      sql`${queue.leaseExpiresAt} <= ${now.toISOString()}::timestamptz`,
    );
    const open = await tx
      .select({
        turnId: queue.turnId,
        state: queue.state,
        takeBy: queue.takeBy,
        takeMs: queue.takeMs,
        usableUntil: queue.usableUntil,
        priorityClass: queue.priorityClass,
        seq: queue.seq,
        createdAt: queue.createdAt,
        origin: conversationTurns.origin,
      })
      .from(queue)
      .innerJoin(conversationTurns, eq(conversationTurns.id, queue.turnId))
      .where(and(eq(queue.topicId, topicId), inArray(queue.state, [...OPEN])))
      .orderBy(queue.seq);
    const waiting = open.filter((row) => row.state === "queued");
    if (waiting.length === 0) return open;
    const busy = open.some((row) => row.state === "leased");
    // When the topic's last turn out ended: one queued behind it waits from then.
    const [last] = await tx
      .select({ at: max(queue.endedAt) })
      .from(queue)
      .where(
        and(
          eq(queue.topicId, topicId),
          inArray(queue.state, ["ended", "forgotten"]),
          isNotNull(queue.leaseId),
        ),
      );
    const freed = last?.at?.getTime() ?? 0;
    const ended = new Set<ConversationTurnId>();
    // No runtime takes a turn of any other origin than m2, so the turns
    // ahead of it hold its clock: it waits its take time from when it came
    // to the front of its topic's line, and only there.
    const frontWaitOver = async (row: (typeof open)[number]) => {
      if (open.some((o) => o.seq < row.seq && !ended.has(o.turnId))) {
        return false;
      }
      const front = await atFrontSince(tx, topicId, row);
      return (
        now.getTime() >= Math.max(row.takeBy.getTime(), front + row.takeMs)
      );
    };
    for (const row of waiting) {
      const late = tooLate(row.usableUntil, now);
      if (
        late ||
        (row.origin === "m2"
          ? !busy &&
            now.getTime() >= Math.max(row.takeBy.getTime(), freed + row.takeMs)
          : await frontWaitOver(row))
      ) {
        await end(tx, row.turnId, late ? stale : notTaken, now);
        await keepInputAlone(tx, row.turnId, key);
        ended.add(row.turnId);
      }
    }
    return open.filter((row) => !ended.has(row.turnId));
  }

  // A runtime that asks for a turn (`asked`) is there, and so is one that
  // holds a turn (one with no room asks for none; one that reports still
  // holds its turn): a waiting m2 turn waits a take time from now once its
  // wait started half a take time ago, or, of a `PERSON_TURN_TAKE_MS` wait or
  // shorter, `PERSON_TURN_WAIT_RENEW_MS` ago where that is sooner. A turn of
  // any other origin is no runtime's to take, so a runtime being there leaves
  // its wait as it is. A row another call holds is left to that call, so this
  // waits on none.
  async function restartWaits(now: Date, asked: boolean) {
    const at = sql`${now.toISOString()}::timestamptz`;
    const out = sql`EXISTS (SELECT 1 FROM ${queue} leased
      WHERE leased.state = 'leased' AND leased.lease_expires_at > ${at})`;
    await inQueue((tx) =>
      tx.execute(sql`
        UPDATE ${queue} SET take_by = ${at} + take_ms * interval '1 millisecond'
        WHERE turn_id IN (
          SELECT waiting.turn_id FROM ${queue} waiting
          WHERE waiting.state = 'queued'
            AND waiting.take_by < ${at} + (CASE
              WHEN waiting.take_ms > ${PERSON_TURN_TAKE_MS}::int
                THEN waiting.take_ms / 2
              ELSE greatest(waiting.take_ms / 2,
                waiting.take_ms - ${PERSON_TURN_WAIT_RENEW_MS}::int)
              END) * interval '1 millisecond'
            AND EXISTS (SELECT 1 FROM ${conversationTurns} t
              WHERE t.id = waiting.turn_id AND t.origin = 'm2')
            AND ${asked ? sql`true` : out}
          FOR UPDATE SKIP LOCKED)`),
    );
  }

  // One call at a time does what time alone changes on ended turns; another
  // call meanwhile leaves it to that one.
  async function housekeep(work: (tx: Database) => Promise<unknown>) {
    await inQueue(async (tx) => {
      const [taken] = rowsOf<{ taken: boolean }>(
        await tx.execute(
          sql`SELECT pg_try_advisory_xact_lock(hashtext('conversation_turn_queue_sweep')) AS taken`,
        ),
      );
      if (taken?.taken === true) await work(tx);
    });
  }

  // What every lease, report and outcome does first: the waiting turns'
  // take time starts again while a runtime is there (`asked`: this call is
  // one's lease); a turn ended long enough ago is forgotten, as the memory
  // queue forgets it, but its row stays; each topic where a lease ran out
  // or a waiting turn's time is up is settled under its own lock, found by
  // settleTopic's rules as times (those of nextTimedChange) rather than by
  // reading every open turn; and a kept request its task's effect never took
  // is let go at its deadline.
  async function sweep(now: Date, asked: boolean) {
    const at = sql`${now.toISOString()}::timestamptz`;
    await restartWaits(now, asked);
    await housekeep((tx) =>
      tx
        .update(queue)
        // Its lease's ids and end stay: a turn queued behind it waits from then.
        // Its search pass went with its end, but for one an older image ended.
        .set({ state: "forgotten", outcome: null, searchPass: null })
        .where(
          and(
            eq(queue.state, "ended"),
            sql`${queue.endedAt} <= ${new Date(now.getTime() - ENDED_TURN_KEPT_MS).toISOString()}::timestamptz`,
          ),
        ),
    );
    const due = rowsOf<{ topic_id: ConversationTopicId }>(
      await db.execute(sql`
        SELECT DISTINCT q.topic_id::text AS topic_id FROM ${queue} q
        WHERE (q.state = 'leased' AND q.lease_expires_at <= ${at})
          OR (q.state = 'queued' AND (
            q.usable_until < ${at} + ${CONVERSATION_TURN_LEASE_MS}::int * interval '1 millisecond'
            OR ${at} >= ${untakenAt(sql.raw("q"))}))`),
    ).map((row) => row.topic_id);
    if (due.length > 0) {
      const key = await conversationTurnQueueKey(box);
      await firstOnTopics(
        due,
        (topicId) => topicId,
        async (tx, topicId) => {
          await settleTopic(tx, topicId, now, key);
          return null;
        },
      );
    }
    await housekeep((tx) =>
      tx
        .update(queue)
        .set({ turnNonce: null, turnCiphertext: null, inputKeptUntil: null })
        .where(
          and(
            sql`${queue.inputKeptUntil} <= ${now.toISOString()}::timestamptz`,
            // An unanswered input's own pass counts what it lets go.
            isNull(queue.inputUnansweredAt),
          ),
        ),
    );
  }

  // Works on the turn's row settled under its topic's lock, the queue swept
  // first; on no row when the turn was never queued.
  async function onSettledRow<T>(
    turnId: ConversationTurnId,
    now: Date,
    work: (
      tx: Database,
      row: typeof queue.$inferSelect | undefined,
    ) => Promise<T>,
  ): Promise<T> {
    await sweep(now, false);
    const [found] = await db
      .select({ topicId: queue.topicId })
      .from(queue)
      .where(eq(queue.turnId, turnId));
    if (found === undefined) return work(db, undefined);
    const key = await conversationTurnQueueKey(box);
    return inQueue(async (tx) => {
      await lockTopic(tx, found.topicId);
      await settleTopic(tx, found.topicId, now, key);
      const [row] = await tx
        .select()
        .from(queue)
        .where(eq(queue.turnId, turnId));
      return work(tx, row);
    });
  }

  return {
    durable: true,

    async reportRuntime({ turnsAtOnce, reportedAt }) {
      await db
        .insert(conversationRuntimeReports)
        .values({ id: true, turnsAtOnce, reportedAt })
        .onConflictDoUpdate({
          target: conversationRuntimeReports.id,
          set: { turnsAtOnce, reportedAt },
        });
    },

    runtimeReport: () => conversationRuntimeReport(db),

    async enqueue(
      turn,
      {
        inputId,
        attempt,
        priorityClass,
        requester,
        takeBy,
        now = new Date(),
        leaseBy,
        searchPass = null,
      },
    ) {
      assertAttempt(attempt);
      const sealed = sealWithKey(
        await conversationTurnQueueKey(box),
        aadOf(turn.turn_id),
        writtenTurn(turn),
      );
      // Under the queue's lock an emergency stop takes alone before it ends a
      // channel's turns: one it ended before this row existed is never queued.
      return inQueue(async (db) => {
        await lockTopic(db, turn.scope.topic_id);
        const [queuedBefore] = await db
          .select({ turnId: queue.turnId })
          .from(queue)
          .where(eq(queue.turnId, turn.turn_id));
        if (queuedBefore !== undefined) {
          throw new Error(
            `Conversation turn ${turn.turn_id} is already queued`,
          );
        }
        const [ended] = await db
          .select({ id: conversationTurns.id })
          .from(conversationTurns)
          .where(
            and(
              eq(conversationTurns.id, turn.turn_id),
              isNotNull(conversationTurns.endedAt),
            ),
          );
        if (ended !== undefined) return "ended" as const;
        const inserted = await db
          .insert(queue)
          .values({
            turnId: turn.turn_id,
            inputId,
            attempt,
            topicId: turn.scope.topic_id,
            state: "queued",
            takeBy,
            takeMs: Math.max(0, takeBy.getTime() - now.getTime()),
            usableUntil:
              leaseBy === undefined
                ? null
                : new Date(leaseBy.getTime() + CONVERSATION_TURN_LEASE_MS),
            priorityClass,
            requesterKind: requester.kind,
            requesterId: requester.id,
            turnNonce: sealed.nonce,
            turnCiphertext: sealed.ciphertext,
            searchPass,
            // By the clock its take time is by: a sweep that starts its wait
            // again moves that, never when it was queued.
            createdAt: now,
          })
          .onConflictDoNothing()
          .returning({ turnId: queue.turnId });
        // Under the topic's lock, a conflict is that input's attempt alone:
        // an input's tries are all of its topic.
        if (inserted.length === 0) return "duplicate" as const;
        await keepAskedAddresses(db, box, turn.turn_id, turn.fresh_input.text);
        await told(db, "queued");
        await tellTalkOfTurn(db, turn.turn_id);
        return "queued" as const;
      });
    },

    async lease({ runtimeId, now, leaseMs, firstBeatMs, token }) {
      // A token taken back since its caller was let in leases nothing, and
      // is no runtime being there. Read again under a lock in each
      // transaction that leases: a revoke that began meanwhile is seen.
      const stands = async (tx: Database, lock: boolean) =>
        token === undefined || runtimeTokenStands(tx, token.id, lock);
      if (!(await stands(db, false))) return null;
      await sweep(now, true);
      const at = sql`${now.toISOString()}::timestamptz`;
      // Each requester's turns out, which the order reads.
      const turnsOut = async (tx: Database) =>
        new Map(
          rowsOf<{ requester_kind: string; requester_id: string; n: number }>(
            await tx.execute(sql`
              SELECT q.requester_kind, q.requester_id, count(*)::int AS n
              FROM ${queue} q
              WHERE q.state = 'leased' AND q.lease_expires_at > ${at}
                AND q.requester_kind IS NOT NULL AND q.requester_id IS NOT NULL
              GROUP BY 1, 2`),
          ).map(
            (row) =>
              [
                leaseRequester(row.requester_kind, row.requester_id),
                row.n,
              ] as const,
          ),
        );
      // Leases on one topic by `onTopic`, under the topic's lock. First, in
      // one transaction, the topics in `leaseOrder`, each only when no other
      // call holds its lock, and none of a class below a topic held. Then,
      // one at a time, each topic another call held, its lock waited for. A
      // `denied` ends its transaction: the order is read again.
      async function pickTopic(
        onTopic: (
          tx: Database,
          topicId: ConversationTopicId,
        ) => Promise<Leased>,
      ): Promise<ConversationRuntimeTurn | null> {
        for (let pick = 0; pick < LEASE_PICKS; pick += 1) {
          const turn = await pickOnce(onTopic);
          if (turn !== "denied") return turn;
        }
        return null;
      }
      async function pickOnce(
        onTopic: (
          tx: Database,
          topicId: ConversationTopicId,
        ) => Promise<Leased>,
      ): Promise<Exclude<Leased, "holder_first">> {
        const held: ConversationTopicId[] = [];
        let stopped = false;
        const first = await inQueue(async (tx) => {
          if (!(await stands(tx, true))) return null;
          const out = await turnsOut(tx);
          // Each topic with none out, by its first waiting turn not too late
          // to hand out, unless that turn is one the server runs itself.
          // Which of a topic's turns goes is read under its lock: a list
          // read before it may name a turn that another queued before it
          // still waits in front of.
          const heads = rowsOf<{
            topic_id: ConversationTopicId;
            priority_class: ConversationTurnPriorityClass | null;
            requester_kind: string | null;
            requester_id: string | null;
            seq: number | string;
          }>(
            await tx.execute(sql`
              SELECT head.topic_id, head.priority_class, head.requester_kind,
                head.requester_id, head.seq
              FROM (
                SELECT DISTINCT ON (q.topic_id)
                  q.topic_id::text AS topic_id,
                  q.priority_class,
                  q.requester_kind,
                  q.requester_id,
                  q.seq,
                  t.origin
                FROM ${queue} q
                JOIN ${conversationTurns} t ON t.id = q.turn_id
                WHERE q.state = 'queued'
                  AND (q.usable_until IS NULL OR q.usable_until >=
                    ${at} + ${CONVERSATION_TURN_LEASE_MS}::int * interval '1 millisecond')
                  AND NOT EXISTS (
                    SELECT 1 FROM ${queue} leased
                    WHERE leased.state = 'leased' AND leased.topic_id = q.topic_id)
                ORDER BY q.topic_id, q.seq
              ) head
              WHERE head.origin = 'm2'`),
          ).map((row) => ({
            topicId: row.topic_id,
            ...candidateOf({
              priorityClass: row.priority_class,
              requesterKind: row.requester_kind,
              requesterId: row.requester_id,
              seq: row.seq,
            }),
          }));
          let heldRank = Number.POSITIVE_INFINITY;
          let waitRank = Number.POSITIVE_INFINITY;
          for (const candidate of leaseOrder(heads, out)) {
            // A class below a turn left to the runtime with its engine would
            // take the ask that turn goes to first: it waits for it.
            if (leaseClassRank(candidate) > waitRank) break;
            // Nor does one below a topic another call holds.
            if (leaseClassRank(candidate) > heldRank) {
              stopped = true;
              break;
            }
            if (!(await lockTopic(tx, candidate.topicId, false))) {
              held.push(candidate.topicId);
              heldRank = Math.min(heldRank, leaseClassRank(candidate));
              continue;
            }
            const turn = await onTopic(tx, candidate.topicId);
            if (turn === "holder_first") {
              waitRank = leaseClassRank(candidate);
              continue;
            }
            if (turn !== null) return turn;
          }
          return null;
        });
        if (first !== null) return first;
        let left = false;
        for (const topicId of held) {
          const turn = await inQueue(async (tx) => {
            if (!(await stands(tx, true))) return null;
            await lockTopic(tx, topicId);
            return onTopic(tx, topicId);
          });
          if (turn === "holder_first") left = true;
          else if (turn !== null && turn !== "denied") return turn;
        }
        // Stopped short of a lower class whose held topic leased nothing:
        // the order is read again.
        return stopped && !left ? "denied" : null;
      }
      const key = await conversationTurnQueueKey(box);
      return pickTopic(async (tx, topicId) => {
        const open = await settleTopic(tx, topicId, now, key);
        if (open.some((row) => row.state === "leased")) return null;
        // A topic takes one call at a time. While another holds that place
        // (a call still in progress, M1 judging the thread's replies) its
        // turn waits here: handed out, its own call would be refused. Read
        // under the topic's lock, which that judgment's claim takes too.
        const [place] = rowsOf<{ taken: boolean }>(
          await tx.execute(sql`
            SELECT (${topicCallInProgress(sql`${topicId}::uuid`)}
              OR ${repliesJudgedOnTopic(
                sql`${topicId}::uuid`,
                sql`${at} - ${JUDGMENT_BATCH_DEADLINE_MS}::int * interval '1 millisecond'`,
                at,
              )}) AS taken`),
        );
        if (place?.taken === true) return null;
        // In the order queued: the first not too late to hand out goes.
        for (const row of open) {
          if (row.state !== "queued" || tooLate(row.usableUntil, now)) {
            continue;
          }
          // Only an m2 turn is the runtime's: one of any other origin the
          // server runs itself, and the topic's later turns wait behind it.
          if (row.origin !== "m2") return null;
          const holder = await topicHolder(tx, topicId, now);
          const { createdAt: queuedAt } = row;
          if (holderGoesFirst({ holder, asker: token, queuedAt, now })) {
            return "holder_first";
          }
          // Asked by a guest while guests could: it ends as one whose agent's
          // rollout left `on`, with nothing said, tried again or kept.
          if (await turnClosedToAsker(tx, row.turnId)) {
            await end(tx, row.turnId, closed, now);
            await tx
              .update(queue)
              .set({
                turnNonce: null,
                turnCiphertext: null,
                inputKeptUntil: null,
              })
              .where(eq(queue.turnId, row.turnId));
            continue;
          }
          // Only the turn about to be handed out is read sealed, its row
          // locked for the lease's write.
          const [sealed] = await tx
            .select({
              nonce: queue.turnNonce,
              ciphertext: queue.turnCiphertext,
            })
            .from(queue)
            .where(and(eq(queue.turnId, row.turnId), eq(queue.state, "queued")))
            .for("update");
          if (sealed === undefined) return null;
          let turn: QueuedConversationTurn | null;
          let ends: typeof notTaken | typeof unread = unread;
          try {
            turn = readTurn(
              openWithKey(key, aadOf(row.turnId), {
                nonce: Buffer.from(sealed?.nonce ?? []),
                ciphertext: Buffer.from(sealed?.ciphertext ?? []),
              }),
              reads,
            );
          } catch {
            // Sealed under another key, or not a turn: no runtime can take it.
            turn = null;
            ends = notTaken;
          }
          if (turn === null) {
            // A newer server's: left for one that reads it, while there may
            // be one.
            if (
              ends === unread &&
              now.getTime() <
                (await atFrontSince(tx, topicId, row)) + UNREAD_TURN_WAIT_MS
            ) {
              return null;
            }
            await end(tx, row.turnId, ends, now);
            await keepInputAlone(tx, row.turnId, key);
            continue;
          }
          const leaseId = conversationTurnLeaseIdSchema.parse(randomUUID());
          const expiresAt = new Date(now.getTime() + leaseMs);
          // However long it waited, its permit lasts to the lease's end:
          // written for a short wait, it may have run out in the queue,
          // where its token was sealed and granted nothing.
          await tx.execute(sql`
            UPDATE conversation_turn_permits
            SET expires_at = greatest(expires_at, ${expiresAt.toISOString()}::timestamptz)
            WHERE turn_id = ${row.turnId}::uuid`);
          // The turn's input alone stays sealed while it runs, for a task
          // its decision may ask for; its permit never outlives the lease.
          const input = sealWithKey(
            key,
            aadOf(row.turnId),
            JSON.stringify({ input: turn.input }),
          );
          await tx
            .update(queue)
            .set({
              state: "leased",
              leaseId,
              runtimeId,
              runtimeTokenId: token?.id ?? null,
              leaseExpiresAt:
                firstBeatMs === undefined
                  ? expiresAt
                  : new Date(now.getTime() + Math.min(firstBeatMs, leaseMs)),
              leaseEndsBy: firstBeatMs === undefined ? null : expiresAt,
              turnNonce: input.nonce,
              turnCiphertext: input.ciphertext,
              // Its deadline goes with it, so the sweep lets it go whoever
              // ends the turn, an older image included.
              inputKeptUntil: new Date(now.getTime() + SPAWN_INPUT_KEPT_MS),
            })
            .where(eq(queue.turnId, row.turnId));
          return {
            ...turn,
            lease_id: leaseId,
            lease_expires_at: expiresAt.toISOString(),
          };
        }
        return null;
      });
    },

    async endHeldByOthers({ runtimeId, now, token }) {
      const others = and(
        ne(queue.runtimeId, runtimeId),
        leaseSucceededBy(sql`${queue.runtimeTokenId}`, token),
      ) as SQL;
      const held = await db
        .selectDistinct({ topicId: queue.topicId })
        .from(queue)
        .where(and(eq(queue.state, "leased"), others));
      const holders: string[] = [];
      for (const { topicId } of held) {
        await inQueue(async (tx) => {
          await lockTopic(tx, topicId);
          const expired = await expireLeased(tx, topicId, now, others);
          holders.push(...expired.flatMap((row) => row.runtimeId ?? []));
        });
      }
      return holders;
    },

    endHeldByTokenIn,

    endHeldByToken: ({ tokenId, now }) =>
      inQueue((tx) => endHeldByTokenIn(tx, tokenId, now)),

    heldByToken: (liveAt) => turnsHeldByToken(db, liveAt),

    // One statement on the rows named, locked in one order, under no topic's
    // lock and after no sweep: a beat waits on nothing but those rows. Whoever
    // ends a lease judges the row again once this has written it, and this
    // one once that has.
    async beat({ runtimeId, leases, now, beatLeaseMs, token }) {
      if (leases.length === 0) return { lost: [], expired: [] };
      const at = sql`${now.toISOString()}::timestamptz`;
      const named = sql.join(
        leases.map(
          (lease) => sql`(${lease.turnId}::uuid, ${lease.leaseId}::uuid)`,
        ),
        sql`, `,
      );
      const mine = sql`(q.turn_id, q.lease_id) IN (${named})
        AND q.runtime_id = ${runtimeId}::uuid
        AND ${leaseHeldUnder(sql.raw("q.runtime_token_id"), token)}`;
      const idsOf = (result: unknown) =>
        new Set(rowsOf<{ turn_id: string }>(result).map((row) => row.turn_id));
      const kept = idsOf(
        await db.execute(sql`
          WITH held AS (
            SELECT q.turn_id FROM ${queue} q
            WHERE ${mine} AND q.state = 'leased' AND q.lease_expires_at > ${at}
            ORDER BY q.turn_id FOR UPDATE)
          UPDATE ${queue} q SET
            lease_ends_by = coalesce(q.lease_ends_by, q.lease_expires_at),
            lease_expires_at = least(
              coalesce(q.lease_ends_by, q.lease_expires_at),
              ${at} + ${beatLeaseMs}::int * interval '1 millisecond')
          FROM held WHERE q.turn_id = held.turn_id
          RETURNING q.turn_id::text AS turn_id`),
      );
      const lost = leases
        .map((lease) => lease.turnId)
        .filter((turnId) => !kept.has(turnId.toLowerCase()));
      if (lost.length === 0) return { lost, expired: [] };
      const ranOut = idsOf(
        await db.execute(sql`
          SELECT q.turn_id::text AS turn_id FROM ${queue} q
          WHERE ${mine} AND ((q.state = 'leased' AND q.lease_expires_at <= ${at})
            OR (q.state = 'ended' AND q.outcome ->> 'reason' = 'lease_expired'))`),
      );
      return {
        lost,
        expired: lost.filter((turnId) => ranOut.has(turnId.toLowerCase())),
      };
    },

    report: ({ turnId, leaseId, runtimeId, result, now, token }) =>
      onSettledRow(turnId, now, async (tx, row) => {
        if (row === undefined || row.state === "forgotten") {
          return "unknown_turn";
        }
        if (row.state === "queued") return "not_holder";
        if (
          row.leaseId !== leaseId ||
          row.runtimeId !== runtimeId ||
          !holdsLease(row.runtimeTokenId, token)
        ) {
          return "not_holder";
        }
        if (row.state === "leased") {
          await end(tx, turnId, result, now);
          return "recorded";
        }
        const outcome = outcomeOf(row.outcome);
        if ("reason" in outcome && outcome.reason === "lease_expired") {
          return "lease_expired";
        }
        return sameResult(outcome, result) ? "duplicate" : "conflict";
      }),

    outcome: (turnId, now) =>
      onSettledRow(turnId, now, async (_tx, row) => {
        if (row === undefined || row.state === "forgotten") return null;
        return row.state === "ended" ? outcomeOf(row.outcome) : "pending";
      }),

    // settleTopic()'s rules as times: when a lease runs out, when a waiting
    // turn is too late to hand out, and when a waiting turn of a free topic
    // has waited its take time; and when a head start is over.
    async nextTimedChange(after) {
      const [row] = rowsOf<{ at: Date | string | null }>(
        await db.execute(sql`
          SELECT min(timed.at) AS at FROM (
            SELECT lease_expires_at AS at FROM ${queue} WHERE state = 'leased'
            UNION ALL
            SELECT usable_until - (${CONVERSATION_TURN_LEASE_MS}::int - 1) * interval '1 millisecond'
              FROM ${queue} WHERE state = 'queued' AND usable_until IS NOT NULL
            UNION ALL
            SELECT ${untakenAt(sql.raw("waiting"))}
              FROM ${queue} waiting WHERE waiting.state = 'queued'
            ${after === undefined ? sql`` : sql`UNION ALL ${headStartEnds(after)}`}
          ) timed`),
      );
      return row?.at == null ? null : new Date(row.at);
    },
  };
}
