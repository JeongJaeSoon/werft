import { sql } from "drizzle-orm";
import { directSourceDeletedAt } from "./deleted-sources.ts";
import { topicIdHidden } from "./hidden-conversations.ts";
import { ANSWER_DELETED } from "./input-texts.ts";

// Which turns of a conversation its other turns are shown (`read_turns`).

/** Every source of a stored set, as directSourceDeletedAt reads direct ones. */
const allSources = (sources: string) =>
  sql.raw(
    `jsonb_build_object('direct', COALESCE(${sources} -> 'direct', '[]'::jsonb) || COALESCE(${sources} -> 'inherited', '[]'::jsonb))`,
  );

// One that read a channel for a look-around said nothing where it was.
export const TURN_SAID_HERE = sql`(ct.origin = 'm2'
  AND ct.state IN ('decided', 'no_decision') AND ct.ended_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM look_around_channels lc
    WHERE lc.turn_id = ct.id))`;

export const TURN_UNDELETED = sql`CASE
  WHEN ${topicIdHidden(sql`ct.topic_id`)} THEN false
  -- Past its list, a deleted source would not be seen.
  WHEN COALESCE(ct.sources ? 'overflow', false) THEN false
  WHEN ${directSourceDeletedAt(allSources("ct.sources"), sql`ct.workspace_id`)} IS NOT NULL THEN false
  ELSE NOT ${ANSWER_DELETED} END`;

/** Whether the conversation's turn `ct` is one another is shown now. */
export const TURN_LISTED = sql`(${TURN_SAID_HERE} AND ${TURN_UNDELETED})`;
