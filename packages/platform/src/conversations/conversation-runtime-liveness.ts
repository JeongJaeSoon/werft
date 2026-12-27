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

type EnrolledRuntime = Pick<RuntimeRow, "id" | "revokedAt" | "reportedAt"> & {
  readonly enrolledVia: string | null;
  readonly createdAt: Date;
  readonly revokeReason: string | null;
};

/**
 * The runtimes that ended as they should have, by id: one that said it left,
 * one its own seat replaced, and one that went without a word but has a
 * successor. A container replaced at a stroke never says it left, and its
 * successor comes under a new hostname. Each runtime that enrolled succeeds one
 * that had ended before it, first one known to have ended, so as many silent
 * runtimes stay out of this set as there are runtimes missing.
 */
export function endedRuntimes(
  runtimes: readonly EnrolledRuntime[],
  held: ReadonlyMap<string, number>,
  now: Date,
): Set<string> {
  const ended = new Set<string>();
  const enrolled = runtimes.filter((one) => one.enrolledVia !== null);
  const over = enrolled
    .filter((one) => !isRuntimeAlive(one, held.get(one.id) ?? 0, now))
    .map((one) => ({
      one,
      at: one.revokedAt ?? one.reportedAt ?? one.createdAt,
      succeeded: false,
    }))
    .sort(
      (a, b) =>
        Number(a.one.revokedAt === null) - Number(b.one.revokedAt === null) ||
        b.at.getTime() - a.at.getTime(),
    );
  for (const { one } of over) {
    if (one.revokeReason !== "left" && one.revokeReason !== "reenrolled")
      continue;
    if ((held.get(one.id) ?? 0) === 0) ended.add(one.id);
  }
  const successors = [...enrolled].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
  );
  for (const successor of successors) {
    const before = over.find(
      ({ one, at, succeeded }) =>
        !succeeded &&
        one.id !== successor.id &&
        one.enrolledVia === successor.enrolledVia &&
        one.createdAt < successor.createdAt &&
        at <= successor.createdAt,
    );
    if (before === undefined) continue;
    before.succeeded = true;
    if (before.one.revokedAt === null) ended.add(before.one.id);
  }
  return ended;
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
