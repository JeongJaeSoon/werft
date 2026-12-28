import { SLACK_MEMBER_CACHE_TTL_MS } from "@werft-ai/contracts";
import type { ChannelMemberStore } from "@werft-ai/platform";
import { and, desc, eq, sql } from "drizzle-orm";
import { hastenLinesIn } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import {
  agentIdentities,
  linkedAccounts,
  slackChannelMemberCache,
  slackInstallations,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { forgetMemberCheckFailure } from "./slack-member-checks.ts";

/**
 * How long a void is kept, and so how long a read from Slack may take and
 * still be kept: a read that began within it can see every void since.
 * Longer than reading a channel of a million people at Slack's pace.
 */
export const SLACK_MEMBER_READ_SPAN_MS = 60 * 60_000;

const TTL = sql`make_interval(secs => ${SLACK_MEMBER_CACHE_TTL_MS / 1000})`;
const READ_SPAN = sql`make_interval(secs => ${SLACK_MEMBER_READ_SPAN_MS / 1000})`;
const cache = slackChannelMemberCache;

/** The agent's live Slack install, the newest of several; null with none. */
export async function liveSlackInstallOf(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<{ installationId: string; teamId: string } | null> {
  const [install] = await db
    .select({
      installationId: agentIdentities.installationId,
      teamId: slackInstallations.teamId,
    })
    .from(agentIdentities)
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, agentIdentities.installationId),
    )
    .where(
      and(
        eq(agentIdentities.workspaceId, workspaceId.toLowerCase()),
        eq(agentIdentities.agentId, agentId.toLowerCase()),
        eq(agentIdentities.status, "active"),
        eq(slackInstallations.status, "verified"),
      ),
    )
    .orderBy(desc(agentIdentities.createdAt), desc(agentIdentities.id))
    .limit(1);
  return install ?? null;
}

export function createPostgresChannelMemberStore(
  db: Database,
): ChannelMemberStore {
  return {
    async subject(input) {
      const workspaceId = input.workspaceId.toLowerCase();
      const install = await liveSlackInstallOf(db, workspaceId, input.agentId);
      if (!install) return null;
      const [link] = await db
        .select({ slackUserId: linkedAccounts.externalUserId })
        .from(linkedAccounts)
        .where(
          and(
            eq(linkedAccounts.workspaceId, workspaceId),
            eq(linkedAccounts.userId, input.userId.toLowerCase()),
            eq(linkedAccounts.provider, "slack"),
            eq(linkedAccounts.externalTenant, install.teamId),
            eq(linkedAccounts.status, "active"),
          ),
        )
        .limit(1);
      return link
        ? {
            installationId: install.installationId,
            slackUserId: link.slackUserId,
          }
        : null;
    },

    async cached(installationId, channelId) {
      const [row] = rowsOf<{
        checked_at: Date | string;
        member_ids: string[] | null;
        fetched_at: Date | string | null;
        invalidated_at: Date | string | null;
      }>(
        // A Date holds milliseconds. Cutting the read time down to them keeps
        // it on the safe side: a read in the same millisecond as a void or a
        // verify is refused by remember(), never kept stale.
        await db.execute(sql`
          SELECT date_trunc('milliseconds', statement_timestamp()) AS checked_at,
            CASE WHEN entry.fresh THEN entry.member_ids END AS member_ids,
            CASE WHEN entry.fresh THEN entry.fetched_at END AS fetched_at,
            entry.invalidated_at
          FROM (SELECT 1) one LEFT JOIN (
            SELECT member_ids, fetched_at, invalidated_at,
              fetched_at > statement_timestamp() - ${TTL}
                AND (invalidated_at IS NULL OR invalidated_at < fetched_at) AS fresh
            FROM ${cache}
            WHERE installation_id = ${installationId}
              AND channel_id = ${channelId}
          ) entry ON true`),
      );
      if (!row) throw new Error("statement_timestamp() returned no row");
      const dateOf = (value: Date | string | null) =>
        value === null ? null : new Date(value);
      return {
        memberIds: row.member_ids,
        checkedAt: new Date(row.checked_at),
        fetchedAt: dateOf(row.fetched_at),
        voidedAt: dateOf(row.invalidated_at),
      };
    },

    async remember(installationId, channelId, memberIds, checkedAt) {
      // A void at or after the read's start wins, and so does a list kept
      // after it began; the list is stored as of now, when the read ended.
      // A read that began before the voids still kept is stale: one the
      // purge removed may have come. FOR SHARE queues behind a revoke (FOR
      // NO KEY UPDATE, then its delete of the lists) and re-reads the install
      // after it; a read that began before the install's latest verification
      // belongs to the install that was revoked.
      const at = checkedAt.toISOString();
      const [result] = rowsOf<{ fresh: boolean; kept: boolean }>(
        await db.execute(sql`
          WITH install AS (
            SELECT id FROM ${slackInstallations}
            WHERE id = ${installationId}
              AND status = 'verified'
              AND verified_at < ${at}::timestamptz
            FOR SHARE
          ),
          span AS (
            SELECT ${at}::timestamptz > statement_timestamp() - ${READ_SPAN} AS fresh
          ),
          kept AS (
            INSERT INTO ${cache} (installation_id, channel_id, member_ids, fetched_at)
            SELECT install.id, ${channelId},
              ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(memberIds)}::jsonb)),
              statement_timestamp()
            FROM install, span
            WHERE span.fresh
            ON CONFLICT (installation_id, channel_id) DO UPDATE
              SET member_ids = EXCLUDED.member_ids, fetched_at = EXCLUDED.fetched_at
              WHERE (${cache.invalidatedAt} IS NULL OR ${cache.invalidatedAt} < ${at}::timestamptz)
                -- Strict: of two reads that began in one millisecond, the
                -- later reply is refused rather than overwriting a newer list.
                AND (${cache.fetchedAt} IS NULL OR ${cache.fetchedAt} < ${at}::timestamptz)
            RETURNING installation_id
          )
          SELECT span.fresh, EXISTS (SELECT 1 FROM kept) AS kept FROM span`),
      );
      if (!result) throw new Error("remember returned no row");
      return result.kept ? "kept" : result.fresh ? "overtaken" : "stale";
    },

    async forget(installationId, channelId) {
      // Never before the list it voids: a list written while this waited
      // on its row is voided too.
      await db.execute(sql`
        INSERT INTO ${cache} (installation_id, channel_id, invalidated_at)
        VALUES (${installationId}, ${channelId}, statement_timestamp())
        ON CONFLICT (installation_id, channel_id) DO UPDATE
          SET member_ids = '{}',
            invalidated_at = greatest(statement_timestamp(), ${cache.fetchedAt})`);
      await hastenLinesIn(db, installationId, channelId);
    },
  };
}

/**
 * Drops an install's member lists, and why it could not read them, inside the
 * transaction that revokes it.
 */
export async function forgetInstallationMembers(
  tx: Database,
  installationId: string,
): Promise<void> {
  await tx.delete(cache).where(eq(cache.installationId, installationId));
  await forgetMemberCheckFailure(tx, installationId);
}

/**
 * Member lists past the TTL whose void, if any, is past the read span: no
 * question uses the list, and no read still going can be refused by the void.
 */
export async function purgeExpiredSlackChannelMembers(
  db: Database,
  input: { limit: number; dryRun: boolean },
): Promise<number> {
  const expired = sql`
    SELECT installation_id, channel_id FROM ${cache}
    WHERE (fetched_at IS NULL OR fetched_at < statement_timestamp() - ${TTL})
      AND (invalidated_at IS NULL OR invalidated_at < statement_timestamp() - ${READ_SPAN})
    ORDER BY greatest(fetched_at, invalidated_at)
    LIMIT ${input.limit}`;
  const result = await db.execute(
    input.dryRun
      ? expired
      : sql`DELETE FROM ${cache} WHERE (installation_id, channel_id) IN (${expired} FOR UPDATE SKIP LOCKED) RETURNING installation_id`,
  );
  return rowsOf<{ installation_id: string }>(result).length;
}
