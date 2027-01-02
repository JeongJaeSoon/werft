import { EARLIER_THREADS_TOLD } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { creditedRequesterKindOf } from "./attempt-requesters.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { inParts, TURNS_AT_ONCE } from "./in-parts.ts";
import { type Caller, callersBehind, turnCallers } from "./turn-callers.ts";

// What keeps a session from writing memory after one not known to be a member
// called for work it heard of: the fact alone, on the turn, before what says
// who called is emptied there.

/** Whether one of them is not a member now, as their own words would count. */
async function anyUnknown(
  tx: Database,
  workspaceId: string | null,
  callers: readonly Caller[],
): Promise<boolean> {
  for (const { author } of callers) {
    const { kind, id } = author as { kind: string; id?: string };
    if (kind !== "user" || id === undefined) return true;
    const stands = await creditedRequesterKindOf(tx, workspaceId, {
      requesterKind: "user",
      requesterId: id,
      requesterAuth: null,
    });
    if (stands !== null && stands !== "member") return true;
  }
  return false;
}

type Turn = { id: number | string; workspace_id: string | null };
/** `on`: the turn it is kept on, where that is another. */
type Kept = Turn & { on?: number | string };

/** Keeps it of the turns, as `callers` finds who called for each. */
async function keepOf(
  tx: Database,
  turns: readonly Kept[],
  callers: (tx: Database, ids: readonly number[]) => Promise<Caller[]>,
): Promise<void> {
  const found: number[] = [];
  for (const turn of turns) {
    const id = Number(turn.id);
    const called = await callers(tx, [id]);
    if (await anyUnknown(tx, turn.workspace_id, called)) {
      found.push(Number(turn.on ?? id));
    }
  }
  if (found.length === 0) return;
  await tx.execute(sql`UPDATE turns SET caller_unknown = true
    WHERE id = ANY(${sql.param(found)}::bigint[])`);
}

/** Of every turn of a session about to be emptied. */
export async function keepUnknownCallers(
  tx: Database,
  sessionId: string,
): Promise<void> {
  await keepOf(
    tx,
    rowsOf<Turn>(
      await tx.execute(sql`
        SELECT t.id, s.workspace_id FROM turns t
        JOIN sessions s ON s.id = t.session_id
        WHERE t.session_id = ${sessionId}::uuid AND t.caller_unknown IS NULL
          AND t.requester_auth -> 'root' ->> 'mention_id' IS NOT NULL`),
    ),
    async (db, ids) => rowsOf<Caller>(await db.execute(turnCallers(ids))),
  );
  await keepCallersOfTalk(tx, [sessionId]);
}

/**
 * Of the work the sessions began with, whose talk is about to be emptied: on
 * the first turn each ran, which was given it.
 */
export async function keepCallersOfTalk(
  tx: Database,
  sessionIds: readonly string[],
): Promise<void> {
  if (sessionIds.length === 0) return;
  await keepOf(
    tx,
    rowsOf<Kept>(
      await tx.execute(sql`
        SELECT t.id, s.workspace_id, coalesce((SELECT ran.id FROM turns ran
            WHERE ran.session_id = t.session_id AND ran.attempt_id IS NOT NULL
            ORDER BY ran.sequence LIMIT 1), t.id) AS "on"
        FROM turns t JOIN sessions s ON s.id = t.session_id
        WHERE t.session_id = ANY(${sql.param([...sessionIds])}::uuid[])
          AND t.sequence = 1
          AND t.talk_before IS NOT NULL`),
    ),
    callersBehind,
  );
}

/**
 * Of the sessions, those with work one not known to be a member called for:
 * `called`, in the session itself, or only `heard` of there.
 */
export async function unknownlyCalled(
  tx: Database,
  sessionIds: readonly string[],
): Promise<Map<string, "called" | "heard">> {
  const found = new Map<string, "called" | "heard">();
  if (sessionIds.length === 0) return found;
  const turns = rowsOf<Turn & { session_id: string }>(
    await tx.execute(sql`
      SELECT t.id, t.session_id, s.workspace_id FROM turns t
      JOIN sessions s ON s.id = t.session_id
      WHERE t.session_id = ANY(${sql.param([...sessionIds])}::uuid[])`),
  );
  const workspaceId = turns[0]?.workspace_id ?? null;
  const calls = async (of: readonly Turn[], kept: boolean) => {
    for (const ids of inParts(
      of.map(({ id }) => Number(id)),
      TURNS_AT_ONCE,
    )) {
      const callers = rowsOf<Caller>(await tx.execute(turnCallers(ids, kept)));
      if (await anyUnknown(tx, workspaceId, callers)) return true;
    }
    return false;
  };
  const hears = async (of: readonly Turn[]) =>
    (await calls(of, true)) ||
    anyUnknown(
      tx,
      workspaceId,
      await callersBehind(
        tx,
        of.map(({ id }) => Number(id)),
      ),
    );
  // Most often nobody did, which asking of them all at once tells.
  if (!(await hears(turns))) return found;
  for (const sessionId of new Set(turns.map((turn) => turn.session_id))) {
    const own = turns.filter((turn) => turn.session_id === sessionId);
    if (await calls(own, false)) found.set(sessionId, "called");
    else if (await hears(own)) found.set(sessionId, "heard");
  }
  return found;
}

/** How words came to a session, where not by what its turn read. */
export type HeardBy = "queued" | "opened";

/**
 * Keeps that the session heard of such work, on the turn it is at, on the one
 * `queued` last with the words, or on the one the words `opened` it with.
 */
export async function keepHeardUnknown(
  tx: Database,
  sessionId: string,
  by?: HeardBy,
): Promise<void> {
  await tx
    .update(turns)
    .set({ callerUnknown: true })
    .where(
      eq(
        turns.id,
        sql`(SELECT t.id FROM turns t WHERE t.session_id = ${sessionId}::uuid
          ORDER BY t.sequence = 1 AND ${by === "opened"}::boolean DESC,
            t.status = 'running' AND ${by === undefined}::boolean DESC,
            t.sequence DESC LIMIT 1)`,
      ),
    );
}

/**
 * Whether a thread opened now beside this session of a DM would begin with work
 * one not known called for: of the DM's latest threads, this one the latest.
 */
export async function nextThreadHears(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const latest = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT s.id FROM sessions own
      JOIN conversations c ON c.id = own.parent_conversation_id
        AND c.kind = 'dm'
      JOIN sessions s ON s.parent_conversation_id = c.id
        AND s.owner_id = own.owner_id
      WHERE own.id = ${sessionId}::uuid AND NOT ${sessionCleanedUp(sql`s.id`)}
      ORDER BY s.id = own.id DESC, s.updated_at DESC, s.id
      LIMIT ${EARLIER_THREADS_TOLD}`),
  );
  const called = await unknownlyCalled(
    tx,
    latest.map(({ id }) => id),
  );
  return [...called.values()].includes("called");
}
