import { randomUUID } from "node:crypto";
import {
  effectiveGitHubPolicy,
  GITHUB_MCP_FIXED_TOOLS,
  GITHUB_MCP_SERVER,
  type GitHubCeiling,
  githubMcpToolNames,
  githubMcpTools,
  githubPolicySourceOf,
  parseRequestId,
  storedAgentGitHubSchema,
} from "@werft-ai/contracts";
import type {
  GitHubMcpStore,
  GitHubToolCallOutcome,
  SessionGitHubMcp,
} from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  sessions,
  turns,
} from "../schema.ts";
import {
  creatorOf,
  holdAttemptFence,
  insertRequestReceipt,
  runningTurnId,
} from "../sessions/index.ts";
import {
  githubPolicyColumns,
  githubPolicyOfRow,
  workspaceFeatureCeiling,
} from "./github-settings.ts";

/**
 * The built-in `github` server of a claimed session. A `release` session gets
 * what its pin exposes. Any other is attached whole whatever its settings say
 * now: they may change under a running session, and each call judges them.
 */
export async function sessionGitHubMcpOf(
  executor: Database,
  session: { agentReleaseId: string | null; githubPolicySource: string },
): Promise<SessionGitHubMcp | null> {
  if (session.agentReleaseId === null) return null;
  if (githubPolicySourceOf(session.githubPolicySource) !== "release") {
    return {
      releaseId: session.agentReleaseId,
      tools: githubMcpToolNames(GITHUB_MCP_FIXED_TOOLS),
    };
  }
  const [release] = await executor
    .select({ pin: sql<unknown>`${agentReleases.policyPins} -> 'github'` })
    .from(agentReleases)
    .where(eq(agentReleases.id, session.agentReleaseId))
    .limit(1);
  if (!release) return null;
  const { settings } = effectiveGitHubPolicy({
    source: "release",
    releasePin: release.pin,
    agentRow: null,
  });
  // A pin this image cannot read exposes nothing rather than guessing.
  if (settings === null || settings === "invalid") return null;
  const tools = githubMcpToolNames(githubMcpTools(settings));
  const pinned = storedAgentGitHubSchema.safeParse(release.pin);
  const pinTools = pinned.success
    ? githubMcpToolNames(githubMcpTools(pinned.data))
    : tools;
  return {
    releaseId: session.agentReleaseId,
    tools,
    ...(pinTools.join() === tools.join() ? {} : { pinTools }),
  };
}

/**
 * The ceiling of the workspace the gate judges (the agent's, else the
 * session's), for a refusal to name where a switch is off. A read that fails
 * leaves it unread: the gate still holds the line.
 */
async function ceilingFor(
  db: Database,
  workspaceId: string | null,
): Promise<{ ceiling?: GitHubCeiling }> {
  if (workspaceId === null) return {};
  try {
    return { ceiling: await workspaceFeatureCeiling(db, workspaceId) };
  } catch {
    return {};
  }
}

export function createPostgresGitHubMcpStore(db: Database): GitHubMcpStore {
  return {
    async sessionState(sessionId) {
      const [session] = await db
        .select({
          ownerId: sessions.ownerId,
          agentReleaseId: sessions.agentReleaseId,
          createdByUserId: sessions.createdByUserId,
          createdByApiKeyId: sessions.createdByApiKeyId,
          workspaceId: sessions.workspaceId,
          agentWorkspaceId: agents.workspaceId,
          agentId: agentReleases.agentId,
          enabled: agents.githubEnabled,
          ...githubPolicyColumns,
        })
        .from(sessions)
        .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
        .leftJoin(agents, eq(agents.id, agentReleases.agentId))
        .leftJoin(
          agentGitHubSettings,
          eq(agentGitHubSettings.agentId, agents.id),
        )
        .where(eq(sessions.id, sessionId))
        .limit(1);
      if (!session || session.agentReleaseId === null) return null;
      const policy = githubPolicyOfRow(session);
      return {
        ownerId: session.ownerId,
        agentId: session.agentId,
        releaseId: session.agentReleaseId,
        source: policy.source,
        github: policy.settings === "invalid" ? null : policy.settings,
        // Off now, or off as the session started: both close it.
        enabled: (session.enabled ?? false) && policy.enabledAtStart,
        ...(await ceilingFor(
          db,
          session.agentWorkspaceId ?? session.workspaceId,
        )),
        actor: creatorOf(session, session.agentId),
      };
    },

    async runningTurn(input) {
      const [turn] = await db
        .select({ id: turns.id })
        .from(turns)
        .where(
          and(
            eq(turns.sessionId, input.sessionId),
            eq(turns.attemptId, input.attemptId),
            eq(turns.status, "running"),
          ),
        )
        .limit(1);
      return turn?.id ?? null;
    },

    recordToolCall(input): Promise<GitHubToolCallOutcome> {
      return db.transaction(async (tx) => {
        const rejected = await holdAttemptFence(tx, input);
        if (rejected) return rejected;
        const receiptId = randomUUID();
        await insertRequestReceipt(tx, {
          id: receiptId,
          ownerId: input.ownerId,
          operation: "call_mcp",
          targetRef: {
            session_id: input.sessionId,
            turn_id: await runningTurnId(tx, input),
            request_id: input.requestId,
          },
          status: "accepted",
          result: {
            attempt_id: input.attemptId,
            server_id: GITHUB_MCP_SERVER,
            tool: input.tool,
          },
          actor: input.actor,
          // The service's receipts of the same call carry it too.
          requestId: parseRequestId(input.requestId),
        });
        return { outcome: "recorded", receiptId };
      });
    },
  };
}
