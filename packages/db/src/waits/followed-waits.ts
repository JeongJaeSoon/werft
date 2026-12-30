import { randomUUID } from "node:crypto";
import type { InboundDropReason } from "@werft-ai/contracts";
import {
  type FollowedChecks,
  type FollowedLook,
  type FollowedNews,
  type FollowedReading,
  type InboundEvent,
  inboundDedupeKey,
} from "@werft-ai/platform";
import { and, eq, max, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import {
  countChecks,
  endWork,
  type GitHubWorkRow,
  githubNumberOf,
  holderOf,
  holdPullRequest,
  lockWork,
  updateWork,
  webhookTells,
} from "../github/index.ts";
import { createPostgresInboundEventStore } from "../inbound/index.ts";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { personWaitsOnTurn } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  isUnasked,
  type SessionWait,
  type WaitNotices,
  type WaitRecord,
  workOf,
} from "./wait-store.ts";

// The waits that follow a pull request a session has as its work: all that is
// new on it is read at once, kept an event each, and goes with one turn.

const isFollowed = (wait: Pick<WaitRecord, "followsReviews">) =>
  wait.followsReviews;

/** A session's pull request as its wait names it; throws where it has none. */
function workedBy(wait: SessionWait) {
  const of = workOf(wait);
  if (of === null) throw new Error(`wait ${wait.id} follows no pull request`);
  return of;
}

/** How the wait's pull request is to be read; null for one that follows none. */
export async function followedLookOf(
  db: Database,
  wait: SessionWait,
): Promise<FollowedLook | null> {
  if (!isFollowed(wait)) return null;
  const of = workedBy(wait);
  const [work, signalled] = await Promise.all([
    db.transaction(async (tx) => {
      const open = await lockWork(tx, of);
      if (open === null) return null;
      await updateWork(tx, open.id, { readingSince: await dbNow(tx) });
      return open;
    }),
    webhookTells(db, wait.workspaceId, of.repositoryId),
  ]);
  return {
    asked: !isUnasked(wait),
    since: work?.startedAt ?? wait.createdAt,
    signalled,
  };
}

/**
 * The wait's row of work, locked, made here for a wait an earlier version
 * armed. `elsewhere`: another session has the pull request now. Null where
 * GitHub's number of the repository is not known.
 */
async function heldBy(
  tx: Database,
  wait: SessionWait,
  githubRepositoryId: number | null,
  now: Date,
): Promise<GitHubWorkRow | "elsewhere" | null> {
  const of = workedBy(wait);
  const open = await lockWork(tx, of);
  if (open !== null) return open;
  const number =
    githubRepositoryId ?? (await githubNumberOf(tx, of.repositoryId));
  if (number === null) return null;
  const made = await holdPullRequest(tx, {
    ...of,
    workspaceId: wait.workspaceId,
    agentId: wait.agentId,
    githubRepositoryId: number,
    startedBy: "opened",
    turnSequence: wait.place.armedTurnSequence,
    armAt: null,
    startedAt: wait.createdAt < now ? wait.createdAt : now,
  });
  return made ?? "elsewhere";
}

/** When a person last had a turn of the session's, or null. */
async function lastPersonTurnAt(
  tx: Database,
  sessionId: string,
): Promise<Date | null> {
  const [row] = await tx
    .select({ at: max(turns.createdAt) })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), personWaitsOnTurn));
  return row?.at ?? null;
}

/** Whether the session itself pushed the commit there. */
async function pushedIt(
  tx: Database,
  { sessionId, repositoryId }: { sessionId: string; repositoryId: string },
  commit: string,
): Promise<boolean> {
  const [row] = rowsOf<{ own: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (SELECT 1 FROM session_pushes p
        WHERE p.session_id = ${sessionId}::uuid
          AND p.repository_id = ${repositoryId} AND p.commit = ${commit}
          AND coalesce(nullif(p.later_answer, 'unconfirmed'), p.state) <> 'refused'
      ) AS own`),
  );
  return row?.own === true;
}

/**
 * What the session's own wait for the checks of the commit does about them:
 * it is still open, or woke a turn for them already. One turn is enough.
 */
async function otherWaitOn(
  tx: Database,
  sessionId: string,
  headSha: string,
): Promise<"open" | "woke" | null> {
  const [row] = rowsOf<{ open: boolean; woke: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (SELECT 1 FROM agent_waits w
        WHERE w.session_id = ${sessionId}::uuid AND w.state <> 'ended'
          AND w.target_kind = 'pr_checks' AND w.commit_sha = ${headSha}) AS open,
      EXISTS (SELECT 1 FROM agent_waits w
        JOIN inbound_events e ON e.target_id = w.id
        WHERE w.session_id = ${sessionId}::uuid AND w.target_kind = 'pr_checks'
          AND e.state = 'delivered'
          AND e.facts ->> 'head_sha' = ${headSha}) AS woke`),
  );
  return row?.woke ? "woke" : row?.open ? "open" : null;
}

/** What tells one thing on a pull request from another, as its facts say. */
const sameNews = (a: InboundEvent, b: FollowedNews): boolean =>
  (["review_id", "comment_id", "checks"] as const).some(
    (fact) => b.facts[fact] !== undefined && a.facts[fact] === b.facts[fact],
  );

/** What comes of finished checks; null for ones there is nothing to say of. */
async function checksBecome(
  tx: Database,
  wait: SessionWait,
  work: GitHubWorkRow | null,
  checks: FollowedChecks,
  tell: WaitNotices,
  now: Date,
): Promise<FollowedNews["becomes"] | null> {
  const of = workedBy(wait);
  const { failure, headSha } = checks;
  if (failure !== null && failure === wait.baseline.checks) return null;
  if (!(await pushedIt(tx, of, headSha))) {
    return failure === null ? "nothing_to_do" : "not_own_commit";
  }
  const counted = work
    ? await countChecks(
        tx,
        work,
        failure,
        await lastPersonTurnAt(tx, of.sessionId),
      )
    : null;
  if (failure === null) return "nothing_to_do";
  if (counted?.stoppedNow) await tell(tx, wait, { is: "ci_stopped" }, now);
  if (counted?.stopped) return "fix_limit";
  const other = await otherWaitOn(tx, of.sessionId, headSha);
  if (other === "open") return null;
  return other === "woke" ? "already_a_turn" : "turn";
}

export type FollowedRecorded =
  /** Another session has the pull request: this wait is over. */
  | { is: "elsewhere" }
  | {
      is: "recorded";
      /** Null once a turn is to come of what is open. */
      nextCheckAt: Date | null;
      baseline: Record<string, number>;
    };

/** Keeps what a read of a session's own pull request saw, once each. */
export async function recordFollowed(
  tx: Database,
  wait: SessionWait,
  reading: FollowedReading,
  tell: WaitNotices,
  now: Date,
): Promise<FollowedRecorded> {
  const work = await heldBy(tx, wait, reading.githubRepositoryId, now);
  if (work === "elsewhere") return { is: "elsewhere" };
  const events = createPostgresInboundEventStore(tx);
  const { allOpen, ended } = await events.ofWait(wait.workspaceId, wait.id);
  const open: InboundEvent[] = [];
  for (const event of allOpen) {
    // Checks of a commit that is not the newest any more.
    const stale =
      event.kind === "pr_checks" && event.facts.head_sha !== reading.headSha;
    if (!stale) open.push(event);
    else {
      await events.settle(wait.workspaceId, event.id, {
        state: "dropped",
        reason: "superseded",
        now,
      });
    }
  }
  const news = [...reading.news];
  const baseline: Record<string, number> = {
    ...wait.baseline,
    ...reading.baseline,
  };
  const { checks } = reading;
  if (checks !== null) {
    const becomes = await checksBecome(tx, wait, work, checks, tell, now);
    if (becomes !== null) {
      const { headSha, failure, facts } = checks;
      news.push({
        seen: { kind: "pr_checks", headSha, failure },
        facts,
        becomes,
      });
      // What no turn came of is over with: a person's next words are not
      // answered with it.
      if (failure !== null && becomes !== "turn") baseline.checks = failure;
    }
  }
  let turn = open.some(({ facts }) => facts.comment_id === undefined);
  for (const [n, one] of news.entries()) {
    const kept = one.becomes === "turn" || one.becomes === "next_turn";
    if (one.becomes === "turn") turn = true;
    if (kept && open.some((event) => sameNews(event, one))) continue;
    const event = await events.record({
      id: randomUUID(),
      workspaceId: wait.workspaceId,
      agentId: wait.agentId,
      source: "github_read",
      kind: one.seen.kind === "pr_checks" ? "pr_checks" : "pr_review",
      // One that wakes nothing is told once, however often it is read.
      dedupeKey: inboundDedupeKey({
        source: "github_read",
        armNumber: kept ? ended : 0,
        seen: one.seen,
      }),
      target: { kind: "wait", id: wait.id },
      originRef: null,
      facts: one.facts,
      // In the order they were made, as the list shows them.
      now: new Date(now.getTime() + n),
    });
    if (event === null) throw new Error(`wait ${wait.id}: event refused`);
    if (!kept) {
      await events.settle(wait.workspaceId, event.id, {
        state: "dropped",
        reason: one.becomes as InboundDropReason,
        now: new Date(now.getTime() + n),
      });
    }
  }
  const { readAt, toldSince } = await endRead(tx, work, now);
  return {
    is: "recorded",
    baseline,
    nextCheckAt: turn
      ? null
      : toldSince
        ? readAt
        : new Date(now.getTime() + reading.againInMs),
  };
}

/** Notes the read over; `toldSince`: GitHub told of more while it ran. */
async function endRead(tx: Database, work: GitHubWorkRow | null, now: Date) {
  // From when it began: what came while it ran may not be in it.
  const readAt = work?.readingSince ?? now;
  if (work !== null) {
    await updateWork(tx, work.id, { readingSince: null, readAt });
  }
  const signalledAt = work?.signalledAt ?? null;
  return {
    readAt: now,
    toldSince: signalledAt !== null && signalledAt > readAt,
  };
}

/**
 * A read GitHub gave no answer to: whether what is known already is to wake a
 * turn all the same.
 */
export async function followedUnread(
  tx: Database,
  wait: SessionWait,
  now: Date,
): Promise<boolean> {
  if (!isFollowed(wait)) return false;
  const work = await lockWork(tx, workedBy(wait));
  // Or it would be read anew again before each try to wake for it.
  if (work !== null) {
    await updateWork(tx, work.id, { readingSince: null, readAt: now });
  }
  const events = createPostgresInboundEventStore(tx);
  const { open } = await events.ofWait(wait.workspaceId, wait.id);
  return open !== null;
}

/** The pull request is merged or closed: it is no session's work any more. */
export async function endFollowed(
  tx: Database,
  wait: SessionWait,
  merged: boolean,
  now: Date,
): Promise<void> {
  if (!isFollowed(wait)) return;
  const work = await lockWork(tx, workedBy(wait));
  if (work !== null) {
    await endWork(tx, work.id, merged ? "merged" : "closed", now);
  }
}

/** What the count of failed fixes says of the agent's own wait for checks. */
async function ownChecksStand(
  tx: Database,
  wait: SessionWait,
  { kind, facts }: InboundEvent,
  tell: WaitNotices,
  now: Date,
): Promise<"stands" | "fixes_stopped"> {
  const of = workOf(wait);
  if (kind !== "pr_checks" || of === null) return "stands";
  const work = await lockWork(tx, of);
  if (work === null || work.repliesOffAt !== null) return "stands";
  const failure =
    typeof facts.checks === "number"
      ? facts.checks
      : facts.failed_count === 0
        ? null
        : undefined;
  if (failure === undefined) return "stands";
  const personAt = await lastPersonTurnAt(tx, of.sessionId);
  const counted = await countChecks(tx, work, failure, personAt);
  if (counted.stoppedNow) await tell(tx, wait, { is: "ci_stopped" }, now);
  return failure !== null && counted.stopped ? "fixes_stopped" : "stands";
}

/**
 * Whether a turn is to come of the wait's events now: `gone` when the session
 * has the pull request as its work no more, `read_again` when its last turn
 * ended after they were read, so they may be dealt with or not be all. The
 * agent's own wait for checks of that pull request counts to the same fixes:
 * `fixes_stopped` once they are used up.
 */
export async function followedStands(
  tx: Database,
  wait: SessionWait,
  event: InboundEvent,
  tell: WaitNotices,
  now: Date,
): Promise<"stands" | "gone" | "read_again" | "fixes_stopped"> {
  if (!isFollowed(wait)) return ownChecksStand(tx, wait, event, tell, now);
  const of = workedBy(wait);
  const work = await lockWork(tx, of);
  if (work === null) {
    const number = await githubNumberOf(tx, of.repositoryId);
    const holder =
      number === null
        ? null
        : await holderOf(tx, { ...of, githubRepositoryId: number });
    return holder === null ? "stands" : "gone";
  }
  if (work.repliesOffAt !== null && isUnasked(wait)) return "gone";
  const [last] = await tx
    .select({ endedAt: max(turns.endedAt) })
    .from(turns)
    .where(eq(turns.sessionId, of.sessionId));
  return work.readAt !== null && last?.endedAt && last.endedAt > work.readAt
    ? "read_again"
    : "stands";
}
