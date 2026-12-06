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
  retiredCatalogServerOf,
  storedAgentGitHubSchema,
} from "@werft-ai/contracts";
import {
  claimedCatalogServer,
  type GitHubMcpStore,
  type GitHubToolCallOutcome,
  type McpCallRefusalRecord,
  type McpEgressStore,
  type McpRefusalCap,
  type McpRefusalRecord,
  type McpSessionState,
  mcpDenyOf,
  type RefusalRecord,
  type SessionGitHubMcp,
} from "@werft-ai/platform";
import { and, count, eq, gte, ne, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  agentVersions,
  receipts,
  retiredCatalogMcp,
  sessions,
  turns,
} from "../schema.ts";
import {
  attemptStartedAt,
  holdAttemptFence,
  insertRequestReceipt,
  insertUnlinkedReceipt,
} from "../sessions/index.ts";
import {
  githubPolicyColumns,
  githubPolicyOfRow,
  workspaceFeatureCeiling,
} from "./github-settings.ts";

type ReleaseMcp = {
  agentId: string;
  /** The retired catalog server the card names (`retiredCatalogServerOf`). */
  retired: string | null;
  perTool: Record<string, string>;
  deny: string[];
};

// Read off the stored card and pins without the full schemas: a release is
// immutable and was parsed whole when it was made.
export async function releaseMcpOf(
  executor: Database,
  releaseId: string,
): Promise<ReleaseMcp | null> {
  const [release] = await executor
    .select({
      agentId: agentReleases.agentId,
      card: agentVersions.card,
      policyPins: agentReleases.policyPins,
      snapshot: agentReleases.runtimeConfigSnapshot,
    })
    .from(agentReleases)
    .innerJoin(
      agentVersions,
      and(
        eq(agentVersions.id, agentReleases.versionId),
        eq(agentVersions.agentId, agentReleases.agentId),
      ),
    )
    .where(eq(agentReleases.id, releaseId))
    .limit(1);
  if (!release) return null;
  const pins = release.policyPins as {
    tools?: { per_tool?: Record<string, string> };
  };
  return {
    agentId: release.agentId,
    retired: retiredCatalogServerOf(release.card),
    perTool: pins.tools?.per_tool ?? {},
    deny: mcpDenyOf(release.snapshot),
  };
}

/**
 * The retired catalog server a claim gave the session, for the notice of
 * its first claim; null when the claim gave it none, or the server was not
 * a catalog row migration 0304 recorded.
 */
export async function retiredCatalogServerOfSession(
  executor: Database,
  session: { agentReleaseId: string | null; mcpStart: unknown },
): Promise<string | null> {
  if (session.agentReleaseId === null) return null;
  const release = await releaseMcpOf(executor, session.agentReleaseId);
  if (release === null) return null;
  const server = claimedCatalogServer({
    start: session.mcpStart,
    releaseServer: release.retired,
  });
  if (server === null) return null;
  const [retired] = await executor
    .select({ name: retiredCatalogMcp.name })
    .from(retiredCatalogMcp)
    .where(eq(retiredCatalogMcp.name, server))
    .limit(1);
  return retired === undefined ? null : server;
}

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

export function creatorOf(
  session: { createdByUserId: string | null; createdByApiKeyId: string | null },
  agentId: string | null,
): ReceiptActor | null {
  if (session.createdByApiKeyId !== null) {
    return {
      principal: { kind: "api_key", id: session.createdByApiKeyId },
      actor_user_id: session.createdByUserId,
      agent_id: agentId,
    };
  }
  if (session.createdByUserId !== null) {
    return {
      principal: { kind: "user", id: session.createdByUserId },
      actor_user_id: session.createdByUserId,
      agent_id: agentId,
    };
  }
  return null;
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

/**
 * A refusal's receipt, in a transaction of its own: one that cannot be
 * written must not turn the refusal into an outage. The same id twice is one
 * receipt.
 */
export async function recordMcpRefusal(
  db: Database,
  record: RefusalRecord<unknown>,
  cap?: McpRefusalCap,
): Promise<string> {
  return db.transaction(async (tx) => {
    if (cap !== undefined && (await turnIsFull(tx, record, cap))) {
      await insertRefusal(tx, cap.summary);
      return cap.summary.id;
    }
    await insertRefusal(tx, record);
    return record.id;
  });
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function insertRefusal(tx: Tx, record: RefusalRecord<unknown>) {
  await insertUnlinkedReceipt(tx, {
    id: record.id,
    ownerId: record.ownerId,
    // Refused at the egress proxy, before any request names the call.
    requestId: null,
    operation: "call_mcp",
    targetRef: {
      session_id: record.sessionId,
      turn_id: record.turnId,
      request_id: null,
    },
    status: record.status,
    result: record.result,
    error: { code: record.code, message: record.message },
    actor: record.actor,
  }).onConflictDoNothing({ target: receipts.id });
}

/**
 * Whether the turn of the attempt already has `cap.limit` FORBIDDEN
 * receipts of its own and `record` is not one of them. Held under a lock
 * per turn, so refusals racing past the cap all fall to the summary.
 */
async function turnIsFull(
  tx: Tx,
  record: RefusalRecord<unknown>,
  cap: McpRefusalCap,
): Promise<boolean> {
  const attemptId = cap.summary.result.attempt_id;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('call_mcp_refusals'), hashtext(${JSON.stringify([record.sessionId, record.turnId, attemptId])}))`,
  );
  const [seen] = await tx
    .select({ id: receipts.id })
    .from(receipts)
    .where(eq(receipts.id, record.id))
    .limit(1);
  if (seen !== undefined) return false;
  // receipts has no index on its session; the owner's, from the turn's
  // start, keeps the count to the rows written since.
  const since = await refusalsSince(
    tx,
    record.sessionId,
    record.turnId,
    attemptId,
  );
  const [row] = await tx
    .select({ n: count() })
    .from(receipts)
    .where(
      and(
        eq(receipts.ownerId, record.ownerId),
        ...(since === null ? [] : [gte(receipts.createdAt, since)]),
        eq(receipts.operation, "call_mcp"),
        ne(receipts.id, cap.summary.id),
        sql`${receipts.error}->>'code' = 'FORBIDDEN'`,
        sql`${receipts.targetRef}->>'session_id' = ${record.sessionId}`,
        sql`${receipts.targetRef}->>'turn_id' IS NOT DISTINCT FROM ${record.turnId}::text`,
        sql`${receipts.result}->>'attempt_id' = ${attemptId}`,
      ),
    );
  return (row?.n ?? 0) >= cap.limit;
}

/** When the turn started, else the attempt; null when neither is found. */
async function refusalsSince(
  tx: Tx,
  sessionId: string,
  turnId: string | null,
  attemptId: string,
): Promise<Date | null> {
  const sequence = turnId === null ? Number.NaN : Number(turnId);
  if (Number.isSafeInteger(sequence)) {
    const [turn] = await tx
      .select({ startedAt: turns.startedAt })
      .from(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)))
      .limit(1);
    if (turn?.startedAt) return turn.startedAt;
  }
  return attemptStartedAt(tx, attemptId);
}

/** The public id of the turn the attempt is running; null between turns. */
export async function runningTurnId(
  db: Database,
  input: { sessionId: string; attemptId: string },
): Promise<string | null> {
  const [turn] = await db
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, input.sessionId),
        eq(turns.attemptId, input.attemptId),
        eq(turns.status, "running"),
      ),
    )
    .limit(1);
  return turn === undefined ? null : String(turn.sequence);
}

export function createPostgresMcpEgressStore(db: Database): McpEgressStore {
  return {
    async sessionState(input): Promise<McpSessionState | null> {
      const [session] = await db
        .select({
          ownerId: sessions.ownerId,
          agentReleaseId: sessions.agentReleaseId,
          createdByUserId: sessions.createdByUserId,
          createdByApiKeyId: sessions.createdByApiKeyId,
          mcpStart: sessions.mcpStart,
        })
        .from(sessions)
        .where(eq(sessions.id, input.sessionId))
        .limit(1);
      if (!session || session.agentReleaseId === null) return null;
      const release = await releaseMcpOf(db, session.agentReleaseId);
      if (release === null) return null;
      // The server a claim gave the session before migration 0304, read
      // from the session's start (else the release), never the catalog's.
      const server = claimedCatalogServer({
        start: session.mcpStart,
        releaseServer: release.retired,
      });
      const turnId = await runningTurnId(db, input);
      return {
        ownerId: session.ownerId,
        agentId: release.agentId,
        releaseId: session.agentReleaseId,
        server,
        turnId,
        actor: creatorOf(session, release.agentId),
      };
    },

    recordRefusal: (
      record: McpRefusalRecord | McpCallRefusalRecord,
      cap?: McpRefusalCap,
    ) => recordMcpRefusal(db, record, cap),
  };
}
