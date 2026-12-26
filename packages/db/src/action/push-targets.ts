import {
  githubPolicyReceiptFields,
  pushDecisionOf,
  repositoryCeilingOf,
} from "@werft-ai/contracts";
import type { PushTargets } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { githubPolicyColumns, githubPolicyOfRow } from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  githubWorkspaceSettings,
  sessions,
} from "../schema.ts";
import {
  pushStopped,
  type SessionHoldParticipation,
  sessionPushStopped,
} from "../sessions/index.ts";

/** The sessions a push is judged on (platform change-request/push-policy.ts). */
export function createPostgresPushTargets(
  db: Database,
  sessionHeld?: SessionHoldParticipation["sessionHeld"],
): PushTargets {
  return {
    async findSession(ownerId, rawSessionId) {
      const sessionId = rawSessionId.toLowerCase();
      const [row] = await db
        .select({
          repositoryId: sessions.repositoryId,
          stopped: pushStopped,
          attached: sessions.attachedRepositoryIds,
          releaseId: agentReleases.id,
          githubEnabled: agents.githubEnabled,
          agentStatus: agents.status,
          repositoryCeiling: githubWorkspaceSettings.repositoryCeiling,
          ceilingRevision: githubWorkspaceSettings.revision,
          ...githubPolicyColumns,
        })
        .from(sessions)
        .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
        .leftJoin(agents, eq(agents.id, agentReleases.agentId))
        .leftJoin(
          agentGitHubSettings,
          eq(agentGitHubSettings.agentId, agents.id),
        )
        .leftJoin(
          githubWorkspaceSettings,
          sql`${githubWorkspaceSettings.workspaceId} = coalesce(${agents.workspaceId}, ${sessions.workspaceId})`,
        )
        .where(and(eq(sessions.id, sessionId), eq(sessions.ownerId, ownerId)))
        .limit(1);
      if (row === undefined) return null;
      const policy = githubPolicyOfRow(row);
      return {
        repositoryId: row.repositoryId,
        agentDeleted: row.agentStatus === "archived",
        stopped: await sessionPushStopped(
          db,
          sessionId,
          row.stopped,
          sessionHeld,
        ),
        attached: row.attached,
        policySource: policy.source,
        github: policy.settings,
        repositoryCeiling: repositoryCeilingOf(row.repositoryCeiling),
        // Off now, or off as the session started: both close it.
        githubEnabled: (row.githubEnabled ?? false) && policy.enabledAtStart,
        // Without a release no approver can be recorded, so nothing pushes.
        push: row.releaseId === null ? "deny" : pushDecisionOf(policy),
        policyApproval:
          row.releaseId === null
            ? null
            : {
                releaseId: row.releaseId,
                source: policy.source,
                settingsRevision: policy.agentSettingsRevision,
              },
        policyFields: githubPolicyReceiptFields(
          policy,
          row.ceilingRevision ?? 0,
        ),
      };
    },
  };
}
