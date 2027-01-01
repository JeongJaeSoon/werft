import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { creditedRequesterKindOf } from "./attempt-requesters.ts";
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

/** Keeps it of the turns, as `callers` finds who called for each. */
async function keepOf(
  tx: Database,
  turns: readonly Turn[],
  callers: (tx: Database, ids: readonly number[]) => Promise<Caller[]>,
): Promise<void> {
  const found: number[] = [];
  for (const turn of turns) {
    const id = Number(turn.id);
    const called = await callers(tx, [id]);
    if (await anyUnknown(tx, turn.workspace_id, called)) found.push(id);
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

/** Of the work the sessions began with, whose talk is about to be emptied. */
export async function keepCallersOfTalk(
  tx: Database,
  sessionIds: readonly string[],
): Promise<void> {
  if (sessionIds.length === 0) return;
  await keepOf(
    tx,
    rowsOf<Turn>(
      await tx.execute(sql`
        SELECT t.id, s.workspace_id FROM turns t
        JOIN sessions s ON s.id = t.session_id
        WHERE t.session_id = ANY(${sql.param([...sessionIds])}::uuid[])
          AND t.sequence = 1 AND t.caller_unknown IS NULL
          AND t.talk_before IS NOT NULL`),
    ),
    callersBehind,
  );
}
