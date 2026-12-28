import type { StructuredLogger } from "@werft-ai/observability";
import { SESSION_SIGNALS, type SessionSignalCounts } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { sessionSignalWindows } from "../schema.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

/** How long a session's window lasts from the first signal in it. */
export const SIGNAL_WINDOW_MINUTES = 10;

/** How many signals of one window, all kinds together, tell the owners. */
export const SIGNALS_TOLD_AT = 10;

/** Who writes the message to the owners, and where a count that fails is said. */
export type SignalTelling = {
  notices: Pick<SessionThreadNotices, "enqueueSignalDms">;
  logger?: Pick<StructuredLogger, "warn"> | undefined;
};

const totalOf = (counts: SessionSignalCounts) =>
  SESSION_SIGNALS.reduce((sum, signal) => sum + counts[signal], 0);

/**
 * Adds what just came to the session's window, or starts a new one once the
 * last has ended, and has the agent's managers told as the window's sum reaches
 * `SIGNALS_TOLD_AT`: once a window, as only one write carries it past.
 *
 * In the transaction that keeps the signal itself, so a replay that keeps
 * nothing adds nothing. A savepoint of its own: a count or a message that
 * fails is taken back whole and never fails what it tells of.
 */
export async function noteSessionSignals(
  tx: Database,
  { notices, logger }: SignalTelling,
  sessionId: string,
  came: Partial<SessionSignalCounts>,
): Promise<void> {
  const added = { egress: 0, refused: 0, masked: 0, ...came };
  if (totalOf(added) === 0) return;
  const over = sql`${sessionSignalWindows.openedAt} + make_interval(mins => ${SIGNAL_WINDOW_MINUTES}::int) <= excluded.opened_at`;
  const counted = (signal: (typeof SESSION_SIGNALS)[number]) =>
    sql`CASE WHEN ${over} THEN 0 ELSE ${sessionSignalWindows[signal]} END + ${sql.raw(`excluded.${signal}`)}`;
  try {
    await tx.transaction(async (saved) => {
      const [window] = await saved
        .insert(sessionSignalWindows)
        .values({ sessionId, openedAt: DB_NOW, ...added })
        .onConflictDoUpdate({
          target: sessionSignalWindows.sessionId,
          set: {
            openedAt: sql`CASE WHEN ${over} THEN excluded.opened_at ELSE ${sessionSignalWindows.openedAt} END`,
            egress: counted("egress"),
            refused: counted("refused"),
            masked: counted("masked"),
          },
        })
        .returning();
      if (window === undefined) return;
      const total = totalOf(window);
      if (total < SIGNALS_TOLD_AT) return;
      if (total - totalOf(added) >= SIGNALS_TOLD_AT) return;
      await notices.enqueueSignalDms(saved, window);
    });
  } catch (error) {
    logger?.warn("Session signals not counted", {
      session_id: sessionId,
      // The name only: a driver's message can carry a statement's values.
      error: error instanceof Error ? error.name : "unknown",
    });
  }
}
