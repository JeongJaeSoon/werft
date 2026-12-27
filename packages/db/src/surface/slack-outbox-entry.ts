import {
  slackOutboxDmThreadRefused,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type StoredSourceSet,
  SURFACE_ROW_ERROR_CODE,
  type SurfaceOutboxEntry,
  type SurfaceOutboxRow,
  type SurfaceWorkReportDue,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox as t } from "../schema.ts";
import { type Condition, messageStartsOver } from "../sessions/index.ts";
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

/**
 * Whether `row` would stand at a DM's top, where it may not. A row held for a
 * web input's post takes that post's thread later; one given up on goes
 * nowhere.
 */
export const lacksDmThread = (row: SurfaceOutboxRow) =>
  row.heldForInputId == null && !row.givenUp && slackOutboxDmThreadRefused(row);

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
  givenUp,
  dueInMs,
  ...rest
}: SurfaceOutboxEntry) => ({
  ...rest,
  ...(dueInMs !== undefined && {
    nextAttemptAt: sql`now() + ${dueInMs} * interval '1 millisecond'`,
  }),
  ...(givenUp && {
    status: "failed" as const,
    errorCode: SURFACE_ROW_ERROR_CODE,
  }),
  slackAppId: appId,
  slackUserId: surfaceUserId,
});

export type WorkReportRow = {
  session_link_id: string;
  session_id: string;
  workspace_id: string;
  agent_id: string;
  slack_app_id: string;
  installation_id: string;
  channel_id: string;
  thread_ts: string;
  locale: UserLocale | null;
  requester_slack_user_id: string | null;
  report: SurfaceWorkReportDue["report"];
  turn_id: number | null;
  round: number | null;
};

/** The work reports due, each stop its next message starts over from as one. */
export async function workReportsOf(
  db: Database,
  rows: readonly WorkReportRow[],
): Promise<SurfaceWorkReportDue[]> {
  const reports: SurfaceWorkReportDue[] = [];
  for (const row of rows) {
    reports.push({
      sessionLinkId: row.session_link_id,
      sessionId: row.session_id,
      workspaceId: row.workspace_id,
      agentId: row.agent_id,
      slackAppId: row.slack_app_id,
      installationId: row.installation_id,
      channelId: row.channel_id,
      threadTs: row.thread_ts,
      locale: row.locale,
      requesterSlackUserId: row.requester_slack_user_id,
      report:
        row.report === "recovery" &&
        (await messageStartsOver(db, row.session_id)) !== null
          ? "unanswered"
          : row.report,
      turnId: row.turn_id === null ? null : Number(row.turn_id),
      round: row.round === null ? null : Number(row.round),
    });
  }
  return reports;
}
