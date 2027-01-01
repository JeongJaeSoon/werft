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
  sessionOutcomes,
  sessionPushes,
  sessions,
} from "../schema.ts";
import {
  insertPrincipalReceipt,
  isPullRequestRow,
  queueAchievementJudgment,
  sessionFrozen,
} from "../sessions/index.ts";
import { knownState } from "./push-state.ts";

type Row = typeof sessionOutcomes.$inferSelect;
type PullRequestInput = Parameters<PullRequestStore["savePullRequest"]>[0];

const isPullRequest = isPullRequestRow(sessionOutcomes.type);

/** Null for a row of the first versions, which kept its URL alone. */
function publicPullRequest(row: Row): PullRequest | null {
  const { head, base } = row.metadata;
  if (
    row.repositoryId === null ||
    row.externalId === null ||
    typeof head !== "string" ||
    typeof base !== "string" ||
    row.receiptId === null
  ) {
    return null;
  }
  return {
    session_id: row.sessionId,
    repository_id: row.repositoryId,
    number: Number(row.externalId),
    url: row.url,
    head,
    base,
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
 * Records a pull request, its agent copied from the session's release. A row
 * of the first versions, which kept its URL alone, is filled in, or goes for
 * this one where its state was not read yet (`pull_requests_follow_outcome`).
 */
async function writePullRequest(
  tx: Database,
  input: PullRequestInput,
  receiptId: string,
): Promise<Row | undefined> {
  const release = await sessionRelease(tx, input.sessionId);
  const [row] = await tx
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
      stateChangedAt: sql`now()`,
      metadata: {
        title: outcomeTitle(input.title),
        head: input.head,
        base: input.base,
        adopted: !input.created,
        merge_commit_sha: null,
        additions: null,
        deletions: null,
        changed_files: null,
        commits: null,
      } satisfies GitHubPullRequestOutcomeMetadata,
      receiptId,
      createdAt: sql`now()`,
    })
    .onConflictDoUpdate({
      target: [
        sessionOutcomes.sessionId,
        sessionOutcomes.type,
        sessionOutcomes.url,
      ],
      set: {
        repositoryId: input.repositoryId,
        externalId: String(input.number),
        metadata: sql`${sessionOutcomes.metadata} || jsonb_build_object('head', ${input.head}::text, 'base', ${input.base}::text)`,
        receiptId,
      },
    })
    .returning();
  return row;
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
  input: PullRequestInput,
): Promise<{ pullRequest: PullRequest; created: boolean; receiptId: string }> {
  const { sessionId, url } = input;
  const isIt = and(
    eq(sessionOutcomes.sessionId, sessionId),
    isPullRequest,
    eq(sessionOutcomes.url, url),
  );
  // Two calls at once record one pull request.
  await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .for("update");
  await endOpening(tx, input);
  const [same] = await tx.select().from(sessionOutcomes).where(isIt).limit(1);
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
  const row = await writePullRequest(tx, input, receiptId);
  const pullRequest = row && publicPullRequest(row);
  if (!pullRequest) throw new Error("the pull request was not recorded");
  if (same === undefined) await queueAchievementJudgment(tx, sessionId);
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
        .from(sessionOutcomes)
        .where(
          and(
            eq(sessionOutcomes.ownerId, ownerId),
            eq(sessionOutcomes.sessionId, sessionId.toLowerCase()),
            isPullRequest,
          ),
        )
        .orderBy(desc(sessionOutcomes.createdAt), desc(sessionOutcomes.url));
      return rows.flatMap((row) => publicPullRequest(row) ?? []);
    },

    async findPullRequest(ownerId, sessionId, repositoryId, number) {
      const [row] = await db
        .select()
        .from(sessionOutcomes)
        .where(
          and(
            eq(sessionOutcomes.ownerId, ownerId),
            eq(sessionOutcomes.sessionId, sessionId.toLowerCase()),
            isPullRequest,
            eq(sessionOutcomes.repositoryId, repositoryId),
            eq(sessionOutcomes.externalId, String(number)),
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
          isPullRequest,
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
            .where(
              and(
                changed,
                // One not read yet gets its state from its first read alone.
                eq(sessionOutcomes.type, "github_pull_request"),
                eq(sessionOutcomes.state, "open"),
              ),
            )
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
