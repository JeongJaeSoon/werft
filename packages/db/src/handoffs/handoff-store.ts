import { randomUUID } from "node:crypto";
import type {
  HandoffId,
  HandoffMessageKind,
  SessionId,
} from "@werft-ai/contracts";
import type {
  HandoffAnswer,
  HandoffStore,
  HandoffToOpen,
  HandoffWriting,
  HandoffWritten,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, lt, max, sql } from "drizzle-orm";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentHandoffs, agents, handoffMessages, turns } from "../schema.ts";
import {
  endedWork,
  type SessionGoesOn,
  settleHandoff,
} from "./handoff-ends.ts";
import { giveUpReturn, returnsToTell } from "./handoff-returns.ts";
import {
  alreadyWritten,
  askerOf,
  endTold,
  type HandoffRow,
  lockHandoff,
  moveHandoff,
  readByGiver,
  readInSession,
  untakenMessage,
  writeMessage,
} from "./handoff-rows.ts";
import { stoppedToEnd, stopWorkOfEndedGivers } from "./handoff-stops.ts";
import { talkVerdict } from "./handoff-talk.ts";

const NOT_OPEN: HandoffWritten = { outcome: "not_open" };

const giverName = sql<
  string | null
>`(SELECT a.name FROM ${agents} a WHERE a.id = ${agentHandoffs.giverAgentId})`;

export type HandoffStoreParts = {
  /** Whether something the session waits for will wake it. */
  goesOn: SessionGoesOn;
  /** One handoff that could not be settled: the others are. */
  onError(id: HandoffId, error: unknown): void;
};

/** Handoffs and what is written of them. */
export function createPostgresHandoffStore(
  db: Database,
  parts: HandoffStoreParts,
): HandoffStore {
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

  return {
    hand: (input) =>
      db.transaction(async (tx) => {
        const { giver } = input;
        const place =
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
                conversationId: giver.conversationId,
                shareScope: giver.shareScope,
              };
        // Two calls of one turn at once: the second reads what the first made.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`handoff:${giver.at === "session" ? giver.sessionId : giver.topicId}`}))`,
        );
        const [made] = await tx
          .select({ id: agentHandoffs.id })
          .from(agentHandoffs)
          .where(
            and(
              giver.at === "session"
                ? and(
                    eq(agentHandoffs.giverSessionId, giver.sessionId),
                    eq(agentHandoffs.giverTurnSequence, giver.turnSequence),
                  )
                : eq(agentHandoffs.giverTurnId, giver.turnId),
              eq(agentHandoffs.sendKey, input.request.key),
            ),
          );
        if (made !== undefined) return { outcome: "handed", id: made.id };
        const verdict = await talkVerdict(
          tx,
          { ...place, receiverAgentId: input.receiverAgentId },
          input.personWroteAt,
        );
        if (verdict === "wait_for_person") return { outcome: "repeats" };
        const id = randomUUID() as HandoffId;
        await tx.insert(agentHandoffs).values({
          id,
          workspaceId: input.workspaceId,
          giverAgentId: input.giverAgentId,
          receiverAgentId: input.receiverAgentId,
          ...place,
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
        return { outcome: "handed", id };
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
          giverAgentName: giverName,
          request: handoffMessages.body,
          sources: handoffMessages.sources,
        })
        .from(agentHandoffs)
        .innerJoin(
          handoffMessages,
          and(
            eq(handoffMessages.handoffId, agentHandoffs.id),
            eq(handoffMessages.kind, "request"),
          ),
        )
        .where(inArray(agentHandoffs.id, claimed));
      return rows.map(
        ({ handoff, ...rest }): HandoffToOpen => ({
          ...rest,
          id: handoff.id,
          workspaceId: handoff.workspaceId,
          receiverAgentId: handoff.receiverAgentId,
          asker: askerOf(handoff),
          title: handoff.title,
          conversationId: handoff.conversationId,
          shareScope: handoff.shareScope,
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
        return true;
      }),

    async answersToTake({ limit, lateAfterMs }) {
      const rows = await db
        .select({
          handoff: agentHandoffs,
          giverAgentName: giverName,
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
            inArray(agentHandoffs.state, ["asking", "held"]),
            eq(handoffMessages.kind, "answer"),
            isNull(handoffMessages.deliveredAt),
          ),
        )
        .orderBy(asc(handoffMessages.createdAt))
        .limit(limit);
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

    async settleEnded(limit) {
      const settled: HandoffId[] = [];
      for (const id of await endedWork(db, parts.goesOn, limit)) {
        try {
          if (
            await db.transaction((tx) => settleHandoff(tx, parts.goesOn, id))
          ) {
            settled.push(id);
          }
        } catch (error) {
          parts.onError(id, error);
        }
      }
      return settled;
    },

    stopWorkOfEndedGivers: (limit) => stopWorkOfEndedGivers(db, limit),

    stoppedToEnd: (limit) => stoppedToEnd(db, limit),

    async stoppedEnded(id) {
      await endTold(db, { id });
    },

    returnsToTell: (input) => returnsToTell(db, input),

    async giveUpReturns(back, reason) {
      for (const ref of back) {
        await db.transaction((tx) => giveUpReturn(tx, ref, reason));
      }
    },

    ask: (sessionId, writing) =>
      db.transaction(async (tx) => {
        const written = await writeBack(tx, sessionId, "question", writing);
        if (written === null) return NOT_OPEN;
        const { handoff, again } = written;
        if (again) return { outcome: "written", state: handoff.state };
        const verdict = await talkVerdict(tx, handoff, handoff.personWroteAt);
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

    answer: (id, { giverAgentId, giver, personWroteAt, writing }) =>
      db.transaction(async (tx) => {
        const handoff = await lockHandoff(tx, { id });
        const same =
          handoff !== null &&
          handoff.giverAgentId === giverAgentId &&
          (giver.at === "session"
            ? handoff.giverSessionId === giver.sessionId
            : handoff.giverTopicId === giver.topicId);
        if (!same) return NOT_OPEN;
        const writtenKey = `answer:${writing.key}`;
        if (await alreadyWritten(tx, id, writtenKey)) {
          return { outcome: "written", state: handoff.state };
        }
        const waits =
          handoff.state === "asking" ||
          (handoff.state === "held" && personWroteAt !== null);
        if (!waits || (await untakenMessage(tx, id, "answer")) !== null) {
          return NOT_OPEN;
        }
        await writeMessage(tx, id, {
          kind: "answer",
          writtenKey,
          text: writing.text,
          read: await readByGiver(tx, giver),
        });
        if (personWroteAt !== null) {
          await tx
            .update(agentHandoffs)
            .set({ personWroteAt })
            .where(eq(agentHandoffs.id, id));
        }
        return { outcome: "written", state: handoff.state };
      }),
  };
}
