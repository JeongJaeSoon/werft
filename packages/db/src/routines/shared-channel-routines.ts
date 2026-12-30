import type { RoutinePausedReason } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import type { StoredPausedReason } from "./schema.ts";

// Routines that post in a channel stop when another organization comes to
// share it: a manager of the agent reads what each says there, and turns on
// the ones they want.

/** Why a routine is paused, as it is stored (`ROUTINE_PAUSED_REASON_VALUES`). */
export type StoredPause = {
  paused_reason: StoredPausedReason | null;
  channel_shared_at: Date | string | null;
  resumed_at: Date | string | null;
};

/** Why it is, as it is told: a share since it was last turned on, or as stored. */
export function pausedReasonOf(row: StoredPause): RoutinePausedReason | null {
  const { paused_reason: stored, channel_shared_at: shared } = row;
  return stored === "person" &&
    shared !== null &&
    new Date(shared) > new Date(row.resumed_at ?? 0)
    ? "channel_shared"
    : stored;
}

type Channel = { agentId: string; channelId: string };

/** An updates routine rests while others are in the channel, and stays on. */
const onIn = ({ agentId, channelId }: Channel) =>
  sql`agent_id = ${agentId}::uuid AND channel_id = ${channelId}
    AND state = 'on' AND updates_repository_id IS NULL`;

/** Holds them before the channel's row, in the order a run takes them. */
export async function lockRoutinesOfChannel(
  tx: Database,
  channel: Channel,
): Promise<void> {
  await tx.execute(
    sql`SELECT id FROM routines WHERE ${onIn(channel)} ORDER BY id FOR UPDATE`,
  );
}

/** Stops them (`ROUTINE_PAUSED_REASON_VALUES`); answers how many. */
export async function pauseRoutinesOfChannel(
  tx: Database,
  channel: Channel,
): Promise<number> {
  return rowsOf(
    await tx.execute(sql`
      UPDATE routines SET state = 'paused', paused_reason = 'person',
        channel_shared_at = ${DB_NOW}
      WHERE ${onIn(channel)} RETURNING id`),
  ).length;
}
