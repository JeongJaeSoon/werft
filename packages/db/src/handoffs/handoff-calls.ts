import {
  type RequesterAuth,
  requesterAuthSchema,
  type SessionId,
} from "@werft-ai/contracts";
import {
  type HandingTurn,
  type HandoffCallStore,
  turnBegunBy,
} from "@werft-ai/platform";
import {
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { shareScope } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  agentHandoffs,
  agentReleases,
  agents,
  handoffMessages,
  sessions,
  turns,
} from "../schema.ts";
import {
  requesterRootOf,
  type SessionPlaceParticipation,
  threadAttachedOf,
  turnStopped,
  type WordsOf,
} from "../sessions/index.ts";
import {
  type AnswersNotForAll,
  cutOffOfEach,
  deniedOfEach,
  lastWordOfEach,
  notForAllOf,
  receiverName,
  writtenIn,
} from "./handoff-returns.ts";
import {
  endReasonOf,
  uncheckedAnswerOf,
  unsavedResult,
} from "./handoff-rows.ts";
import { handoffUnconfirmed } from "./silent-handoffs.ts";

// What the tools of a session read of the turn that calls them.

type TurnRow = typeof turns.$inferSelect;

/** Where a session's answers land, read by the layer above. */
export type HandingPlace = SessionPlaceParticipation["place"];

const READERS: Readonly<
  Record<Awaited<ReturnType<HandingPlace>>, HandingTurn["readers"]>
> = {
  internal: "company",
  external: "shared",
  unconfirmed: "unknown",
  stale: "unknown",
};

/** Who reads the places the session's answers land in, as last heard. */
export async function readersOf(
  db: Database,
  placeOf: HandingPlace,
  sessionId: SessionId,
): Promise<HandingTurn["readers"]> {
  const [session] = await db
    .select({
      agentId: agentReleases.agentId,
      parentConversationId: sessions.parentConversationId,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(eq(sessions.id, sessionId));
  return session === undefined
    ? "unknown"
    : READERS[await placeOf(db, { sessionId, ...session })];
}

/**
 * When a person last wrote to the session, by the turn: their own message, or
 * one a conversation handed on to it. What an agent wrote for them is none.
 */
async function personWroteAt(
  db: Database,
  turn: Pick<TurnRow, "sessionId" | "sequence">,
): Promise<Date | null> {
  const [last] = await db
    .select({ at: turns.createdAt })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        lte(turns.sequence, turn.sequence),
        or(
          eq(turns.sentByPerson, true),
          and(
            eq(turns.fromPersonMessage, true),
            isNull(sql`${turns.requesterAuth}->'via'`),
          ),
        ),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  return last?.at ?? null;
}

/** The person a turn is for, on the credential they came in on themselves. */
const personOf = (turn: TurnRow): { userId: string; auth: RequesterAuth } => {
  const root = requesterRootOf(turn);
  const auth = requesterAuthSchema.parse(root.requester_auth);
  if (root.requester_id === null) throw new Error("a person has no id");
  return { userId: root.requester_id, auth };
};

/** Keeps that a turn or a session takes words, by the layer above. */
export type TakeWords = (
  tx: Database,
  to: { turnId: string } | { sessionId: string },
  of: WordsOf,
) => Promise<void>;

export const createHandoffCallStore = (
  db: Database,
  placeOf: HandingPlace,
  takeWords: TakeWords,
  answersNotForAll: AnswersNotForAll,
): HandoffCallStore => ({
  toldOf: (reader, ids) =>
    db.transaction(async (tx) => {
      if (ids.length === 0) return;
      const read = await tx
        .select({ receiverSessionId: agentHandoffs.receiverSessionId })
        .from(agentHandoffs)
        .where(inArray(agentHandoffs.id, [...ids]));
      await takeWords(
        tx,
        reader,
        writtenIn(read.map((handoff) => ({ handoff }))),
      );
    }),

  async isHanded(sessionId) {
    const [session] = await db
      .select({ by: sessions.handedByAgentId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return (session?.by ?? null) !== null;
  },

  async maySplit(sessionId) {
    const [session] = await db
      .select({ id: sessions.id })
      .from(sessions)
      .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
      .innerJoin(agents, eq(agents.id, agentReleases.agentId))
      .where(
        and(
          eq(sessions.id, sessionId),
          ne(agents.kind, "assistant"),
          sql`${shareScope} <> 'private'`,
          sql`NOT EXISTS (SELECT 1 FROM conversations dm
            WHERE dm.id = ${sessions.parentConversationId} AND dm.kind = 'dm')`,
        ),
      );
    return session !== undefined;
  },

  isThreadAttached: (sessionId) => threadAttachedOf(db, sessionId),

  async callingTurn({ sessionId, attemptId }) {
    const [row] = await db
      .select({
        turn: getTableColumns(turns),
        session: getTableColumns(sessions),
        workspaceId: agents.workspaceId,
        agentId: agents.id,
      })
      .from(turns)
      .innerJoin(sessions, eq(sessions.id, turns.sessionId))
      .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
      .innerJoin(agents, eq(agents.id, agentReleases.agentId))
      .where(
        and(
          eq(turns.sessionId, sessionId),
          eq(turns.attemptId, attemptId),
          eq(turns.status, "running"),
        ),
      );
    if (row === undefined) return null;
    const { turn, session, workspaceId, agentId } = row;
    if (await turnStopped(db, session, turn)) return null;
    const begun = turnBegunBy({
      kind: turn.requesterKind,
      auth: requesterAuthSchema.safeParse(turn.requesterAuth).data ?? null,
    });
    const place = await placeOf(db, {
      sessionId,
      agentId,
      parentConversationId: session.parentConversationId,
    });
    return {
      workspaceId,
      agentId,
      sessionId: sessionId as SessionId,
      sequence: turn.sequence,
      giver: {
        at: "session",
        sessionId: sessionId as SessionId,
        turnSequence: turn.sequence,
      },
      facts: {
        ...begun,
        handed: session.handedByAgentId !== null,
        assistantTalk: false,
        // A web 1:1 conversation is no session, and what a session read may
        // go into work that only those who see the session see.
        place: "other",
        readers: READERS[place],
        readsOpen: true,
      },
      asker:
        begun.begunByPerson && begun.wokenBy !== "other"
          ? personOf(turn)
          : null,
      personWroteAt: (await personWroteAt(db, turn)) ?? session.createdAt,
      toldChannels: session.closedToGuests
        ? { channels: session.toldChannelIds }
        : null,
    };
  },

  async givenBy(from, id) {
    const rows = await db
      .select({
        id: agentHandoffs.id,
        title: agentHandoffs.title,
        titleSources: sql<unknown>`(SELECT r.sources FROM ${handoffMessages} r
          WHERE r.handoff_id = ${agentHandoffs.id} AND r.kind = 'request')`,
        toldChannels: agentHandoffs.toldChannels,
        receiverAgentName: receiverName,
        state: agentHandoffs.state,
        endReason: agentHandoffs.endReason,
        endDetail: agentHandoffs.endDetail,
        endToldAt: agentHandoffs.endToldAt,
        endedAt: agentHandoffs.endedAt,
        receiverSessionId: agentHandoffs.receiverSessionId,
        answerTries: agentHandoffs.answerTries,
        unconfirmed: handoffUnconfirmed(sql`agent_handoffs`),
      })
      .from(agentHandoffs)
      .where(
        and(
          "sessionId" in from
            ? eq(agentHandoffs.giverSessionId, from.sessionId as SessionId)
            : eq(agentHandoffs.giverTopicId, from.topicId),
          id === undefined ? undefined : eq(agentHandoffs.id, id),
        ),
      )
      .orderBy(desc(agentHandoffs.createdAt), desc(agentHandoffs.id));
    const words = await lastWordOfEach(
      db,
      rows.map((row) => row.id),
    );
    const cutOffOf = await cutOffOfEach(db, rows);
    const deniedOf = await deniedOfEach(db, rows);
    const kept = await notForAllOf(
      db,
      answersNotForAll,
      rows.map(({ id, receiverSessionId }) => ({
        receiverSessionId,
        word: words.get(id),
      })),
    );
    return rows.map(
      ({
        endToldAt,
        endedAt: _,
        endDetail,
        receiverSessionId,
        answerTries,
        ...row
      }) => {
        const word = words.get(row.id);
        // What a stop left untold wakes no turn: it is there to be read.
        const settled = endToldAt !== null || row.endReason === "giver_stopped";
        const notForAll = kept({ receiverSessionId });
        return {
          ...row,
          endReason: endReasonOf({ endReason: row.endReason, endDetail }),
          cutOff: cutOffOf({ receiverSessionId }),
          denied: deniedOf({ receiverSessionId, endReason: row.endReason }),
          unchecked: uncheckedAnswerOf({
            receiverSessionId,
            answerTries,
            endReason: row.endReason,
          }),
          unsaved: unsavedResult(word),
          word:
            word === undefined
              ? null
              : {
                  kind: word.kind,
                  told: word.deliveredAt !== null || settled,
                  notForAll,
                  text: notForAll ? null : word.body,
                  sources: notForAll ? null : word.sources,
                },
        };
      },
    );
  },
});
