import { createHash } from "node:crypto";
import { and, asc, desc, eq, lt, or, sql } from "drizzle-orm";
import { sessionAgentsMd } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { checkpoints, turns } from "../schema.ts";
import { parentRevisionOf } from "./checkpoint-changes.ts";
import { turnRan } from "./context-gap.ts";
import type { SessionRow } from "./fence.ts";

type RestoredSession = Parameters<typeof parentRevisionOf>[0];

/**
 * Records on the turn being handed out the digest of the agent instructions
 * its session follows now, and answers the preface the turn carries when
 * they differ from the ones the engine was last given: the new text, or null
 * when there are none now. A session's first turn carries none, its claim
 * having put them in the system prompt. Judged again on a redelivery, which
 * the worker never applied, so it carries the same.
 */
export async function agentsMdAtHandOut(
  tx: Database,
  session: Pick<SessionRow, "agentReleaseId" | "preview"> & RestoredSession,
  turn: { id: number; sessionId: string; sequence: number },
  attemptId: string,
): Promise<{ agents_md: string | null } | undefined> {
  const text = await sessionAgentsMd(tx, session);
  const digest =
    text === null ? null : createHash("sha256").update(text).digest("hex");
  const previous = await lastGivenDigest(tx, session, turn, attemptId);
  await tx
    .update(turns)
    .set({ agentsMdDigest: digest })
    .where(eq(turns.id, turn.id));
  return previous === undefined || previous.digest === digest
    ? undefined
    : { agents_md: text };
}

/**
 * The digest of the instructions the attempt's engine holds: that of the last
 * turn before this one whose input is in its conversation. That is a turn of
 * the attempt itself, or one the checkpoint it stands on was built from: a
 * turn that a lost worker took with it, that a fallback restore went back
 * past, or from before the context was given up is in neither. A turn that
 * ended before its input went out is in no conversation. With no such turn it
 * is that of the first turn the attempt was handed, whose claim put them in
 * the system prompt; undefined when this turn is the first.
 */
async function lastGivenDigest(
  tx: Database,
  session: RestoredSession,
  turn: { sessionId: string; sequence: number },
  attemptId: string,
): Promise<{ digest: string | null } | undefined> {
  const earlier = and(
    eq(turns.sessionId, turn.sessionId),
    lt(turns.sequence, turn.sequence),
  );
  const ofAttempt = eq(turns.attemptId, attemptId);
  // From the checkpoint it stands on back along the parents, each holds the
  // turns its attempt ran up to the one it was taken at. A row from before
  // the attempt was recorded is read as holding every turn up to its own.
  const restored = sql`EXISTS (
    WITH RECURSIVE base AS (
      SELECT parent_revision, attempt_id, turn_id FROM ${checkpoints}
      WHERE session_id = ${turn.sessionId}
        AND revision = ${parentRevisionOf(session, attemptId)}
      UNION ALL
      SELECT c.parent_revision, c.attempt_id, c.turn_id FROM base
      JOIN ${checkpoints} c ON c.session_id = ${turn.sessionId}
        AND c.revision = base.parent_revision
    )
    SELECT 1 FROM base JOIN ${turns} taken ON taken.id = base.turn_id
    WHERE ${turns.sequence} <= taken.sequence
      AND coalesce(base.attempt_id = ${turns.attemptId}, true)
  )`;
  const [given] = await tx
    .select({ digest: turns.agentsMdDigest })
    .from(turns)
    .where(and(earlier, ...turnRan, or(ofAttempt, restored)))
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (given !== undefined) return given;
  const [first] = await tx
    .select({ digest: turns.agentsMdDigest })
    .from(turns)
    .where(and(earlier, ofAttempt))
    .orderBy(asc(turns.sequence))
    .limit(1);
  return first;
}
