import { randomUUID } from "node:crypto";
import { CLOSING_ADMISSION_STATES } from "@werft-ai/contracts";
import {
  type CiFixes,
  type CiStopStore,
  ciFixesAfter,
  type GitHubWorkEnd,
  type GitHubWorkRole,
  type GitHubWorkStart,
} from "@werft-ai/platform";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  min,
  type SQL,
  sql,
} from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  catalogRepositories,
  githubWork,
  sessionPushes,
  sessions,
} from "../schema.ts";
import { isPullRequestRow } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";

// Which one session a pull request is the work of. Whoever changes a row holds
// its session's lock, and the lock of the wait that reads it where there is
// one, before the row's own.

export type GitHubWorkRow = typeof githubWork.$inferSelect;

/** A pull request as the waits name it. */
export type WorkedPullRequest = {
  sessionId: string;
  repositoryId: string;
  pullRequestNumber: number;
};

const openWorkOf = (of: WorkedPullRequest) =>
  and(
    eq(githubWork.sessionId, of.sessionId),
    eq(githubWork.repositoryId, of.repositoryId),
    eq(githubWork.pullRequestNumber, of.pullRequestNumber),
    eq(githubWork.role, "holder"),
    isNull(githubWork.endedAt),
  );

/** The open row of the session's pull request, locked; null for none. */
export async function lockWork(
  tx: Database,
  of: WorkedPullRequest,
): Promise<GitHubWorkRow | null> {
  const [row] = await tx
    .select()
    .from(githubWork)
    .where(openWorkOf(of))
    .for("update");
  return row ?? null;
}

/** The session's newest row of the pull request, one that ended too, locked. */
export async function lockLastWork(
  tx: Database,
  of: WorkedPullRequest,
): Promise<GitHubWorkRow | null> {
  const [row] = await tx
    .select()
    .from(githubWork)
    .where(
      and(
        eq(githubWork.sessionId, of.sessionId),
        eq(githubWork.repositoryId, of.repositoryId),
        eq(githubWork.pullRequestNumber, of.pullRequestNumber),
        eq(githubWork.role, "holder"),
      ),
    )
    .orderBy(sql`${githubWork.endedAt} DESC NULLS FIRST`)
    .limit(1)
    .for("update");
  return row ?? null;
}

/** GitHub's own number of a repository, as the catalog has it. */
export async function githubNumberOf(
  db: Database,
  repositoryId: string,
): Promise<number | null> {
  const [row] = await db
    .select({ number: catalogRepositories.githubRepositoryId })
    .from(catalogRepositories)
    .where(eq(catalogRepositories.id, repositoryId));
  return row?.number == null ? null : Number(row.number);
}

/** The session that has the pull request as its work now. */
export async function holderOf(
  db: Database,
  at: { githubRepositoryId: number; pullRequestNumber: number },
): Promise<GitHubWorkRow | null> {
  const [row] = await db
    .select()
    .from(githubWork)
    .where(
      and(
        eq(githubWork.githubRepositoryId, at.githubRepositoryId),
        eq(githubWork.pullRequestNumber, at.pullRequestNumber),
        eq(githubWork.role, "holder"),
        isNull(githubWork.endedAt),
      ),
    );
  return row ?? null;
}

/**
 * Makes the pull request the session's work. Null, writing nothing, when it
 * is another's already: the unique index decides it, not a read before.
 */
export async function holdPullRequest(
  tx: Database,
  input: WorkedPullRequest & {
    workspaceId: string;
    agentId: string;
    githubRepositoryId: number;
    startedBy: GitHubWorkStart;
    turnSequence: number;
    /** When its wait is armed if nothing has by then; null for none. */
    armAt: Date | SQL | null;
    startedAt?: Date;
  },
): Promise<GitHubWorkRow | null> {
  const [made] = await tx
    .insert(githubWork)
    .values({ id: randomUUID(), role: "holder", ...input })
    .onConflictDoNothing()
    .returning();
  return made ?? lockWork(tx, input);
}

/** How long the turn that opened one has to have it followed itself. */
const FOLLOWED_BY_TURN = sql`now() + interval '1 minute'`;

/**
 * Makes a pull request the session opened just now its work, in the
 * transaction that records it: a server that stops before anything waits on
 * it finds it here. Nothing for a session of no agent.
 */
export async function holdOpened(
  tx: Database,
  opened: WorkedPullRequest & {
    githubRepositoryId: number | null;
    /** The turn it is the work of; null for the newest that began. */
    turnSequence: number | null;
    follow: boolean;
  },
): Promise<void> {
  const { githubRepositoryId, turnSequence, follow, ...of } = opened;
  const number =
    githubRepositoryId ?? (await githubNumberOf(tx, of.repositoryId));
  const owner = await workOwnerOf(tx, of.sessionId);
  if (number === null || owner === null) return;
  await holdPullRequest(tx, {
    ...of,
    ...owner,
    githubRepositoryId: number,
    startedBy: "opened",
    turnSequence: turnSequence ?? owner.turnSequence,
    armAt: follow ? FOLLOWED_BY_TURN : null,
  });
}

/**
 * Gives an issue or pull request to a session a comment there started, its
 * row locked by the caller. As its holder it follows what comes in on a pull
 * request; as a guest it goes on with what is said to it alone. Nothing where
 * another session has it by now.
 */
export async function giveMentioned(
  tx: Database,
  input: WorkedPullRequest & {
    workspaceId: string;
    agentId: string;
    githubRepositoryId: number;
    role: GitHubWorkRole;
    follow: boolean;
  },
): Promise<void> {
  const { follow, ...of } = input;
  await tx
    .insert(githubWork)
    .values({
      id: randomUUID(),
      ...of,
      startedBy: "mention",
      turnSequence: 1,
      armAt: follow && of.role === "holder" ? FOLLOWED_BY_TURN : null,
    })
    .onConflictDoNothing();
}

/** Whose work a session's is, and its newest turn that began. */
export async function workOwnerOf(
  tx: Database,
  sessionId: string,
): Promise<{
  workspaceId: string;
  agentId: string;
  turnSequence: number;
} | null> {
  const [row] = await tx
    .select({
      workspaceId: agents.workspaceId,
      agentId: agents.id,
      turnSequence: sql<number>`coalesce((SELECT max(t.sequence) FROM turns t
        WHERE t.session_id = ${sessionId}::uuid AND t.started_at IS NOT NULL), 1)::int`,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, sessionId));
  return row ?? null;
}

/** What a read of the pull request, or its wait being armed, leaves. */
export async function updateWork(
  tx: Database,
  id: string,
  change: Partial<
    Pick<
      GitHubWorkRow,
      "armAt" | "readingSince" | "readAt" | "repliesOffAt" | "ciTellAt"
    >
  >,
): Promise<void> {
  await tx.update(githubWork).set(change).where(eq(githubWork.id, id));
}

/** GitHub told of `its` work, a condition on `k`; returns how many it is. */
export const workSignalled = async (tx: Database, its: SQL): Promise<number> =>
  rowsOf(
    await tx.execute(sql`
      UPDATE github_work k SET signalled_at = clock_timestamp()
      WHERE ${its} RETURNING k.id`),
  ).length;

/** The wait was armed, by whichever path came first. */
export const workArmed = (tx: Database, of: WorkedPullRequest) =>
  tx.update(githubWork).set({ armAt: null }).where(openWorkOf(of));

/** The open work whose wait was to be armed by now and was not. */
export const worksToArm = (db: Database, limit: number) =>
  db
    .select()
    .from(githubWork)
    .where(and(isNull(githubWork.endedAt), lte(githubWork.armAt, sql`now()`)))
    .orderBy(githubWork.armAt)
    .limit(limit);

/** A person turned off going on by itself: the work stays the session's. */
export const turnRepliesOff = (
  tx: Database,
  of: WorkedPullRequest,
  now: Date,
) =>
  tx
    .update(githubWork)
    .set({ repliesOffAt: now, armAt: null, ciTellAt: null })
    .where(and(openWorkOf(of), isNull(githubWork.repliesOffAt)));

/** As `turnRepliesOff`, for all the open work of the sessions. */
export const turnSessionRepliesOff = (
  tx: Database,
  sessionIds: readonly string[],
  now: Date,
) =>
  tx
    .update(githubWork)
    .set({ repliesOffAt: now, armAt: null, ciTellAt: null })
    .where(
      and(
        inArray(githubWork.sessionId, [...sessionIds]),
        eq(githubWork.role, "holder"),
        isNull(githubWork.endedAt),
        isNull(githubWork.repliesOffAt),
      ),
    );

const leftByMention = sql`${githubWork.armAt} IS NOT NULL AND EXISTS (
  SELECT 1 FROM turns t
  WHERE t.session_id = ${githubWork.sessionId}
    AND t.sequence = ${githubWork.turnSequence}
    AND t.requester_auth -> 'root' ->> 'mention_id' IS NOT NULL)`;

/** The sessions of work a call on GitHub began that is yet to be followed. */
export const sessionsLeftByMentions = async (db: Database) =>
  (
    await db
      .selectDistinct({ id: githubWork.sessionId })
      .from(githubWork)
      .where(and(isNull(githubWork.endedAt), leftByMention))
  ).map(({ id }) => id);

/** As `turnRepliesOff`, for that work of the session. */
export const turnMentionRepliesOff = (
  tx: Database,
  sessionId: string,
  now: Date,
) =>
  tx
    .update(githubWork)
    .set({ repliesOffAt: now, armAt: null, ciTellAt: null })
    .where(
      and(
        eq(githubWork.sessionId, sessionId),
        isNull(githubWork.endedAt),
        leftByMention,
      ),
    );

const ENDED = { armAt: null, ciTellAt: null, readingSince: null };

export async function endWork(
  tx: Database,
  id: string,
  reason: GitHubWorkEnd,
  now: Date,
): Promise<void> {
  await tx
    .update(githubWork)
    .set({ ...ENDED, endedAt: now, endReason: reason })
    .where(and(eq(githubWork.id, id), isNull(githubWork.endedAt)));
}

/** Ends what the agent was called there for beside the one that has it. */
export const endGuestOf = (
  tx: Database,
  at: { githubRepositoryId: number; pullRequestNumber: number },
  agentId: string,
  now: Date,
) =>
  tx
    .update(githubWork)
    .set({ ...ENDED, endedAt: now, endReason: "taken_over" })
    .where(
      and(
        eq(githubWork.githubRepositoryId, at.githubRepositoryId),
        eq(githubWork.pullRequestNumber, at.pullRequestNumber),
        eq(githubWork.agentId, agentId),
        eq(githubWork.role, "guest"),
        isNull(githubWork.endedAt),
      ),
    );

/** Ends a session's part in an issue or pull request, for a session over. */
export const endWorkOf = (
  tx: Database,
  sessionId: string,
  at: { githubRepositoryId: number; number: number },
  now: Date,
) =>
  tx
    .update(githubWork)
    .set({ ...ENDED, endedAt: now, endReason: "session_ended" })
    .where(
      and(
        eq(githubWork.sessionId, sessionId),
        eq(githubWork.githubRepositoryId, at.githubRepositoryId),
        eq(githubWork.pullRequestNumber, at.number),
        isNull(githubWork.endedAt),
      ),
    );

/**
 * The commits the session of a row of work `k` pushed to the branch of its
 * pull request, as a subquery: another session may have opened that one.
 */
export const commitsPushedFor = (k: SQL) => sql`(
  SELECT p.commit FROM session_outcomes r JOIN session_pushes p
    ON p.repository_id = r.repository_id
      AND p.ref = 'refs/heads/' || (r.metadata ->> 'head')
  WHERE ${isPullRequestRow(sql`r.type`)}
    AND r.repository_id = ${k}.repository_id
    AND r.external_id = ${k}.pull_request_number::text
    AND p.session_id = ${k}.session_id AND p.commit IS NOT NULL)`;

/** Whether the session first pushed the commit after the last counted failure. */
async function firstPushedSince(
  tx: Database,
  { sessionId, repositoryId, failedAt }: GitHubWorkRow,
  commit: string,
): Promise<boolean> {
  const [first] = await tx
    .select({ at: min(sessionPushes.sentAt) })
    .from(sessionPushes)
    .where(
      and(
        eq(sessionPushes.sessionId, sessionId),
        eq(sessionPushes.repositoryId, repositoryId),
        eq(sessionPushes.commit, commit),
      ),
    );
  return failedAt !== null && first?.at != null && first.at > failedAt;
}

/**
 * Counts a finished run of checks on the session's own commit, by the number
 * that tells a failure from any other, null for checks that passed. Once a
 * person has had the session at work since the last one, the count starts
 * over. `stoppedNow` the one time it reaches the last fix.
 */
export async function countChecks(
  tx: Database,
  work: GitHubWorkRow,
  { headSha, failure }: { headSha: string; failure: number | null },
  /** When a person last had a turn of the session's. */
  lastPersonAt: Date | null,
): Promise<{ stopped: boolean; stoppedNow: boolean }> {
  const since = work.ciStoppedAt ?? work.failedAt;
  const startedOver =
    since !== null && lastPersonAt !== null && lastPersonAt > since;
  const before: CiFixes = startedOver
    ? { failed: 0, last: null, stopped: false }
    : {
        failed: work.fixesFailed,
        last: work.failedChecks,
        stopped: work.ciStoppedAt !== null,
      };
  const ofFix =
    failure !== null &&
    before.last !== null &&
    failure !== before.last &&
    (await firstPushedSince(tx, work, headSha));
  const after = ciFixesAfter(before, failure, ofFix);
  const stoppedNow = after.stopped && !before.stopped;
  if (after === before && !startedOver) {
    return { stopped: after.stopped, stoppedNow };
  }
  const now = await dbNow(tx);
  await tx
    .update(githubWork)
    .set({
      fixesFailed: after.failed,
      failedChecks: after.last,
      // One run again is the same commit's: what is pushed for it still counts.
      failedAt: before.last !== null && !ofFix ? work.failedAt : now,
      ciStoppedAt: after.stopped ? (work.ciStoppedAt ?? now) : null,
      ...(stoppedNow ? { ciTellAt: now } : {}),
    })
    .where(eq(githubWork.id, work.id));
  return { stopped: after.stopped, stoppedNow };
}

/**
 * Whether GitHub's webhook has told of both reviews and finished checks of
 * the repository of late: then a read only looks for what it missed. By the
 * repository, so one whose App was never given those events is read as often
 * as before.
 */
export async function webhookTells(
  db: Database,
  workspaceId: string,
  repositoryId: string,
): Promise<boolean> {
  const told = (event: string) => sql`EXISTS (
    SELECT 1 FROM github_webhook_deliveries d
    WHERE d.workspace_id = ${workspaceId}::uuid AND d.failure IS NULL
      AND d.event = ${event} AND lower(d.repository) = lower(r.owner || '/' || r.name)
      AND d.received_at > now() - interval '7 days')`;
  const [row] = await db
    .select({
      tells: sql<boolean>`${told("pull_request_review")} AND ${told("check_suite")}`,
    })
    .from(sql`catalog_repositories r`)
    .where(sql`r.id = ${repositoryId}`);
  return row?.tells === true;
}

/** The work GitHub is still to be told the fixes of have stopped, locked. */
const ciStopsDue = (tx: Database, limit: number) =>
  tx
    .select({
      work: githubWork,
      failed: sql<string[] | null>`(SELECT e.facts -> 'failed'
            FROM inbound_events e JOIN agent_waits w ON w.id = e.target_id
            WHERE w.session_id = ${githubWork.sessionId}
              AND e.facts ->> 'checks' = ${githubWork.failedChecks}::text
            ORDER BY e.received_at DESC LIMIT 1)`,
    })
    .from(githubWork)
    .where(
      and(
        isNull(githubWork.endedAt),
        isNotNull(githubWork.ciStoppedAt),
        lte(githubWork.ciTellAt, sql`now()`),
      ),
    )
    .orderBy(githubWork.ciTellAt)
    .limit(limit)
    .for("update", { of: githubWork, skipLocked: true });

/** Two replicas at once tell each pull request once. */
const TELLING_FOR_MS = 2 * 60_000;

export function createPostgresCiStopStore(db: Database): CiStopStore {
  return {
    async ciStopsToTell(limit) {
      const rows = await db.transaction(async (tx) => {
        const due = await ciStopsDue(tx, limit);
        const ciTellAt = new Date((await dbNow(tx)).getTime() + TELLING_FOR_MS);
        for (const { work } of due) await updateWork(tx, work.id, { ciTellAt });
        return due;
      });
      return rows.flatMap(({ work, failed }) =>
        work.ciStoppedAt === null
          ? []
          : [
              {
                workId: work.id,
                sessionId: work.sessionId,
                repositoryId: work.repositoryId,
                number: work.pullRequestNumber,
                stoppedAt: work.ciStoppedAt,
                failed: failed ?? [],
              },
            ],
      );
    },
    ciStopTold: (workId, againAt) =>
      updateWork(db, workId, { ciTellAt: againAt }),
  };
}

/** Outcome `o` is the pull request of work `k`. */
function itsOutcome(): SQL {
  return sql`o.session_id = k.session_id
    AND o.type = 'github_pull_request' AND o.repository_id = k.repository_id
    AND o.external_id = k.pull_request_number::text`;
}

/**
 * The pull request of work `k` was read as merged or closed. A function, as
 * an import cycle can ask for it before this file has run.
 */
export function seenOver(): SQL {
  return sql`EXISTS (SELECT 1 FROM session_outcomes o
    WHERE ${itsOutcome()} AND o.state IN ('merged', 'closed'))`;
}

/**
 * Has the state of the pull requests read next where GitHub told that one of
 * `its` work, a condition on `k`, was closed and no wait of it reads that. A
 * read under way from before has no say.
 */
export const readOverNow = (db: Database, its: SQL) =>
  db.execute(sql`
    UPDATE session_outcomes o SET state_checked_at = NULL,
      lease_token = NULL, lease_expires_at = NULL
    FROM github_work k
    WHERE ${itsOutcome()} AND ${its} AND k.replies_off_at IS NOT NULL`);

/**
 * Ends the work whose pull request was merged or closed, or whose session is
 * over, and gives a session back the one that was opened again. Returns how
 * many rows it changed. Two passes at once change each row once.
 */
export async function settleWork(db: Database): Promise<number> {
  const outcome = itsOutcome();
  const sessionOver = sql`(s.source_deleted_at IS NOT NULL
    OR s.admission_state IN (${sqlLiterals(CLOSING_ADMISSION_STATES)}))`;
  const ended = rowsOf(
    await db.execute(sql`
      UPDATE github_work k SET ended_at = now(), end_reason = d.reason,
        arm_at = NULL, ci_tell_at = NULL, reading_since = NULL
      FROM (
        SELECT k.id, CASE WHEN ${sessionOver} THEN 'session_ended'
          ELSE (SELECT o.state FROM session_outcomes o WHERE ${outcome}) END AS reason
        FROM github_work k JOIN sessions s ON s.id = k.session_id
        WHERE k.ended_at IS NULL AND (${sessionOver} OR ${seenOver()})
        FOR UPDATE OF k SKIP LOCKED) d
      WHERE k.id = d.id RETURNING k.id`),
  );
  const again = rowsOf(
    await db.execute(sql`
      INSERT INTO github_work (id, workspace_id, agent_id, session_id,
        github_repository_id, repository_id, pull_request_number, started_by,
        turn_sequence, arm_at, replies_off_at)
      SELECT gen_random_uuid(), k.workspace_id, k.agent_id, k.session_id,
        k.github_repository_id, k.repository_id, k.pull_request_number,
        k.started_by, k.turn_sequence,
        CASE WHEN k.replies_off_at IS NULL THEN now() END, k.replies_off_at
      FROM github_work k JOIN sessions s ON s.id = k.session_id
      WHERE k.end_reason = 'closed' AND k.role = 'holder' AND NOT ${sessionOver}
        AND EXISTS (SELECT 1 FROM session_outcomes o WHERE ${outcome}
          AND o.state = 'open' AND o.state_changed_at > k.ended_at)
        AND NOT EXISTS (SELECT 1 FROM github_work later
          WHERE later.github_repository_id = k.github_repository_id
            AND later.pull_request_number = k.pull_request_number
            AND later.role = 'holder' AND later.id <> k.id
            AND later.started_at >= k.ended_at)
      ON CONFLICT DO NOTHING RETURNING id`),
  );
  return ended.length + again.length;
}
