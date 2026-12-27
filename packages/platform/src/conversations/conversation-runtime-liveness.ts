import { CONVERSATION_RUNTIME_STALE_MS } from "@werft-ai/contracts";
import type { ConversationTurnQueue } from "../ports/conversation-turn-queue.ts";

/** What a runtime's row says about whether it is there, and how big it is. */
type RuntimeRow = {
  readonly id: string;
  readonly revokedAt: Date | null;
  readonly reportedAt: Date | null;
  readonly turnsAtOnce: number | null;
};

/**
 * Whether a runtime is there: it was not taken back, and it asked for a turn
 * lately or still holds a lease. A runtime whose turns all run long does not
 * ask.
 */
export function isRuntimeAlive(
  runtime: Pick<RuntimeRow, "revokedAt" | "reportedAt">,
  leasesHeld: number,
  now: Date,
): boolean {
  if (runtime.revokedAt !== null) return false;
  if (leasesHeld > 0) return true;
  return (
    runtime.reportedAt !== null &&
    now.getTime() - runtime.reportedAt.getTime() <=
      CONVERSATION_RUNTIME_STALE_MS
  );
}

/**
 * Whether a runtime ended as it should have: its token was taken back because
 * it left or its own seat enrolled again, and it holds no turn. A token that
 * was not taken back still opens the api, so its runtime has not ended,
 * whatever it last said and whoever enrolled after it.
 */
export function hasRuntimeEnded(
  runtime: Pick<RuntimeRow, "revokedAt"> & {
    readonly revokeReason: string | null;
  },
  leasesHeld: number,
): boolean {
  return (
    runtime.revokedAt !== null &&
    (runtime.revokeReason === "left" ||
      runtime.revokeReason === "reenrolled") &&
    leasesHeld === 0
  );
}

/**
 * How many turns may hold a seat of the runtimes at once while they wait for
 * an agent's budget: a quarter of the turns run at once (liveRuntimes), and
 * at least one. The seats are every agent's, so the rest stay for the agents
 * whose budget has room.
 */
export const budgetWaitSeats = (turnsAtOnce: number | null): number =>
  Math.max(1, Math.floor((turnsAtOnce ?? 0) / 4));

/** What the runtimes that are there say, all together. */
export async function liveRuntimes(deps: {
  rows: { list(): Promise<readonly RuntimeRow[]> };
  queue: Pick<ConversationTurnQueue, "heldByToken">;
  now: Date;
}): Promise<{
  runtimes: number;
  /** Null when none of them said how many it runs at once. */
  turnsAtOnce: number | null;
  /** When the latest of them asked; null when none ever did. */
  reportedAt: Date | null;
}> {
  const held = await deps.queue.heldByToken(deps.now);
  const alive = (await deps.rows.list()).filter((runtime) =>
    isRuntimeAlive(runtime, held.get(runtime.id) ?? 0, deps.now),
  );
  const said = alive.flatMap((runtime) => runtime.turnsAtOnce ?? []);
  const asked = alive.flatMap((runtime) => runtime.reportedAt?.getTime() ?? []);
  return {
    runtimes: alive.length,
    turnsAtOnce:
      said.length === 0 ? null : said.reduce((sum, turns) => sum + turns, 0),
    reportedAt: asked.length === 0 ? null : new Date(Math.max(...asked)),
  };
}
