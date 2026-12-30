import { type SQL, sql } from "drizzle-orm";
import { channelKindOf } from "../access-control/index.ts";

/**
 * Whether what the run `rr` of the routine `r` says is kept from `channel`:
 * the routine's channel and each one the run read, unless it is `channel` and
 * the routine's own, is to be known as public now.
 */
export const lookAroundKeptFrom = (channel: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM slack_installations ki
  CROSS JOIN LATERAL (
    SELECT r.workspace_id, ki.team_id, r.channel_id
    UNION ALL
    SELECT r.workspace_id, ki.team_id, lc.channel_id
    FROM look_around_channels lc
    WHERE lc.run_id = rr.id AND lc.state = 'read') told
  WHERE ki.id = r.installation_id
    AND (told.channel_id <> r.channel_id OR ${channel} <> r.channel_id)
    AND ${channelKindOf(sql.raw("told"))} IS DISTINCT FROM 'public_channel')`;

/** Whether outbox row `row` is a look-around run's, kept from its channel. */
export const lookAroundRowKept = (row: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM routine_runs rr JOIN routines r ON r.id = rr.routine_id
  WHERE rr.id = CASE ${row}.kind
      WHEN 'look_around_proposal' THEN (SELECT p.routine_run_id
        FROM task_proposals p
        WHERE p.id = (${row}.body ->> 'proposal_id')::uuid)
      WHEN 'look_around_post' THEN split_part(${row}.dedupe_key, ':', 2)::uuid
      END
    AND ${lookAroundKeptFrom(sql`${row}.channel_id`)})`;
