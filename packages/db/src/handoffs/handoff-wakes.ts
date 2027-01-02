import { randomUUID } from "node:crypto";
import type {
  HandoffReturnRef,
  HandoffReturns,
  HandoffWakeState,
} from "@werft-ai/platform";
import { and, desc, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentHandoffs, handoffMessages, handoffWakes } from "../schema.ts";
import {
  type AnswersNotForAll,
  inIdOrder,
  lastWordOfEach,
  markTold,
  returnsOfTurns,
  UNTOLD,
  type UntoldReturn,
} from "./handoff-returns.ts";
import { type HandoffRow, lockHandoff, moveHandoff } from "./handoff-rows.ts";
import { stopHandoffs } from "./handoff-stops.ts";

// What came back to a conversation, which no session takes: the turn it
// wakes in the thread is kept here, so that one ended with nothing decided
// leaves the same words to the next.

/** Where the turn goes in its thread's line: a next try keeps its input. */
export type WakeTry = { inputId: string; attempt: number; failures: number };

/** What came back to one turn of a conversation, for the turn it wakes. */
export type TopicReturns = Omit<
  HandoffReturns,
  "sessionId" | "turnSequence"
> & {
  conversationId: string;
  topicId: string;
  giverTurnId: string;
  /** The post of the person's that asked for it. */
  sourceTs: string;
  try: WakeTry;
};

/** The try after those the turn's returns have had. */
async function nextTryOf(
  db: Database,
  giverTurnIds: string[],
): Promise<(giverTurnId: string) => WakeTry> {
  const last = await db
    .selectDistinctOn([agentHandoffs.giverTurnId], {
      giverTurnId: agentHandoffs.giverTurnId,
      wake: handoffWakes,
    })
    .from(handoffWakes)
    .innerJoin(agentHandoffs, eq(agentHandoffs.id, handoffWakes.handoffId))
    .where(inArray(agentHandoffs.giverTurnId, giverTurnIds))
    .orderBy(agentHandoffs.giverTurnId, desc(handoffWakes.createdAt));
  return (giverTurnId) => {
    const wake = last.find((one) => one.giverTurnId === giverTurnId)?.wake;
    return wake?.state === "again"
      ? {
          inputId: wake.inputId,
          attempt: wake.attempt + 1,
          failures: wake.failures,
        }
      : { inputId: randomUUID(), attempt: 1, failures: 0 };
  };
}

/**
 * What came back to conversations that no turn has taken, the oldest first:
 * once the turn that handed it on is over (`turnOver`, of its id), and while
 * none that the same turn's handoffs woke is on its way.
 */
export async function topicReturnsDue(
  db: Database,
  {
    turnOver,
    lateAfterMs,
    answersNotForAll,
  }: {
    turnOver(turnId: SQL): SQL;
    lateAfterMs: number;
    answersNotForAll: AnswersNotForAll;
  },
): Promise<TopicReturns[]> {
  const due = await returnsOfTurns(
    db,
    sql`${agentHandoffs.giverTurnId} IN (
      SELECT u.giver_turn_id FROM agent_handoffs u
      WHERE u.giver_turn_id IS NOT NULL AND ${UNTOLD}
        AND ${turnOver(sql`u.giver_turn_id`)}
        AND NOT EXISTS (SELECT 1 FROM handoff_wakes k
          JOIN agent_handoffs o ON o.id = k.handoff_id
          WHERE k.state = 'open' AND o.giver_turn_id = u.giver_turn_id))`,
    lateAfterMs,
    answersNotForAll,
  );
  if (due.length === 0) return [];
  const nextTry = await nextTryOf(
    db,
    due.flatMap(({ handoff }) => handoff.giverTurnId ?? []),
  );
  return due.flatMap(({ handoff, ...returns }): TopicReturns[] => {
    const { giverTurnId, giverTopicId, giverSourceTs, conversationId } =
      handoff;
    if (
      giverTurnId === null ||
      giverTopicId === null ||
      giverSourceTs === null ||
      conversationId === null
    ) {
      return [];
    }
    return [
      {
        ...returns,
        conversationId,
        topicId: giverTopicId,
        giverTurnId,
        sourceTs: giverSourceTs,
        try: nextTry(giverTurnId),
      },
    ];
  });
}

/** Records that a turn took them, in the transaction that writes it. */
export async function recordWake(
  tx: Database,
  wake: {
    turnId: string;
    /** As read, and as held now. */
    told: readonly HandoffReturnRef[];
    back: readonly UntoldReturn[];
    try: WakeTry;
  },
): Promise<void> {
  const [first] = wake.back;
  if (first === undefined) throw new Error("a wake of nothing");
  for (const one of wake.back) await markTold(tx, one);
  await tx.insert(handoffWakes).values({
    turnId: wake.turnId,
    handoffId: first.handoff.id,
    ...wake.try,
    told: wake.told.map(({ id, state, messageId, emptied }) => ({
      id,
      state,
      messageId,
      emptied,
    })),
    createdAt: DB_NOW,
  });
}

/** What the turn was told of, as it reads now; empty for any other turn. */
export async function toldToTurn(
  tx: Database,
  turnId: string,
): Promise<UntoldReturn[]> {
  const [wake] = await tx
    .select({ told: handoffWakes.told })
    .from(handoffWakes)
    .where(eq(handoffWakes.turnId, turnId));
  if (wake === undefined) return [];
  const rows = await tx
    .select({ handoff: agentHandoffs, word: handoffMessages })
    .from(agentHandoffs)
    .leftJoin(
      handoffMessages,
      and(
        eq(handoffMessages.handoffId, agentHandoffs.id),
        inArray(
          handoffMessages.id,
          wake.told.flatMap(({ messageId }) => messageId ?? []),
        ),
      ),
    )
    .where(
      inArray(
        agentHandoffs.id,
        wake.told.map(({ id }) => id),
      ),
    )
    .orderBy(agentHandoffs.id);
  return rows;
}

/** Leaves what the handoff came back with to be told again. */
async function untell(
  tx: Database,
  handoff: HandoffRow,
  { messageId }: Pick<HandoffReturnRef, "messageId">,
): Promise<void> {
  if (handoff.state === "ended" && handoff.endReason !== "giver_stopped") {
    await tx
      .update(agentHandoffs)
      .set({ endToldAt: null })
      .where(eq(agentHandoffs.id, handoff.id));
  }
  if (messageId === null) return;
  await tx
    .update(handoffMessages)
    .set({ deliveredAt: null })
    .where(
      and(
        eq(handoffMessages.id, messageId),
        isNotNull(handoffMessages.deliveredAt),
      ),
    );
}

/**
 * The woken turn is over, and what it was told is taken, left to the next
 * (`again`), or told to no one more: work that waits for the giver's word
 * ends then. What moved on since stays as it is, a question the turn
 * answered before it failed among them.
 */
export async function settleWake(
  tx: Database,
  turnId: string,
  to: { state: Exclude<HandoffWakeState, "open">; failures: number },
): Promise<boolean> {
  const [wake] = await tx
    .select()
    .from(handoffWakes)
    .where(eq(handoffWakes.turnId, turnId))
    .for("update");
  if (wake?.state !== "open") return false;
  await tx.update(handoffWakes).set(to).where(eq(handoffWakes.turnId, turnId));
  if (to.state === "taken") return true;
  for (const ref of inIdOrder(wake.told)) {
    const handoff = await lockHandoff(tx, { id: ref.id });
    if (handoff?.state !== ref.state) continue;
    if (ref.state !== "ended") {
      if (await answeredSince(tx, ref)) continue;
      if (to.state === "given_up") {
        await moveHandoff(tx, handoff, {
          state: "ended",
          reason: "giver_stopped",
        });
        continue;
      }
    }
    if (to.state === "again") await untell(tx, handoff, ref);
  }
  return true;
}

/**
 * An owner hides the conversation of these turns, a query of ids, which ended
 * them and what was handed on there: none is brought back, however soon it is
 * restored. The end of the turn does not say so by itself, as a runtime that
 * stops ends one the same way.
 */
export async function giveUpWakesOfTurns(
  tx: Database,
  turnIds: SQL,
): Promise<void> {
  await tx
    .update(handoffWakes)
    .set({ state: "given_up" })
    .where(
      and(
        eq(handoffWakes.state, "open"),
        sql`${handoffWakes.turnId} IN (${turnIds})`,
      ),
    );
}

/** Whether the question has its answer, taken by its asker or not yet. */
async function answeredSince(
  tx: Database,
  ref: Pick<HandoffReturnRef, "id" | "messageId">,
): Promise<boolean> {
  const last = (await lastWordOfEach(tx, [ref.id])).get(ref.id);
  if (last === undefined || last.id !== ref.messageId) return true;
  const [answer] = await tx
    .select({ id: handoffMessages.id })
    .from(handoffMessages)
    .where(
      and(
        eq(handoffMessages.handoffId, ref.id),
        eq(handoffMessages.kind, "answer"),
        sql`${handoffMessages.sequence} > ${last.sequence}`,
      ),
    )
    .limit(1);
  return answer !== undefined;
}

/** The person's "stop" in a thread: what they had handed on from there. */
export const stopTopicHandoffs = (
  tx: Database,
  { topicId, askedBy }: { topicId: string; askedBy: string },
): Promise<boolean> =>
  stopHandoffs(
    tx,
    sql`${agentHandoffs.giverTopicId} = ${topicId}::uuid
      AND ${agentHandoffs.askedByUserId} = ${askedBy}::uuid`,
    "giver_stopped",
  );

/** The agent's Slack app is closed: no thread of it is left to answer in. */
export const stopConversationHandoffsOf = (
  tx: Database,
  { workspaceId, agentId }: { workspaceId: string; agentId: string },
): Promise<boolean> =>
  stopHandoffs(
    tx,
    sql`${agentHandoffs.workspaceId} = ${workspaceId}::uuid
      AND ${agentHandoffs.giverAgentId} = ${agentId}::uuid
      AND ${agentHandoffs.giverTopicId} IS NOT NULL`,
    "giver_stopped",
  );
