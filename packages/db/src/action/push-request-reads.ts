import {
  OPEN_PUSH_REQUEST_STATES,
  WAITING_PUSH_INTENT_STATUSES,
} from "@werft-ai/contracts";
import type { SessionPush } from "@werft-ai/platform";
import { eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { pushRequests } from "../schema.ts";
import { joinTurn } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";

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

/** A session's pushes to one branch. */
export type BranchPushes = {
  branch: string;
  onItsWay: boolean;
  /** The commits it pushed there and pushed another one after. */
  replaced: string[];
};

/**
 * What session `sessionId` pushed, or is about to, to each branch of a
 * repository. A push that ended in the last minute still counts as on its
 * way, as the new commit's checks may not all be listed yet; one that failed
 * or was refused does not.
 */
export async function branchPushesOf(
  db: Database,
  { sessionId, repositoryId }: { sessionId: string; repositoryId: string },
): Promise<BranchPushes[]> {
  const rows = rowsOf<{
    branch: string;
    on_its_way: boolean;
    commits: string[];
  }>(
    await db.execute(sql`
      SELECT branch, bool_or(going) AS on_its_way,
        coalesce(array_agg(pushed ORDER BY at) FILTER (WHERE pushed IS NOT NULL), '{}') AS commits
      FROM (
        SELECT target_branch AS branch, true AS going, NULL AS pushed,
          created_at AS at
        FROM push_intents
        WHERE session_id = ${sessionId} AND repository_id = ${repositoryId}
          AND status IN (${sqlLiterals(WAITING_PUSH_INTENT_STATUSES)})
        UNION ALL
        SELECT target_branch,
          state <> 'pushed' OR finished_at > now() - interval '1 minute',
          CASE state WHEN 'pushed' THEN git_commit END, finished_at
        FROM push_requests
        WHERE session_id = ${sessionId} AND repository_id = ${repositoryId}
          AND state IN ('pushed', ${sqlLiterals(OPEN_PUSH_REQUEST_STATES)})) AS p
      GROUP BY branch`),
  );
  return rows.map(({ branch, on_its_way: onItsWay, commits }) => ({
    branch,
    onItsWay,
    replaced: commits.filter((commit) => commit !== commits.at(-1)),
  }));
}

/** The push intent `intentId` as it stands, or null when the session has none. */
export async function sessionPushOf(
  db: Database,
  { sessionId, intentId }: { sessionId: string; intentId: string },
): Promise<SessionPush | null> {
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
          JOIN session_outcomes o ON o.session_id = r.session_id
            AND o.type = 'github_pull_request' AND o.url = r.url
          WHERE r.session_id = i.session_id
            AND r.repository_id = i.repository_id AND r.head = i.target_branch
            AND o.state = 'open'
          ORDER BY r.created_at DESC LIMIT 1)) AS pull_request_number,
        CASE
          WHEN i.status IN ('failed', 'cancelled') THEN i.refusal_code
          WHEN p.state = 'failed' THEN coalesce(p.push_error ->> 'refusal', 'failed')
          WHEN p.state = 'rejected' THEN 'rejected'
        END AS failure,
        CASE WHEN p.pr_state IN ('closed_unrecorded', 'uncertain', 'failed', 'cancelled')
          THEN coalesce(p.pr_error, p.pr_state) END AS pull_request_failure,
        i.status = 'cancelled' AND t.status <> 'completed' AS turn_cut,
        coalesce(p.state = 'pushed', false) AS pushed
      FROM push_intents i
      ${joinTurn("JOIN", "t", "i.turn_id")}
      LEFT JOIN push_requests p ON p.id = i.push_request_id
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

/** The session's newest push on its way to a branch, or null. */
export async function pushOnItsWayTo(
  db: Database,
  at: { sessionId: string; repositoryId: string; branch: string },
): Promise<string | null> {
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT i.id FROM push_intents i
      LEFT JOIN push_requests p ON p.id = i.push_request_id
      WHERE i.session_id = ${at.sessionId}::uuid
        AND i.repository_id = ${at.repositoryId}
        AND i.target_branch = ${at.branch}
        AND (i.status IN (${sqlLiterals(WAITING_PUSH_INTENT_STATUSES)})
          OR p.state IN (${sqlLiterals(OPEN_PUSH_REQUEST_STATES)}))
      ORDER BY i.created_at DESC LIMIT 1`),
  );
  return row?.id ?? null;
}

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
