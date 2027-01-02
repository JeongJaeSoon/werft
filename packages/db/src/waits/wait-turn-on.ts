import { randomUUID } from "node:crypto";
import { CLOSING_ADMISSION_STATES, type WaitId } from "@werft-ai/contracts";
import { expiresAtOnArm } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import { lockWork, seenOver, updateWork } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import { requesterRootOf } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  armWait,
  isSessionWait,
  newsFrom,
  recordOf,
  type WaitNotices,
  type WaitRow,
  workOf,
} from "./wait-store.ts";
import { type AskerParts, askerStands } from "./wait-wakes.ts";

export type TurnOnParts = AskerParts & { tell: WaitNotices };

/**
 * Whether going on by itself was turned off with wait `w` and is off still:
 * the pull request is open and the session's work, and `w` is the last that
 * followed it.
 */
export const repliesOff = sql<boolean>`(w.state = 'ended' AND w.follows_reviews
  AND EXISTS (SELECT 1 FROM github_work k
    JOIN sessions ks ON ks.id = k.session_id
    WHERE k.session_id = w.session_id AND k.repository_id = w.repository_id
      AND k.pull_request_number = w.pull_request_number
      AND k.role = 'holder' AND k.ended_at IS NULL
      AND k.replies_off_at IS NOT NULL AND NOT ${seenOver()}
      AND ks.source_deleted_at IS NULL
      AND ks.admission_state NOT IN (${sqlLiterals(CLOSING_ADMISSION_STATES)}))
  AND NOT EXISTS (SELECT 1 FROM hidden_sessions hs
    WHERE hs.session_id = w.session_id)
  AND NOT EXISTS (SELECT 1 FROM agent_waits later
    WHERE later.session_id = w.session_id AND later.follows_reviews
      AND later.repository_id = w.repository_id
      AND later.pull_request_number = w.pull_request_number
      AND later.id <> w.id AND later.created_at >= w.created_at))`;

/**
 * Whether a person may turn it on again now: not while the session waits for
 * a review of the pull request, whoever asked for that. One row stands for
 * both, so that ask stays as it is until it is over.
 */
export const canTurnOn = sql<boolean>`(${repliesOff}
  AND NOT EXISTS (SELECT 1 FROM agent_waits asked
    WHERE asked.session_id = w.session_id AND asked.state <> 'ended'
      AND asked.target_kind = 'pr_review'
      AND asked.repository_id = w.repository_id
      AND asked.pull_request_number = w.pull_request_number))`;

/**
 * Turns going on by itself on again, for the person the wait was for and as
 * their request, whoever turns it on. It goes on with what comes from now on.
 * Null, writing nothing, where it may not be (`canTurnOn`) and where that
 * person could not have the agent go on now.
 */
export async function turnOnWait(
  tx: Database,
  { id, sessionId }: { id: WaitId; sessionId: string },
  parts: TurnOnParts,
): Promise<WaitId | null> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .for("update");
  // Whatever arms a wait of the session locks it too, so none comes between.
  const [row] = rowsOf<WaitRow>(
    await tx.execute(sql`
      SELECT w.* FROM agent_waits w
      WHERE w.id = ${id}::uuid AND w.session_id = ${sessionId}::uuid
        AND ${canTurnOn}`),
  );
  const off = row && recordOf(row);
  const of = off && workOf(off);
  if (!session || !off || !of || !isSessionWait(off)) return null;
  const work = await lockWork(tx, of);
  const [armedBy] = await tx
    .select()
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.sequence, off.place.armedTurnSequence),
      ),
    );
  if (work === null || armedBy === undefined) return null;
  const asker = await askerStands(tx, off, session, armedBy, parts);
  if (asker.stands !== "yes") return null;
  const now = await dbNow(tx);
  const on = await armWait(tx, {
    id: randomUUID() as WaitId,
    workspaceId: off.workspaceId,
    agentId: off.agentId,
    place: off.place,
    target: off.target,
    baseline: newsFrom(now),
    note: null,
    followsReviews: true,
    unasked: true,
    askedBy: off.askedBy,
    expiresAt: expiresAtOnArm({
      now,
      asked: null,
      current: null,
      byWokenTurn: false,
    }),
    byWokenTurn: false,
    nextCheckAt: now,
    now,
    rearmed: {
      from: off.id,
      askerRoot: off.askerRoot ?? requesterRootOf(armedBy),
    },
  });
  if (on === null || !isSessionWait(on)) {
    throw new Error(`wait ${off.id} was not turned on again`);
  }
  await updateWork(tx, work.id, { repliesOffAt: null, armAt: null });
  await parts.tell(tx, on, { is: "armed", followed: true }, now);
  return on.id;
}
