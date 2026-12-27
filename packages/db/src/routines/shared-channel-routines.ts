import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// Routines that post in a channel stop when another organization comes to
// share it: an admin of the agent reads what each says there, and turns on
// the ones they want.

type Channel = { agentId: string; channelId: string };

const onIn = ({ agentId, channelId }: Channel) =>
  sql`agent_id = ${agentId}::uuid AND channel_id = ${channelId} AND state = 'on'`;

/** Holds them before the channel's row, in the order a run takes them. */
export async function lockRoutinesOfChannel(
  tx: Database,
  channel: Channel,
): Promise<void> {
  await tx.execute(
    sql`SELECT id FROM routines WHERE ${onIn(channel)} ORDER BY id FOR UPDATE`,
  );
}

/** Stops them; answers how many. */
export async function pauseRoutinesOfChannel(
  tx: Database,
  channel: Channel,
): Promise<number> {
  return rowsOf(
    await tx.execute(sql`
      UPDATE routines SET state = 'paused', paused_reason = 'channel_shared'
      WHERE ${onIn(channel)} RETURNING id`),
  ).length;
}
