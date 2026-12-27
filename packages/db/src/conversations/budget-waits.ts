import type { ConversationTurnId } from "@werft-ai/contracts";
import { budgetWaitSeats, liveRuntimes } from "@werft-ai/platform";
import { and, eq, gt, ne, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turnsHeldByToken } from "./conversation-turn-queue.ts";
import {
  conversationTurnPermits as permits,
  conversationTurnQueue as queue,
  conversationTurns as turns,
} from "./schema.ts";
import { conversationRuntimeTokens as tokens } from "./schema-runtime-tokens.ts";

/**
 * Whether a turn whose call finds its budget held may begin to wait for it.
 * It keeps its seat of the conversation runtimes meanwhile, and the seats are
 * every agent's: one turn of an agent waits at a time, and all of them on no
 * more than `budgetWaitSeats`. Turns are let in one at a time, under a lock
 * held to the end of `tx`: take it last, and mark the permit in `tx`.
 */
export async function budgetWaitHasSeatIn(
  tx: Database,
  turn: { turnId: ConversationTurnId; agentId: string },
  now: Date,
): Promise<boolean> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('conversation_turn_permits:budget_waiting'))`,
  );
  // A turn holds a seat while it is leased, whatever its permit still says.
  const waiting = await tx
    .select({ agentId: turns.agentId })
    .from(queue)
    .innerJoin(permits, eq(permits.turnId, queue.turnId))
    .innerJoin(turns, eq(turns.id, queue.turnId))
    .where(
      and(
        eq(queue.state, "leased"),
        gt(queue.leaseExpiresAt, now),
        eq(permits.budgetWaiting, true),
        ne(queue.turnId, turn.turnId),
      ),
    );
  if (waiting.some(({ agentId }) => agentId === turn.agentId)) return false;
  // One waits however few run at once.
  if (waiting.length === 0) return true;
  const { turnsAtOnce } = await liveRuntimes({
    rows: { list: () => tx.select().from(tokens) },
    queue: { heldByToken: (at) => turnsHeldByToken(tx, at) },
    now,
  });
  return waiting.length < budgetWaitSeats(turnsAtOnce);
}
