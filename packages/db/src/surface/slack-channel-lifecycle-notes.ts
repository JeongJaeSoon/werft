import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackChannelLifecycle, slackInstallations } from "../schema.ts";

// The newest join or leave noted for the channel is a leave; a tie is the
// leave, since a join at the leave's own time cannot be told from its retry.
export async function removedByEvents(
  db: Database,
  installationId: string,
  channelId: string,
  options: { lock?: boolean } = {},
): Promise<boolean> {
  const noted = await noteOf(db, installationId, channelId, options);
  return (
    noted?.leave != null && (noted.join === null || noted.leave >= noted.join)
  );
}

// With `lock`, the record is made if missing (for an installation that
// exists) and held to the end of the transaction, so a leave being noted is
// waited for, not read past.
export async function noteOf(
  db: Database,
  installationId: string,
  channelId: string,
  { lock = false } = {},
): Promise<{ join: number | null; leave: number | null } | undefined> {
  if (lock) {
    await db.execute(sql`
      INSERT INTO ${slackChannelLifecycle} (installation_id, channel_id,
        last_event_us)
      SELECT ${installationId}::uuid, ${channelId}::text, 0
      WHERE EXISTS (SELECT 1 FROM ${slackInstallations}
        WHERE ${slackInstallations.id} = ${installationId})
      ON CONFLICT DO NOTHING`);
  }
  const query = db
    .select({
      join: slackChannelLifecycle.lastJoinUs,
      leave: slackChannelLifecycle.lastLeaveUs,
    })
    .from(slackChannelLifecycle)
    .where(
      and(
        eq(slackChannelLifecycle.installationId, installationId),
        eq(slackChannelLifecycle.channelId, channelId),
      ),
    );
  const [noted] = lock ? await query.for("update") : await query;
  return noted;
}

// A leave with no time orders nothing (the channel's newest time stays), yet
// the bot is out: it is kept as a leave at the newest time noted, so a later
// join brings the bot back and one that ties does not.
export async function noteUntimedLeave(
  tx: Database,
  installationId: string,
  channelId: string,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO ${slackChannelLifecycle} (installation_id, channel_id,
      last_event_us, last_leave_us)
    VALUES (${installationId}, ${channelId}, 0, 0)
    ON CONFLICT (installation_id, channel_id) DO UPDATE
      SET last_leave_us = GREATEST(${slackChannelLifecycle.lastEventUs},
        COALESCE(${slackChannelLifecycle.lastJoinUs}, 0),
        COALESCE(${slackChannelLifecycle.lastLeaveUs}, 0))`);
}
