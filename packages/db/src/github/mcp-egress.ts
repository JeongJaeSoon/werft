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
  type ReceiptActor,
  storedAgentGitHubSchema,
} from "@werft-ai/contracts";
import type {
  GitHubMcpStore,
  GitHubToolCallOutcome,
  SessionGitHubMcp,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  routineRuns,
  routines,
  sessions,
  turns,
} from "../schema.ts";
import {
  creatorOf,
  holdAttemptFence,
  insertRequestReceipt,
  runningTurnId,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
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

/**
 * A session a routine opened names no person: it acts as the routine's
 * installation, for its agent, as its create_session receipt does. A turn a
 * person sent there is that person's, as in a session they started.
 */
function routineActorOf(
  installationId: string | null,
  personTurnUserId: string | null,
  agentId: string,
): ReceiptActor | null {
  if (installationId === null) return null;
  if (personTurnUserId !== null) {
    return {
      principal: { kind: "user", id: personTurnUserId },
      actor_user_id: personTurnUserId,
      agent_id: agentId,
    };
  }
  return {
    principal: { kind: "installation", id: installationId },
    actor_user_id: null,
    agent_id: agentId,
  };
}

/** An allow list: a person's turn is the person's, and a missing or unknown kind names nothing. */
const ROUTINE_NAMING_REQUESTER_KINDS = new Set<string>([
  "routine",
  "agent",
  "api_key",
  "slack_bot",
]);

/**
 * The routine a session was opened by, for a call's receipt to name: the run
 * the running turn follows, else (no run at that turn) only the routine of
 * the agent's latest run on the session. Nothing when no routine of this
 * agent ran there, or when the running turn's requester kind is not in
 * ROUTINE_NAMING_REQUESTER_KINDS.
 */
async function routineOfCall(
  db: Database,
  input: { sessionId: string; agentId: string | null; turnId: string | null },
): Promise<{ routine_id?: string; routine_run_id?: string }> {
  if (input.agentId === null) return {};
  if (input.turnId !== null) {
    const [turn] = await db
      .select({ requesterKind: turns.requesterKind })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, input.sessionId),
          eq(turns.sequence, Number(input.turnId)),
        ),
      )
      .limit(1);
    if (!ROUTINE_NAMING_REQUESTER_KINDS.has(turn?.requesterKind ?? "")) {
      return {};
    }
  }
  const runs = await db
    .select({
      id: routineRuns.id,
      routineId: routineRuns.routineId,
      turnSequence: routineRuns.turnSequence,
    })
    .from(routineRuns)
    .innerJoin(routines, eq(routines.id, routineRuns.routineId))
    .where(
      and(
        eq(routineRuns.sessionId, input.sessionId),
        eq(routines.agentId, input.agentId),
      ),
    )
    .orderBy(sql`${routineRuns.turnSequence} DESC NULLS LAST`);
  const turn = input.turnId === null ? null : Number(input.turnId);
  const run = runs.find(
    (r) => turn !== null && r.turnSequence !== null && r.turnSequence <= turn,
  );
  const routineId = run?.routineId ?? runs[0]?.routineId;
  return {
    ...(routineId === undefined ? {} : { routine_id: routineId }),
    ...(run === undefined ? {} : { routine_run_id: run.id }),
  };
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
          // routine_runs_session_idx keeps this to the session's own runs.
          routineInstallationId: sql<string | null>`(
            SELECT r.installation_id::text FROM ${routineRuns} rr
            JOIN ${routines} r ON r.id = rr.routine_id
            WHERE rr.session_id = ${sessions.id}
              AND r.agent_id = ${agentReleases.agentId}
            LIMIT 1)`,
          personTurnUserId: sql<string | null>`(
            SELECT t.requester_id FROM ${turns} t
            WHERE t.session_id = ${sessions.id}
              AND t.status = 'running'
              AND t.requester_kind = 'user'
            ORDER BY t.sequence DESC LIMIT 1)`,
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
        actor:
          creatorOf(session, session.agentId) ??
          routineActorOf(
            session.routineInstallationId,
            session.personTurnUserId,
            session.agentId,
          ),
      };
    },

    async routineTurn(input) {
      // A routine's own turn, or the agent's own turn (requester_id is the
      // agent) in a session one of that agent's routines opened: the latter
      // would otherwise slip past the block.
      const [turn] = rowsOf<{ routine_id: string; run_id: string | null }>(
        await db.execute(sql`
          SELECT
            CASE WHEN t.requester_kind = 'routine' THEN t.requester_id
              ELSE (SELECT rr.routine_id::text FROM ${routineRuns} rr
                JOIN ${routines} r ON r.id = rr.routine_id
                WHERE rr.session_id = t.session_id
                  AND r.agent_id::text = t.requester_id
                  AND rr.turn_sequence <= t.sequence
                ORDER BY rr.turn_sequence DESC LIMIT 1) END AS routine_id,
            (SELECT rr.id::text FROM ${routineRuns} rr
              JOIN ${routines} r ON r.id = rr.routine_id
              WHERE rr.session_id = t.session_id
                AND rr.turn_sequence <= t.sequence
                AND (CASE WHEN t.requester_kind = 'routine'
                  THEN rr.routine_id::text = t.requester_id
                  ELSE r.agent_id::text = t.requester_id END)
              ORDER BY rr.turn_sequence DESC LIMIT 1) AS run_id
          FROM ${turns} t
          WHERE t.session_id = ${input.sessionId}::uuid
            AND t.attempt_id = ${input.attemptId}
            AND t.status = 'running'
            AND t.requester_kind IN ('routine', 'agent')
            AND t.requester_id IS NOT NULL
          LIMIT 1`),
      );
      return turn === undefined || turn.routine_id === null
        ? null
        : { routineId: turn.routine_id, runId: turn.run_id };
    },

    recordRoutineWriteRefusal(input) {
      return db.transaction(async (tx) => {
        await insertRequestReceipt(tx, {
          id: randomUUID(),
          ownerId: input.ownerId,
          operation: "call_mcp",
          targetRef: {
            session_id: input.sessionId,
            turn_id: await runningTurnId(tx, input),
            request_id: input.requestId,
          },
          status: "failed",
          result: {
            attempt_id: input.attemptId,
            server_id: GITHUB_MCP_SERVER,
            tool: input.tool,
            reason: "routine_write_blocked",
            routine_id: input.routine.routineId,
            routine_run_id: input.routine.runId,
          },
          error: {
            code: "FORBIDDEN",
            message: "A routine's turn does not write to GitHub",
          },
          actor: input.actor,
          requestId: parseRequestId(input.requestId),
        });
        if (input.routine.runId === null) return;
        await tx
          .update(routineRuns)
          .set({ githubWriteBlockedAt: sql`now()` })
          .where(
            and(
              eq(routineRuns.id, input.routine.runId),
              isNull(routineRuns.githubWriteBlockedAt),
            ),
          );
      });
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
        const turnId = await runningTurnId(tx, input);
        await insertRequestReceipt(tx, {
          id: receiptId,
          ownerId: input.ownerId,
          operation: "call_mcp",
          targetRef: {
            session_id: input.sessionId,
            turn_id: turnId,
            request_id: input.requestId,
          },
          status: "accepted",
          result: {
            attempt_id: input.attemptId,
            server_id: GITHUB_MCP_SERVER,
            tool: input.tool,
            // A session a routine opened: its receipt says so, as a person's
            // own session says who started it.
            ...(await routineOfCall(tx, {
              sessionId: input.sessionId,
              agentId: input.actor.agent_id,
              turnId,
            })),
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
