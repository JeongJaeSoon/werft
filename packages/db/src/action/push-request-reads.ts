import type { PushRequestState } from "@werft-ai/contracts";
import type { AskedPush, SurfacePushDisplay } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { joinTurn } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

// What the push requests and push intents of an earlier version say, as
// another domain's statement reads them: the JSON they store stays read here.
// Nothing makes either any more; retired-pushes.ts ends what is left.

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
 * The push intent `intentId` as it stands, or null when the session has none.
 * One the update ended is told by the session's push record, which has it
 * under the id of its request, or its own without one.
 */
export async function sessionPushOf(
  db: Database,
  { sessionId, intentId }: { sessionId: string; intentId: string },
): Promise<AskedPush | null> {
  const [row] = rowsOf<{
    repository_id: string;
    target_branch: string;
    pull_request_number: number | null;
    asked: boolean;
    failure: string | null;
    pull_request_failure: string | null;
    turn_cut: boolean;
    pushed: boolean;
  }>(
    await db.execute(sql`
      SELECT i.repository_id, i.target_branch,
        coalesce(i.pull_request, p.pull_request_intent) IS NOT NULL AS asked,
        coalesce(CASE p.pr_state WHEN 'opened' THEN p.pr_verified_number END, (
          SELECT r.number FROM pull_requests r
          JOIN session_outcomes o ON o.session_id = r.session_id AND o.url = r.url
          WHERE r.session_id = i.session_id
            AND r.repository_id = i.repository_id AND r.head = i.target_branch
            AND o.state = 'open'
          ORDER BY r.created_at DESC LIMIT 1)) AS pull_request_number,
        coalesce(CASE s.state WHEN 'refused' THEN s.reason END, CASE
          WHEN i.status IN ('failed', 'cancelled') THEN i.refusal_code
          WHEN p.state = 'failed' THEN coalesce(p.push_error ->> 'refusal', 'failed')
          WHEN p.state = 'rejected' THEN 'rejected'
        END) AS failure,
        CASE WHEN p.pr_state IN ('closed_unrecorded', 'uncertain', 'failed', 'cancelled')
          THEN coalesce(p.pr_error, p.pr_state) END AS pull_request_failure,
        s.id IS NULL AND i.status = 'cancelled' AND t.status <> 'completed' AS turn_cut,
        coalesce(p.state = 'pushed', false) AS pushed
      FROM push_intents i
      ${joinTurn("JOIN", "t", "i.turn_id")}
      LEFT JOIN push_requests p ON p.id = i.push_request_id
      LEFT JOIN session_pushes s ON s.id = coalesce(p.id, i.id)
      WHERE i.id = ${intentId}::uuid AND i.session_id = ${sessionId}::uuid`),
  );
  if (row === undefined) return null;
  return {
    repositoryId: row.repository_id,
    branch: row.target_branch,
    pullRequestNumber: row.pull_request_number,
    pullRequestAsked: row.asked,
    failure: row.failure,
    pullRequestFailure: row.pull_request_failure,
    turnCut: row.turn_cut,
    pushed: row.pushed,
  };
}

/**
 * Push request `requestId` as its card shows it, with the kind of principal
 * that decided it; null outside the owner's session.
 */
export async function pushCardOf(
  db: Database,
  { ownerId, sessionId }: { ownerId: string; sessionId: string },
  requestId: string,
): Promise<(SurfacePushDisplay & { decidedBy: string | null }) | null> {
  if (!UUID.test(sessionId) || !UUID.test(requestId)) return null;
  const [row] = rowsOf<{
    repository_id: string;
    repository_name: string | null;
    target_branch: string;
    git_commit: string;
    state: PushRequestState;
    ended_unsent: boolean;
    decider: string | null;
    decider_kind: string | null;
  }>(
    await db.execute(sql`
      SELECT p.repository_id, c.owner || '/' || c.name AS repository_name,
        p.target_branch, p.git_commit, p.state,
        coalesce(p.decision_reason = 'push_approval_removed', false) AS ended_unsent,
        p.decided_by ->> 'actor_user_id' AS decider,
        p.decided_by -> 'principal' ->> 'kind' AS decider_kind
      FROM push_requests p
      LEFT JOIN catalog_repositories c ON c.id = p.repository_id
      WHERE p.id = ${requestId}::uuid AND p.session_id = ${sessionId}::uuid
        AND p.owner_id = ${ownerId}`),
  );
  if (row === undefined) return null;
  // The columns of a decision hold whoever asked when no one decided.
  const decided = !row.ended_unsent;
  return {
    repositoryId: row.repository_id,
    repositoryName: row.repository_name,
    targetBranch: row.target_branch,
    gitCommit: row.git_commit,
    state: row.state,
    endedUnsent: row.ended_unsent,
    decidedByUserId: decided ? row.decider : null,
    decidedBy: decided ? row.decider_kind : null,
  };
}
