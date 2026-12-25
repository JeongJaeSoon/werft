import { randomUUID } from "node:crypto";
import {
  GITHUB_MCP_TOOL_ARGUMENTS,
  type GitHubMcpTool,
  type GitHubPolicySource,
  githubPolicyReceiptFields,
  githubPolicySourceOf,
  OPEN_PULL_REQUEST_STAGES,
  OPEN_PUSH_REQUEST_STATES,
  type PullRequestStage,
  type PushDecider,
  type PushReceiptResult,
  type PushRequest,
  type PushRequestFlow,
  type PushRequestOrigin,
  type PushRequestSnapshot,
  type PushRequestState,
  pushBranchFor,
  pushDecisionOf,
  type ReceiptActor,
  repositoryCeilingOf,
  WORKFLOWS_PUSH_REASON_VALUES,
} from "@werft-ai/contracts";
import {
  type PushJob,
  type PushRefusalRecord,
  type PushRequestDisplayReader,
  type PushRequestStore,
  type PushWriteResult,
  pushRefusalError,
  secretFilesOf,
  type ToolSummaryContext,
} from "@werft-ai/platform";
import {
  and,
  desc,
  eq,
  inArray,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  findIdempotent,
  type IdempotencyScope,
  lockIdempotencyScope,
  UUID,
} from "../control-shared.ts";
import {
  githubPolicyColumns,
  githubPolicyOfRow,
  routineOfTurn,
} from "../github/index.ts";
import { agentBudgetSpent } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  catalogRepositories,
  githubWorkspaceSettings,
  pullRequests,
  pushIntents,
  pushRequests,
  sessions,
} from "../schema.ts";
import {
  attemptAskerStands,
  insertAcceptance,
  insertPrincipalReceipt,
  insertSystemReceipt,
  principalReceipt,
  pushStopped,
  type SessionHoldParticipation,
  type SessionThreadNotices,
  sessionPushStopped,
  submitterStands,
} from "../sessions/index.ts";

type Row = typeof pushRequests.$inferSelect;

const GITHUB_TOOL = "mcp__github__";

/** The catalog's owner/name for a repository id, null without a row. */
export const catalogName = (repositoryId: SQL) => sql<string | null>`(
  SELECT c.owner || '/' || c.name FROM ${catalogRepositories} c
  WHERE c.id = ${repositoryId}
)`;

/** The gate's and the remote's reasons a person is told by name. */
const PERSON_REASONS = [
  ...WORKFLOWS_PUSH_REASON_VALUES,
  "agent_deleted",
  "github_disabled",
  "over_workspace_ceiling",
  "repository_not_allowed",
] as const;

/** `push_error` of the public row: the reason, or an older row's refusal. */
function publicPushError(stored: unknown): string | null {
  const { reason, refusal } = (stored ?? {}) as Record<string, unknown>;
  return typeof reason === "string"
    ? reason
    : typeof refusal === "string"
      ? refusal
      : null;
}

/** `owner/name` of a catalog repository; its id when the catalog has no row. */
export async function repositoryName(
  db: Database,
  repositoryId: string,
): Promise<string> {
  const [row] = await db
    .select({
      owner: catalogRepositories.owner,
      name: catalogRepositories.name,
    })
    .from(catalogRepositories)
    .where(eq(catalogRepositories.id, repositoryId))
    .limit(1);
  return row ? `${row.owner}/${row.name}` : repositoryId;
}

/**
 * What a GitHub tool's input points at, read from the platform's rows: a
 * push request's repository and branch, or the repository an id names (the
 * id itself when the catalog has no row for it). Empty for any other tool,
 * an input that does not parse, or a push request of another session.
 */
export async function toolSummaryContext(
  db: Database,
  sessionId: string,
  tool: string,
  input: unknown,
): Promise<ToolSummaryContext> {
  const name = tool.startsWith(GITHUB_TOOL)
    ? tool.slice(GITHUB_TOOL.length)
    : "";
  if (!Object.hasOwn(GITHUB_MCP_TOOL_ARGUMENTS, name)) return {};
  const parsed =
    GITHUB_MCP_TOOL_ARGUMENTS[name as GitHubMcpTool].safeParse(input);
  if (!parsed.success) return {};
  const args = parsed.data as {
    push_request_id?: string;
    repository_id?: string;
    branch?: string;
  };
  if (args.push_request_id !== undefined) {
    if (!UUID.test(args.push_request_id) || !UUID.test(sessionId)) return {};
    const [row] = await db
      .select({
        repositoryId: pushRequests.repositoryId,
        repositoryName: catalogName(sql`${pushRequests.repositoryId}`),
        targetBranch: pushRequests.targetBranch,
      })
      .from(pushRequests)
      .where(
        and(
          eq(pushRequests.id, args.push_request_id.toLowerCase()),
          eq(pushRequests.sessionId, sessionId.toLowerCase()),
        ),
      )
      .limit(1);
    return row
      ? {
          repository: row.repositoryName ?? row.repositoryId,
          branch: row.targetBranch,
        }
      : {};
  }
  if (name === "attach_repository" && args.repository_id !== undefined) {
    return { repository: await repositoryName(db, args.repository_id) };
  }
  if (name !== "request_push" || !UUID.test(sessionId)) return {};
  let repositoryId = args.repository_id ?? null;
  if (repositoryId === null) {
    const [session] = await db
      .select({ repositoryId: sessions.repositoryId })
      .from(sessions)
      .where(eq(sessions.id, sessionId.toLowerCase()))
      .limit(1);
    repositoryId = session?.repositoryId ?? null;
  }
  return {
    ...(repositoryId === null
      ? {}
      : { repository: await repositoryName(db, repositoryId) }),
    branch: pushBranchFor(sessionId.toLowerCase(), args.branch),
  };
}

type RecordedPullRequest = { number: number | null; url: string };

/**
 * The pull request of each push request. A pull request row belongs to the
 * push request that created it; a later push to the same branch finds that
 * pull request open and only records its verified number. A number is unique
 * within a repository only, so that row is found by session, repository and
 * number.
 */
async function recordedPullRequests(
  db: Database,
  rows: readonly {
    id: string;
    sessionId: string;
    repositoryId: string;
    prVerifiedNumber: number | null;
  }[],
): Promise<Map<string, RecordedPullRequest>> {
  if (rows.length === 0) return new Map();
  const reusing = rows.filter((row) => row.prVerifiedNumber !== null);
  const found = await db
    .select({
      sessionId: pullRequests.sessionId,
      repositoryId: pullRequests.repositoryId,
      pushRequestId: pullRequests.pushRequestId,
      number: pullRequests.number,
      url: pullRequests.url,
    })
    .from(pullRequests)
    .where(
      or(
        inArray(
          pullRequests.pushRequestId,
          rows.map((row) => row.id),
        ),
        reusing.length === 0
          ? undefined
          : and(
              inArray(pullRequests.sessionId, [
                ...new Set(reusing.map((row) => row.sessionId)),
              ]),
              inArray(pullRequests.number, [
                ...new Set(reusing.map((row) => row.prVerifiedNumber ?? 0)),
              ]),
            ),
      ),
    );
  const byRequest = new Map<string, RecordedPullRequest>();
  for (const row of rows) {
    const own = found.find((entry) => entry.pushRequestId === row.id);
    const reused =
      row.prVerifiedNumber === null
        ? undefined
        : found.find(
            (entry) =>
              entry.sessionId === row.sessionId &&
              entry.repositoryId === row.repositoryId &&
              entry.number === row.prVerifiedNumber,
          );
    const entry = own ?? reused;
    if (entry) byRequest.set(row.id, { number: entry.number, url: entry.url });
  }
  return byRequest;
}

function publicPushRequest(
  row: Row,
  recorded: RecordedPullRequest | null = null,
): PushRequest {
  return {
    id: row.id,
    session_id: row.sessionId,
    repository_id: row.repositoryId,
    checkpoint_revision: row.checkpointRevision,
    git_commit: row.gitCommit,
    target_branch: row.targetBranch,
    state: row.state as PushRequestState,
    requested_by: row.requestedBy as ReceiptActor,
    requested_at: row.createdAt.toISOString(),
    resolved_by: (row.decidedBy as PushDecider | null) ?? null,
    resolved_at: row.decidedAt?.toISOString() ?? null,
    resolution_reason: row.decisionReason,
    request_receipt_id: row.requestReceiptId,
    resolution_receipt_id: row.decisionReceiptId,
    finished_at: row.finishedAt?.toISOString() ?? null,
    push_receipt_id: row.pushReceiptId,
    push_error: publicPushError(row.pushError),
    origin: row.origin as PushRequestOrigin,
    flow: row.flow as PushRequestFlow,
    pr_state: (row.prState as PullRequestStage | null) ?? null,
    pr_error: row.prError ?? null,
    pr_number: recorded?.number ?? null,
    pr_url: recorded?.url ?? null,
  };
}

function resultOf(
  row: Row | null,
  fields: Pick<
    PushReceiptResult,
    "action" | "verdict" | "refusal" | "decider_key"
  >,
): PushReceiptResult {
  return {
    push_request_id: row?.id ?? null,
    ...fields,
    repository_id: row?.repositoryId ?? null,
    checkpoint_revision: row?.checkpointRevision ?? null,
    git_commit: row?.gitCommit ?? null,
    target_branch: row?.targetBranch ?? null,
  };
}

const claimable = sql`${pushRequests.state} = 'approved' OR (${pushRequests.state} = 'pushing' AND (${pushRequests.leaseExpiresAt} IS NULL OR ${pushRequests.leaseExpiresAt} < now()))`;

type SessionPushPolicy = {
  allows: boolean;
  source: GitHubPolicySource;
  /** Recorded on a request no one decided yet, when the policy closes it. */
  decider: PushDecider;
};

/**
 * The session's push policy as the executor judges a claimable request,
 * whoever approved it: a person's approval from before push approval was
 * retired gives nothing on its own.
 */
async function sessionPushPolicy(
  tx: Database,
  row: Row,
): Promise<SessionPushPolicy> {
  const [session] = await tx
    .select({ ...githubPolicyColumns, releaseId: sessions.agentReleaseId })
    .from(sessions)
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .leftJoin(agents, eq(agents.id, agentReleases.agentId))
    .leftJoin(agentGitHubSettings, eq(agentGitHubSettings.agentId, agents.id))
    .where(eq(sessions.id, row.sessionId))
    .limit(1);
  const requester = row.requestedBy as ReceiptActor;
  // A session gone with its rows leaves nothing to push for.
  if (session === undefined) {
    return { allows: false, source: "agent", decider: requester };
  }
  const policy = githubPolicyOfRow(session);
  return {
    // Without a release no policy stands in for a person's approval given
    // before push approval was retired.
    allows:
      pushDecisionOf(policy) === "allow" &&
      (session.releaseId !== null || row.approvalBasis === "policy"),
    source: policy.source,
    // A session without a release has no policy to name: its requester
    // stands in only to keep the decision columns together.
    decider:
      session.releaseId === null
        ? requester
        : {
            kind: "policy",
            agent_release_id: session.releaseId,
            policy_source: policy.source,
            agent_settings_revision: policy.agentSettingsRevision,
          },
  };
}

/**
 * Ends a request that will not be pushed, with a `resolve_push` refusal
 * receipt no one signed: one still waiting for a person, which an image from
 * before push approval was retired may still make, or an approval the
 * session's push policy no longer gives. Its attempts stay counted, so a
 * pusher still alive from before cannot finish it.
 */
async function closeUnpushed(
  tx: Database,
  notices: SessionThreadNotices,
  row: Row,
  refusal: "push_approval_removed" | "repository_not_allowed",
  policy: SessionPushPolicy,
): Promise<void> {
  const receiptId = await insertRefusal(tx, {
    ownerId: row.ownerId,
    sessionId: row.sessionId,
    actor: null,
    requestId: null,
    operation: "resolve_push",
    refusal,
    result: {
      ...resultOf(row, { action: null, verdict: "refuse", refusal }),
      approved_by: (row.decidedBy as PushDecider | null) ?? null,
      policy_source: policy.source,
      agent_settings_revision: row.approvalSettingsRevision,
    },
  });
  await tx
    .update(pushRequests)
    .set({
      state: "rejected",
      decidedAt: sql`now()`,
      decidedBy: row.decidedBy ?? policy.decider,
      decisionReason: refusal,
      decisionReceiptId: receiptId,
      pushError: { ...pushRefusalError(refusal), refusal },
      pushStartedAt: null,
      leaseExpiresAt: null,
      ...(row.flow === "actions" &&
      row.pullRequestIntent !== null &&
      row.prState === null
        ? { prState: "cancelled", prError: refusal }
        : {}),
    })
    .where(eq(pushRequests.id, row.id));
  if (row.flow === "actions") {
    await notices.enqueueActionNotice(tx, {
      sessionId: row.sessionId,
      pushRequestId: row.id,
      notice: {
        result: "push_cancelled",
        repository: row.repositoryId,
        branch: row.targetBranch,
        commit: row.gitCommit,
        reason: refusal,
      },
    });
  }
}

// The routine whose run asked, for the request's record to name: nothing for
// a request no turn made, or one a person's turn made.
async function routineOfAsk(
  tx: Database,
  sessionId: string,
  actor: ReceiptActor | null,
  turnId: number | undefined,
) {
  if (turnId === undefined) return {};
  return routineOfTurn(tx, {
    sessionId,
    agentId: actor?.agent_id ?? null,
    turn: { id: turnId },
  });
}

async function insertRefusal(
  tx: Database,
  input: PushRefusalRecord,
): Promise<string> {
  const id = randomUUID();
  await insertPrincipalReceipt(tx, input, {
    id,
    ownerId: input.ownerId,
    operation: input.operation,
    targetRef: {
      session_id: input.sessionId,
      turn_id: null,
      request_id: input.result.push_request_id,
    },
    status: "failed",
    result: {
      ...input.result,
      ...(await routineOfAsk(tx, input.sessionId, input.actor, input.turnId)),
    },
    error: pushRefusalError(input.refusal, input.result.reason_code),
    actor: input.actor,
  });
  return id;
}

// The receipts here carry their own actor; the scope only finds the key.
type PushError = NonNullable<PushRequestSnapshot["push_error"]>;

/** `push_error` as written since it names its refusal; an older row's is null. */
function pushErrorOf(stored: unknown): PushError | null {
  if (typeof stored !== "object" || stored === null) return null;
  const { refusal, message, files } = stored as Record<string, unknown>;
  if (typeof refusal !== "string" || typeof message !== "string") return null;
  return {
    refusal: refusal as PushError["refusal"],
    message,
    ...(Array.isArray(files)
      ? { files: files.filter((name) => typeof name === "string") }
      : {}),
  };
}

function createScope(
  ownerId: string,
  sessionId: string,
  key: string,
): IdempotencyScope {
  return {
    principal: ownerId,
    operation: "request_push",
    resource: sessionId.toLowerCase(),
    key,
    actor: null,
    requestId: null,
  };
}

async function replayCreate(
  tx: Database,
  scope: ReturnType<typeof createScope>,
  payloadHash: string,
): Promise<PushWriteResult | null> {
  const existing = await findIdempotent(tx, scope);
  if (!existing) return null;
  if (existing.payloadHash !== payloadHash) return { outcome: "conflict" };
  const [row] = await tx
    .select()
    .from(pushRequests)
    .where(eq(pushRequests.requestReceiptId, existing.receiptId))
    .limit(1);
  return row ? { outcome: "replayed", request: publicPushRequest(row) } : null;
}

export function createPostgresPushRequests(
  db: Database,
  notices: SessionThreadNotices,
  sessionHeld?: SessionHoldParticipation["sessionHeld"],
): PushRequestStore & PushRequestDisplayReader {
  return {
    async findSession(ownerId, sessionId) {
      const [row] = await db
        .select({
          repositoryId: sessions.repositoryId,
          stopped: pushStopped,
          checkpointRevision: sessions.checkpointRevision,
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
        .where(
          and(
            eq(sessions.id, sessionId.toLowerCase()),
            eq(sessions.ownerId, ownerId),
          ),
        )
        .limit(1);
      if (row === undefined) return null;
      const policy = githubPolicyOfRow(row);
      return {
        repositoryId: row.repositoryId,
        agentDeleted: row.agentStatus === "archived",
        stopped: await sessionPushStopped(
          db,
          sessionId.toLowerCase(),
          row.stopped,
          sessionHeld,
        ),
        checkpointRevision: row.checkpointRevision,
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

    recordRefusal(input) {
      return insertRefusal(db, input);
    },

    replayCreate(input) {
      return replayCreate(
        db,
        createScope(input.ownerId, input.sessionId, input.idempotencyKey),
        input.payloadHash,
      );
    },

    create(input): Promise<PushWriteResult> {
      const sessionId = input.sessionId.toLowerCase();
      const targetBranch = input.targetBranch ?? pushBranchFor(sessionId);
      const scope = createScope(input.ownerId, sessionId, input.idempotencyKey);
      const refuse = async (
        tx: Database,
        refusal:
          | "not_found"
          | "request_open"
          | "checkpoint_moved"
          | "session_stopped",
        row: Row | null,
      ): Promise<PushWriteResult> => ({
        outcome: "refused",
        refusal,
        receiptId: await insertRefusal(tx, {
          ownerId: input.ownerId,
          sessionId,
          actor: input.actor,
          requestId: input.requestId,
          operation: "request_push",
          refusal,
          ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
          result: resultOf(row, {
            action: null,
            verdict: "refuse",
            refusal,
          }),
        }),
      });
      return db.transaction(async (tx) => {
        await lockIdempotencyScope(tx, scope);
        const [session] = await tx
          .select({
            checkpointRevision: sessions.checkpointRevision,
            stopped: pushStopped,
          })
          .from(sessions)
          .where(
            and(
              eq(sessions.id, sessionId),
              eq(sessions.ownerId, input.ownerId),
            ),
          )
          .limit(1)
          .for("update");
        if (!session) return refuse(tx, "not_found", null);
        if (
          await sessionPushStopped(tx, sessionId, session.stopped, sessionHeld)
        ) {
          return refuse(tx, "session_stopped", null);
        }
        const replay = await replayCreate(tx, scope, input.payloadHash);
        if (replay) return replay;
        const [open] = await tx
          .select()
          .from(pushRequests)
          .where(
            and(
              eq(pushRequests.sessionId, sessionId),
              eq(pushRequests.repositoryId, input.repositoryId),
              eq(pushRequests.targetBranch, targetBranch),
              inArray(pushRequests.state, [...OPEN_PUSH_REQUEST_STATES]),
            ),
          )
          .limit(1);
        if (open) return refuse(tx, "request_open", open);
        // The same target also waits while an earlier request's pull
        // request is still due or opening: two pushes must not become the
        // heads of each other's pull requests. Every creator passes here
        // (REST, the legacy MCP path, the intent runner), all under the
        // session row lock taken above.
        const [pending] = await tx
          .select()
          .from(pushRequests)
          .where(
            and(
              eq(pushRequests.sessionId, sessionId),
              eq(pushRequests.repositoryId, input.repositoryId),
              eq(pushRequests.targetBranch, targetBranch),
              inArray(pushRequests.prState, [...OPEN_PULL_REQUEST_STAGES]),
            ),
          )
          .limit(1);
        if (pending) {
          return {
            ...(await refuse(tx, "request_open", pending)),
            reason: "pull_request_pending",
          };
        }
        // An intent request pins the revision its turn ended on, which a
        // later turn's checkpoint may have passed; its source is verified
        // by the caller against that revision instead.
        if (
          input.origin !== "intent" &&
          session.checkpointRevision !== input.checkpointRevision
        ) {
          return refuse(tx, "checkpoint_moved", null);
        }
        const id = randomUUID();
        const receiptId = randomUUID();
        await insertAcceptance(
          tx,
          principalReceipt(input, {
            id: receiptId,
            ownerId: input.ownerId,
            operation: "request_push",
            targetRef: { session_id: sessionId, turn_id: null, request_id: id },
            status: "succeeded",
            result: {
              push_request_id: id,
              action: null,
              verdict: "allow",
              refusal: null,
              repository_id: input.repositoryId,
              checkpoint_revision: input.checkpointRevision,
              git_commit: input.gitCommit,
              target_branch: targetBranch,
              ...(await routineOfAsk(tx, sessionId, input.actor, input.turnId)),
              ...input.policyFields,
            } satisfies PushReceiptResult,
            actor: input.actor,
          }),
          {
            ...scope,
            payloadHash: input.payloadHash,
          },
        );
        // The policy that allows the push decides here, in the request's own
        // transaction; the executor judges it again before it pushes.
        const approval = input.policyApproval;
        const policy = {
          decider: {
            kind: "policy",
            agent_release_id: approval.releaseId,
            policy_source: approval.source,
            agent_settings_revision: approval.settingsRevision,
          } satisfies PushDecider,
          receiptId: randomUUID(),
          settingsRevision: approval.settingsRevision,
        };
        await insertSystemReceipt(tx, {
          id: policy.receiptId,
          ownerId: input.ownerId,
          requestId: null,
          operation: "resolve_push",
          targetRef: { session_id: sessionId, turn_id: null, request_id: id },
          status: "succeeded",
          result: {
            push_request_id: id,
            action: "approve",
            verdict: "allow",
            refusal: null,
            repository_id: input.repositoryId,
            checkpoint_revision: input.checkpointRevision,
            git_commit: input.gitCommit,
            target_branch: targetBranch,
            approved_by: policy.decider,
            ...input.policyFields,
          } satisfies PushReceiptResult,
          // No one decided: the policy did.
          actor: null,
        });
        const [row] = await tx
          .insert(pushRequests)
          .values({
            id,
            ownerId: input.ownerId,
            sessionId,
            repositoryId: input.repositoryId,
            repositoryBinding: input.repositoryBinding,
            checkpointRevision: input.checkpointRevision,
            gitCommit: input.gitCommit,
            targetBranch,
            requestedBy: input.actor,
            requestReceiptId: receiptId,
            // Taken after the session lock, not at transaction start: the
            // pull request schedule orders requests by this value under the
            // same lock, and a transaction that waited for the lock must not
            // look older than the one it waited for.
            createdAt: sql`clock_timestamp()`,
            // An intent request is always `actions`, whatever the setting
            // is when the runner makes it.
            origin: input.origin ?? "direct",
            flow:
              input.origin === "intent" ? "actions" : (input.flow ?? "legacy"),
            pullRequestIntent: input.pullRequestIntent ?? null,
            state: "approved",
            decidedBy: policy.decider,
            decidedAt: sql`now()`,
            decisionReceiptId: policy.receiptId,
            approvalBasis: "policy",
            approvalSettingsRevision: policy.settingsRevision,
          })
          .returning();
        if (!row) throw new Error("push request insert returned no row");
        return { outcome: "written", request: publicPushRequest(row) };
      });
    },

    async list(ownerId, sessionId) {
      const session = await this.findSession(ownerId, sessionId);
      if (!session) return null;
      const rows = await db
        .select()
        .from(pushRequests)
        .where(
          and(
            eq(pushRequests.sessionId, sessionId.toLowerCase()),
            eq(pushRequests.ownerId, ownerId),
          ),
        )
        .orderBy(desc(pushRequests.createdAt), desc(pushRequests.id));
      const recorded = await recordedPullRequests(db, rows);
      return rows.map((row) =>
        publicPushRequest(row, recorded.get(row.id) ?? null),
      );
    },

    async get(ownerId, sessionId, pushRequestId) {
      const [row] = await db
        .select()
        .from(pushRequests)
        .where(
          and(
            eq(pushRequests.id, pushRequestId.toLowerCase()),
            eq(pushRequests.sessionId, sessionId.toLowerCase()),
            eq(pushRequests.ownerId, ownerId),
          ),
        )
        .limit(1);
      if (!row) return null;
      const recorded = await recordedPullRequests(db, [row]);
      return publicPushRequest(row, recorded.get(row.id) ?? null);
    },

    snapshot(ownerId, rawSessionId, ref) {
      const sessionId = rawSessionId.toLowerCase();
      if (!UUID.test(sessionId)) return Promise.resolve(null);
      const byIntent = "pushIntentId" in ref;
      const wanted = (
        "pushIntentId" in ref ? ref.pushIntentId : ref.pushRequestId
      ).toLowerCase();
      if (!UUID.test(wanted)) return Promise.resolve(null);
      return db.transaction(
        async (tx) => {
          let intent: typeof pushIntents.$inferSelect | undefined;
          let requestId: string | null = null;
          if (byIntent) {
            [intent] = await tx
              .select()
              .from(pushIntents)
              .where(
                and(
                  eq(pushIntents.id, wanted),
                  eq(pushIntents.sessionId, sessionId),
                  eq(pushIntents.ownerId, ownerId),
                ),
              )
              .limit(1);
            if (!intent) return null;
            requestId = intent.pushRequestId;
          } else {
            requestId = wanted;
            [intent] = await tx
              .select()
              .from(pushIntents)
              .where(
                and(
                  eq(pushIntents.pushRequestId, wanted),
                  eq(pushIntents.sessionId, sessionId),
                  eq(pushIntents.ownerId, ownerId),
                ),
              )
              .limit(1);
          }
          const [request] =
            requestId === null
              ? []
              : await tx
                  .select()
                  .from(pushRequests)
                  .where(
                    and(
                      eq(pushRequests.id, requestId),
                      eq(pushRequests.sessionId, sessionId),
                      eq(pushRequests.ownerId, ownerId),
                    ),
                  )
                  .limit(1);
          if (!request && !intent) return null;
          const [pull] = request
            ? await tx
                .select({ number: pullRequests.number, url: pullRequests.url })
                .from(pullRequests)
                .where(eq(pullRequests.pushRequestId, request.id))
                .limit(1)
            : [];
          const scope = request ?? intent;
          if (!scope) return null;
          return {
            push_intent_id: intent?.id ?? null,
            intent_status: (intent?.status ??
              null) as PushRequestSnapshot["intent_status"],
            intent_refusal: (intent?.refusalCode ??
              null) as PushRequestSnapshot["intent_refusal"],
            push_request_id: request?.id ?? null,
            push_state: (request?.state ??
              null) as PushRequestSnapshot["push_state"],
            push_error: pushErrorOf(request?.pushError),
            repository_id: scope.repositoryId,
            target_branch: scope.targetBranch,
            pull_request_scheduled: request
              ? request.pullRequestIntent !== null
              : intent?.pullRequest != null,
            pull_request_stage: (request?.prState ??
              null) as PushRequestSnapshot["pull_request_stage"],
            pull_request_error: request?.prError ?? null,
            pull_request:
              pull?.number == null
                ? null
                : { number: pull.number, url: pull.url },
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async displayOf(ownerId, sessionId, pushRequestId) {
      if (!UUID.test(sessionId) || !UUID.test(pushRequestId)) return null;
      const [row] = await db
        .select({
          repositoryId: pushRequests.repositoryId,
          repositoryName: catalogName(sql`${pushRequests.repositoryId}`),
          targetBranch: pushRequests.targetBranch,
          gitCommit: pushRequests.gitCommit,
          state: pushRequests.state,
          decidedBy: pushRequests.decidedBy,
          createdAt: pushRequests.createdAt,
        })
        .from(pushRequests)
        .where(
          and(
            eq(pushRequests.id, pushRequestId.toLowerCase()),
            eq(pushRequests.sessionId, sessionId.toLowerCase()),
            eq(pushRequests.ownerId, ownerId),
          ),
        )
        .limit(1);
      if (!row) return null;
      const decider = (row.decidedBy as { actor_user_id?: unknown } | null)
        ?.actor_user_id;
      return {
        repositoryId: row.repositoryId,
        repositoryName: row.repositoryName,
        targetBranch: row.targetBranch,
        gitCommit: row.gitCommit,
        state: row.state as PushRequestState,
        decidedByUserId: typeof decider === "string" ? decider : null,
        createdAt: row.createdAt.toISOString(),
      };
    },

    claimNextApproved(leaseMs): Promise<PushJob | null> {
      return db.transaction(async (tx) => {
        // Requests whose session is held elsewhere, left for a later claim.
        const skipped: string[] = [];
        // Each closed or skipped request leaves the candidates, so this ends.
        for (;;) {
          const [candidate] = await tx
            .select()
            .from(pushRequests)
            .where(
              and(
                or(eq(pushRequests.state, "requested"), claimable),
                skipped.length === 0
                  ? undefined
                  : notInArray(pushRequests.id, skipped),
              ),
            )
            .orderBy(pushRequests.createdAt)
            .limit(1)
            .for("update", { skipLocked: true });
          if (!candidate) return null;
          const policy = await sessionPushPolicy(tx, candidate);
          const refusal =
            candidate.state === "requested"
              ? "push_approval_removed"
              : policy.allows
                ? null
                : "repository_not_allowed";
          if (refusal !== null) {
            // Closing writes the session's event and rows that reference it;
            // every writer takes it before the request (see finish). Holding the
            // request, this waits for no one.
            const [free] = await tx
              .select({ id: sessions.id })
              .from(sessions)
              .where(eq(sessions.id, candidate.sessionId))
              .for("update", { skipLocked: true });
            if (free === undefined) {
              skipped.push(candidate.id);
              continue;
            }
            await closeUnpushed(tx, notices, candidate, refusal, policy);
            continue;
          }
          const [row] = await tx
            .update(pushRequests)
            .set({
              state: "pushing",
              pushStartedAt: sql`now()`,
              pushAttempts: sql`${pushRequests.pushAttempts} + 1`,
              leaseExpiresAt: sql`now() + make_interval(secs => ${leaseMs / 1000})`,
            })
            .where(eq(pushRequests.id, candidate.id))
            .returning();
          if (!row) throw new Error("push request update returned no row");
          return {
            id: row.id,
            ownerId: row.ownerId,
            sessionId: row.sessionId,
            repositoryId: row.repositoryId,
            repositoryBinding: row.repositoryBinding,
            checkpointRevision: row.checkpointRevision,
            gitCommit: row.gitCommit,
            targetBranch: row.targetBranch,
            attempt: row.pushAttempts,
          };
        }
      });
    },

    async stillAllowed(job) {
      const [asked] = await db
        .select({
          request: pushRequests,
          agentId: agents.id,
          workspaceId: agents.workspaceId,
          attemptId: pushIntents.attemptId,
          turnId: pushIntents.turnId,
        })
        .from(pushRequests)
        .innerJoin(sessions, eq(sessions.id, pushRequests.sessionId))
        .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
        .leftJoin(agents, eq(agents.id, agentReleases.agentId))
        .leftJoin(pushIntents, eq(pushIntents.pushRequestId, pushRequests.id))
        .where(eq(pushRequests.id, job.id));
      if (asked === undefined) return false;
      const { request, agentId, workspaceId, attemptId, turnId } = asked;
      if (!(await sessionPushPolicy(db, request)).allows) return false;
      // A session with no agent has no budget, and no one to judge by it.
      if (agentId === null || workspaceId === null) return true;
      const { sessionId } = request;
      const { principal, actor_user_id } = request.requestedBy as ReceiptActor;
      const [spent, stands] = await Promise.all([
        agentBudgetSpent(db, workspaceId, agentId),
        attemptId !== null && turnId !== null
          ? attemptAskerStands(db, {
              sessionId,
              attemptId,
              workspaceId,
              agentId,
              turnId,
            })
          : // Asked for over the API, outside any turn.
            submitterStands(db, { id: sessionId, workspaceId }, agentId, {
              actorId: actor_user_id,
              requesterKind: principal.kind,
              requesterId: principal.id,
              requesterAuth: null,
            }),
      ]);
      return stands && !spent;
    },

    finish(job, outcome) {
      return db.transaction(async (tx) => {
        // The session first, then the request, as every other writer does:
        // the notice written below references the session, and a schedule
        // that holds the session while it waits for this request would
        // otherwise wait on each other.
        const [owner] = await tx
          .select({ sessionId: pushRequests.sessionId })
          .from(pushRequests)
          .where(eq(pushRequests.id, job.id))
          .limit(1);
        if (!owner) return false;
        await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.id, owner.sessionId))
          .for("update");
        const [row] = await tx
          .select()
          .from(pushRequests)
          .where(
            and(
              eq(pushRequests.id, job.id),
              eq(pushRequests.state, "pushing"),
              eq(pushRequests.pushAttempts, job.attempt),
            ),
          )
          .limit(1)
          .for("update");
        if (!row) return false;
        const [session] = await tx
          .select({ githubPolicySource: sessions.githubPolicySource })
          .from(sessions)
          .where(eq(sessions.id, row.sessionId))
          .limit(1);
        const pushed = outcome.state === "pushed";
        const error = pushed
          ? null
          : pushRefusalError(outcome.refusal, outcome.reasonCode);
        // What a person is told: a refusal with words of its own over the
        // wider one it came under.
        const reason = pushed
          ? null
          : (PERSON_REASONS.find((code) => code === outcome.reasonCode) ??
            outcome.refusal);
        const receiptId = randomUUID();
        await insertSystemReceipt(tx, {
          id: receiptId,
          ownerId: row.ownerId,
          requestId: null,
          operation: "push",
          targetRef: {
            session_id: row.sessionId,
            turn_id: null,
            request_id: row.id,
          },
          status: pushed ? "succeeded" : "failed",
          result: {
            ...resultOf(row, {
              action: null,
              verdict: pushed ? "allow" : "refuse",
              refusal: pushed ? null : outcome.refusal,
            }),
            remote_url: outcome.remoteUrl ?? null,
            remote_ref: outcome.remoteRef ?? null,
            previous_commit: pushed ? outcome.previousCommit : null,
            approved_by: (row.decidedBy as PushDecider | null) ?? null,
            reason_code:
              outcome.state === "failed" ? (outcome.reasonCode ?? null) : null,
            ...(outcome.state === "failed" && outcome.mismatches !== undefined
              ? { mismatches: outcome.mismatches }
              : {}),
            ...(outcome.state === "failed" && outcome.files !== undefined
              ? { files: outcome.files }
              : {}),
            policy_source: githubPolicySourceOf(session?.githubPolicySource),
            agent_settings_revision: row.approvalSettingsRevision,
          } satisfies PushReceiptResult,
          error,
        });
        await tx
          .update(pushRequests)
          .set({
            state: outcome.state,
            finishedAt: sql`now()`,
            leaseExpiresAt: null,
            // What `get_push_request` reads back as `push_error`.
            pushError:
              outcome.state === "failed"
                ? {
                    ...error,
                    refusal: outcome.refusal,
                    reason,
                    ...(outcome.files === undefined
                      ? {}
                      : { files: outcome.files }),
                  }
                : null,
            pushReceiptId: receiptId,
            // A pull request intent turns the finished push into a due
            // stage in this same write: the row is locked, so an intent
            // reserved meanwhile is either seen here or sees `pushed`.
            // Only the actions flow has a drain; a legacy request's pull
            // request is the follow-up turn's.
            ...(row.flow !== "actions" ||
            row.pullRequestIntent === null ||
            row.prState !== null
              ? {}
              : pushed
                ? { prState: "due", prNextAttemptAt: null }
                : {
                    prState: "cancelled",
                    prError:
                      outcome.reasonCode === "agent_deleted"
                        ? outcome.reasonCode
                        : outcome.refusal,
                  }),
          })
          .where(eq(pushRequests.id, row.id));
        if (row.flow === "actions") {
          const files =
            outcome.state === "failed"
              ? secretFilesOf(outcome.files ?? [])
              : [];
          await notices.enqueueActionNotice(tx, {
            sessionId: row.sessionId,
            pushRequestId: row.id,
            notice: {
              result: pushed ? "pushed" : "push_failed",
              repository: row.repositoryId,
              branch: row.targetBranch,
              commit: row.gitCommit,
              ...(reason === null ? {} : { reason }),
              ...(files.length === 0 ? {} : { files }),
            },
          });
        }
        return true;
      });
    },
  };
}
