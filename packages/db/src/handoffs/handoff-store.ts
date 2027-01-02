import { randomUUID } from "node:crypto";
import type {
  HandoffId,
  HandoffMessageKind,
  SessionId,
} from "@werft-ai/contracts";
import {
  type HandoffAnswer,
  type HandoffCallStore,
  type HandoffConfirmationStore,
  type HandoffReturns,
  type HandoffStore,
  type HandoffToOpen,
  type HandoffWriting,
  type HandoffWritten,
  type NewHandoff,
  toldCovers,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  max,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { readScope } from "../access-control/index.ts";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentHandoffs, handoffMessages, sessions, turns } from "../schema.ts";
import { insertAgentActReceipt, turnStopped } from "../sessions/index.ts";
import {
  createHandoffCallStore,
  type HandingPlace,
  readersOf,
  type TakeWords,
} from "./handoff-calls.ts";
import { createHandoffConfirmationStore } from "./handoff-confirmations.ts";
import {
  ANSWERED,
  checkedAnswer,
  endedWork,
  endUnanswered,
  type HandoffEndParts,
  settleHandoff,
  unanswered,
} from "./handoff-ends.ts";
import { startLine } from "./handoff-lines.ts";
import { takeUp } from "./handoff-looks.ts";
import { giveUpReturn, returnsToTell } from "./handoff-returns.ts";
import {
  alreadyWritten,
  askerOf,
  awaitAsker,
  endTold,
  type HandoffRow,
  isPiece,
  lockHandoff,
  moveHandoff,
  readByGiver,
  readInSession,
  untakenMessage,
  writeMessage,
} from "./handoff-rows.ts";
import {
  ofEndedGivers,
  stoppedToEnd,
  stopWorkOfEndedGiver,
} from "./handoff-stops.ts";
import { talkVerdict } from "./handoff-talk.ts";
import { emptyHandoffWords } from "./handoff-words.ts";

const NOT_OPEN: HandoffWritten = { outcome: "not_open" };

export type HandoffStoreParts = HandoffEndParts & {
  /** Who reads the places a session answers in. */
  placeOf: HandingPlace;
  takeWords: TakeWords;
  /** Tells a session's thread that what came back was not brought there. */
  tellUnconfirmed(tx: Database, sessionId: SessionId): Promise<unknown>;
  /** Tells it that what came back waits for the agent's budget. */
  tellBudget(
    tx: Database,
    returns: Pick<HandoffReturns, "sessionId" | "turnSequence">,
  ): Promise<unknown>;
  /**
   * Holds a conversation's turn, so that a stop of it comes before or after:
   * whether it runs still, and no emergency stop holds.
   */
  conversationTurnRuns(
    tx: Database,
    turn: { agentId: string; turnId: string },
  ): Promise<boolean>;
  /** One handoff that could not be settled: the others are. */
  onError(id: HandoffId, error: unknown): void;
  /** `createHandoffConfirmationStore`'s. */
  onUnread: Parameters<typeof createHandoffConfirmationStore>[1];
};

/**
 * Holds the giver's place to the end of the transaction. Null when its turn
 * may hand nothing on any more; else which handoffs are the turn's own, and
 * which are of the cut-off turns it runs again.
 */
async function holdGiver(
  tx: Database,
  { giver, giverAgentId }: Pick<NewHandoff, "giver" | "giverAgentId">,
  conversationTurnRuns: HandoffStoreParts["conversationTurnRuns"],
): Promise<{ turn: SQL; cutOff: SQL } | null> {
  if (giver.at === "conversation") {
    const { turnId, earlierTurnIds } = giver;
    if (!(await conversationTurnRuns(tx, { agentId: giverAgentId, turnId }))) {
      return null;
    }
    return {
      turn: eq(agentHandoffs.giverTurnId, turnId),
      cutOff: inArray(agentHandoffs.giverTurnId, [...earlierTurnIds]),
    };
  }
  const { sessionId, turnSequence } = giver;
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .for("update");
  const turnAt = async (sequence: number) => {
    const [turn] = await tx
      .select({
        id: turns.id,
        sequence: turns.sequence,
        status: turns.status,
        prependedTurn: turns.prependedTurn,
      })
      .from(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
    return turn;
  };
  const turn = await turnAt(turnSequence);
  if (session === undefined || turn === undefined) return null;
  if (await turnStopped(tx, session, turn)) return null;
  const cutOff: number[] = [];
  let before = turn.prependedTurn;
  while (before !== null) {
    cutOff.push(before);
    before = (await turnAt(before))?.prependedTurn ?? null;
  }
  const ofTurns = (sequences: number[]) =>
    and(
      eq(agentHandoffs.giverSessionId, sessionId),
      inArray(agentHandoffs.giverTurnSequence, sequences),
    ) as SQL;
  return { turn: ofTurns([turnSequence]), cutOff: ofTurns(cutOff) };
}

/** Where the work is handed on from, as its row says it. */
const placeOf = (giver: NewHandoff["giver"]) =>
  giver.at === "session"
    ? {
        giverSessionId: giver.sessionId,
        giverTurnSequence: giver.turnSequence,
        giverTopicId: null,
      }
    : {
        giverSessionId: null,
        giverTopicId: giver.topicId,
        giverTurnId: giver.turnId,
        giverSourceTs: giver.sourceTs,
        conversationId: giver.conversationId,
        shareScope: giver.shareScope,
      };

/** What the turn, and those it runs again, handed the agent, in their order. */
const madeBy = (
  tx: Database,
  from: { turn: SQL; cutOff: SQL },
  receiverAgentId: string,
) =>
  tx
    .select({
      id: agentHandoffs.id,
      title: agentHandoffs.title,
      sendKey: agentHandoffs.sendKey,
      ownTurn: sql<boolean>`${from.turn}`,
    })
    .from(agentHandoffs)
    .where(
      and(
        or(from.turn, from.cutOff),
        eq(agentHandoffs.receiverAgentId, receiverAgentId),
      ),
    )
    .orderBy(asc(agentHandoffs.createdAt), asc(agentHandoffs.id));

/** Writes the handoff down, with its request and the line of its thread. */
async function record(tx: Database, input: NewHandoff): Promise<HandoffId> {
  const { workspaceId, giver, giverAgentId, receiverAgentId } = input;
  const id = randomUUID() as HandoffId;
  await tx.insert(agentHandoffs).values({
    id,
    workspaceId,
    giverAgentId,
    receiverAgentId,
    ...placeOf(giver),
    toldChannels: input.toldChannels,
    sendKey: input.request.key,
    title: input.title,
    askedByUserId: input.asker.userId,
    askedAuth: input.asker.auth,
    personWroteAt: input.personWroteAt,
    nextOpenAt: DB_NOW,
    createdAt: DB_NOW,
  });
  await writeMessage(tx, id, {
    kind: "request",
    writtenKey: "request",
    text: input.request.text,
    read: await readByGiver(tx, giver),
  });
  await startLine(tx, input);
  await insertAgentActReceipt(tx, {
    operation: "hand_off_work",
    workspaceId,
    agentId: giverAgentId,
    askedBy: { kind: "user", id: input.asker.userId },
    at: giver,
    result: { handoff_id: id, receiver_agent_id: receiverAgentId },
  });
  return id;
}

/** Handoffs and what is written of them. */
export function createPostgresHandoffStore(
  db: Database,
  parts: HandoffStoreParts,
): HandoffStore & HandoffCallStore & HandoffConfirmationStore {
  /** What the receiver writes to the giver, from the turn it runs. */
  async function writeBack(
    tx: Database,
    sessionId: SessionId,
    kind: Extract<HandoffMessageKind, "question" | "decline">,
    writing: HandoffWriting,
  ): Promise<{ handoff: HandoffRow; again: boolean } | null> {
    const handoff = await lockHandoff(tx, { receiverSessionId: sessionId });
    if (handoff === null) return null;
    const writtenKey = `${kind}:${writing.key}`;
    if (await alreadyWritten(tx, handoff.id, writtenKey)) {
      return { handoff, again: true };
    }
    if (handoff.state !== "working") return null;
    const [last] = await tx
      .select({ sequence: max(turns.sequence) })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    await writeMessage(tx, handoff.id, {
      kind,
      writtenKey,
      text: writing.text,
      read: await readInSession(tx, sessionId, last?.sequence ?? 0),
    });
    return { handoff, again: false };
  }

  /** Each in a transaction of its own: one that fails keeps no other back. */
  const eachOf = (
    ids: HandoffId[],
    step: (tx: Database, id: HandoffId) => Promise<void>,
  ) => oneByOne(ids, (id) => db.transaction((tx) => step(tx, id)));

  async function oneByOne(
    ids: HandoffId[],
    run: (id: HandoffId) => Promise<void>,
  ): Promise<HandoffId[]> {
    for (const id of ids) {
      try {
        await run(id);
      } catch (error) {
        parts.onError(id, error);
      }
    }
    return ids;
  }

  return {
    ...createHandoffCallStore(db, parts.placeOf, parts.takeWords),
    ...createHandoffConfirmationStore(db, parts.onUnread),

    hand: (input) =>
      db.transaction(async (tx) => {
        const { receiverAgentId } = input;
        // The place is held: of two calls at once the second reads what the
        // first made, and a stop comes before them or finds what they made.
        const from = await holdGiver(tx, input, parts.conversationTurnRuns);
        if (from === null) return { outcome: "stopped" };
        const made = await madeBy(tx, from, receiverAgentId);
        const same = made.find(
          ({ sendKey, ownTurn }) =>
            sendKey === input.request.key && (ownTurn || !input.again),
        );
        if (same !== undefined) return { outcome: "handed", id: same.id };
        const earlier = made.filter(({ ownTurn }) => !ownTurn);
        if (earlier.length > 0 && !input.again) {
          return {
            outcome: "handed_before",
            earlier: earlier.map(({ id, title }) => ({ id, title })),
          };
        }
        const verdict = await talkVerdict(
          tx,
          { ...placeOf(input.giver), receiverAgentId },
          input.personWroteAt,
        );
        if (verdict === "wait_for_person") return { outcome: "repeats" };
        return { outcome: "handed", id: await record(tx, input) };
      }),

    split: ({ pieces, ...input }) =>
      db.transaction(async (tx) => {
        const receiverAgentId = input.giverAgentId;
        const from = await holdGiver(tx, input, parts.conversationTurnRuns);
        if (from === null) return { outcome: "stopped" };
        const made = await madeBy(tx, from, receiverAgentId);
        if (made.length > 0) {
          return {
            outcome: "split",
            before: true,
            pieces: made.map(({ id, title }) => ({ id, title })),
          };
        }
        const verdict = await talkVerdict(
          tx,
          { ...placeOf(input.giver), receiverAgentId },
          input.personWroteAt,
        );
        if (verdict === "wait_for_person") return { outcome: "repeats" };
        const split: { id: HandoffId; title: string }[] = [];
        for (const piece of pieces) {
          const id = await record(tx, { ...input, ...piece, receiverAgentId });
          split.push({ id, title: piece.title });
        }
        return { outcome: "split", before: false, pieces: split };
      }),

    async claimToOpen({ limit, leaseMs }) {
      const claimed = await db.transaction(async (tx) => {
        const due = await tx
          .select({ id: agentHandoffs.id })
          .from(agentHandoffs)
          .where(
            and(
              eq(agentHandoffs.state, "opening"),
              sql`${agentHandoffs.nextOpenAt} <= ${DB_NOW}`,
            ),
          )
          .orderBy(asc(agentHandoffs.nextOpenAt))
          .limit(limit)
          .for("update", { skipLocked: true });
        const ids = due.map(({ id }) => id);
        if (ids.length > 0) {
          await tx
            .update(agentHandoffs)
            .set({ nextOpenAt: fromDbNow(leaseMs) })
            .where(inArray(agentHandoffs.id, ids));
        }
        return ids;
      });
      if (claimed.length === 0) return [];
      const rows = await db
        .select({
          handoff: agentHandoffs,
          giverAgentId: agentHandoffs.giverAgentId,
          request: handoffMessages.body,
          sources: handoffMessages.sources,
          giverConversationId: sessions.parentConversationId,
          giverScope: sql<string>`${readScope(sql`${sessions}`)}`,
        })
        .from(agentHandoffs)
        .innerJoin(
          handoffMessages,
          and(
            eq(handoffMessages.handoffId, agentHandoffs.id),
            eq(handoffMessages.kind, "request"),
          ),
        )
        .leftJoin(sessions, eq(sessions.id, agentHandoffs.giverSessionId))
        .where(inArray(agentHandoffs.id, claimed));
      return rows.map(
        ({
          handoff,
          giverConversationId,
          giverScope,
          ...rest
        }): HandoffToOpen => ({
          ...rest,
          id: handoff.id,
          workspaceId: handoff.workspaceId,
          receiverAgentId: handoff.receiverAgentId,
          asker: askerOf(handoff),
          title: handoff.title,
          // Work of a session answers where that session was asked for. Any
          // share of the session's but a private channel's is asked of it at
          // each read (`sessionVisibleTo`).
          conversationId: handoff.conversationId ?? giverConversationId,
          shareScope:
            giverScope === "private_channel" ? giverScope : handoff.shareScope,
          toldChannels: handoff.toldChannels,
        }),
      );
    },

    openFailed: (id, { againInMs, limit }) =>
      db.transaction(async (tx) => {
        const handoff = await lockHandoff(tx, { id });
        if (handoff?.state !== "opening") return false;
        const [tried] = await tx
          .update(agentHandoffs)
          .set({
            openTries: handoff.openTries + 1,
            nextOpenAt: fromDbNow(againInMs),
          })
          .where(eq(agentHandoffs.id, id))
          .returning({
            spent: sql<boolean>`${agentHandoffs.openTries} >= ${limit.tries}
              AND ${agentHandoffs.createdAt} <= ${fromDbNow(-limit.afterMs)}`,
          });
        if (tried?.spent !== true) return false;
        await moveHandoff(tx, handoff, {
          state: "ended",
          reason: "could_not_start",
        });
        return true;
      }),

    end: (id, reason) =>
      db.transaction(async (tx) => {
        const handoff = await lockHandoff(tx, { id });
        if (handoff === null || handoff.state === "ended") return false;
        await moveHandoff(tx, handoff, { state: "ended", reason });
        // A mark set before the words were written has not emptied them.
        if (reason === "source_deleted") await emptyHandoffWords(tx, id);
        return true;
      }),

    async answersToTake({ limit, lateAfterMs }) {
      const due = await takeUp(
        db,
        {
          joins: sql`JOIN sessions s ON s.id = u.receiver_session_id`,
          // One cut off takes it once it goes on, or its work ends there.
          which: sql`${ANSWERED}
            AND s.admission_state <> 'recovery_required'`,
        },
        limit,
      );
      if (due.length === 0) return [];
      const rows = await db
        .select({
          handoff: agentHandoffs,
          giverAgentId: agentHandoffs.giverAgentId,
          receiverAgentId: agentHandoffs.receiverAgentId,
          messageId: handoffMessages.id,
          text: handoffMessages.body,
          sources: handoffMessages.sources,
          late: sql<boolean>`${lt(handoffMessages.createdAt, fromDbNow(-lateAfterMs))}`,
        })
        .from(handoffMessages)
        .innerJoin(
          agentHandoffs,
          eq(agentHandoffs.id, handoffMessages.handoffId),
        )
        .where(
          and(
            inArray(agentHandoffs.id, due),
            inArray(agentHandoffs.state, ["asking", "held"]),
            eq(handoffMessages.kind, "answer"),
            isNull(handoffMessages.deliveredAt),
          ),
        )
        .orderBy(asc(handoffMessages.createdAt));
      return rows.flatMap(({ handoff, ...rest }): HandoffAnswer[] =>
        handoff.receiverSessionId === null
          ? []
          : [
              {
                ...rest,
                id: handoff.id,
                workspaceId: handoff.workspaceId,
                sessionId: handoff.receiverSessionId,
                asker: askerOf(handoff),
              },
            ],
      );
    },

    settleEnded: async (limit) =>
      oneByOne(await endedWork(db, parts.goesOn, limit), async (id) => {
        const checked = await checkedAnswer(db, id);
        await db.transaction((tx) => settleHandoff(tx, parts, id, checked));
      }),

    endUnanswered: async ({ limit, afterMs }) =>
      eachOf(await unanswered(db, limit, afterMs), (tx, id) =>
        endUnanswered(tx, id, afterMs),
      ),

    stopWorkOfEndedGivers: async (limit) =>
      eachOf(await ofEndedGivers(db, limit), stopWorkOfEndedGiver),

    stoppedToEnd: (limit) => stoppedToEnd(db, limit),

    async stoppedEnded(id) {
      await endTold(db, { id });
    },

    returnsToTell: (input) => returnsToTell(db, input),

    readersOf: (sessionId) => readersOf(db, parts.placeOf, sessionId),

    async giveUpReturns(back, reason, unconfirmed) {
      // Told first: a replica that dies between the two tells it once still.
      if (unconfirmed !== undefined) {
        await db.transaction((tx) => parts.tellUnconfirmed(tx, unconfirmed));
      }
      for (const ref of back) {
        await db.transaction((tx) => giveUpReturn(tx, ref, reason));
      }
    },

    async tellReturnsWaitForBudget(returns) {
      await db.transaction((tx) => parts.tellBudget(tx, returns));
    },

    ask: (sessionId, writing) =>
      db.transaction(async (tx) => {
        const written = await writeBack(tx, sessionId, "question", writing);
        if (written === null) return NOT_OPEN;
        const { handoff, again } = written;
        if (again) return { outcome: "written", state: handoff.state };
        const verdict = await talkVerdict(
          tx,
          isPiece(handoff) ? { ...handoff, only: handoff.id } : handoff,
          handoff.personWroteAt,
        );
        const state = verdict === "run" ? "asking" : "held";
        await moveHandoff(tx, handoff, { state });
        return { outcome: "written", state };
      }),

    decline: (sessionId, writing) =>
      db.transaction(async (tx) => {
        const written = await writeBack(tx, sessionId, "decline", writing);
        if (written === null) return NOT_OPEN;
        const { handoff, again } = written;
        if (again) return { outcome: "written", state: handoff.state };
        await moveHandoff(tx, handoff, { state: "ended", reason: "declined" });
        return { outcome: "written", state: "ended" };
      }),

    answer: (
      id,
      { giverAgentId, giver, askerUserId, personWroteAt, ...rest },
    ) =>
      db.transaction(async (tx) => {
        const handoff = await lockHandoff(tx, { id });
        const same =
          handoff !== null &&
          handoff.giverAgentId === giverAgentId &&
          (giver.at === "session"
            ? handoff.giverSessionId === giver.sessionId
            : handoff.giverTopicId === giver.topicId);
        if (!same) return NOT_OPEN;
        const { toldChannels, writing } = rest;
        const writtenKey = `answer:${writing.key}`;
        const ofAsker = askerUserId === handoff.askedByUserId;
        if (ofAsker && (await alreadyWritten(tx, id, writtenKey))) {
          return { outcome: "written", state: handoff.state };
        }
        const waits = handoff.state === "asking" || handoff.state === "held";
        if (!waits || (await untakenMessage(tx, id, "answer")) !== null) {
          return NOT_OPEN;
        }
        if (!ofAsker) {
          const first = await awaitAsker(tx, id, giver);
          return { outcome: "not_asker", first };
        }
        if (handoff.state === "held" && personWroteAt === null) return NOT_OPEN;
        if (!toldCovers(handoff.toldChannels, toldChannels)) {
          return { outcome: "told_elsewhere" };
        }
        await writeMessage(tx, id, {
          kind: "answer",
          writtenKey,
          text: writing.text,
          read: await readByGiver(tx, giver),
        });
        await tx
          .update(agentHandoffs)
          .set({
            lookAgainAt: null,
            ...(personWroteAt === null ? {} : { personWroteAt }),
          })
          .where(eq(agentHandoffs.id, id));
        return { outcome: "written", state: handoff.state };
      }),
  };
}
