import { randomUUID } from "node:crypto";
import {
  effectiveGitHubPolicy,
  GITHUB_MCP_FIXED_TOOLS,
  GITHUB_MCP_SERVER,
  type GitHubCeiling,
  type GitHubMcpTool,
  githubMcpToolNames,
  githubMcpTools,
  githubPolicySourceOf,
  parseRequestId,
  type ReceiptActor,
  storedAgentGitHubSchema,
  withoutMergeTools,
} from "@werft-ai/contracts";
import {
  attemptRequesterRefusal,
  distinctToolLists,
  earlierGitHubTools,
  type GitHubMcpStore,
  type GitHubToolCallOutcome,
  type SessionGitHubMcp,
  uuidV5,
} from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { releaseOfAssistant } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  routineRuns,
  routines,
  sessions,
} from "../schema.ts";
import {
  attemptRequestersOf,
  creatorOf,
  holdAttemptFence,
  insertRequestReceipt,
  recordMcpRefusal,
  runningTurnId,
  spendCallApproval,
} from "../sessions/index.ts";
import {
  githubPolicyColumns,
  githubPolicyOfRow,
  workspaceFeatureCeiling,
} from "./github-settings.ts";
import {
  attemptReadsOnly,
  causeOfTurn,
  routineOfTurn,
  sessionNeverMerges,
  sessionUnasked,
  type TurnCause,
} from "./routine-of-turn.ts";

/**
 * The built-in `github` server of a claimed session. A `release` session gets
 * what its pin exposes. Any other is attached whole whatever its settings say
 * now: they may change under a running session, and each call judges them.
 */
export async function sessionGitHubMcpOf(
  executor: Database,
  session: {
    /** Null before there is a session: what one may have at most. */
    id: string | null;
    agentReleaseId: string | null;
    githubPolicySource: string;
  },
): Promise<SessionGitHubMcp | null> {
  if (session.agentReleaseId === null) return null;
  // The server works in the App's name, which the assistant never does.
  const [release] = await executor
    .select({
      pin: sql<unknown>`${agentReleases.policyPins} -> 'github'`,
      ofAssistant: releaseOfAssistant(sql`${session.agentReleaseId}`),
    })
    .from(agentReleases)
    .where(eq(agentReleases.id, session.agentReleaseId))
    .limit(1);
  if (release?.ofAssistant) return null;
  const neverMerges =
    session.id !== null && (await sessionNeverMerges(executor, session.id));
  const named = (tools: readonly GitHubMcpTool[]) =>
    githubMcpToolNames(neverMerges ? withoutMergeTools(tools) : tools);
  if (githubPolicySourceOf(session.githubPolicySource) !== "release") {
    return {
      releaseId: session.agentReleaseId,
      tools: named(GITHUB_MCP_FIXED_TOOLS),
      earlierTools: earlierGitHubTools(null),
    };
  }
  if (!release) return null;
  const { settings } = effectiveGitHubPolicy({
    source: "release",
    releasePin: release.pin,
    agentRow: null,
  });
  // A pin this image cannot read exposes nothing rather than guessing.
  if (settings === null || settings === "invalid") return null;
  // A pin's own `actions` ran workflows once, which `settings` no longer
  // says: checkpoints made then name the tools the pin exposed.
  const pinned = storedAgentGitHubSchema.safeParse(release.pin);
  return {
    releaseId: session.agentReleaseId,
    tools: named(githubMcpTools(settings)),
    earlierTools: distinctToolLists([
      ...earlierGitHubTools(settings.features),
      ...(pinned.success ? earlierGitHubTools(pinned.data.features) : []),
    ]),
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

const personActor = (userId: string, agentId: string): ReceiptActor => ({
  principal: { kind: "user", id: userId },
  actor_user_id: userId,
  agent_id: agentId,
});

/** The install a routine posts through; one of a team's talk is its own. */
const routineSpeaker = sql<string>`coalesce(${routines.installationId}, ${routines.id})`;

/**
 * A session a routine opened names no person: it acts as the routine's
 * installation, for its agent, as its create_session receipt does. A turn a
 * person sent there is that person's, as in a session they started. Null in a
 * session no routine of the agent ran on.
 */
async function routineSessionActorOf(
  db: Database,
  sessionId: string,
  personTurnUserId: string | null,
  agentId: string,
): Promise<ReceiptActor | null> {
  // routine_runs_session_idx keeps this to the session's own runs.
  const [run] = await db
    .select({ installationId: routineSpeaker })
    .from(routineRuns)
    .innerJoin(routines, eq(routines.id, routineRuns.routineId))
    .where(
      and(eq(routineRuns.sessionId, sessionId), eq(routines.agentId, agentId)),
    )
    .limit(1);
  if (run === undefined) return null;
  if (personTurnUserId !== null) {
    return personActor(personTurnUserId, agentId);
  }
  return {
    principal: { kind: "installation", id: run.installationId },
    actor_user_id: null,
    agent_id: agentId,
  };
}

/**
 * A routine's own turn acts as that routine's installation, for its agent,
 * whoever opened the session: the turn is judged by who sent it, not by who
 * started the session. Null when the routine is not of this agent, or gone.
 */
async function installationActorOfRoutine(
  db: Database,
  routineId: string | null,
  agentId: string,
): Promise<ReceiptActor | null> {
  if (routineId === null) return null;
  const [routine] = await db
    .select({ installationId: routineSpeaker })
    .from(routines)
    .where(
      and(
        sql`${routines.id}::text = ${routineId}`,
        eq(routines.agentId, agentId),
      ),
    )
    .limit(1);
  return routine === undefined
    ? null
    : {
        principal: { kind: "installation", id: routine.installationId },
        actor_user_id: null,
        agent_id: agentId,
      };
}

/**
 * Who a turn's MCP calls act as, judged by the input that caused it
 * (`causeOfTurn`; null between turns), not by who started the session. A
 * routine's turn is the routine's installation, in a person's thread too. A
 * person's word, and the agent's own turn after it, is that person's, even when
 * someone else started the session: the permission is the session's, so only
 * the name changes. Any other input is the session creator's; in a session a
 * routine opened, which names no person, it is the installation's.
 */
export async function actorOf(
  db: Database,
  session: {
    createdByUserId: string | null;
    createdByApiKeyId: string | null;
    agentId: string;
  },
  sessionId: string,
  cause: TurnCause | null,
): Promise<ReceiptActor | null> {
  if (cause?.kind === "routine") {
    return installationActorOfRoutine(db, cause.id, session.agentId);
  }
  const speaker = cause?.kind === "user" ? cause.id : null;
  const creator = creatorOf(session, session.agentId);
  if (creator === null) {
    return routineSessionActorOf(db, sessionId, speaker, session.agentId);
  }
  return speaker !== null &&
    speaker.toLowerCase() !== creator.actor_user_id?.toLowerCase()
    ? personActor(speaker, session.agentId)
    : creator;
}

export function createPostgresGitHubMcpStore(db: Database): GitHubMcpStore {
  return {
    async sessionState(sessionId, attemptId) {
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
      const asked = await attemptRequestersOf(db, { sessionId, attemptId });
      const { turnId } = asked;
      const cause =
        turnId === null
          ? null
          : await causeOfTurn(db, {
              sessionId,
              turn: { sequence: Number(turnId) },
            });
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
        actor: await actorOf(db, session, sessionId, cause),
        readsOnly: await attemptReadsOnly(db, {
          sessionId,
          attemptId,
          agentId: session.agentId,
        }),
        neverMerges: await sessionNeverMerges(db, sessionId),
        unasked: await sessionUnasked(db, sessionId),
        requesterRefusal: attemptRequesterRefusal(asked, { connecting: false }),
        turnId,
      };
    },

    spendApproval(input) {
      return spendCallApproval(db, input);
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
            ...(turnId === null
              ? {}
              : await routineOfTurn(tx, {
                  sessionId: input.sessionId,
                  agentId: input.actor.agent_id,
                  turn: { sequence: Number(turnId) },
                })),
          },
          actor: input.actor,
          // The service's receipts of the same call carry it too.
          requestId: parseRequestId(input.requestId),
        });
        return { outcome: "recorded", receiptId };
      });
    },

    async recordRequesterRefusal(input) {
      const { sessionId, attemptId, tool, reason, turnId } = input;
      await recordMcpRefusal(db, {
        id: uuidV5(
          JSON.stringify([attemptId, GITHUB_MCP_SERVER, tool, reason, turnId]),
        ),
        code: "FORBIDDEN",
        ownerId: input.ownerId,
        sessionId,
        turnId,
        status: "failed",
        actor: input.actor,
        result: {
          attempt_id: attemptId,
          agent_id: input.agentId,
          server_id: GITHUB_MCP_SERVER,
          tool,
          reason,
          ...(turnId === null
            ? {}
            : await routineOfTurn(db, {
                sessionId,
                agentId: input.agentId,
                turn: { sequence: Number(turnId) },
              })),
        },
        message: input.message,
      });
    },
  };
}
