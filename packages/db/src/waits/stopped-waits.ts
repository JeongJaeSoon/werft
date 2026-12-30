import type {
  AgentId,
  SessionId,
  WaitHeldCause,
  WaitId,
  WaitStopReason,
} from "@werft-ai/contracts";
import type { StoppedWaitStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  agentsNamedInSessions,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { agentNameOfRelease } from "../agents/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import {
  type SessionSourceParticipation,
  sessionCleanedUp,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { executeWithoutJit } from "../usage/execute-without-jit.ts";
import { heldCauseOfWait } from "./held-cause.ts";
import { targetNames } from "./wait-list.ts";
import { timestamp, type WaitRow } from "./wait-store.ts";

type StoppedRow = {
  id: WaitId;
  session_id: SessionId;
  session_title: string | null;
  agent_id: AgentId;
  agent_name: string | null;
  reason: WaitStopReason;
  held_cause: WaitHeldCause | null;
  repository: string;
  stopped_at: Date | string;
} & Pick<
  WaitRow,
  "commit_sha" | "due_at" | "pull_request_number" | "repository_id"
>;

const STOPPED_AT = sql`coalesce(w.ended_at, w.held_at)`;

export function createPostgresStoppedWaitStore(
  db: Database,
  parts: Pick<SessionSourceParticipation, "servedTitle">,
): StoppedWaitStore {
  return {
    async list({ workspaceId, askedBy, viewer, limit }) {
      const rows = await executeWithoutJit<StoppedRow>(
        db,
        sql`
          SELECT w.id, w.session_id, w.agent_id,
            ${parts.servedTitle("sessions", { db, viewer })} AS session_title,
            ${agentNameOfRelease(sql`${sessions}.agent_release_id`)} AS agent_name,
            coalesce(w.end_reason, w.held_reason) AS reason,
            ${heldCauseOfWait} AS held_cause,
            coalesce(r.owner || '/' || r.name, w.repository_id) AS repository,
            w.repository_id, w.pull_request_number, w.commit_sha, w.due_at,
            ${STOPPED_AT} AS stopped_at
          FROM agent_waits w
          JOIN ${sessions} ON ${sessions}.id = w.session_id
          LEFT JOIN catalog_repositories r ON r.id = w.repository_id
          WHERE w.workspace_id = ${workspaceId}::uuid
            AND w.asked_by_id = ${askedBy}
            AND (w.end_reason IN ('expired', 'asker_gone', 'needs_person')
              OR (w.state = 'held'
                AND w.held_reason NOT IN ('work_stopped', 'emergency_stopped')))
            -- One no person asked for that ran out with nothing left undone.
            AND NOT (w.follows_reviews AND w.end_reason IS NOT DISTINCT FROM 'expired'
              AND w.told_at IS DISTINCT FROM w.ended_at)
            AND (w.asker_seen_at IS NULL OR w.asker_seen_at < ${STOPPED_AT})
            AND ${sessionVisibleTo(db, viewer)}
            AND NOT ${sessionCleanedUp(sessions.id)}
            -- The thread the notice of a stop goes to, muted or closed too.
            AND NOT EXISTS (
              SELECT 1 FROM session_links l
              JOIN slack_installations i ON i.id = l.installation_id
              WHERE l.session_id = w.session_id AND l.role = 'primary'
                AND l.revoked_at IS NULL AND i.status <> 'revoked')
            AND NOT (w.state = 'ended' AND EXISTS (
              SELECT 1 FROM agent_waits n
              WHERE n.session_id = w.session_id
                AND n.repository_id = w.repository_id
                AND (n.pull_request_number = w.pull_request_number
                  OR n.push_branch = w.push_branch
                  OR n.slack_thread_key = w.slack_thread_key)
                AND n.created_at > w.created_at))
          ORDER BY ${STOPPED_AT}, w.id LIMIT ${limit}`,
      );
      const named = await agentsNamedInSessions(
        db,
        viewer,
        rows.map((row) => row.agent_id),
      );
      return rows.map((row) => ({
        id: row.id,
        sessionId: row.session_id,
        sessionTitle: row.session_title,
        agentId: named.has(row.agent_id) ? row.agent_id : null,
        agentName: named.has(row.agent_id) ? row.agent_name : null,
        reason: row.reason,
        heldCause: row.held_cause,
        ...targetNames(row),
        commitSha: row.commit_sha,
        dueAt: row.due_at === null ? null : new Date(row.due_at),
        stoppedAt: new Date(row.stopped_at),
      }));
    },

    async markSeen({ workspaceId, askedBy, id }) {
      const rows = rowsOf(
        await db.execute(sql`
          UPDATE agent_waits SET asker_seen_at = ${timestamp(await dbNow(db))}
          WHERE workspace_id = ${workspaceId}::uuid AND id = ${id}::uuid
            AND asked_by_id = ${askedBy}
          RETURNING id`),
      );
      return rows.length > 0;
    },
  };
}
