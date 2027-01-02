import { randomUUID } from "node:crypto";
import {
  GITHUB_GATE_RECEIPT_OPERATION_VALUES,
  GITHUB_PURPOSE_VALUES,
  GITHUB_REFUSAL_VALUES,
  GITHUB_REVIEW_EVENT_VALUES,
  type GitHubPullRequestOutcomeMetadata,
  type GitHubPullRequestOutcomeState,
  type GitHubPurpose,
  type GitHubRefusal,
  type GitHubReviewOutcomeMetadata,
  type SessionGitHubRefusal,
  type SessionOutcome,
  type SessionOutcomeCheckError,
} from "@werft-ai/contracts";
import type {
  ClaimedOutcome,
  FilesRead,
  SessionOutcomeStore,
} from "@werft-ai/platform";
import { and, asc, eq, ne, type SQL, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { outcomeRefreshQuotas, sessionOutcomes, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { queueAchievementJudgment } from "./achievement-judgments.ts";
import { isPullRequestRow, UNREAD_PULL_REQUEST } from "./pull-request-rows.ts";

// A unit's hourly budget is this share of its rate limit.
const BUDGET_SHARE = 0.2;
const BUDGET_UNKNOWN = 1000;

// Due for a read: never answered, or answered longer ago than the state's
// interval. A merged one, and one closed over 30 days ago, are not read again.
const due = sql`${isPullRequestRow(sessionOutcomes.type)}
  AND ${sessionOutcomes.state} <> 'merged'
  AND (${sessionOutcomes.leaseExpiresAt} IS NULL OR ${sessionOutcomes.leaseExpiresAt} < now())
  AND (
    (${sessionOutcomes.state} = 'open' AND (
      ${sessionOutcomes.stateCheckedAt} IS NULL
      OR ${sessionOutcomes.stateCheckedAt} < now() - CASE
        WHEN ${sessionOutcomes.createdAt} > now() - interval '1 day' THEN interval '5 minutes'
        WHEN ${sessionOutcomes.createdAt} > now() - interval '30 days' THEN interval '1 hour'
        ELSE interval '1 day' END))
    OR (${sessionOutcomes.state} = 'closed'
      AND (${sessionOutcomes.closedAt} IS NULL OR ${sessionOutcomes.closedAt} > now() - interval '30 days')
      AND (${sessionOutcomes.stateCheckedAt} IS NULL
        OR ${sessionOutcomes.stateCheckedAt} < now() - interval '1 day'))
  )`;

type Row = typeof sessionOutcomes.$inferSelect;

function metadataOf(row: Row): GitHubPullRequestOutcomeMetadata {
  const value = row.metadata as Partial<GitHubPullRequestOutcomeMetadata>;
  const count = (field: unknown) =>
    typeof field === "number" && Number.isInteger(field) && field >= 0
      ? field
      : null;
  return {
    title: typeof value.title === "string" ? value.title : null,
    head: typeof value.head === "string" ? value.head : "",
    base: typeof value.base === "string" ? value.base : "",
    adopted: typeof value.adopted === "boolean" ? value.adopted : null,
    merge_commit_sha:
      typeof value.merge_commit_sha === "string"
        ? value.merge_commit_sha
        : null,
    additions: count(value.additions),
    deletions: count(value.deletions),
    changed_files: count(value.changed_files),
    commits: count(value.commits),
    file_changes:
      row.filesAdded === null ||
      row.filesModified === null ||
      row.filesRemoved === null
        ? null
        : {
            added: row.filesAdded,
            modified: row.filesModified,
            removed: row.filesRemoved,
          },
  };
}

function reviewMetadataOf(row: Row): GitHubReviewOutcomeMetadata {
  const value = row.metadata as Partial<GitHubReviewOutcomeMetadata>;
  return {
    number: typeof value.number === "number" ? value.number : 0,
    event: GITHUB_REVIEW_EVENT_VALUES.includes(
      value.event as GitHubReviewOutcomeMetadata["event"],
    )
      ? (value.event as GitHubReviewOutcomeMetadata["event"])
      : "COMMENT",
    commit_id: typeof value.commit_id === "string" ? value.commit_id : "",
    opened_by_session_id:
      typeof value.opened_by_session_id === "string"
        ? value.opened_by_session_id
        : null,
  };
}

function publicOutcome(row: Row): SessionOutcome {
  const fields = {
    id: row.id,
    url: row.url,
    repository_id: row.repositoryId,
    external_id: row.externalId,
    state_changed_at: row.stateChangedAt.toISOString(),
    merged_at: row.mergedAt?.toISOString() ?? null,
    closed_at: row.closedAt?.toISOString() ?? null,
    state_checked_at: row.stateCheckedAt?.toISOString() ?? null,
    check_error: row.checkError,
    created_at: row.createdAt.toISOString(),
  };
  return row.type === "github_review"
    ? {
        ...fields,
        type: "github_review",
        state: "submitted",
        metadata: reviewMetadataOf(row),
      }
    : {
        ...fields,
        type: "github_pull_request",
        state: row.state as GitHubPullRequestOutcomeState,
        metadata: metadataOf(row),
      };
}

// What the unit has left of this hour's budget, 0 while it is paused, under
// the quota row's lock until the transaction ends: the row lock makes the
// check and the spend one step for every replica, so two claims or spends of
// one unit never pass the budget together.
async function budgetLeft(tx: Database, quotaKey: string): Promise<number> {
  await tx
    .insert(outcomeRefreshQuotas)
    .values({ quotaKey })
    .onConflictDoNothing();
  const [quota] = await tx
    .select({
      rateLimit: outcomeRefreshQuotas.rateLimit,
      used: sql<number>`CASE WHEN ${outcomeRefreshQuotas.windowStart} < now() - interval '1 hour' THEN 0 ELSE ${outcomeRefreshQuotas.used} END`.mapWith(
        Number,
      ),
      paused: sql<boolean>`coalesce(${outcomeRefreshQuotas.pausedUntil} > now(), false)`,
      stale: sql<boolean>`${outcomeRefreshQuotas.windowStart} < now() - interval '1 hour'`,
    })
    .from(outcomeRefreshQuotas)
    .where(eq(outcomeRefreshQuotas.quotaKey, quotaKey))
    .for("update");
  if (!quota) throw new Error("outcome quota row missing");
  if (quota.stale) {
    await tx
      .update(outcomeRefreshQuotas)
      .set({ windowStart: sql`now()`, used: 0 })
      .where(eq(outcomeRefreshQuotas.quotaKey, quotaKey));
  }
  if (quota.paused) return 0;
  const budget =
    quota.rateLimit === null
      ? BUDGET_UNKNOWN
      : Math.floor(quota.rateLimit * BUDGET_SHARE);
  return budget - quota.used;
}

async function spendQuota(
  tx: Database,
  quotaKey: string,
  requests: number,
): Promise<void> {
  await tx
    .update(outcomeRefreshQuotas)
    .set({ used: sql`${outcomeRefreshQuotas.used} + ${requests}` })
    .where(eq(outcomeRefreshQuotas.quotaKey, quotaKey));
}

/** Has what tells a session's pull requests in Slack take `url` as told. */
type PullRequestKnown = (
  tx: Database,
  pullRequest: { sessionId: string; url: string },
) => Promise<void>;

/**
 * Makes the pull request one like any other, with the state its first read
 * said. That it was merged or closed is no news: no judgment is queued, no
 * channel is told, and the rule that closes a task passes it by.
 */
async function firstRead(
  tx: Database,
  held: SQL | undefined,
  read: PgUpdateSetSource<typeof sessionOutcomes> &
    Pick<Row, "state" | "mergedAt" | "closedAt">,
  metadata: object,
  known: PullRequestKnown,
): Promise<boolean> {
  const [found] = await tx
    .select({ sessionId: sessionOutcomes.sessionId })
    .from(sessionOutcomes)
    .where(held);
  if (!found) return false;
  // The lock a save of the same pull request takes first.
  await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.id, found.sessionId))
    .for("update");
  const [row] = await tx
    .select()
    .from(sessionOutcomes)
    .where(held)
    .for("update");
  if (!row) return false;
  const [saved] = await tx
    .select({ id: sessionOutcomes.id })
    .from(sessionOutcomes)
    .where(
      and(
        eq(sessionOutcomes.sessionId, row.sessionId),
        eq(sessionOutcomes.type, "github_pull_request"),
        eq(sessionOutcomes.url, row.url),
      ),
    );
  if (saved) {
    await tx.delete(sessionOutcomes).where(eq(sessionOutcomes.id, row.id));
    return true;
  }
  await tx
    .update(sessionOutcomes)
    .set({
      ...read,
      type: "github_pull_request",
      stateChangedAt: read.mergedAt ?? read.closedAt ?? row.stateChangedAt,
      metadata: {
        ...row.metadata,
        ...metadata,
        ...(read.state === "open" ? {} : { settled_before_read: true }),
      },
    })
    .where(eq(sessionOutcomes.id, row.id));
  await known(tx, row);
  return true;
}

export function createPostgresSessionOutcomes(
  db: Database,
  known: PullRequestKnown,
): SessionOutcomeStore {
  async function owned(ownerId: string, sessionId: string): Promise<boolean> {
    const [row] = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.ownerId, ownerId)))
      .limit(1);
    return row !== undefined;
  }

  return {
    async dueRepositories() {
      const rows = await db
        .selectDistinct({ repositoryId: sessionOutcomes.repositoryId })
        .from(sessionOutcomes)
        .where(and(due, sql`${sessionOutcomes.repositoryId} IS NOT NULL`));
      return rows.flatMap((row) =>
        row.repositoryId === null ? [] : [row.repositoryId],
      );
    },

    claim(input) {
      if (input.repositoryIds.length === 0 || input.max <= 0) {
        return Promise.resolve([]);
      }
      return db.transaction(async (tx) => {
        const take = Math.min(input.max, await budgetLeft(tx, input.quotaKey));
        if (take <= 0) return [];
        const leaseToken = randomUUID();
        const repositories = sql.join(
          input.repositoryIds.map((id) => sql`${id}`),
          sql`, `,
        );
        const claimed = await tx
          .update(sessionOutcomes)
          .set({
            leaseToken,
            leaseExpiresAt: sql`now() + make_interval(secs => ${input.leaseMs / 1000})`,
          })
          .where(
            sql`${sessionOutcomes.id} IN (SELECT ${sessionOutcomes.id} FROM ${sessionOutcomes} WHERE ${due} AND ${sessionOutcomes.repositoryId} IN (${repositories}) AND ${sessionOutcomes.externalId} IS NOT NULL ORDER BY ${sessionOutcomes.stateCheckedAt} NULLS FIRST, ${sessionOutcomes.createdAt} LIMIT ${take} FOR UPDATE SKIP LOCKED)`,
          )
          .returning();
        if (claimed.length > 0) {
          await spendQuota(tx, input.quotaKey, claimed.length);
        }
        return claimed.flatMap((row): ClaimedOutcome[] => {
          const number = Number(row.externalId);
          // `due` claims pull requests only; a review is never read again.
          if (
            row.type === "github_review" ||
            row.state === "submitted" ||
            row.repositoryId === null ||
            !Number.isSafeInteger(number)
          ) {
            return [];
          }
          return [
            {
              id: row.id,
              sessionId: row.sessionId,
              repositoryId: row.repositoryId,
              number,
              state: row.state,
              leaseToken,
              filesRead: (row.metadata as { files_read?: FilesRead })
                .files_read,
            },
          ];
        });
      });
    },

    spend(quotaKey, requests) {
      return db.transaction(async (tx) => {
        if ((await budgetLeft(tx, quotaKey)) < requests) return false;
        await spendQuota(tx, quotaKey, requests);
        return true;
      });
    },

    async finish(outcome, check) {
      const held = and(
        eq(sessionOutcomes.id, outcome.id),
        eq(sessionOutcomes.leaseToken, outcome.leaseToken),
      );
      const released = { leaseToken: null, leaseExpiresAt: null };
      if (check.kind === "release") {
        const rows = await db
          .update(sessionOutcomes)
          .set(released)
          .where(held)
          .returning({ id: sessionOutcomes.id });
        return rows.length > 0;
      }
      if (check.kind === "error") {
        const rows = await db
          .update(sessionOutcomes)
          .set({
            ...released,
            checkError: check.checkError as SessionOutcomeCheckError,
            stateCheckedAt: sql`now()`,
          })
          .where(held)
          .returning({ id: sessionOutcomes.id });
        return rows.length > 0;
      }
      const state: GitHubPullRequestOutcomeState = check.state;
      const read = {
        ...released,
        state,
        mergedAt: check.mergedAt,
        closedAt: check.closedAt,
        checkError: null,
        stateCheckedAt: sql`now()`,
        ...(check.fileChanges === null
          ? {}
          : {
              filesAdded: check.fileChanges.added,
              filesModified: check.fileChanges.modified,
              filesRemoved: check.fileChanges.removed,
            }),
      };
      const unread = and(held, eq(sessionOutcomes.type, UNREAD_PULL_REQUEST));
      return db.transaction(async (tx) => {
        if (await firstRead(tx, unread, read, check.metadata, known)) {
          return true;
        }
        const [before] = await tx
          .select({ state: sessionOutcomes.state })
          .from(sessionOutcomes)
          .where(held)
          .for("update");
        if (!before) return false;
        // One settled before its first read is like any other once it moves.
        const metadata = sql`${sessionOutcomes.metadata}${before.state === state ? sql`` : sql` - 'settled_before_read'`}`;
        await tx
          .update(sessionOutcomes)
          .set({
            ...read,
            stateChangedAt: sql`CASE WHEN ${sessionOutcomes.state} = ${state} THEN ${sessionOutcomes.stateChangedAt} ELSE now() END`,
            metadata: sql`${metadata} || ${JSON.stringify(check.metadata)}::jsonb`,
          })
          .where(held);
        // A pull request merged or closed is changed evidence.
        if (before.state !== state) {
          await queueAchievementJudgment(tx, outcome.sessionId);
        }
        return true;
      });
    },

    async failDue(repositoryIds, checkError, limit) {
      if (repositoryIds.length === 0 || limit <= 0) return 0;
      const repositories = sql.join(
        repositoryIds.map((id) => sql`${id}`),
        sql`, `,
      );
      const rows = await db
        .update(sessionOutcomes)
        // An expired lease goes too, so its late answer cannot land on this.
        .set({
          checkError,
          stateCheckedAt: sql`now()`,
          leaseToken: null,
          leaseExpiresAt: null,
        })
        .where(
          sql`${sessionOutcomes.id} IN (SELECT ${sessionOutcomes.id} FROM ${sessionOutcomes} WHERE ${due} AND ${sessionOutcomes.repositoryId} IN (${repositories}) ORDER BY ${sessionOutcomes.stateCheckedAt} NULLS FIRST, ${sessionOutcomes.createdAt} LIMIT ${limit} FOR UPDATE SKIP LOCKED)`,
        )
        .returning({ id: sessionOutcomes.id });
      return rows.length;
    },

    async noteRateLimit(quotaKey, input) {
      await db
        .insert(outcomeRefreshQuotas)
        .values({
          quotaKey,
          rateLimit: input.limit,
          pausedUntil: input.pausedUntil,
        })
        .onConflictDoUpdate({
          target: outcomeRefreshQuotas.quotaKey,
          set: {
            rateLimit: sql`coalesce(${input.limit}::integer, ${outcomeRefreshQuotas.rateLimit})`,
            pausedUntil:
              input.pausedUntil === null
                ? sql`${outcomeRefreshQuotas.pausedUntil}`
                : sql`greatest(${outcomeRefreshQuotas.pausedUntil}, ${input.pausedUntil.toISOString()}::timestamptz)`,
          },
        });
    },

    async list(ownerId, rawSessionId, { cursor, limit }) {
      const sessionId = rawSessionId.toLowerCase();
      if (!(await owned(ownerId, sessionId))) return null;
      const after = cursor ? decodeCreatedAtCursor(cursor) : null;
      const rows = await db
        .select({
          outcome: sessionOutcomes,
          cursorAt: sql<string>`${sessionOutcomes.createdAt}::text`,
        })
        .from(sessionOutcomes)
        .where(
          and(
            eq(sessionOutcomes.ownerId, ownerId),
            eq(sessionOutcomes.sessionId, sessionId),
            ne(sessionOutcomes.type, UNREAD_PULL_REQUEST),
            after
              ? sql`(${sessionOutcomes.createdAt}, ${sessionOutcomes.id}) > (${after.created_at}::timestamptz, ${after.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(asc(sessionOutcomes.createdAt), asc(sessionOutcomes.id))
        .limit(limit + 1)
        .catch(rethrowCursorCastError);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map(({ outcome }) => publicOutcome(outcome)),
        next_cursor:
          rows.length > limit && last
            ? encodeCreatedAtCursor({
                created_at: last.cursorAt,
                id: last.outcome.id,
              })
            : null,
      };
    },

    async refusals(ownerId, rawSessionId, limit) {
      const sessionId = rawSessionId.toLowerCase();
      if (!(await owned(ownerId, sessionId))) return null;
      const listed = (values: readonly string[]) =>
        sql.join(
          values.map((value) => sql`${value}`),
          sql`, `,
        );
      const operations = listed(GITHUB_GATE_RECEIPT_OPERATION_VALUES);
      const rows = rowsOf<{
        id: string;
        operation: SessionGitHubRefusal["operation"];
        purpose: string | null;
        reason_code: string;
        created_at: Date | string;
      }>(
        await db.execute(sql`
        SELECT id, operation, result ->> 'purpose' AS purpose,
               result ->> 'reason_code' AS reason_code, created_at
        FROM receipts
        WHERE owner_id = ${ownerId}
          AND target_ref ->> 'session_id' = ${sessionId}
          AND operation IN (${operations})
          AND status = 'failed'
          AND result ->> 'reason_code' IN (${listed(GITHUB_REFUSAL_VALUES)})
          AND result ->> 'purpose' IN (${listed(GITHUB_PURPOSE_VALUES)})
        ORDER BY created_at DESC, id DESC
        LIMIT ${limit}`),
      );
      return rows.flatMap((row): SessionGitHubRefusal[] =>
        (GITHUB_REFUSAL_VALUES as readonly string[]).includes(
          row.reason_code,
        ) &&
        (GITHUB_PURPOSE_VALUES as readonly (string | null)[]).includes(
          row.purpose,
        )
          ? [
              {
                receipt_id: row.id,
                operation: row.operation,
                purpose: row.purpose as GitHubPurpose,
                reason_code: row.reason_code as GitHubRefusal,
                created_at: new Date(row.created_at).toISOString(),
              },
            ]
          : [],
      );
    },
  };
}
