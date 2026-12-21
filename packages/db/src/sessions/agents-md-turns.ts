import { createHash } from "node:crypto";
import { and, desc, eq, isNotNull, lt } from "drizzle-orm";
import { sessionAgentsMd } from "../agents/session-agents-md.ts";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";

/**
 * Records on the turn being handed out the digest of the agent instructions
 * its session follows now, and answers the preface the turn carries when
 * they differ from those of the session's previous handed-out turn: the new
 * text, or null when there are none now. A session's first turn carries
 * none, its claim having put them in the system prompt. Judged again on a
 * redelivery, which the worker never applied, so it carries the same.
 */
export async function agentsMdAtHandOut(
  tx: Database,
  session: { agentReleaseId: string | null; preview: boolean },
  turn: { id: number; sessionId: string; sequence: number },
): Promise<{ agents_md: string | null } | undefined> {
  const text = await sessionAgentsMd(tx, session);
  const digest =
    text === null ? null : createHash("sha256").update(text).digest("hex");
  const [previous] = await tx
    .select({ digest: turns.agentsMdDigest })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        lt(turns.sequence, turn.sequence),
        isNotNull(turns.deliveryStartedAt),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  await tx
    .update(turns)
    .set({ agentsMdDigest: digest })
    .where(eq(turns.id, turn.id));
  return previous === undefined || previous.digest === digest
    ? undefined
    : { agents_md: text };
}
