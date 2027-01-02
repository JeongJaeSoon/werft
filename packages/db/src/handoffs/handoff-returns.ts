import {
  type HandoffEndReason,
  type HandoffId,
  type HandoffMessageKind,
  type HandoffState,
  type SessionId,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import {
  type HandoffBack,
  type HandoffReturnRef,
  type HandoffReturns,
  REQUEST_DENIED,
  returnsDue,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  type SQL,
  sql,
} from "drizzle-orm";
import { uuidIn } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  agentHandoffs,
  handoffMessages,
  pendingRequests,
  users,
} from "../schema.ts";
import {
  cutOffWork,
  heldWithTurn,
  takesSetAside,
  type WordsOf,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { takeUp } from "./handoff-looks.ts";
import {
  askerOf,
  endReasonOf,
  endTold,
  type HandoffMessageRow,
  type HandoffRow,
  isPiece,
  lockHandoff,
  markTaken,
  moveHandoff,
  uncheckedAnswerOf,
  unsavedResult,
} from "./handoff-rows.ts";

// What the receivers wrote back, as the giver is told of it: once for each,
// in the transaction that stores the turn which takes it.

export const receiverName = sql<
  string | null
>`(SELECT a.name FROM agents a WHERE a.id = ${agentHandoffs.receiverAgentId})`;

/** The message that says what the handoff came to, where there is one. */
function wordOf(
  state: HandoffState,
  endReason: HandoffEndReason | null,
): HandoffMessageKind | null {
  if (state === "asking" || state === "held") return "question";
  if (endReason === "done") return "result";
  return endReason === "declined" ? "decline" : null;
}

/** What a handoff, as `u`, came to that its giver has not been told. */
export const UNTOLD = sql`((u.state = 'ended' AND u.end_told_at IS NULL
    AND u.end_reason <> 'giver_stopped')
  OR (u.state IN ('asking', 'held') AND EXISTS (
    SELECT 1 FROM handoff_messages q WHERE q.handoff_id = u.id
      AND q.kind = 'question' AND q.delivered_at IS NULL)))`;

/** How much came back to the session that it has not been told. */
export async function untoldAnswers(
  tx: Database,
  sessionId: string,
): Promise<number> {
  const [row] = rowsOf<{ untold: number }>(
    await tx.execute(sql`
      SELECT count(*)::integer AS untold FROM agent_handoffs u
      WHERE u.giver_session_id = ${sessionId}::uuid AND ${UNTOLD}`),
  );
  return row?.untold ?? 0;
}

/**
 * Those of a session's turn that is over by now, with word of them to take, or
 * whose session rests: its input is then kept for the word that ends that.
 * Read when asked: this module may load before `sessions` does.
 */
const dueReturns = (db: Database) => ({
  joins: sql`JOIN sessions s ON s.id = u.giver_session_id
    JOIN turns t ON t.session_id = u.giver_session_id
      AND t.sequence = u.giver_turn_sequence`,
  which: sql`${UNTOLD} AND s.source_deleted_at IS NULL
    AND ((s.admission_state = 'active'
        AND t.status NOT IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)}))
      OR ${takesSetAside("s")})
    AND NOT ${heldWithTurn(db, sql`u.giver_session_id`, sql`u.giver_turn_sequence`)}`,
});

/**
 * Of the sessions that did work handed on, those whose answer goes to someone
 * who may not see what it was made of, as it is asked. By the layer above.
 */
export type AnswersNotForAll = (
  db: Database,
  sessionIds: readonly SessionId[],
) => Promise<ReadonlySet<SessionId>>;

/** Whether the word of each of these is kept from the giver for that. */
export async function notForAllOf(
  db: Database,
  answersNotForAll: AnswersNotForAll,
  handoffs: readonly {
    receiverSessionId: SessionId | null;
    word: Pick<HandoffMessageRow, "body"> | null | undefined;
  }[],
) {
  const kept = await answersNotForAll(
    db,
    handoffs.flatMap(({ receiverSessionId, word }) =>
      receiverSessionId === null || word?.body == null ? [] : receiverSessionId,
    ),
  );
  return ({ receiverSessionId }: { receiverSessionId: SessionId | null }) =>
    receiverSessionId !== null && kept.has(receiverSessionId);
}

type Made = {
  handoff: HandoffRow;
  notForAll: boolean;
  receiverAgentName: string | null;
  cutOff: HandoffBack["cutOff"];
  denied: HandoffBack["denied"];
  word: HandoffMessageRow | undefined;
};

/** What the receiver of each handoff wrote last, where it wrote at all. */
export async function lastWordOfEach(
  db: Database,
  ids: readonly HandoffId[],
): Promise<Map<HandoffId, HandoffMessageRow>> {
  if (ids.length === 0) return new Map();
  const last = await db
    .selectDistinctOn([handoffMessages.handoffId])
    .from(handoffMessages)
    .where(
      and(
        inArray(handoffMessages.handoffId, [...ids]),
        inArray(handoffMessages.kind, ["question", "decline", "result"]),
      ),
    )
    .orderBy(asc(handoffMessages.handoffId), desc(handoffMessages.sequence));
  return new Map(last.map((word) => [word.handoffId, word]));
}

/**
 * Of handoffs that failed as the session doing the work was cut off midway,
 * what nobody could confirm of its work outside; null for any other.
 */
export async function cutOffOfEach(
  db: Database,
  handoffs: readonly Pick<
    HandoffRow,
    "receiverSessionId" | "endReason" | "endedAt"
  >[],
) {
  const work = await cutOffWork(
    db,
    handoffs.flatMap(({ receiverSessionId, endReason, endedAt }) =>
      endReason === "failed" && receiverSessionId !== null && endedAt !== null
        ? [{ sessionId: receiverSessionId, at: endedAt }]
        : [],
    ),
  );
  return (handoff: Pick<HandoffRow, "receiverSessionId">) =>
    work.get(handoff.receiverSessionId ?? "") ?? null;
}

/**
 * Of handoffs whose work stopped, the call a person refused where that is what
 * stopped it: no turn of the session was handed out after the refusal.
 */
export async function deniedOfEach(
  db: Database,
  handoffs: readonly Pick<HandoffRow, "receiverSessionId" | "endReason">[],
) {
  const stopped = handoffs.flatMap(({ receiverSessionId, endReason }) =>
    endReason === "stopped" && receiverSessionId !== null
      ? [receiverSessionId]
      : [],
  );
  const rows =
    stopped.length === 0
      ? []
      : await db
          .selectDistinctOn([pendingRequests.sessionId], {
            sessionId: pendingRequests.sessionId,
            tool: sql<string>`${pendingRequests.payload} ->> 'tool'`,
            by: users.displayName,
          })
          .from(pendingRequests)
          .leftJoin(
            users,
            sql`${users.id}::text = ${pendingRequests.answeredBy} ->> 'actor_user_id'`,
          )
          .where(
            and(
              inArray(pendingRequests.sessionId, stopped),
              eq(pendingRequests.settledReason, REQUEST_DENIED),
              sql`NOT EXISTS (SELECT 1 FROM turns t
                WHERE t.session_id = ${pendingRequests.sessionId}
                  AND t.delivery_started_at > ${pendingRequests.answeredAt})`,
            ),
          )
          .orderBy(
            asc(pendingRequests.sessionId),
            desc(pendingRequests.answeredAt),
          );
  const denied = new Map(
    rows.map(({ sessionId, tool, by }) => [sessionId, { tool, by }]),
  );
  return (handoff: Pick<HandoffRow, "receiverSessionId" | "endReason">) =>
    handoff.endReason === "stopped"
      ? denied.get(handoff.receiverSessionId ?? "")
      : undefined;
}

/** The handoffs `which` holds for, each with the word it came back with. */
async function madeBy(
  db: Database,
  which: SQL,
  answersNotForAll: AnswersNotForAll,
): Promise<Made[]> {
  const rows = await db
    .select({ handoff: agentHandoffs, receiverAgentName: receiverName })
    .from(agentHandoffs)
    .where(which)
    .orderBy(asc(agentHandoffs.createdAt), asc(agentHandoffs.id));
  const words = await lastWordOfEach(
    db,
    rows.map(({ handoff }) => handoff.id),
  );
  const cutOffOf = await cutOffOfEach(
    db,
    rows.map(({ handoff }) => handoff),
  );
  const deniedOf = await deniedOfEach(
    db,
    rows.map(({ handoff }) => handoff),
  );
  const made = rows.map((row) => {
    const { id, state, endReason } = row.handoff;
    const word = words.get(id);
    return {
      ...row,
      cutOff: cutOffOf(row.handoff),
      denied: deniedOf(row.handoff),
      word: word?.kind === wordOf(state, endReason) ? word : undefined,
    };
  });
  const kept = await notForAllOf(
    db,
    answersNotForAll,
    // One told before is not told again.
    made.flatMap((one) =>
      isTold(one)
        ? []
        : { receiverSessionId: one.handoff.receiverSessionId, word: one.word },
    ),
  );
  return made.map((one) => ({ ...one, notForAll: kept(one.handoff) }));
}

/** Whether the giver was told, or never will be: it was stopped. */
const isTold = ({
  handoff,
  word,
}: {
  handoff: HandoffRow;
  word: HandoffMessageRow | null | undefined;
}): boolean =>
  handoff.state === "ended"
    ? handoff.endToldAt !== null || handoff.endReason === "giver_stopped"
    : (word?.deliveredAt ?? null) !== null;

function backOf({
  handoff,
  receiverAgentName,
  cutOff,
  denied,
  word,
  notForAll,
}: Made): HandoffBack {
  const text = notForAll ? null : (word?.body ?? null);
  return {
    id: handoff.id,
    state: handoff.state as HandoffBack["state"],
    messageId: word?.id ?? null,
    emptied: word !== undefined && word.body === null,
    notForAll,
    title: handoff.title,
    receiverAgentId: handoff.receiverAgentId,
    receiverAgentName,
    endReason: endReasonOf(handoff),
    cutOff,
    denied,
    unchecked: uncheckedAnswerOf(handoff),
    unsaved: unsavedResult(word),
    text,
    // A word not told says nothing of the post it came from.
    sources: text === null ? null : word?.sources,
  };
}

/** When it came back; null while it has not. */
const cameAt = ({ handoff, word }: Made): Date | null =>
  handoff.endedAt ?? word?.createdAt ?? null;

/** What the handoffs of one turn wake its giver with. */
export type ReturnsOfTurn = Omit<
  HandoffReturns,
  "sessionId" | "turnSequence"
> & {
  /** One of those in `back`: they share their giver, turn and asker. */
  handoff: HandoffRow;
};

/** What is due of the handoffs `which` holds for, turn by turn. */
export async function returnsOfTurns(
  db: Database,
  which: SQL,
  lateAfterMs: number,
  answersNotForAll: AnswersNotForAll,
): Promise<ReturnsOfTurn[]> {
  const byTurn = new Map<string, Made[]>();
  for (const one of await madeBy(db, which, answersNotForAll)) {
    const { giverSessionId, giverTurnSequence, giverTurnId } = one.handoff;
    const turn = giverTurnId ?? `${giverSessionId}:${giverTurnSequence}`;
    byTurn.set(turn, [...(byTurn.get(turn) ?? []), one]);
  }
  const lateBefore = Date.now() - lateAfterMs;
  return [...byTurn.values()].flatMap((ofTurn): ReturnsOfTurn[] => {
    const ids = new Set(
      returnsDue(
        ofTurn.map((one) => ({
          id: one.handoff.id,
          state: one.handoff.state,
          endReason: endReasonOf(one.handoff),
          piece: isPiece(one.handoff),
          told: isTold(one),
        })),
      ),
    );
    const back = ofTurn.filter(({ handoff }) => ids.has(handoff.id));
    const [first] = back;
    if (first === undefined) return [];
    return [
      {
        handoff: first.handoff,
        workspaceId: first.handoff.workspaceId,
        giverAgentId: first.handoff.giverAgentId,
        asker: askerOf(first.handoff),
        back: back.map(backOf),
        others: ofTurn
          .filter(({ handoff }) => !ids.has(handoff.id))
          .map((one) => {
            const { id, title, state, endReason } = one.handoff;
            const over = endReason === "done" ? "done" : "not_done";
            return {
              id,
              title,
              is:
                state !== "ended" ? "going_on" : isTold(one) ? over : "to_tell",
            };
          }),
        late: back.some((one) => (cameAt(one)?.getTime() ?? 0) < lateBefore),
      },
    ];
  });
}

export async function returnsToTell(
  db: Database,
  { limit, lateAfterMs }: { limit: number; lateAfterMs: number },
  answersNotForAll: AnswersNotForAll,
): Promise<HandoffReturns[]> {
  while (true) {
    const taken = await takeUp(db, dueReturns(db), limit);
    if (taken.length === 0) return [];
    const theirTurns = sql`(SELECT o.giver_session_id, o.giver_turn_sequence
      FROM agent_handoffs o WHERE ${uuidIn(sql`o.id`, taken)})`;
    const due = await returnsOfTurns(
      db,
      sql`(${agentHandoffs.giverSessionId}, ${agentHandoffs.giverTurnSequence}) IN ${theirTurns}`,
      lateAfterMs,
      answersNotForAll,
    );
    // The rest of a turn's go with it, and are not taken up on their own.
    const rest = sql`${UNTOLD}
      AND (u.giver_session_id, u.giver_turn_sequence) IN ${theirTurns}`;
    await takeUp(db, { which: rest }, null);
    const told = due.flatMap(
      ({
        handoff: { giverSessionId: sessionId, giverTurnSequence: turnSequence },
        ...returns
      }) =>
        sessionId === null || turnSequence === null
          ? []
          : [{ ...returns, sessionId, turnSequence }],
    );
    // An empty list says that none is left: a result that waits for the
    // others of its turn is not that.
    if (told.length > 0) return told;
  }
}

export type UntoldReturn = {
  handoff: HandoffRow;
  word: HandoffMessageRow | null;
};

/** The sessions that did the work: what came back is made of what they held. */
export const writtenIn = (
  back: readonly { handoff: Pick<HandoffRow, "receiverSessionId"> }[],
): WordsOf => ({
  sessions: back.flatMap(({ handoff }) => handoff.receiverSessionId ?? []),
});

/**
 * The handoff, held, and the word it came back with, as long as it stands as
 * the giver is to be told of it; null when it moved on, was told by another,
 * or lost its words meanwhile.
 */
export async function untoldReturn(
  tx: Database,
  ref: HandoffReturnRef,
): Promise<UntoldReturn | null> {
  const handoff = await lockHandoff(tx, { id: ref.id });
  if (handoff?.state !== ref.state) return null;
  const [word = null] =
    ref.messageId === null
      ? []
      : await tx
          .select()
          .from(handoffMessages)
          .where(
            and(
              eq(handoffMessages.handoffId, ref.id),
              eq(handoffMessages.id, ref.messageId),
            ),
          );
  if ((word?.id ?? null) !== ref.messageId) return null;
  if (word !== null && (word.body === null) !== ref.emptied) return null;
  return isTold({ handoff, word }) ? null : { handoff, word };
}

/** In one order, as whoever else holds several of them takes them. */
export const inIdOrder = <Ref extends Pick<HandoffReturnRef, "id">>(
  refs: readonly Ref[],
): Ref[] => [...refs].sort((a, b) => (a.id < b.id ? -1 : 1));

/**
 * All of them held, or null when any one no longer stands so, or is now for
 * others than it was read for.
 */
export async function untoldReturns(
  tx: Database,
  refs: readonly HandoffReturnRef[],
  answersNotForAll: AnswersNotForAll,
): Promise<UntoldReturn[] | null> {
  const ordered = inIdOrder(refs);
  const back: UntoldReturn[] = [];
  for (const ref of ordered) {
    const one = await untoldReturn(tx, ref);
    if (one === null) return null;
    back.push(one);
  }
  const kept = await notForAllOf(
    tx,
    answersNotForAll,
    back.map(({ handoff: { receiverSessionId }, word }) => ({
      receiverSessionId,
      word,
    })),
  );
  return back.every(({ handoff }, n) => kept(handoff) === ordered[n]?.notForAll)
    ? back
    : null;
}

/** Whether any of these, its title included, was told of a channel's posts. */
export async function anyToldOfChannels(
  tx: Database,
  ids: readonly HandoffId[],
): Promise<boolean> {
  const [one] = await tx
    .select({ id: agentHandoffs.id })
    .from(agentHandoffs)
    .where(
      and(
        inArray(agentHandoffs.id, [...ids]),
        isNotNull(agentHandoffs.toldChannels),
      ),
    )
    .limit(1);
  return one !== undefined;
}

export async function markTold(
  tx: Database,
  { handoff, word }: UntoldReturn,
): Promise<void> {
  if (handoff.state === "ended") await endTold(tx, handoff);
  if (word !== null) await markTaken(tx, word);
}

/** Tells no one: work that waits for the giver's word ends with `reason`. */
export async function giveUpReturn(
  tx: Database,
  ref: HandoffReturnRef,
  reason: HandoffEndReason,
): Promise<void> {
  const one = await untoldReturn(tx, ref);
  if (one === null) return;
  await markTold(tx, one);
  if (one.handoff.state === "ended") return;
  await moveHandoff(tx, one.handoff, { state: "ended", reason });
  if (reason !== "giver_stopped") await endTold(tx, one.handoff);
}
