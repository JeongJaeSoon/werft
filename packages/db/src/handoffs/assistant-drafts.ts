import { randomUUID } from "node:crypto";
import type { RequesterAuth, SessionId } from "@werft-ai/contracts";
import type {
  AssistantDraftStore,
  DraftReturn,
  DraftTo,
  OpenDraft,
  TextAuthor,
} from "@werft-ai/platform";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { assistantDrafts, sessions, turns } from "../schema.ts";
import {
  type HandedInput,
  type HandedWords,
  insertAgentActReceipt,
  isAssistantSession,
  turnStopped,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { type DraftPlaceParts, draftPlace, hashOf } from "./draft-places.ts";
import { type SessionGoesOn, workOver } from "./handoff-ends.ts";
import { LOOK_AGAIN_MS } from "./handoff-looks.ts";
import { askerOf, readInSession } from "./handoff-rows.ts";

type DraftRow = typeof assistantDrafts.$inferSelect;

export type SendingParts = DraftPlaceParts & {
  /** Has the cards of the session's requests say how they stand now. */
  redraw(
    tx: Database,
    cards: { sessionId: string; requestIds: readonly string[] },
  ): Promise<unknown>;
};

/**
 * Holds a session's turn to the end of the transaction: the cut-off turns it
 * runs again, or null once it may write nothing more.
 */
export async function holdTurn(
  tx: Database,
  sessionId: SessionId,
  turnSequence: number,
): Promise<number[] | null> {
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
  return cutOff;
}

/** Deletes the drafts a session made and those to it; how many they were. */
export async function forgetDraftsOf(
  tx: Database,
  sessionId: string,
): Promise<number> {
  const gone = await tx
    .delete(assistantDrafts)
    .where(
      or(
        eq(assistantDrafts.fromSessionId, sessionId as SessionId),
        eq(assistantDrafts.toSessionId, sessionId as SessionId),
      ),
    )
    .returning({ id: assistantDrafts.id });
  return gone.length;
}

const toOf = (row: DraftRow): DraftTo =>
  row.toAgentId === null
    ? { sessionId: row.toSessionId as SessionId }
    : { agentId: row.toAgentId };

/** One sent to a new session has that one's id too. */
const goesTo = (to: DraftTo) =>
  "agentId" in to
    ? eq(assistantDrafts.toAgentId, to.agentId)
    : and(
        eq(assistantDrafts.toSessionId, to.sessionId as SessionId),
        isNull(assistantDrafts.toAgentId),
      );

const openDraft = async (db: Database, row: DraftRow): Promise<OpenDraft> => ({
  id: row.id,
  to: toOf(row),
  sources: (await readInSession(db, row.fromSessionId, row.fromTurnSequence))
    .sources,
});

/** The card its person allowed it on says what came of it. */
const redrawCard = async (
  tx: Database,
  { redraw }: SendingParts,
  { fromSessionId, requestId }: DraftRow,
): Promise<void> => {
  if (requestId === null) return;
  await redraw(tx, { sessionId: fromSessionId, requestIds: [requestId] });
};

/** What the acceptance of an input stores of the draft it is. */
export type SentDraft = HandedInput & {
  /** Once the turn that takes it is stored. */
  sent(at: { sessionId: string; sequence: number }): Promise<void>;
};

/**
 * The draft as it goes out, held to the transaction's end: null unless it is
 * still to be sent, by this person, with this text, to this place, and the
 * place is called and read as when it was prepared. Where others read there,
 * its person allowed it.
 */
export async function takeDraft(
  tx: Database,
  parts: SendingParts,
  input: {
    draftId: string;
    workspaceId: string;
    userId: string | null;
    to: DraftTo;
    message: string;
  },
): Promise<SentDraft | null> {
  const [row] = await tx
    .select()
    .from(assistantDrafts)
    .where(
      and(
        eq(assistantDrafts.id, input.draftId),
        eq(assistantDrafts.workspaceId, input.workspaceId),
        goesTo(input.to),
      ),
    )
    .for("update");
  if (
    row === undefined ||
    row.state !== "open" ||
    row.askedByUserId !== input.userId ||
    row.textHash !== hashOf(input.message)
  ) {
    return null;
  }
  const { workspaceId, askedByUserId: userId } = row;
  const now = await draftPlace(tx, parts, { workspaceId, userId }, input.to);
  if (
    now?.nameHash !== row.nameHash ||
    now.readersHash !== row.readersHash ||
    (now.readers !== null && row.requestId === null)
  ) {
    return null;
  }
  const [from] = await tx
    .select({
      agentId: sql<string>`(SELECT r.agent_id FROM agent_releases r
        WHERE r.id = ${sessions.agentReleaseId})`,
    })
    .from(sessions)
    .where(eq(sessions.id, row.fromSessionId));
  if (from === undefined) return null;
  const heard: TextAuthor[] = (
    await readInSession(tx, row.fromSessionId, row.fromTurnSequence)
  ).textAuthors;
  return {
    wordsOf: { sessions: [row.fromSessionId] },
    requesterAuth: askerOf(row).auth,
    // What its person never saw is the assistant's word, not theirs.
    viaAgentIds: row.requestId === null ? [from.agentId] : [],
    textAuthors: heard,
    async sent({ sessionId, sequence }) {
      await tx
        .update(assistantDrafts)
        .set({
          state: "sent",
          sentAt: DB_NOW,
          reachedAt: DB_NOW,
          toSessionId: sessionId as SessionId,
          toTurnSequence: sequence,
        })
        .where(eq(assistantDrafts.id, row.id));
      await redrawCard(tx, parts, row);
      await insertAgentActReceipt(tx, {
        operation: "hand_off_work",
        workspaceId,
        agentId: from.agentId,
        askedBy: { kind: "user", id: userId },
        at: {
          sessionId: row.fromSessionId,
          turnSequence: row.fromTurnSequence,
        },
        result: { draft_id: row.id, receiver_agent_id: now.agentId },
      });
    },
  };
}

/** What a turn of the assistant's that hears of a new session's end is stored with. */
export async function takeDraftReturn(
  tx: Database,
  { sessionId, draftId }: { sessionId: string; draftId: string },
): Promise<HandedWords | null> {
  const [row] = await tx
    .select()
    .from(assistantDrafts)
    .where(
      and(
        eq(assistantDrafts.id, draftId),
        eq(assistantDrafts.fromSessionId, sessionId as SessionId),
        eq(assistantDrafts.state, "sent"),
        isNull(assistantDrafts.toldAt),
      ),
    )
    .for("update");
  if (row === undefined || row.toAgentId === null) return null;
  return {
    wordsOf: { sessions: [] },
    requesterAuth: askerOf(row).auth,
    viaAgentIds: [row.toAgentId],
    textAuthors: [],
    toldFor: row.fromTurnSequence,
    taken: () => told(tx, draftId),
  };
}

async function told(db: Database, draftId: string): Promise<void> {
  await db
    .update(assistantDrafts)
    .set({ toldAt: DB_NOW })
    .where(eq(assistantDrafts.id, draftId));
}

export const createAssistantDraftStore = (
  db: Database,
  parts: SendingParts & { goesOn: SessionGoesOn },
): AssistantDraftStore => ({
  ofAssistant: (sessionId) => isAssistantSession(db, sessionId),

  prepare: ({ workspaceId, from, asker, to, text }) =>
    db.transaction(async (tx) => {
      // Held, so of two calls at once the second finds what the first made.
      const cutOff = await holdTurn(tx, from.sessionId, from.turnSequence);
      if (cutOff === null) return { outcome: "stopped" };
      const { userId } = asker;
      const place = await draftPlace(tx, parts, { workspaceId, userId }, to);
      if (place === null) return { outcome: "not_found" };
      const textHash = hashOf(text);
      const made = await tx
        .select()
        .from(assistantDrafts)
        .where(
          and(
            eq(assistantDrafts.fromSessionId, from.sessionId),
            inArray(assistantDrafts.fromTurnSequence, [
              from.turnSequence,
              ...cutOff,
            ]),
            eq(assistantDrafts.textHash, textHash),
            goesTo(to),
          ),
        )
        .orderBy(desc(assistantDrafts.createdAt));
      const sent = made.find(({ state }) => state === "sent");
      if (sent?.toSessionId) {
        return { outcome: "sent_before", sessionId: sent.toSessionId };
      }
      const asks = place.readers !== null;
      const same = made.find(
        (row) =>
          row.state === "open" &&
          row.nameHash === place.nameHash &&
          row.readersHash === place.readersHash,
      );
      if (same !== undefined) {
        const draft = await openDraft(tx, same);
        return { outcome: "ready", draft, asks };
      }
      const { nameHash, readersHash, readers } = place;
      const [row] = await tx
        .insert(assistantDrafts)
        .values({
          id: randomUUID(),
          workspaceId,
          fromSessionId: from.sessionId,
          fromTurnSequence: from.turnSequence,
          ...("agentId" in to
            ? { toAgentId: to.agentId }
            : { toSessionId: to.sessionId as SessionId }),
          textHash,
          nameHash,
          readersHash,
          readers,
          askedByUserId: userId,
          askedAuth: asker.auth as RequesterAuth | null,
          createdAt: DB_NOW,
          reachedAt: DB_NOW,
        })
        .returning();
      if (row === undefined) throw new Error("a draft was not stored");
      return { outcome: "ready", draft: await openDraft(tx, row), asks };
    }),

  async draftOf(sessionId, draftId) {
    const [row] = await db
      .select()
      .from(assistantDrafts)
      .where(
        and(
          eq(assistantDrafts.id, draftId),
          eq(assistantDrafts.fromSessionId, sessionId as SessionId),
        ),
      );
    if (row === undefined) return null;
    const { state } = row;
    return state === "sent"
      ? { state, sessionId: row.toSessionId as SessionId }
      : { state, draft: await openDraft(db, row) };
  },

  async allowed(draftId, requestId) {
    await db
      .update(assistantDrafts)
      .set({ requestId, reachedAt: DB_NOW })
      .where(
        and(eq(assistantDrafts.id, draftId), eq(assistantDrafts.state, "open")),
      );
  },

  notSent: (draftId, why) =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .update(assistantDrafts)
        .set({ state: why })
        .where(
          and(
            eq(assistantDrafts.id, draftId),
            eq(assistantDrafts.state, "open"),
          ),
        )
        .returning();
      if (row !== undefined) await redrawCard(tx, parts, row);
    }),

  async returnsToTell({ limit, lateAfterMs }) {
    const rows = rowsOf<{ id: string; late: boolean }>(
      await db.execute(sql`
        WITH due AS MATERIALIZED (
          SELECT u.id FROM assistant_drafts u
          JOIN sessions s ON s.id = u.to_session_id
          WHERE u.to_agent_id IS NOT NULL AND u.state = 'sent'
            AND u.told_at IS NULL
            AND (u.look_again_at IS NULL OR u.look_again_at <= ${DB_NOW})
            AND ${workOver(parts.goesOn)}
          ORDER BY u.look_again_at NULLS FIRST, u.sent_at, u.id
          LIMIT ${limit} FOR UPDATE OF u SKIP LOCKED)
        UPDATE assistant_drafts d SET look_again_at = ${fromDbNow(LOOK_AGAIN_MS)}
        FROM due WHERE d.id = due.id
        RETURNING d.id, d.sent_at <= ${fromDbNow(-lateAfterMs)} AS late`),
    );
    if (rows.length === 0) return [];
    const found = await db
      .select()
      .from(assistantDrafts)
      .where(
        inArray(
          assistantDrafts.id,
          rows.map(({ id }) => id),
        ),
      );
    return found.map(
      (row): DraftReturn => ({
        id: row.id,
        workspaceId: row.workspaceId,
        asker: askerOf(row),
        sessionId: row.fromSessionId,
        agentId: row.toAgentId as string,
        newSessionId: row.toSessionId as SessionId,
        late: rows.find(({ id }) => id === row.id)?.late === true,
      }),
    );
  },

  giveUpReturn: (draftId) => told(db, draftId),
});
