import { eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { pushRequests } from "../schema.ts";
import { joinTurn } from "../sessions/index.ts";

// What a push request and a push intent say, as another domain's statement
// reads them: the JSON they store stays read here.

/**
 * Who asked for push request `requestId` of session `sessionId`, as a scalar
 * subquery: the sender of the turn whose intent made it (its `requested_by`
 * is then the session's creator), else the actor `requested_by` names.
 */
export const pushRequesterOf = (sessionId: SQL, requestId: SQL) => sql`(
        SELECT CASE WHEN pi.id IS NULL
            THEN (p.requested_by ->> 'actor_user_id')::uuid
            ELSE it.actor_id END
        FROM push_requests p
        LEFT JOIN push_intents pi ON pi.push_request_id = p.id
        ${joinTurn("LEFT JOIN", "it", "pi.turn_id")}
        WHERE p.session_id = ${sessionId}
          AND p.id::text = ${requestId}
        ORDER BY pi.turn_id LIMIT 1)`;

/** The sender of the turn push intent `intentId` of session `sessionId` came from, as a scalar subquery. */
export const pushIntentActorOf = (sessionId: SQL, intentId: SQL) => sql`(
        SELECT it.actor_id FROM push_intents pi
        ${joinTurn("JOIN", "it", "pi.turn_id")}
        WHERE pi.session_id = ${sessionId}
          AND pi.id::text = ${intentId})`;

/** The row of push request `requestId` of session `sessionId` while it still waits on a decision. */
export const pushRequestWaiting = (requestId: SQL, sessionId: SQL) => sql`
    SELECT 1 FROM push_requests p
    WHERE p.id::text = ${requestId}
      AND p.session_id = ${sessionId}
      AND p.state = 'requested'`;

/** Whether a push request of session `sessionId` waits on a decision (boolean SQL). */
export const pushRequestUndecided = (sessionId: SQL) => sql`EXISTS (
    SELECT 1 FROM push_requests p
    WHERE p.session_id = ${sessionId} AND p.state = 'requested')`;

/**
 * The kind of principal that decided push request `requestId`; null for an
 * undecided request or no such request.
 */
export async function pushDeciderKind(
  db: Database,
  requestId: string,
): Promise<string | null> {
  const [facts] = await db
    .select({
      principal: sql<
        string | null
      >`${pushRequests.decidedBy} -> 'principal' ->> 'kind'`,
    })
    .from(pushRequests)
    .where(eq(pushRequests.id, requestId.toLowerCase()))
    .limit(1);
  return facts?.principal ?? null;
}
