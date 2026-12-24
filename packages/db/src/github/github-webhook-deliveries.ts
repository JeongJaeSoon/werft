import { randomUUID } from "node:crypto";
import type { GitHubWebhookDeliveryStatus } from "@werft-ai/contracts";
import type { GitHubWebhookLog } from "@werft-ai/platform";
import { and, count, desc, eq, gt, isNotNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  githubWebhookDeliveries as deliveries,
  githubApps,
  githubWebhookMismatches as mismatches,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { rowsOf } from "../statement-rows.ts";

/** Mismatched requests counted per connection and hour; more write nothing. */
export const GITHUB_WEBHOOK_MISMATCHES_PER_HOUR = 50;
export const GITHUB_WEBHOOK_DELIVERIES_PER_WORKSPACE = 1000;

const PURGE_BATCH = 10_000;
const RETAINED_SINCE = sql`statement_timestamp() - interval '7 days'`;
const LAST_DAY = sql`statement_timestamp() - interval '24 hours'`;
const HOUR = sql`floor(extract(epoch FROM statement_timestamp()) / 3600)::bigint`;

export interface GitHubWebhookDeliveryStore extends GitHubWebhookLog {
  /** What arrived for each App the workspace connects, by App id. */
  statuses(
    workspaceId: string,
  ): Promise<Map<number, GitHubWebhookDeliveryStatus>>;
}

export function createPostgresGitHubWebhookDeliveryStore(
  db: Database,
): GitHubWebhookDeliveryStore {
  return {
    async received({ connections, ...delivery }) {
      await db
        .insert(deliveries)
        .values(
          connections.map((one) => ({ id: randomUUID(), ...one, ...delivery })),
        );
    },

    async mismatched(connectionIds) {
      for (const connectionId of connectionIds) {
        // The EXISTS keeps a flood past the limit to a read: a conflict
        // refused by its own WHERE would still lock the row.
        await db.execute(sql`
          INSERT INTO ${mismatches} AS m (connection_id, last_at, hours)
          SELECT ${connectionId}::uuid, statement_timestamp(),
            jsonb_build_object(${HOUR}::text, 1)
          WHERE NOT EXISTS (
            SELECT 1 FROM ${mismatches} full_hour
            WHERE full_hour.connection_id = ${connectionId}::uuid
              AND (full_hour.hours ->> ${HOUR}::text)::int >= ${GITHUB_WEBHOOK_MISMATCHES_PER_HOUR}
          )
          ON CONFLICT (connection_id) DO UPDATE SET
            last_at = excluded.last_at,
            hours = (
              SELECT coalesce(jsonb_object_agg(hour.key, hour.value), '{}'::jsonb)
              FROM jsonb_each(m.hours) hour
              WHERE hour.key::bigint > ${HOUR} - 24
            ) || jsonb_build_object(
              ${HOUR}::text, coalesce((m.hours ->> ${HOUR}::text)::int, 0) + 1
            )
          WHERE coalesce((m.hours ->> ${HOUR}::text)::int, 0) < ${GITHUB_WEBHOOK_MISMATCHES_PER_HOUR}`);
      }
    },

    async statuses(workspaceId) {
      const connected = and(
        eq(githubApps.workspaceId, workspaceId),
        notDeleted(githubApps),
      );
      const [apps, last, failed, mismatched] = await Promise.all([
        db
          .select({ id: githubApps.id, appId: githubApps.appId })
          .from(githubApps)
          .where(connected),
        db
          .selectDistinctOn([deliveries.connectionId])
          .from(deliveries)
          .where(
            and(
              eq(deliveries.workspaceId, workspaceId),
              gt(deliveries.receivedAt, RETAINED_SINCE),
            ),
          )
          .orderBy(deliveries.connectionId, desc(deliveries.receivedAt)),
        db
          .select({ connectionId: deliveries.connectionId, count: count() })
          .from(deliveries)
          .where(
            and(
              eq(deliveries.workspaceId, workspaceId),
              isNotNull(deliveries.failure),
              gt(deliveries.receivedAt, LAST_DAY),
            ),
          )
          .groupBy(deliveries.connectionId),
        db
          .select({
            connectionId: mismatches.connectionId,
            lastAt: mismatches.lastAt,
            hours: mismatches.hours,
            hour: sql<string>`${HOUR}`,
          })
          .from(mismatches)
          .innerJoin(githubApps, eq(githubApps.id, mismatches.connectionId))
          .where(and(connected, gt(mismatches.lastAt, RETAINED_SINCE))),
      ]);
      return new Map(
        apps.map(({ id, appId }) => {
          const of = (row: { connectionId: string }) => row.connectionId === id;
          const delivery = last.find(of);
          const mismatch = mismatched.find(of);
          const counts = Object.entries(mismatch?.hours ?? {}).flatMap(
            ([hour, times]) =>
              Number(hour) > Number(mismatch?.hour) - 24 ? [times] : [],
          );
          const mismatchedLast =
            mismatch !== undefined &&
            (delivery === undefined || mismatch.lastAt > delivery.receivedAt);
          const status: GitHubWebhookDeliveryStatus = {
            state:
              mismatchedLast || (delivery && delivery.failure !== null)
                ? "failing"
                : delivery
                  ? "ok"
                  : "none",
            last: delivery
              ? {
                  received_at: delivery.receivedAt.toISOString(),
                  event: delivery.event,
                  repository: delivery.repository,
                  failure: delivery.failure,
                }
              : null,
            failed_24h: failed.find(of)?.count ?? 0,
            mismatched: mismatch
              ? {
                  last_at: mismatch.lastAt.toISOString(),
                  count_24h: counts.reduce((sum, times) => sum + times, 0),
                  at_least: counts.some(
                    (times) => times >= GITHUB_WEBHOOK_MISMATCHES_PER_HOUR,
                  ),
                }
              : null,
          };
          return [appId, status];
        }),
      );
    },
  };
}

/**
 * Deletes deliveries and mismatch rows older than 7 days, and a workspace's
 * deliveries past its limit. Each connection's newest delivery and the last
 * day's failures go last, so what the console shows stays true.
 */
export async function purgeGitHubWebhookDeliveries(
  db: Database,
  { dryRun }: { dryRun: boolean },
): Promise<number> {
  const surplus = sql`
    SELECT id FROM (
      SELECT id, received_at, row_number() OVER (
        PARTITION BY workspace_id
        ORDER BY newest DESC,
          (failure IS NOT NULL AND received_at > ${LAST_DAY}) DESC,
          received_at DESC
      ) AS place
      FROM (
        SELECT *, row_number() OVER (
          PARTITION BY connection_id ORDER BY received_at DESC
        ) = 1 AS newest
        FROM ${deliveries}
      ) marked
    ) ranked
    WHERE received_at <= ${RETAINED_SINCE}
      OR place > ${GITHUB_WEBHOOK_DELIVERIES_PER_WORKSPACE}
    LIMIT ${PURGE_BATCH}`;
  if (dryRun) return rowsOf(await db.execute(surplus)).length;
  await db
    .delete(mismatches)
    .where(sql`${mismatches.lastAt} <= ${RETAINED_SINCE}`);
  return rowsOf(
    await db.execute(
      sql`DELETE FROM ${deliveries} WHERE id IN (${surplus}) RETURNING id`,
    ),
  ).length;
}
