import {
  and,
  asc,
  eq,
  gt,
  isNotNull,
  isNull,
  max,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  pendingRequests,
  queueMessages,
  type sessions,
  turnContinuations,
  turns,
} from "../schema.ts";
import { turnQueueRead } from "./queue-keys.ts";
import { HEAVY_TOKEN_USE } from "./token-pause.ts";
import { ownTurn } from "./turn-projections.ts";

// A turn already carried on, or whose requests a close cancelled, is no
// group any more.
export function uncontinued(sessionId: string) {
  return and(
    eq(pendingRequests.sessionId, sessionId),
    isNotNull(pendingRequests.parkedAt),
    or(
      isNull(pendingRequests.settledOutcome),
      sql`${pendingRequests.settledOutcome} <> 'cancelled'`,
    ),
    notExists(
      sql`(SELECT 1 FROM ${turnContinuations} c WHERE c.parked_turn_id = ${pendingRequests.turnId})`,
    ),
  );
}

/**
 * The turns still to run, in order, and the last sequence that left the queue.
 * One a rest set aside only takes its place among them: turns that run may
 * come before it.
 */
async function stillToRun(
  tx: Database,
  sessionId: string,
): Promise<{ after: number; queued: number[] }> {
  const [left] = await tx
    .select({ sequence: max(turns.sequence) })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        ne(turns.status, "queued"),
        ownTurn(sql.raw('"turns"')),
      ),
    );
  const after = left?.sequence ?? 0;
  const queued = await tx
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), gt(turns.sequence, after)))
    .orderBy(asc(turns.sequence));
  return { after, queued: queued.map((turn) => turn.sequence) };
}

/**
 * The sequence of the turn that carries a parked turn on: the first one
 * free after every turn that left the queue. Turns run in sequence order
 * and a checkpoint covers by it, so the carrying turn runs after input
 * queued before the park and before input taken while the park held the
 * session, which left this place free (`inputSequence`); the caller puts
 * that input's queue rows behind its own (`queueBehind`).
 */
export async function carryingSequence(
  tx: Database,
  sessionId: string,
): Promise<number> {
  const { after, queued } = await stillToRun(tx, sessionId);
  let next = after + 1;
  for (const sequence of queued) {
    if (sequence !== next) break;
    next += 1;
  }
  return next;
}

/**
 * When the carrying turn at `sequence` joins the line: when the first input
 * held behind it did, else now. It runs ahead of that input, and a waiting
 * session stands in line as its first queued turn does, so without this the
 * input would lose the place it has waited in since it was sent.
 */
export function carryingSince(sessionId: string, sequence: number): SQL<Date> {
  return sql<Date>`COALESCE((
    SELECT min(${turnQueueRead.since}) FROM ${turns}
    WHERE ${turns.sessionId} = ${sessionId}
      AND ${turns.status} = 'queued'
      AND ${turns.sequence} > ${sequence}
  ), clock_timestamp())`;
}

/**
 * Writes the queue rows of the turns that run after `sequence` again, in
 * their order. A worker is handed the oldest queue row first, and the row of
 * the carrying turn at `sequence` was just written after theirs: without
 * this they would run ahead of it, out of sequence.
 */
export async function queueBehind(
  tx: Database,
  sessionId: string,
  sequence: number,
): Promise<void> {
  const later = await tx
    .select({ row: queueMessages })
    .from(queueMessages)
    .innerJoin(turns, eq(turns.id, queueMessages.turnId))
    .where(
      and(
        eq(queueMessages.sessionId, sessionId),
        eq(turns.status, "queued"),
        gt(turns.sequence, sequence),
      ),
    )
    .orderBy(asc(turns.sequence), asc(queueMessages.id));
  for (const { row } of later) {
    const { id, ...kept } = row;
    await tx.delete(queueMessages).where(eq(queueMessages.id, id));
    await tx.insert(queueMessages).values(kept);
  }
}

type Admitted = {
  id: string;
  admissionState: (typeof sessions.admissionState.enumValues)[number];
  pauseReason: string | null;
};

/** The platform parked the session to wait for a person's answer. */
function parkedForAnswer(session: Admitted): boolean {
  return (
    (session.admissionState === "pausing" ||
      session.admissionState === "paused") &&
    session.pauseReason === "awaiting_input"
  );
}

/**
 * Whether the session takes no new input. An active one takes it, and so
 * does one parked for a person's answer, whose input waits queued until the
 * answer, or its expiry, carries the parked turn on; so does one paused for
 * heavy token use, whose input waits until a person's input or a resume
 * lifts the pause. A person's pause and every other admission state take
 * none.
 */
export function refusesInput<S extends Admitted>(
  session: S,
): session is S & {
  admissionState: Exclude<S["admissionState"], "active">;
} {
  return (
    session.admissionState !== "active" &&
    !parkedForAnswer(session) &&
    session.pauseReason !== HEAVY_TOKEN_USE
  );
}

/**
 * The sequence of a new input: the next one, or, while a park holds the
 * session, past a place left free for the turn that carries each parked
 * turn on, so a person's answers run before what was sent after they were
 * asked for. A park still draining has parked nothing yet and is left one
 * place. The caller holds the session row lock.
 */
export async function inputSequence(
  tx: Database,
  session: Admitted,
): Promise<number> {
  if (!parkedForAnswer(session)) {
    const [last] = await tx
      .select({ sequence: max(turns.sequence) })
      .from(turns)
      .where(eq(turns.sessionId, session.id));
    return (last?.sequence ?? 0) + 1;
  }
  const { after, queued } = await stillToRun(tx, session.id);
  const parked = await tx
    .selectDistinct({ turnId: pendingRequests.turnId })
    .from(pendingRequests)
    .where(uncontinued(session.id));
  const last = queued.at(-1) ?? after;
  const free = last - after - queued.length;
  return last + Math.max(0, Math.max(1, parked.length) - free) + 1;
}
