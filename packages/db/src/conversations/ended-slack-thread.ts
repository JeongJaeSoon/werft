import { SLACK_CHANNEL_THREAD_TS } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** The Slack thread a session worked in, where its agent may still post. */
export type EndedSlackThread = {
  installation_id: string;
  binding_id: string;
  binding_kind: "public_channel" | "private_channel" | "dm";
  team_id: string;
  channel_id: string;
  thread_id: string;
  surface_ref: string;
  agent_id: string;
  /** An owner has its channel stopped. */
  stopped: boolean;
};

/**
 * The Slack thread the session's work was last in; null for one it left, as a
 * share that took it out of the thread does, and where the agent is no more.
 * A code channel's own thread is none: the thread its work came from is.
 */
export async function slackThreadOfSession(
  db: Database,
  sessionId: string,
): Promise<EndedSlackThread | null> {
  const [thread] = rowsOf<EndedSlackThread & { left: boolean }>(
    await db.execute(sql`
      SELECT l.installation_id, b.id AS binding_id,
        b.surface_kind AS binding_kind, i.team_id, l.channel_id, l.thread_id,
        l.surface_ref, l.agent_id,
        b.emergency_stopped_at IS NOT NULL AS stopped, l.revoked_at IS NOT NULL AS left
      FROM session_links l
      JOIN slack_installations i ON i.id = l.installation_id
        AND i.status = 'verified'
      JOIN surface_bindings ob ON ob.id = l.surface_binding_id
      JOIN surface_bindings b ON b.installation_id = l.installation_id
        AND b.agent_id = l.agent_id
        AND b.status = 'ready' AND b.revoked_at IS NULL
        AND CASE WHEN ob.surface_kind = 'dm' THEN b.surface_kind = 'dm'
          ELSE b.external_surface_id = l.channel_id END
      WHERE l.session_id = ${sessionId}::uuid
        AND l.thread_id NOT IN ('', ${SLACK_CHANNEL_THREAD_TS})
      ORDER BY l.created_at DESC, l.id DESC LIMIT 1`),
  );
  if (thread === undefined) return null;
  const { left, ...place } = thread;
  return left ? null : place;
}
