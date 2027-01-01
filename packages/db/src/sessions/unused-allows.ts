import { UNFINISHED_TURN_STATUSES } from "@werft-ai/contracts";
import { eq, inArray } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turnContinuations, turns } from "../schema.ts";
import { recordInputWaitStage } from "./session-events.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

/**
 * Whoever allowed a call is told when the turn that went on with the allow is
 * over and never made it: the session's events say so, and its thread once a
 * turn. While that turn still runs, the call was asked about anew instead, and
 * its card is what they see.
 */
export async function tellUnusedAllows(
  tx: Database,
  notices: Pick<SessionThreadNotices, "enqueueUnusedAllowNotice">,
  input: {
    sessionId: string;
    unused: readonly { requestId: string; turnId: number }[];
    at: Date;
  },
): Promise<void> {
  if (input.unused.length === 0) return;
  const carrying = await tx
    .select({
      parkedTurnId: turnContinuations.parkedTurnId,
      id: turns.id,
      sequence: turns.sequence,
      status: turns.status,
    })
    .from(turnContinuations)
    .innerJoin(turns, eq(turns.id, turnContinuations.turnId))
    .where(
      inArray(
        turnContinuations.parkedTurnId,
        input.unused.map((row) => row.turnId),
      ),
    );
  for (const turn of carrying) {
    if ((UNFINISHED_TURN_STATUSES as readonly string[]).includes(turn.status)) {
      continue;
    }
    await recordInputWaitStage(tx, {
      sessionId: input.sessionId,
      stage: "unused",
      requestIds: input.unused.flatMap((row) =>
        row.turnId === turn.parkedTurnId ? [row.requestId] : [],
      ),
      turnRowId: turn.id,
      now: input.at,
    });
    await notices.enqueueUnusedAllowNotice(tx, {
      sessionId: input.sessionId,
      turnSequence: turn.sequence,
    });
  }
}
