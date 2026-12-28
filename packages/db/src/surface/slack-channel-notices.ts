import { randomUUID } from "node:crypto";
import {
  SLACK_NOTICE_VERSIONS,
  type SlackNoticeVersion,
  type SlackNoticeVersionEntry,
  slackChannelNowPublicText,
  slackNoticeWindow,
} from "@werft-ai/contracts";
import {
  CHANNEL_INTRODUCTION_POSTING,
  type ChannelScopeChange,
  type ChannelScopePlan,
  type ChannelSessionPlace,
  type SurfaceChannelNoticeTarget,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import { workspaceStoppedOf } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { heardListen } from "./dm-rows.ts";
import {
  slackApps,
  slackInstallations,
  slackOutbox,
  surfaceBindings,
} from "./schema.ts";

/**
 * Tells a channel that turned public, in the move's transaction, that its
 * sessions are now seen more widely: one line per agent, channel and the
 * event or run that widened them, only while the channel's binding is ready.
 * True when a line was queued.
 */
export async function tellChannelNowPublic(
  tx: Database,
  place: ChannelSessionPlace,
  binding: { id: string } | null,
  plan: ChannelScopePlan,
  change: ChannelScopeChange | undefined,
): Promise<boolean> {
  const widened = plan.moves.filter((move) => move.to === "workspace").length;
  if (widened === 0 || change === undefined || binding === null) {
    return false;
  }
  const [to] = await tx
    .select({
      workspaceId: surfaceBindings.workspaceId,
      agentId: surfaceBindings.agentId,
      slackAppId: slackApps.id,
      installationId: slackInstallations.id,
    })
    .from(surfaceBindings)
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, surfaceBindings.installationId),
    )
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .where(
      and(
        eq(surfaceBindings.id, binding.id),
        eq(surfaceBindings.agentId, place.agentId.toLowerCase()),
        eq(surfaceBindings.status, "ready"),
        isNull(surfaceBindings.revokedAt),
      ),
    );
  if (!to) return false;
  const ref =
    "event_id" in change.ref ? change.ref.event_id : change.ref.run_id;
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      ...to,
      ...surfaceOutboxSaid({
        kind: "channel_scope_notice",
        body: {
          tells: "channelNowPublic",
          text: slackChannelNowPublicText(widened),
          locale: "ko",
        },
      }),
      channelId: place.channelId,
      threadTs: "",
      slackUserId: null,
      sessionId: null,
      sessionLinkId: null,
      dedupeKey: `channel-public:${to.agentId}:${place.teamId}:${place.channelId}:${ref}`,
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (!row) return false;
  await wakeSlack(tx, "outbox");
  return true;
}

/**
 * How many rows one (agent, channel, version) may take. A row that failed
 * never reached Slack, so the channel was not told and the next pass tries
 * again under the next key, up to this many in all. A row whose channel is
 * not read for now is held instead, so only Slack's refusals and rows that
 * can never go (a revoked install, a deleted app) count.
 */
export const SLACK_CHANNEL_NOTICE_ATTEMPTS = 5;

// The binding `b` of the agent `a`, through its live identity `ai`, its
// install `i` and app `sa`.
const LISTENING_FROM = sql`surface_bindings b
  JOIN agents a ON a.id = b.agent_id AND a.workspace_id = b.workspace_id
  JOIN agent_identities ai ON ai.installation_id = b.installation_id
    AND ai.agent_id = b.agent_id AND ai.status = 'active'
  JOIN slack_installations i ON i.id = b.installation_id
  JOIN slack_apps sa ON sa.app_id = i.app_id`;

// `stillListened`'s reading of every message, with the bot in the channel,
// the channel neither archived nor deleted, the app and install live, no
// emergency stop, and the agent's first day begun.
const LISTENS_TO_EVERY_MESSAGE = sql`b.surface = 'slack' AND b.status = 'ready'
  AND b.mode = 'on' AND ${heardListen("b")} = 'free' AND NOT b.external_shared
  AND b.revoked_at IS NULL AND b.membership = 'joined'
  AND b.external_surface_id IS NOT NULL AND b.surface_kind <> 'dm'
  AND a.status = 'active' AND a.deleted_at IS NULL
  AND NOT ${workspaceStoppedOf(sql`b.workspace_id`)}
  AND a.conversation_rollout IN ('shadow', 'on')
  AND NOT a.conversation_shadow_awaits_invite
  AND i.status <> 'revoked' AND sa.state <> 'deleted'
  AND NOT EXISTS (
    SELECT 1 FROM conversations c
    WHERE c.agent_id = b.agent_id AND c.kind = 'channel'
      AND c.team_id = i.team_id AND c.channel_id = b.external_surface_id
      AND c.channel_state <> 'active')
  AND NOT EXISTS (
    SELECT 1 FROM code_channels cc
    WHERE cc.installation_id = b.installation_id
      AND cc.channel_id = b.external_surface_id)`;

/**
 * Whether the channel of a `channel_notice` outbox row (alias `row`) is still
 * one its agent reads every message of. A row
 * whose channel is not is held, unsent, and goes once the channel is again:
 * it was never told.
 */
export function channelNoticeListening(
  row: SQL,
  versions: readonly SlackNoticeVersionEntry[] = SLACK_NOTICE_VERSIONS,
): SQL {
  const window = slackNoticeWindow(versions);
  if (window === null) return sql`false`;
  return sql`EXISTS (
    SELECT 1 FROM ${LISTENING_FROM}
    WHERE b.agent_id = ${row}.agent_id
      AND b.installation_id = ${row}.installation_id
      AND b.external_surface_id = ${row}.channel_id
      AND ${LISTENS_TO_EVERY_MESSAGE})`;
}

/**
 * Whether a `channel_notice` row (alias `row`) is of the version the notice
 * asks for now. One of an older version is never sent: the channel is told
 * under the current one instead.
 */
export function channelNoticeCurrent(
  row: SQL,
  versions: readonly SlackNoticeVersionEntry[] = SLACK_NOTICE_VERSIONS,
): SQL {
  const window = slackNoticeWindow(versions);
  if (window === null) return sql`false`;
  // The version is the key's fifth part (slackChannelNoticeDedupeKey).
  return sql`split_part(${row}.dedupe_key, ':', 5) = ${String(window.oldestCounted)}`;
}

/**
 * Whether the channel's introduction tells it instead, while introductions
 * are posted: one waiting for its turn holds the notice back, and one posted
 * or going out, or a greeting given, carries the notice's line at its end.
 * One closed with nothing posted leaves the notice to go on its own.
 */
const toldByIntroduction = (posting: "record" | "on") =>
  posting === "on"
    ? sql`EXISTS (SELECT 1 FROM channel_introductions ci
        WHERE ci.installation_id = b.installation_id
          AND ci.channel_id = b.external_surface_id
          AND ci.state IN ('queued', 'turn_queued', 'posting', 'posted', 'greeted'))`
    : sql`false`;

/**
 * Whether the channel of the agent's binding is owed its notice now: it reads
 * every message of it and was told under no key of the latest version. Read
 * as an introduction's post is written, which then carries the line.
 */
export async function slackChannelNoticeOwed(
  tx: Database,
  place: { agentId: string; installationId: string; channelId: string },
  versions: readonly SlackNoticeVersionEntry[] = SLACK_NOTICE_VERSIONS,
): Promise<boolean> {
  const window = slackNoticeWindow(versions);
  if (window === null) return false;
  const prefix = sql`'channel-notice:' || b.agent_id || ':' || i.team_id || ':' || b.external_surface_id || ':' || ${window.oldestCounted}::int`;
  const [row] = rowsOf<{ owed: boolean }>(
    await tx.execute(sql`
      SELECT NOT EXISTS (
        SELECT 1 FROM slack_outbox o
        WHERE (o.dedupe_key = ${prefix} OR o.dedupe_key LIKE ${prefix} || ':%')
          AND (o.status <> 'failed' OR o.error_code = 'missing_ts')) AS owed
      FROM ${LISTENING_FROM}
      WHERE ${LISTENS_TO_EVERY_MESSAGE}
        AND b.agent_id = ${place.agentId}::uuid
        AND b.installation_id = ${place.installationId}::uuid
        AND b.external_surface_id = ${place.channelId}`),
  );
  return row?.owed === true;
}

/**
 * Channels whose every message the agent now reads that were not told so
 * under the latest notice version that asked for approval, oldest binding
 * first, at most `limit`. A channel its introduction tells instead is not
 * among them (`toldByIntroduction`). Whichever condition
 * turned true last, the next pass finds the channel, so joining, listening
 * `free` and raising the switch all lead here. A row pending (held
 * included), being sent, sent or of unknown outcome counts as told, and so
 * does one Slack took without naming its post (`missing_ts`). Any other that
 * failed never reached Slack: the channel is tried again under the next key
 * (`attempt`), up to `SLACK_CHANNEL_NOTICE_ATTEMPTS` rows.
 */
export async function unnoticedSlackChannels(
  db: Database,
  options: {
    limit: number;
    versions?: readonly SlackNoticeVersionEntry[];
    introductions?: "record" | "on";
  },
): Promise<SurfaceChannelNoticeTarget[]> {
  const window = slackNoticeWindow(options.versions ?? SLACK_NOTICE_VERSIONS);
  if (window === null) return [];
  // The keys the adapter's slackChannelNoticeDedupeKey makes, spelled in SQL.
  const base = sql`'channel-notice:' || b.agent_id || ':' || i.team_id || ':' || b.external_surface_id || ':' || ${window.oldestCounted}::int`;
  const keys = sql`ARRAY(
    SELECT ${base} || CASE WHEN n = 0 THEN '' ELSE ':' || n END
    FROM generate_series(0, ${SLACK_CHANNEL_NOTICE_ATTEMPTS - 1}::int) n)`;
  const rows = rowsOf<Omit<SurfaceChannelNoticeTarget, "noticeVersion">>(
    await db.execute(sql`
      SELECT * FROM (
        SELECT b.workspace_id AS "workspaceId", b.agent_id AS "agentId",
          sa.id AS "slackAppId", b.installation_id AS "installationId",
          i.team_id AS "teamId", b.external_surface_id AS "channelId",
          b.created_at, b.id,
          (SELECT count(*)::int FROM slack_outbox o
            WHERE o.dedupe_key = ANY(${keys})) AS attempt,
          EXISTS (
            SELECT 1 FROM slack_outbox o
            WHERE o.dedupe_key = ANY(${keys})
              AND (o.status <> 'failed' OR o.error_code = 'missing_ts')) AS told
        FROM ${LISTENING_FROM}
        WHERE ${LISTENS_TO_EVERY_MESSAGE}
          AND NOT ${toldByIntroduction(
            options.introductions ?? CHANNEL_INTRODUCTION_POSTING,
          )}
      ) due
      WHERE NOT due.told AND due.attempt < ${SLACK_CHANNEL_NOTICE_ATTEMPTS}::int
      ORDER BY due.created_at, due.id
      LIMIT ${options.limit}`),
  );
  const noticeVersion: SlackNoticeVersion = window.oldestCounted;
  return rows.map((row) => ({
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    slackAppId: row.slackAppId,
    installationId: row.installationId,
    teamId: row.teamId,
    channelId: row.channelId,
    attempt: row.attempt,
    noticeVersion,
  }));
}
