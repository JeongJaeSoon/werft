import type { SeenAccount } from "@werft-ai/platform";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackAccountStates } from "./schema-slack-people.ts";

/** Writes what Slack says of the accounts; which it had not said before. */
export async function recordAccountStates(
  tx: Database,
  {
    workspaceId,
    teamId,
    at,
  }: { workspaceId: string; teamId: string; at: Date },
  accounts: readonly SeenAccount[],
): Promise<SeenAccount[]> {
  const known = await tx
    .select()
    .from(slackAccountStates)
    .where(
      and(
        eq(slackAccountStates.workspaceId, workspaceId),
        eq(slackAccountStates.teamId, teamId),
        inArray(
          slackAccountStates.slackUserId,
          accounts.map((account) => account.slackUserId),
        ),
      ),
    )
    .orderBy(asc(slackAccountStates.slackUserId))
    .for("update");
  const before = new Map(known.map((row) => [row.slackUserId, row]));
  const changed = accounts.filter(({ slackUserId, deactivated }) => {
    const row = before.get(slackUserId);
    // What was read before the row's own word is older news.
    if (row && row.seenAt >= at) return false;
    return (row?.deactivated ?? false) !== deactivated;
  });
  if (changed.length > 0) {
    await tx
      .insert(slackAccountStates)
      .values(
        changed.map((account) => ({
          ...account,
          workspaceId,
          teamId,
          seenAt: at,
        })),
      )
      .onConflictDoUpdate({
        target: [
          slackAccountStates.workspaceId,
          slackAccountStates.teamId,
          slackAccountStates.slackUserId,
        ],
        set: {
          deactivated: sql`excluded.deactivated`,
          seenAt: sql`excluded.seen_at`,
        },
      });
  }
  return changed;
}
