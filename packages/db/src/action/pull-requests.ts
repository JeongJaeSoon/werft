import { randomUUID } from "node:crypto";
import {
  type GitHubPullRequestOutcomeMetadata,
  PULL_REQUEST_OUTCOME_TITLE_MAX_LENGTH,
  type PullRequest,
  type PullRequestReceiptResult,
} from "@werft-ai/contracts";
import {
  PULL_REQUEST_REFUSAL_ERRORS,
  type PullRequestReceipt,
  type PullRequestStore,
} from "@werft-ai/platform";
import { and, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import { holdOpened } from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  pullRequests,
  sessionOutcomes,
  sessionPushes,
  sessions,
} from "../schema.ts";
import {
  insertPrincipalReceipt,
  queueAchievementJudgment,
  sessionFrozen,
} from "../sessions/index.ts";
import { knownState } from "./push-state.ts";

type Row = typeof pullRequests.$inferSelect;

/** Null for a row of the first versions, which kept its URL alone. */
function publicPullRequest(row: Row): PullRequest | null {
  if (
    row.sessionId === null ||
    row.repositoryId === null ||
    row.number === null ||
    row.head === null ||
    row.base === null ||
    row.receiptId === null ||
    row.createdAt === null
  ) {
    return null;
  }
  return {
    session_id: row.sessionId,
    repository_id: row.repositoryId,
    number: row.number,
    url: row.url,
    head: row.head,
    base: row.base,
    created_at: row.createdAt.toISOString(),
    receipt_id: row.receiptId,
  };
}

async function insertReceipt(
  tx: Database,
  input: PullRequestReceipt,
): Promise<string> {
  const id = randomUUID();
  const { refusal } = input.result;
  await insertPrincipalReceipt(tx, input, {
    id,
    ownerId: input.ownerId,
    operation: input.operation,
    targetRef: {
      session_id: input.sessionId,
      turn_id: null,
      request_id: null,
    },
    status: refusal === null ? "succeeded" : "failed",
    result: input.result,
    error: refusal === null ? null : PULL_REQUEST_REFUSAL_ERRORS[refusal],
    actor: input.actor,
  });
  return id;
}

/** The session's release and its agent, which every outcome copies. */
export async function sessionRelease(
  tx: Database,
  sessionId: string,
): Promise<{ agentReleaseId: string | null; agentId: string | null }> {
  const [release] = await tx
    .select({
      agentReleaseId: sessions.agentReleaseId,
      agentId: agentReleases.agentId,
    })
    .from(sessions)
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return {
    agentReleaseId: release?.agentReleaseId ?? null,
    agentId: release?.agentId ?? null,
  };
}

function outcomeTitle(title: string | null): string | null {
  return title === null
    ? null
    : title.slice(0, PULL_REQUEST_OUTCOME_TITLE_MAX_LENGTH);
}

/**
 * The `github_pull_request` outcome of a recorded pull request, its agent
 * copied from the session's release. Kept if the session already has one
 * for the URL; a new one queues a judgment of the session.
 */
export async function insertPullRequestOutcome(
  tx: Database,
  input: {
    ownerId: string;
    sessionId: string;
    url: string;
    repositoryId: string;
    number: number;
    title: string | null;
    head: string;
    base: string;
    adopted: boolean | null;
    receiptId: string;
    createdAt: Date;
  },
): Promise<void> {
  const release = await sessionRelease(tx, input.sessionId);
  const inserted = await tx
    .insert(sessionOutcomes)
    .values({
      id: randomUUID(),
      ownerId: input.ownerId,
      sessionId: input.sessionId,
      agentReleaseId: release.agentReleaseId,
      agentId: release.agentId,
      type: "github_pull_request",
      url: input.url,
      repositoryId: input.repositoryId,
      externalId: String(input.number),
      state: "open",
      stateChangedAt: input.createdAt,
      metadata: {
        title: outcomeTitle(input.title),
        head: input.head,
        base: input.base,
        adopted: input.adopted,
        merge_commit_sha: null,
        additions: null,
        deletions: null,
        changed_files: null,
        commits: null,
      } satisfies GitHubPullRequestOutcomeMetadata,
      receiptId: input.receiptId,
      createdAt: input.createdAt,
    })
    .onConflictDoNothing({
      target: [
        sessionOutcomes.sessionId,
        sessionOutcomes.type,
        sessionOutcomes.url,
      ],
    })
    .returning({ id: sessionOutcomes.id });
  if (inserted.length > 0) await queueAchievementJudgment(tx, input.sessionId);
}

const BRANCH_REF = "refs/heads/";

/**
 * Notes on the push that sent `commit` to `head` that GitHub is about to be
 * asked to open its pull request: push-looks.ts asks later if no answer comes.
 */
async function beginOpening(
  db: Database,
  at: {
    sessionId: string;
    repositoryId: string;
    head: string;
    commit: string;
  },
): Promise<void> {
  await db
    .update(sessionPushes)
    .set({ pullRequestSentAt: sql`now()`, askedAt: null })
    .where(
      eq(
        sessionPushes.id,
        sql`(SELECT p.id FROM session_pushes p
          WHERE p.session_id = ${at.sessionId}::uuid
            AND p.repository_id = ${at.repositoryId}
            AND p.ref = ${BRANCH_REF + at.head}
            AND p.commit = ${at.commit}
            AND coalesce(nullif(p.later_answer, 'unconfirmed'), p.state) <> 'refused'
          ORDER BY p.sent_at DESC LIMIT 1)`,
      ),
    );
}

/** It is known by now whether the session's branch has its pull request. */
async function endOpening(
  db: Database,
  at: { sessionId: string; repositoryId: string; head: string },
): Promise<void> {
  await db
    .update(sessionPushes)
    .set({ pullRequestSentAt: null })
    .where(
      and(
        eq(sessionPushes.sessionId, at.sessionId),
        eq(sessionPushes.repositoryId, at.repositoryId),
        eq(sessionPushes.ref, BRANCH_REF + at.head),
        isNotNull(sessionPushes.pullRequestSentAt),
      ),
    );
}

/** The write behind the store's, for a caller that holds the transaction. */
export async function savePullRequest(
  tx: Database,
  input: Parameters<PullRequestStore["savePullRequest"]>[0],
): Promise<{ pullRequest: PullRequest; created: boolean; receiptId: string }> {
  const { sessionId, url } = input;
  const isIt = and(
    eq(pullRequests.sessionId, sessionId),
    eq(pullRequests.url, url),
  );
  // Two calls at once record one pull request.
  await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .for("update");
  await endOpening(tx, input);
  const [same] = await tx.select().from(pullRequests).where(isIt).limit(1);
  const recorded = same === undefined ? null : publicPullRequest(same);
  const created = same === undefined && input.created;
  const shown = recorded ?? {
    repository_id: input.repositoryId,
    number: input.number,
    url,
    head: input.head,
    base: input.base,
  };
  const receiptId = await insertReceipt(tx, {
    ...input,
    operation: "open_pull_request",
    result: {
      verdict: "allow",
      refusal: null,
      repository_id: shown.repository_id,
      number: shown.number,
      url: shown.url,
      head: shown.head,
      base: shown.base,
      created,
      ...(input.template == null ? {} : { template: input.template }),
    } satisfies PullRequestReceiptResult,
  });
  if (recorded !== null) {
    return { pullRequest: recorded, created: false, receiptId };
  }
  const values = {
    sessionId,
    url,
    ownerId: input.ownerId,
    repositoryId: input.repositoryId,
    number: input.number,
    head: input.head,
    base: input.base,
    receiptId,
    createdAt: sql`now()`,
  };
  // A row that has its URL alone is filled in, not written twice.
  const [row] =
    same === undefined
      ? await tx.insert(pullRequests).values(values).returning()
      : await tx.update(pullRequests).set(values).where(isIt).returning();
  const pullRequest = row && publicPullRequest(row);
  if (!pullRequest) throw new Error("the pull request was not recorded");
  await insertPullRequestOutcome(tx, {
    ownerId: input.ownerId,
    sessionId,
    url,
    repositoryId: input.repositoryId,
    number: input.number,
    title: input.title,
    head: input.head,
    base: input.base,
    adopted: !input.created,
    receiptId,
    createdAt: new Date(pullRequest.created_at),
  });
  if (created) {
    await holdOpened(tx, {
      sessionId,
      repositoryId: input.repositoryId,
      pullRequestNumber: input.number,
      githubRepositoryId: input.githubRepositoryId ?? null,
      turnSequence: input.turnSequence ?? null,
      follow: input.follow === true,
    });
  }
  return { pullRequest, created, receiptId };
}

export function createPostgresPullRequests(db: Database): PullRequestStore {
  /** The session, for an owner that has it. */
  const ownSession = (ownerId: string, sessionId: string) =>
    and(
      eq(sessions.id, sessionId.toLowerCase()),
      eq(sessions.ownerId, ownerId),
    );

  return {
    async previewAgent(ownerId, sessionId) {
      const [row] = await db
        .select({ agentId: agentReleases.agentId })
        .from(sessions)
        .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
        .where(and(ownSession(ownerId, sessionId), eq(sessions.preview, true)))
        .limit(1);
      return row?.agentId ?? null;
    },

    async isFrozenSession(ownerId, sessionId) {
      const [row] = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(ownSession(ownerId, sessionId), sessionFrozen()))
        .limit(1);
      return row !== undefined;
    },

    async repositoryOf(ownerId, sessionId) {
      const [row] = await db
        .select({ repositoryId: sessions.repositoryId })
        .from(sessions)
        .where(ownSession(ownerId, sessionId))
        .limit(1);
      return row?.repositoryId ?? null;
    },

    async findPush(sessionId, repositoryId, branch, commit) {
      const rows = await db
        .select({
          commit: sessionPushes.commit,
          turnSequence: sessionPushes.turnSequence,
        })
        .from(sessionPushes)
        .where(
          and(
            eq(sessionPushes.sessionId, sessionId.toLowerCase()),
            eq(sessionPushes.repositoryId, repositoryId),
            eq(sessionPushes.ref, `refs/heads/${branch}`),
            isNotNull(sessionPushes.commit),
            ne(knownState, "refused"),
          ),
        )
        .orderBy(desc(sessionPushes.sentAt));
      const sent = rows.find((row) => row.commit === commit);
      if (sent) return { turnSequence: sent.turnSequence };
      return rows.length > 0 ? "another" : null;
    },

    async listPullRequests(ownerId, sessionId) {
      const rows = await db
        .select()
        .from(pullRequests)
        .where(
          and(
            eq(pullRequests.ownerId, ownerId),
            eq(pullRequests.sessionId, sessionId.toLowerCase()),
          ),
        )
        .orderBy(desc(pullRequests.createdAt), desc(pullRequests.url));
      return rows.flatMap((row) => publicPullRequest(row) ?? []);
    },

    async findPullRequest(ownerId, sessionId, repositoryId, number) {
      const [row] = await db
        .select()
        .from(pullRequests)
        .where(
          and(
            eq(pullRequests.ownerId, ownerId),
            eq(pullRequests.sessionId, sessionId.toLowerCase()),
            eq(pullRequests.repositoryId, repositoryId),
            eq(pullRequests.number, number),
          ),
        )
        .limit(1);
      return row ? publicPullRequest(row) : null;
    },

    recordReceipt(input) {
      return insertReceipt(db, input);
    },

    recordStateChange({ url, outcome, ...input }) {
      return db.transaction(async (tx) => {
        const receiptId = await insertReceipt(tx, input);
        // closed_at too: the refresher skips one closed over 30 days ago. The
        // lease too: a read that began before this change must not finish.
        const changed = and(
          eq(sessionOutcomes.sessionId, input.sessionId),
          eq(sessionOutcomes.type, "github_pull_request"),
          eq(sessionOutcomes.url, url),
          ne(sessionOutcomes.state, "merged"),
        );
        await tx
          .update(sessionOutcomes)
          .set({
            stateCheckedAt: null,
            closedAt: null,
            leaseToken: null,
            leaseExpiresAt: null,
          })
          .where(changed);
        // A close is written at once, so the refresher sees no change and the
        // judgment is queued here. A merge is left for its read: a merged row
        // is never read again, and only that read fills it.
        if (outcome === "closed") {
          const moved = await tx
            .update(sessionOutcomes)
            .set({ state: "closed", stateChangedAt: new Date() })
            .where(and(changed, eq(sessionOutcomes.state, "open")))
            .returning({ id: sessionOutcomes.id });
          if (moved.length > 0) {
            await queueAchievementJudgment(tx, input.sessionId);
          }
        }
        return receiptId;
      });
    },

    beginOpening: (at) => beginOpening(db, at),
    endOpening: (at) => endOpening(db, at),

    savePullRequest(input) {
      return db.transaction((tx) => savePullRequest(tx, input));
    },
  };
}
