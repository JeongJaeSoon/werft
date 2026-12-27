import { and, eq, isNotNull } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  pullRequests,
  pushFollowUps,
  pushIntents,
  pushRequests,
  sessionPushes,
} from "../schema.ts";
import { insertPullRequestOutcome } from "./pull-requests.ts";

/**
 * Deletes the push records of a session being purged, in the caller's
 * transaction: its follow-ups, intents and requests, which hold a pull
 * request's title and body and the errors of a push. The pull requests it
 * opened stay, no longer naming the request that opened them. One with no
 * outcome yet is given it first, as the outcome fill finds a pull request by
 * that name and would not find it again. Returns the rows deleted.
 */
export async function purgeSessionPushes(
  tx: Database,
  sessionId: string,
): Promise<number> {
  const opened = await tx
    .select()
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.sessionId, sessionId),
        isNotNull(pullRequests.pushRequestId),
      ),
    );
  for (const row of opened) {
    if (
      row.ownerId === null ||
      row.repositoryId === null ||
      row.number === null ||
      row.head === null ||
      row.base === null ||
      row.receiptId === null
    ) {
      continue;
    }
    await insertPullRequestOutcome(tx, {
      ownerId: row.ownerId,
      sessionId,
      url: row.url,
      repositoryId: row.repositoryId,
      number: row.number,
      title: null,
      head: row.head,
      base: row.base,
      adopted: null,
      receiptId: row.receiptId,
      createdAt: row.createdAt ?? new Date(),
    });
  }
  await tx
    .update(pullRequests)
    .set({ pushRequestId: null })
    .where(
      and(
        eq(pullRequests.sessionId, sessionId),
        isNotNull(pullRequests.pushRequestId),
      ),
    );
  const followUps = await tx
    .delete(pushFollowUps)
    .where(eq(pushFollowUps.sessionId, sessionId))
    .returning({ id: pushFollowUps.pushRequestId });
  const intents = await tx
    .delete(pushIntents)
    .where(eq(pushIntents.sessionId, sessionId))
    .returning({ id: pushIntents.id });
  const requests = await tx
    .delete(pushRequests)
    .where(eq(pushRequests.sessionId, sessionId))
    .returning({ id: pushRequests.id });
  const pushes = await tx
    .delete(sessionPushes)
    .where(eq(sessionPushes.sessionId, sessionId))
    .returning({ id: sessionPushes.id });
  return followUps.length + intents.length + requests.length + pushes.length;
}
