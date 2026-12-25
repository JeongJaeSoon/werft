import {
  type HandoffEndReason,
  type HandoffId,
  type HandoffMessageKind,
  type HandoffState,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import {
  type HandoffBack,
  type HandoffReturnRef,
  type HandoffReturns,
  returnsDue,
} from "@werft-ai/platform";
import { and, asc, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentHandoffs, handoffMessages } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import {
  askerOf,
  endTold,
  type HandoffMessageRow,
  type HandoffRow,
  lockHandoff,
  markTaken,
  moveHandoff,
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
const UNTOLD = sql`((u.state = 'ended' AND u.end_told_at IS NULL
    AND u.end_reason <> 'giver_stopped')
  OR (u.state IN ('asking', 'held') AND EXISTS (
    SELECT 1 FROM handoff_messages q WHERE q.handoff_id = u.id
      AND q.kind = 'question' AND q.delivered_at IS NULL)))`;

/** The session's turns that handed work on, over by now, with word of it to take. */
const DUE_TURNS = sql`(
  SELECT u.giver_session_id, u.giver_turn_sequence FROM agent_handoffs u
  JOIN sessions s ON s.id = u.giver_session_id
  JOIN turns t ON t.session_id = u.giver_session_id
    AND t.sequence = u.giver_turn_sequence
  WHERE ${UNTOLD} AND s.admission_state = 'active'
    AND s.source_deleted_at IS NULL
    AND t.status NOT IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)}))`;

type Made = {
  handoff: HandoffRow;
  receiverAgentName: string | null;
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

/** The handoffs `which` holds for, each with the word it came back with. */
async function madeBy(db: Database, which: SQL): Promise<Made[]> {
  const rows = await db
    .select({ handoff: agentHandoffs, receiverAgentName: receiverName })
    .from(agentHandoffs)
    .where(which)
    .orderBy(asc(agentHandoffs.createdAt), asc(agentHandoffs.id));
  const words = await lastWordOfEach(
    db,
    rows.map(({ handoff }) => handoff.id),
  );
  return rows.map((row) => {
    const { id, state, endReason } = row.handoff;
    const word = words.get(id);
    return {
      ...row,
      word: word?.kind === wordOf(state, endReason) ? word : undefined,
    };
  });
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

function backOf({ handoff, receiverAgentName, word }: Made): HandoffBack {
  return {
    id: handoff.id,
    state: handoff.state as HandoffBack["state"],
    messageId: word?.id ?? null,
    emptied: word !== undefined && word.body === null,
    title: handoff.title,
    receiverAgentName,
    endReason: handoff.endReason,
    text: word?.body ?? null,
    // An emptied word says nothing of the deleted post it came from.
    sources: word?.body == null ? null : word.sources,
  };
}

/** When it came back; null while it has not. */
const cameAt = ({ handoff, word }: Made): Date | null =>
  handoff.endedAt ?? word?.createdAt ?? null;

export async function returnsToTell(
  db: Database,
  { limit, lateAfterMs }: { limit: number; lateAfterMs: number },
): Promise<HandoffReturns[]> {
  const made = await madeBy(
    db,
    sql`(${agentHandoffs.giverSessionId}, ${agentHandoffs.giverTurnSequence}) IN ${DUE_TURNS}`,
  );
  if (made.length === 0) return [];
  const byTurn = new Map<string, Made[]>();
  for (const one of made) {
    const turn = `${one.handoff.giverSessionId}:${one.handoff.giverTurnSequence}`;
    byTurn.set(turn, [...(byTurn.get(turn) ?? []), one]);
  }
  const lateBefore = Date.now() - lateAfterMs;
  const due = [...byTurn.values()].flatMap((ofTurn): HandoffReturns[] => {
    const ids = new Set(
      returnsDue(
        ofTurn.map((one) => ({
          id: one.handoff.id,
          state: one.handoff.state,
          endReason: one.handoff.endReason,
          told: isTold(one),
        })),
      ),
    );
    const back = ofTurn.filter(({ handoff }) => ids.has(handoff.id));
    const [first] = back;
    const sessionId = first?.handoff.giverSessionId;
    if (first === undefined || sessionId == null) return [];
    return [
      {
        workspaceId: first.handoff.workspaceId,
        sessionId,
        asker: askerOf(first.handoff),
        back: back.map(backOf),
        goingOn: ofTurn.filter(
          ({ handoff }) => handoff.state !== "ended" && !ids.has(handoff.id),
        ).length,
        late: back.some((one) => (cameAt(one)?.getTime() ?? 0) < lateBefore),
      },
    ];
  });
  return due.slice(0, limit);
}

export type UntoldReturn = {
  handoff: HandoffRow;
  word: HandoffMessageRow | null;
};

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
