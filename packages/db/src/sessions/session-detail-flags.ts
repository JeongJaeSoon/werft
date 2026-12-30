import { and, eq } from "drizzle-orm";
import { sessionReadsOnly } from "../github/index.ts";
import { budgetAccountRefused, sessionLimitRefused } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases } from "../schema.ts";
import { backgroundWorkOf } from "./background-stop.ts";
import { sessionCleanups } from "./schema-cleanups.ts";

/** The session detail's flags that each read on their own, in this order. */
export async function sessionDetailFlags(
  tx: Database,
  session: Parameters<typeof backgroundWorkOf>[1] & {
    agentReleaseId: string | null;
  },
) {
  return {
    background_work: await backgroundWorkOf(tx, session),
    budget_account_refused: await budgetAccountRefused(tx, session.id),
    session_limit_refused: await sessionLimitRefused(tx, session.id),
    reads_only: await readsOnly(tx, session),
    deleted_after: await deletedAfter(tx, session.id),
  };
}

/** When the cleanup, having told the session, deletes it if left unused. */
async function deletedAfter(
  tx: Database,
  sessionId: string,
): Promise<string | null> {
  const [told] = await tx
    .select({ at: sessionCleanups.deleteAfter })
    .from(sessionCleanups)
    .where(
      and(
        eq(sessionCleanups.sessionId, sessionId),
        eq(sessionCleanups.state, "notified"),
      ),
    )
    .limit(1);
  return told?.at?.toISOString() ?? null;
}

async function readsOnly(
  tx: Database,
  session: { id: string; agentReleaseId: string | null },
): Promise<boolean> {
  if (session.agentReleaseId === null) return false;
  const [release] = await tx
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, session.agentReleaseId))
    .limit(1);
  return (
    release !== undefined &&
    (await sessionReadsOnly(tx, {
      sessionId: session.id,
      agentId: release.agentId,
    }))
  );
}
