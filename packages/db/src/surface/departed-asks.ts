import { eq, sql } from "drizzle-orm";
import {
  dropFollowUpsOfPerson,
  stopConversationTurnsOfPerson,
} from "../conversations/index.ts";
import {
  disconnectWorkspaceMcpOf,
  endConnectionWaitsOfPerson,
} from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { memberships } from "../schema.ts";
import { endWaitsOfPerson } from "../waits/index.ts";
import { refuseCodeChannelsAskedBy } from "./code-channel-stops.ts";

/**
 * What a person asked for and is still open ends with their access, each as
 * its own cancel ends it, and none comes back with them; their own MCP
 * connections go. Under their sessions' locks (`holdDepartedSessions`) and
 * before any outbox row: the turn queue's lock comes between the two.
 * `workspaceId` null means every workspace the account is in.
 */
export async function endDepartedAsks(
  tx: Database,
  userId: string,
  workspaceId: string | null,
  // Handed over: exported by the sessions index, its file is loaded before the
  // access-control names it uses as it loads.
  cancelAddressRequests: (
    tx: Database,
    person: { workspaceId: string; userId: string },
  ) => Promise<void>,
): Promise<void> {
  const places =
    workspaceId === null
      ? (
          await tx
            .select({ id: memberships.workspaceId })
            .from(memberships)
            .where(eq(memberships.userId, userId))
            .orderBy(memberships.workspaceId)
        ).map(({ id }) => id)
      : [workspaceId];
  for (const id of places) {
    const person = { workspaceId: id, userId };
    await stopConversationTurnsOfPerson(tx, person);
    await dropFollowUpsOfPerson(tx, person);
    await endWaitsOfPerson(tx, person);
    await endConnectionWaitsOfPerson(tx, person);
    await cancelAddressRequests(tx, person);
    await refuseCodeChannelsAskedBy(tx, person);
  }
  await disconnectWorkspaceMcpOf(tx, userId, workspaceId);
}

const ID = sql`"memberships"."user_id"`;
const WS = sql`"memberships"."workspace_id"`;

/**
 * Whether the disabled person of a "memberships" row still has what a cut
 * ends. A turn told to stop is on its way out, and is not asked for: it would
 * be cut again each time until it is.
 */
export const hasDepartedLeftovers = sql`(
  EXISTS (SELECT 1 FROM web_sessions w WHERE w.user_id = ${ID}
    AND w.revoked_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM memberships o JOIN users u ON u.id = o.user_id
      WHERE o.user_id = ${ID} AND o.disabled_at IS NULL AND u.disabled_at IS NULL))
  OR EXISTS (SELECT 1 FROM api_keys k WHERE k.workspace_id = ${WS}
    AND k.kind = 'personal' AND k.created_by_user_id = ${ID}
    AND k.revoked_at IS NULL)
  OR EXISTS (SELECT 1 FROM linked_accounts l WHERE l.workspace_id = ${WS}
    AND l.user_id = ${ID} AND l.status <> 'revoked')
  OR EXISTS (SELECT 1 FROM invites i WHERE i.workspace_id = ${WS}
    AND i.invited_by = ${ID} AND i.accepted_at IS NULL
    AND i.revoked_at IS NULL AND i.expires_at > clock_timestamp())
  OR EXISTS (SELECT 1 FROM workspace_mcp_connections c
    JOIN workspace_mcp_servers s ON s.id = c.server_id
    WHERE s.workspace_id = ${WS} AND (c.subject = 'user:' || ${ID}::text
      OR c.pending_started_by_user_id = ${ID}))
  OR EXISTS (SELECT 1 FROM turns t JOIN sessions s ON s.id = t.session_id
    WHERE s.workspace_id = ${WS} AND t.status = 'queued'
      AND s.admission_state <> 'closed'
      AND t.requester_kind = 'user' AND t.requester_id = ${ID}::text)
  OR EXISTS (SELECT 1 FROM agent_waits w WHERE w.workspace_id = ${WS}
    AND w.state <> 'ended' AND w.asked_by_kind = 'user'
    AND w.asked_by_id = ${ID}::text)
  OR EXISTS (SELECT 1 FROM mcp_connection_waits cw
    JOIN workspace_mcp_servers cs ON cs.id = cw.server_id
    WHERE cs.workspace_id = ${WS} AND cw.requester_user_id = ${ID}
      AND cw.state IN ('waiting', 'going_on'))
  OR EXISTS (SELECT 1 FROM conversation_follow_ups f WHERE f.workspace_id = ${WS}
    AND f.state IN ('pending', 'held') AND f.asked_by_kind = 'user'
    AND f.asked_by_id = ${ID}::text))`;
