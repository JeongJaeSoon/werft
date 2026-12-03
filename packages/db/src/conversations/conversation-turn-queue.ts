import { randomUUID } from "node:crypto";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationTurnId,
  conversationRuntimeTurnSchema,
  conversationTurnLeaseIdSchema,
  conversationTurnResultSchema,
} from "@werft-ai/contracts";
import {
  assertAttempt,
  type ConversationTurnOutcome,
  type ConversationTurnQueue,
  derivedSecretKey,
  ENDED_TURN_KEPT_MS,
  MENTION_TURN_ATTEMPTS,
  openWithKey,
  type SecretKey,
  sameResult,
  sealWithKey,
} from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, max, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  conversationTurns,
  conversationTurnQueue as queue,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";

const queuedTurnSchema = conversationRuntimeTurnSchema.omit({
  lease_id: true,
  lease_expires_at: true,
});

// A lease taken now would outlast the turn's permit.
const tooLate = (usableUntil: Date | null, now: Date, leaseMs: number) =>
  usableUntil !== null && now.getTime() + leaseMs > usableUntil.getTime();

// The sealed turn opens under its own row alone.
const aadOf = (turnId: string) =>
  Buffer.from(`conversation_turn_queue|${turnId}`, "utf8");

/**
 * Where the queue tells what changed, for a waiting poll to look at once:
 * `queued` for a new turn, a turn's id when it ended.
 */
export const CONVERSATION_TURN_QUEUE_CHANNEL = "conversation_turn_queue";

/**
 * Tells the queue's channel `payload` on one of `db`'s connections: how a
 * listener on another connection proves that notices reach it.
 */
export async function tellConversationTurnQueue(
  db: Database,
  payload: string,
): Promise<void> {
  await db.execute(
    sql`SELECT pg_notify(${CONVERSATION_TURN_QUEUE_CHANNEL}, ${payload})`,
  );
}

// In a statement's RETURNING: told for each row it wrote, when it commits.
const told = (payload: unknown) =>
  sql<string>`pg_notify(${CONVERSATION_TURN_QUEUE_CHANNEL}, ${payload})`;

const notTaken = { outcome: "failed", reason: "not_taken" } as const;

/**
 * How long a turn that ended on spawn_task, or on route_to_task, keeps its
 * request for its task's effect: the effect pass's window to try again. Past it
 * the request is let go, and the effect fails without it.
 */
export const SPAWN_INPUT_KEPT_MS = 60 * 60_000;

/**
 * How many tries of an input count, up to the given attempt: one its permit
 * refused for want of a place (a concurrency limit) is waited out, not
 * counted. A try's permit kept with its turn, as every try's is.
 */
export const countedTries = (inputId: SQL, attempt: SQL) => sql`(
  SELECT count(*)::int FROM conversation_turn_queue c
  LEFT JOIN conversation_turn_permits cp ON cp.turn_id = c.turn_id
  WHERE c.input_id = ${inputId} AND c.attempt <= ${attempt}
    AND cp.refusal IS DISTINCT FROM 'concurrency')`;

// A turn ending keeps its sealed input only when what is sealed is the input
// alone (a lease seals it so; an end before one reseals it right after) and it
// decided a task with no effect yet, or it is a mention's try with no decision
// that may be tried again, whose next try takes the input from here.
const keepsInput = sql`((${queue.leaseId} IS NOT NULL AND EXISTS (
  SELECT 1 FROM conversation_turns t
  WHERE t.id = ${queue.turnId}
    AND t.decision IN ('spawn_task', 'route_to_task')
    AND t.task_effect IS NULL)) OR (${countedTries(sql`${queue.inputId}`, sql`${queue.attempt}`)} < ${MENTION_TURN_ATTEMPTS}
  AND EXISTS (SELECT 1 FROM conversation_turns t
    WHERE t.id = ${queue.turnId} AND t.origin = 'm2'
      AND t.slack_installation_id IS NOT NULL AND t.decision IS NULL)))`;
const keptInputAt = (now: Date) => ({
  turnNonce: sql`CASE WHEN ${keepsInput} THEN ${queue.turnNonce} END`,
  turnCiphertext: sql`CASE WHEN ${keepsInput} THEN ${queue.turnCiphertext} END`,
  inputKeptUntil: sql`CASE WHEN ${keepsInput} THEN ${new Date(now.getTime() + SPAWN_INPUT_KEPT_MS).toISOString()}::timestamptz END`,
});
const OPEN = ["queued", "leased"] as const;

function outcomeOf(stored: unknown): ConversationTurnOutcome {
  if (
    typeof stored === "object" &&
    stored !== null &&
    "outcome" in stored &&
    "reason" in stored &&
    stored.outcome === "failed" &&
    (stored.reason === "not_taken" ||
      stored.reason === "lease_expired" ||
      stored.reason === "emergency_stopped" ||
      stored.reason === "rollout_lowered") &&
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
  secretKey: SecretKey,
  turnId: ConversationTurnId,
): Promise<string | null> {
  const [row] = await db
    .select({ nonce: queue.turnNonce, ciphertext: queue.turnCiphertext })
    .from(queue)
    .where(
      and(
        eq(queue.turnId, turnId),
        sql`${queue.inputKeptUntil} > clock_timestamp()`,
      ),
    );
  if (row?.nonce == null || row.ciphertext == null) return null;
  try {
    const opened = JSON.parse(
      openWithKey(
        derivedSecretKey(secretKey, "conversation-turn-queue"),
        aadOf(turnId),
        {
          nonce: Buffer.from(row.nonce),
          ciphertext: Buffer.from(row.ciphertext),
        },
      ),
    ) as { input?: { text?: unknown } };
    return typeof opened.input?.text === "string" ? opened.input.text : null;
  } catch {
    return null;
  }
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

/**
 * The turn queue in the database: what is queued outlives a restart, and
 * every API process sees the same turns. Each call runs in one transaction
 * under one lock for the whole queue, so a turn is leased to one runtime
 * once, and a topic has one turn out at a time across processes. Times are
 * the caller's `now`, as in the memory queue.
 */
export function createPostgresConversationTurnQueue(
  db: Database,
  secretKey: SecretKey,
): ConversationTurnQueue {
  const key = derivedSecretKey(secretKey, "conversation-turn-queue");

  const locked = <T>(work: (tx: Database) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('conversation_turn_queue'))`,
      );
      return work(tx);
    });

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
      .returning({ told: told(sql`${queue.turnId}::text`) });
    if (ended.length > 0) await wakeSlack(tx, "turn_ended");
  }

  // A turn that ended before a lease took its permit's token out (untaken,
  // or not a turn this key opens) keeps, for a try again, its input alone,
  // or nothing when it cannot be opened. Run after its end: a queued row
  // always holds its turn sealed.
  async function keepInputAlone(tx: Database, turnId: ConversationTurnId) {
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

  // A turn nobody took, or whose holder went quiet, ends here: never
  // requeued, since its permit may already be spent. One ended long enough
  // ago is forgotten, as the memory queue forgets it, but its row stays.
  // Answers with the turns still open, oldest first.
  async function settle(tx: Database, now: Date) {
    await tx
      .update(queue)
      // Its lease's ids and end stay: a turn queued behind it waits from then.
      .set({ state: "forgotten", outcome: null })
      .where(
        and(
          eq(queue.state, "ended"),
          sql`${queue.endedAt} <= ${new Date(now.getTime() - ENDED_TURN_KEPT_MS).toISOString()}::timestamptz`,
        ),
      );
    const expired = await tx
      .update(queue)
      .set({
        state: "ended",
        outcome: { outcome: "failed", reason: "lease_expired" },
        endedAt: now,
        ...keptInputAt(now),
      })
      .where(
        and(
          eq(queue.state, "leased"),
          sql`${queue.leaseExpiresAt} <= ${now.toISOString()}::timestamptz`,
        ),
      )
      .returning({ told: told(sql`${queue.turnId}::text`) });
    if (expired.length > 0) await wakeSlack(tx, "turn_ended");
    // A kept request its task's effect never took is let go at its deadline.
    await tx
      .update(queue)
      .set({ turnNonce: null, turnCiphertext: null, inputKeptUntil: null })
      .where(sql`${queue.inputKeptUntil} <= ${now.toISOString()}::timestamptz`);
    const open = await tx
      .select({
        turnId: queue.turnId,
        topicId: queue.topicId,
        state: queue.state,
        takeBy: queue.takeBy,
        takeMs: queue.takeMs,
        usableUntil: queue.usableUntil,
      })
      .from(queue)
      .where(inArray(queue.state, [...OPEN]))
      .orderBy(queue.seq);
    const waiting = open.filter((row) => row.state === "queued");
    if (waiting.length === 0) return open;
    const busy = new Set(
      open.filter((row) => row.state === "leased").map((row) => row.topicId),
    );
    // When each topic's last turn out ended: one queued behind it waits from then.
    const freed = new Map(
      (
        await tx
          .select({ topicId: queue.topicId, at: max(queue.endedAt) })
          .from(queue)
          .where(
            and(
              inArray(queue.topicId, [
                ...new Set(waiting.map((row) => row.topicId)),
              ]),
              inArray(queue.state, ["ended", "forgotten"]),
              isNotNull(queue.leaseId),
            ),
          )
          .groupBy(queue.topicId)
      ).map((row) => [row.topicId, row.at?.getTime() ?? 0]),
    );
    const ended = new Set<ConversationTurnId>();
    for (const row of waiting) {
      if (
        tooLate(row.usableUntil, now, CONVERSATION_TURN_LEASE_MS) ||
        (!busy.has(row.topicId) &&
          now.getTime() >=
            Math.max(
              row.takeBy.getTime(),
              (freed.get(row.topicId) ?? 0) + row.takeMs,
            ))
      ) {
        await end(tx, row.turnId, notTaken, now);
        await keepInputAlone(tx, row.turnId);
        ended.add(row.turnId);
      }
    }
    return open.filter((row) => !ended.has(row.turnId));
  }

  async function settledRow(
    tx: Database,
    turnId: ConversationTurnId,
    now: Date,
  ) {
    await settle(tx, now);
    const [row] = await tx.select().from(queue).where(eq(queue.turnId, turnId));
    return row;
  }

  return {
    durable: true,

    async enqueue(
      turn,
      { inputId, attempt, takeBy, now = new Date(), usableUntil },
    ) {
      assertAttempt(attempt);
      const sealed = sealWithKey(
        key,
        aadOf(turn.turn_id),
        JSON.stringify(turn),
      );
      // Under the lock an emergency stop takes before it ends a channel's
      // turns: one it ended before this row existed is never queued.
      return locked(async (db) => {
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
            usableUntil: usableUntil ?? null,
            turnNonce: sealed.nonce,
            turnCiphertext: sealed.ciphertext,
          })
          .onConflictDoNothing()
          .returning({ turnId: queue.turnId, told: told("queued") });
        // Under the lock, a conflict is that input's attempt alone.
        return inserted.length > 0 ? "queued" : ("duplicate" as const);
      });
    },

    lease: ({ runtimeId, now, leaseMs }) =>
      locked(async (tx) => {
        const open = await settle(tx, now);
        // One turn of a topic at a time: the next waits for the one out to end.
        const busy = new Set(
          open
            .filter((row) => row.state === "leased")
            .map((row) => row.topicId),
        );
        for (const row of open) {
          if (row.state !== "queued" || busy.has(row.topicId)) continue;
          if (tooLate(row.usableUntil, now, leaseMs)) continue;
          // Only the turn about to be handed out is read sealed.
          const [sealed] = await tx
            .select({
              nonce: queue.turnNonce,
              ciphertext: queue.turnCiphertext,
            })
            .from(queue)
            .where(eq(queue.turnId, row.turnId));
          let turn: ReturnType<typeof queuedTurnSchema.parse>;
          try {
            turn = queuedTurnSchema.parse(
              JSON.parse(
                openWithKey(key, aadOf(row.turnId), {
                  nonce: Buffer.from(sealed?.nonce ?? []),
                  ciphertext: Buffer.from(sealed?.ciphertext ?? []),
                }),
              ),
            );
          } catch {
            // Sealed under another key, or not a turn: no runtime can take it.
            await end(tx, row.turnId, notTaken, now);
            await keepInputAlone(tx, row.turnId);
            continue;
          }
          const leaseId = conversationTurnLeaseIdSchema.parse(randomUUID());
          const expiresAt = new Date(now.getTime() + leaseMs);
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
              leaseExpiresAt: expiresAt,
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
      }),

    report: ({ turnId, leaseId, runtimeId, result, now }) =>
      locked(async (tx) => {
        const row = await settledRow(tx, turnId, now);
        if (row === undefined || row.state === "forgotten") {
          return "unknown_turn";
        }
        if (row.state === "queued") return "not_holder";
        if (row.leaseId !== leaseId || row.runtimeId !== runtimeId) {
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
      locked(async (tx) => {
        const row = await settledRow(tx, turnId, now);
        if (row === undefined || row.state === "forgotten") return null;
        return row.state === "ended" ? outcomeOf(row.outcome) : "pending";
      }),

    // settle()'s rules as times: when a lease runs out, when a whole lease
    // no longer fits a waiting turn's permit, and when a waiting turn of a
    // free topic has waited its take time.
    async nextTimedChange() {
      const [row] = rowsOf<{ at: Date | string | null }>(
        await db.execute(sql`
          SELECT min(timed.at) AS at FROM (
            SELECT lease_expires_at AS at FROM ${queue} WHERE state = 'leased'
            UNION ALL
            SELECT usable_until - (${CONVERSATION_TURN_LEASE_MS}::int - 1) * interval '1 millisecond'
              FROM ${queue} WHERE state = 'queued' AND usable_until IS NOT NULL
            UNION ALL
            SELECT greatest(
                waiting.take_by,
                (SELECT max(ended.ended_at) FROM ${queue} ended
                  WHERE ended.topic_id = waiting.topic_id
                    AND ended.state IN ('ended', 'forgotten')
                    AND ended.lease_id IS NOT NULL
                ) + waiting.take_ms * interval '1 millisecond'
              )
              FROM ${queue} waiting
              WHERE waiting.state = 'queued' AND NOT EXISTS (
                SELECT 1 FROM ${queue} leased
                WHERE leased.state = 'leased' AND leased.topic_id = waiting.topic_id
              )
          ) timed`),
      );
      return row?.at == null ? null : new Date(row.at);
    },
  };
}
