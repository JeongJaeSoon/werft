import type { StoredSourceSet, SurfaceOutboxEntry } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox as t } from "../schema.ts";
import type { Condition } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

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

/**
 * When an answer whose send Slack did not confirm is looked up there: it may
 * still land for a while.
 */
export const ANSWER_LANDS_BY = sql`now() + interval '30 seconds'`;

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
