import { createHash } from "node:crypto";
import { and, asc, desc, eq, lt, lte, or, sql } from "drizzle-orm";
import { sessionAgentsMd } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { checkpoints, turns } from "../schema.ts";
import { turnRan } from "./context-gap.ts";
import type { SessionRow } from "./fence.ts";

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
  session: Pick<
    SessionRow,
    "agentReleaseId" | "preview" | "checkpointFallbackRevision"
  >,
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
 * turn before this one whose input is in its conversation. A turn that ended
 * before its input went out, or that a lost worker took with it, is not, nor
 * is one a fallback restore went back past. With no such turn it is that of
 * the first turn the attempt was handed, whose claim put them in the system
 * prompt; undefined when this turn is the first.
 */
async function lastGivenDigest(
  tx: Database,
  session: Pick<SessionRow, "checkpointFallbackRevision">,
  turn: { sessionId: string; sequence: number },
  attemptId: string,
): Promise<{ digest: string | null } | undefined> {
  const earlier = and(
    eq(turns.sessionId, turn.sessionId),
    lt(turns.sequence, turn.sequence),
  );
  const ofAttempt = eq(turns.attemptId, attemptId);
  const restored = session.checkpointFallbackRevision;
  const [given] = await tx
    .select({ digest: turns.agentsMdDigest })
    .from(turns)
    .where(
      and(
        earlier,
        ...turnRan,
        restored === null
          ? undefined
          : or(
              ofAttempt,
              lte(
                turns.sequence,
                sql`(SELECT max(covered.sequence) FROM ${checkpoints}
                  JOIN ${turns} covered ON covered.id = ${checkpoints.turnId}
                  WHERE ${checkpoints.sessionId} = ${turn.sessionId}
                    AND ${checkpoints.revision} <= ${restored})`,
              ),
            ),
      ),
    )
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
