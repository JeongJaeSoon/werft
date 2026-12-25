import type { StoredSourceSet, SurfaceOutboxEntry } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox as t } from "../schema.ts";
import type { Condition } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

// The rate limits Slack's 429s set (slack_outbox_rate_blocks) that still
// cover row `row`: its channel's posts (a reaction: the install's reactions.add) and,
// for a progress update, which may edit, the install's chat.update.
export const rateBlocks = (row: SQL) => sql`
  SELECT b.blocked_until FROM slack_outbox_rate_blocks b
  WHERE b.installation_id = ${row}.installation_id
    AND b.scope IN (
      CASE WHEN ${row}.kind = 'reaction' THEN 'reactions.add'
        ELSE 'channel:' || ${row}.channel_id END,
      CASE WHEN ${row}.progress_key IS NOT NULL THEN 'chat.update' END)
    AND b.blocked_until > now()`;

export async function renameOutboxSources(
  tx: Database,
  sessionId: string,
  holds: Condition,
  rename: (stored: unknown) => StoredSourceSet | null,
): Promise<void> {
  const rows = rowsOf<{ id: string; sources: unknown }>(
    await tx.execute(sql`
      SELECT id::text, sources FROM slack_outbox
      WHERE session_id = ${sessionId}::uuid AND sources IS NOT NULL
        AND ${holds}
      FOR UPDATE`),
  );
  for (const row of rows) {
    await tx.execute(sql`
      UPDATE slack_outbox SET sources = ${JSON.stringify(rename(row.sources))}::jsonb
      WHERE id = ${row.id}::uuid`);
  }
}

// The outbox port names its fields for any surface; the table keeps Slack's.
// `entry` reads a row under the port's names, `rowOf` writes one back.
export const entry = {
  workspaceId: t.workspaceId,
  agentId: t.agentId,
  appId: t.slackAppId,
  installationId: t.installationId,
  kind: t.kind,
  channelId: t.channelId,
  threadTs: t.threadTs,
  surfaceUserId: t.slackUserId,
  sessionId: t.sessionId,
  sessionLinkId: t.sessionLinkId,
  body: t.body,
  dedupeKey: t.dedupeKey,
  sources: t.sources,
  sourcesTurn: t.sourcesTurn,
  inputId: t.inputId,
  correlationId: t.correlationId,
  heldForInputId: t.heldForInputId,
  progressKey: t.progressKey,
  conversationTurnId: t.conversationTurnId,
};

export const rowOf = ({
  appId,
  surfaceUserId,
  ...rest
}: SurfaceOutboxEntry) => ({
  ...rest,
  slackAppId: appId,
  slackUserId: surfaceUserId,
});
