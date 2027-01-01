import type { RequesterAuth } from "@werft-ai/contracts";
import { eq, max, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { enqueueWithin } from "./enqueue.ts";
import { newTurnQueue } from "./queue-keys.ts";

/**
 * One more turn of a session that no message of a person's sent: the agent's
 * own, for what `requesterAuth` names. The caller holds the session's row.
 */
export async function queueUnsentTurn(
  tx: Database,
  {
    sessionId,
    agentId,
    requesterAuth,
    message,
    sources,
  }: {
    sessionId: string;
    agentId: string;
    requesterAuth: RequesterAuth;
    message: string;
    sources: (typeof turns.$inferInsert)["sources"];
  },
): Promise<number> {
  const requester = {
    requesterKind: "agent",
    requesterId: agentId,
    requesterAuth,
  };
  const [last] = await tx
    .select({ sequence: max(turns.sequence) })
    .from(turns)
    .where(eq(turns.sessionId, sessionId));
  const sequence = (last?.sequence ?? 0) + 1;
  const [turn] = await tx
    .insert(turns)
    .values({
      sessionId,
      sequence,
      message,
      status: "queued",
      createdAt: sql`clock_timestamp()`,
      actorId: null,
      ...requester,
      ...(await newTurnQueue(tx, { ...requester, sessionId })),
      sources,
      textAuthors: [],
    })
    .returning({ id: turns.id });
  if (!turn) throw new Error("Failed to insert the turn");
  await enqueueWithin(tx, { sessionId, turnId: turn.id, payload: { message } });
  return sequence;
}
