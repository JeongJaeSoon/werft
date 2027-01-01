import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  type EndedSlackThread,
  slackThreadOfSession,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import type { HeldThread } from "../sessions/index.ts";
import { lockChannelKind } from "./channel-scope.ts";
import {
  createPostgresSessionLinkStore,
  sessionLinkReservationKey,
} from "./session-links.ts";

// A session started on the web that goes on in the Slack thread of one whose
// work ended. Its link is written with it, where a message in Slack reserves
// the thread first and fills it after.

/**
 * The Slack thread `sessionId` worked in, held until the transaction ends, so
 * that no message there takes it meanwhile, and the session that is the
 * thread's now. Before any session's row, as a link's session is attached.
 */
export async function holdEndedThread(
  tx: Database,
  sessionId: string,
): Promise<HeldThread<EndedSlackThread> | null> {
  const thread = await slackThreadOfSession(tx, sessionId);
  if (thread === null) return null;
  const { installation_id, surface_ref, team_id, channel_id } = thread;
  await lockChannelKind(tx, installation_id, channel_id);
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${sessionLinkReservationKey(installation_id.toLowerCase(), surface_ref)}, 0))`,
  );
  const links = createPostgresSessionLinkStore(tx);
  const open = await links.find(installation_id, surface_ref);
  if (open !== null && open.revokedAt !== null) return null;
  const [closed] =
    open === null
      ? await links.closedSessions(installation_id, surface_ref)
      : [];
  return {
    place: { team_id, channel_id },
    worksHere:
      open === null
        ? (closed ?? null)
        : (open.sessionId ?? (await links.openedSession(open))),
    open: open !== null,
    thread,
  };
}

/** Gives the session just written the thread held for it. */
export async function linkEndedThread(
  tx: Database,
  {
    held: { thread },
    sessionId,
    releaseId,
    userId,
  }: {
    held: HeldThread<EndedSlackThread>;
    sessionId: string;
    releaseId: string;
    userId: string | null;
  },
): Promise<void> {
  const linkId = randomUUID();
  await tx.execute(sql`
    INSERT INTO session_links (id, workspace_id, owner_id, installation_id,
      surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts,
      agent_id, release_id, created_by)
    SELECT ${linkId}::uuid, s.workspace_id, s.owner_id,
      ${thread.installation_id}::uuid, ${thread.binding_id}::uuid,
      ${thread.surface_ref}, ${thread.channel_id}, ${thread.thread_id},
      -- No post opened it.
      ${`web:${sessionId}`}, ${thread.agent_id}::uuid, ${releaseId},
      ${userId}::uuid
    FROM sessions s WHERE s.id = ${sessionId}::uuid`);
  await createPostgresSessionLinkStore(tx).attachSession(linkId, sessionId);
}
