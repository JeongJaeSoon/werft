// Test fixture only.
import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";

const DAY = 86_400_000;

/**
 * A Slack thread of the session (its link closed) whose topic holds an
 * ended try that kept its input unanswered until `keptUntil`. Written
 * without the rows their foreign keys name, on a database of one connection.
 */
export async function fixtureUnansweredInput(
  db: Database,
  sessionId: string,
  keptUntil: Date,
): Promise<void> {
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const installationId = randomUUID();
  const channelId = `C0${randomUUID().slice(0, 8).toUpperCase()}`;
  const threadTs = "900.000001";
  await db.execute(sql`SET session_replication_role = replica`);
  try {
    await db.execute(sql`
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
      VALUES (${installationId}::uuid, ${workspaceId}::uuid, 'A0KEEP',
        'T0KEEP')`);
    await db.execute(sql`
      INSERT INTO session_links (id, workspace_id, owner_id, session_id,
        installation_id, surface_binding_id, surface_ref, channel_id,
        thread_id, opened_by_ts, agent_id, release_id, created_at, closed_at,
        closed_reason)
      VALUES (gen_random_uuid(), ${workspaceId}::uuid, ${workspaceId},
        ${sessionId}::uuid, ${installationId}::uuid, gen_random_uuid(),
        ${`${channelId}:${threadTs}`}, ${channelId}, ${threadTs}, ${threadTs},
        ${agentId}::uuid, 'rel-keep', now() - interval '45 days',
        now() - interval '39 days', 'completed')`);
    const topicId = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_topics (id, workspace_id, agent_id,
        conversation_id, conversation_kind, slack_team_id, slack_channel_id,
        slack_thread_ts)
      VALUES (${topicId}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
        ${randomUUID()}::uuid, 'channel', 'T0KEEP', ${channelId},
        ${threadTs})`);
    const endedAt = new Date(keptUntil.getTime() - 7 * DAY);
    await db.execute(sql`
      INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
        topic_id, state, take_by, take_ms, turn_nonce, turn_ciphertext,
        input_kept_until, input_unanswered_at, outcome, ended_at)
      VALUES (${randomUUID()}::uuid, ${randomUUID()}::uuid, 1,
        ${topicId}::uuid, 'ended', ${endedAt}, 0, ${randomBytes(12)},
        ${randomBytes(32)}, ${keptUntil}, ${endedAt},
        '{"kind":"not_taken"}'::jsonb, ${endedAt})`);
  } finally {
    await db.execute(sql`SET session_replication_role = origin`);
  }
}
