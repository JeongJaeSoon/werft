import { type SQL, sql } from "drizzle-orm";

// Where what a look-around run says goes up, and what it read. Over the run
// `rr` and its routine `r`.

/**
 * Whether the run `rr` of the routine `r` watched a channel other than the
 * routine's own: what it says is kept from guests, and goes up in the agent's
 * home channel alone.
 */
export const watchedOtherChannels = sql`EXISTS (
  SELECT 1 FROM look_around_channels lc
  WHERE lc.run_id = rr.id AND lc.channel_id <> r.channel_id)`;

/** The channels the run `rr` read, by id and name, in id order. */
export const lookedAtChannels = sql`(
  SELECT coalesce(json_agg(json_build_object(
      'id', lc.channel_id, 'name', lc.channel_name)
    ORDER BY lc.channel_id), '[]'::json)
  FROM look_around_channels lc
  WHERE lc.run_id = rr.id AND lc.state = 'read')`;

/** The agent's home channel in the routine `r`'s install. */
export const homeOf = (more: SQL = sql``) => sql`(
  SELECT h.external_surface_id FROM surface_bindings h
  WHERE h.agent_id = r.agent_id AND h.installation_id = r.installation_id
    AND h.surface = 'slack' AND h.home AND h.status = 'ready'
    AND h.revoked_at IS NULL ${more})`;
/** That home channel, while the agent is not turned off there. */
export const liveHome = homeOf(sql`AND h.mode <> 'off'`);

/**
 * The channel the look-around proposal `p` is of: its card's, else its run's
 * post's, else the one it would go to.
 */
export const lookAroundChannel = sql`coalesce(
  (SELECT o.channel_id FROM slack_outbox o
    WHERE o.dedupe_key = 'look_around_proposal:' || p.id::text),
  (SELECT o.channel_id FROM slack_outbox o
    WHERE o.dedupe_key = 'look_around_post:' || rr.id::text),
  CASE WHEN ${watchedOtherChannels} THEN ${homeOf()} END,
  r.channel_id)`;
