import {
  type QueueOwnerKey,
  type QueueSourceKey,
  queueKeysOf,
} from "@werft-ai/contracts/queue-keys";
import { eq, sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";

type Requester = {
  requesterKind?: string | null;
  requesterId?: string | null;
  requesterAuth?: unknown;
};

/**
 * The line a new turn joins: whose share it counts against and which of
 * their lines it waits in, as `queueKeysOf` reads its requester, from now.
 * The session row must exist: its agent decides for what no person and no
 * agent key asked.
 */
export async function newTurnQueue(
  tx: Database,
  input: Requester & { sessionId: string },
) {
  const [session] = await tx
    .select({ agentId: agentIdOfRelease(sessions.agentReleaseId) })
    .from(sessions)
    .where(eq(sessions.id, input.sessionId));
  const keys = queueKeysOf({
    requesterKind: input.requesterKind ?? null,
    requesterId: input.requesterId ?? null,
    requesterAuth: input.requesterAuth ?? null,
    sessionId: input.sessionId,
    sessionAgentId: session?.agentId ?? null,
  });
  return {
    queueOwner: keys.owner,
    queueSource: keys.source,
    queueSince: sql<Date>`clock_timestamp()`,
  };
}

/**
 * A turn that goes on with another's work keeps that turn's owner and
 * source, and joins the line now. One stored before they were kept has them
 * read from its requester.
 */
export async function carriedTurnQueue(
  tx: Database,
  sessionId: string,
  from: Requester & {
    queueOwner: QueueOwnerKey | null;
    queueSource: QueueSourceKey | null;
  },
) {
  return from.queueOwner === null || from.queueSource === null
    ? newTurnQueue(tx, { ...from, sessionId })
    : {
        queueOwner: from.queueOwner,
        queueSource: from.queueSource,
        queueSince: sql<Date>`clock_timestamp()`,
      };
}

/**
 * How a turn's place in line is read. A turn with none stored, from before
 * they were kept or from a release that does not write them, is its
 * session's own, from chat, in line since it was created: it neither takes
 * from another owner's share nor is bundled with one.
 */
export const turnQueueRead = {
  owner: sql<QueueOwnerKey>`COALESCE(${turns.queueOwner}, 'session:' || ${turns.sessionId})`,
  source: sql<QueueSourceKey>`COALESCE(${turns.queueSource}, 'chat')`,
  since: sql<Date>`COALESCE(${turns.queueSince}, ${turns.createdAt})`.mapWith(
    turns.createdAt,
  ),
};
