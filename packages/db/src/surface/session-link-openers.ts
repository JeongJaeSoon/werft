// Who may still be opening the session of a thread's reserved link, and how a
// reservation nothing will fill is let go.
import type { TaskProposalId } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { lockIdempotencyScope } from "../control-shared.ts";
import {
  reopenAbandonedTaskProposal,
  turnOfTaskOpener,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  CREATE_SESSION,
  SESSIONS_RESOURCE,
  sessionMadeUnderKey,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/** How long a proposal's start holds its thread; no pass tries it again. */
const PROPOSAL_START_HOLDS = sql.raw("interval '2 minutes'");

type Reservation = {
  id: string;
  workspaceId: string;
  installationId: string;
  channelId: string;
  agentId: string;
  openedByTs: string;
};

/**
 * Deletes the link unless its session was made. Taken under the lock that
 * session's creation holds, which makes none for a link that is gone, so the
 * two never leave a session with no thread. False when the session was made.
 */
export async function releaseReservation(
  tx: Database,
  link: Pick<Reservation, "id" | "workspaceId" | "openedByTs">,
  also: () => Promise<unknown> = async () => {},
): Promise<boolean> {
  await lockIdempotencyScope(tx, {
    principal: link.workspaceId,
    actor: null,
    requestId: null,
    operation: CREATE_SESSION,
    resource: SESSIONS_RESOURCE,
    key: link.id,
  });
  const made = await sessionMadeUnderKey(tx, {
    principal: link.workspaceId,
    key: link.id,
  });
  if (made !== null) return false;
  await tx.execute(sql`
    DELETE FROM session_links
    WHERE id = ${link.id}::uuid AND session_id IS NULL
      AND opened_by_ts = ${link.openedByTs}`);
  await also();
  return true;
}

/**
 * Whether the task the link was reserved for has ended with no session, is
 * marked not to begin (`markWorkLate`), or was given up by an emergency stop.
 * Holds its turn's row, which a give-up takes for
 * update before it lets the link go; for its key alone, so an emergency stop,
 * which holds what a start waits for next, marks the turn with no wait.
 */
export async function linkTaskEnded(
  tx: Database,
  linkId: string,
): Promise<boolean> {
  const [link] = rowsOf<{ opened_by_ts: string }>(
    await tx.execute(sql`
      SELECT opened_by_ts FROM session_links WHERE id = ${linkId}::uuid`),
  );
  const woken = link === undefined ? null : turnOfTaskOpener(link.opened_by_ts);
  const state = sql`t.task_effect AS effect, (t.given_up_at IS NOT NULL
        OR t.task_refused IS NOT DISTINCT FROM 'late') AS stopped`;
  const turns = rowsOf<{ effect: string | null; stopped: boolean }>(
    await tx.execute(
      woken !== null
        ? sql`
      SELECT ${state} FROM conversation_turns t
      WHERE t.id = ${woken}::uuid FOR KEY SHARE OF t`
        : sql`
      SELECT ${state} FROM session_links l
      JOIN slack_installations i ON i.id = l.installation_id
      JOIN conversation_engagements e
        ON e.workspace_id = l.workspace_id AND e.team_id = i.team_id
          AND e.channel_id = l.channel_id AND e.ts = l.opened_by_ts
          AND e.kind = 'mention'
      JOIN conversation_turns t ON t.id = e.conversation_turn_id
        AND t.slack_installation_id = l.installation_id
        AND t.origin = 'm2' AND t.decision = 'spawn_task'
      WHERE l.id = ${linkId}::uuid
      FOR KEY SHARE OF t`,
    ),
  );
  return turns.some(
    ({ effect, stopped }) =>
      effect !== "opened" && (effect !== null || stopped),
  );
}

const any = async (db: Database, query: SQL) =>
  rowsOf(await db.execute(query)).length > 0;

/** Whether `releaseReservation` took the link away. */
export const reservationReleased = async (tx: Database, linkId: string) =>
  !(await any(tx, sql`SELECT 1 FROM session_links WHERE id = ${linkId}::uuid`));

/**
 * `held` while what reserved the link may still make its session: a mention
 * turn's or a woken turn's task not yet settled, a routine's open run, a
 * proposal just started.
 * A proposal's start that gave out is let go here, the proposal open again
 * (`released`); any other is `free` for the next message.
 */
export async function reservationHold(
  db: Database,
  link: Reservation,
): Promise<"held" | "released" | "free"> {
  const opening = sql`SELECT 1 FROM conversation_turns t
      JOIN conversation_engagements e
        ON e.conversation_turn_id = t.id AND e.kind = 'mention'
      WHERE t.origin = 'm2' AND t.decision = 'spawn_task'
        AND t.task_effect IS NULL
        AND t.slack_installation_id = ${link.installationId}::uuid
        -- The engagement's index, in its column order.
        AND e.workspace_id = ${link.workspaceId}::uuid
        AND e.team_id = (SELECT i.team_id FROM slack_installations i
          WHERE i.id = ${link.installationId}::uuid)
        AND e.channel_id = ${link.channelId} AND e.ts = ${link.openedByTs}
    UNION ALL
    SELECT 1 FROM conversation_turns t
      WHERE t.id = ${turnOfTaskOpener(link.openedByTs)}::uuid
        AND t.decision = 'spawn_task' AND t.task_effect IS NULL
    UNION ALL
    SELECT 1 FROM routine_runs r JOIN routines rt ON rt.id = r.routine_id
      WHERE r.state = 'open' AND r.notice_ts = ${link.openedByTs}
        AND rt.installation_id = ${link.installationId}::uuid
        AND rt.channel_id = ${link.channelId}`;
  if (await any(db, opening)) return "held";
  const [proposal] = rowsOf<{ id: TaskProposalId; holds: boolean }>(
    await db.execute(sql`
      SELECT p.id, p.started_at > now() - ${PROPOSAL_START_HOLDS} AS holds
      FROM task_proposals p
      LEFT JOIN conversation_topics tp ON tp.id = p.topic_id
      WHERE p.agent_id = ${link.agentId}::uuid AND p.state = 'started'
        AND p.started_session_id IS NULL
        AND (p.source_ts = ${link.openedByTs}
          OR p.start_post_ts = ${link.openedByTs})
        AND (tp.id IS NULL OR tp.slack_channel_id = ${link.channelId})`),
  );
  if (proposal === undefined) return "free";
  if (proposal.holds) return "held";
  const released = await db.transaction((tx) =>
    releaseReservation(tx, link, () =>
      reopenAbandonedTaskProposal(tx, proposal.id),
    ),
  );
  // Its session was made meanwhile: it is the thread's, read by the next look.
  return released ? "released" : "held";
}
