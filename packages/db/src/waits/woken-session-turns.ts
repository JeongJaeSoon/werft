import { TURN_TAKEN_ALONG_REASON } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { notTakenYet } from "../sessions/index.ts";

/**
 * The turns waits woke in their sessions, to select from as `t`. One a rest
 * kept from running went as the turn that took its input along did, and is in
 * line until one has.
 */
export const wokenSessionTurns = () => sql`(
  SELECT woken.session_id, woken.sequence, woken.created_at,
    woken.requester_auth, ran.id, ran.terminal_reason,
    coalesce(ran.status, 'queued') AS status,
    ran.sequence IS DISTINCT FROM woken.sequence AS taken_along
  FROM turns woken LEFT JOIN turns ran ON ran.session_id = woken.session_id
    AND ran.sequence = CASE
      WHEN woken.terminal_reason IS DISTINCT FROM ${TURN_TAKEN_ALONG_REASON}
        THEN woken.sequence
      WHEN NOT ${notTakenYet(sql.raw("woken"))} THEN woken.taken_along_by END
  WHERE woken.requester_auth ->> 'method' = 'wait')`;
