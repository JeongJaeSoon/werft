import { randomUUID } from "node:crypto";
import type { InboundDropReason, WaitId } from "@werft-ai/contracts";
import {
  CI_COMMIT_FAILURES_MAX,
  type FollowedChecks,
  type FollowedLook,
  type FollowedNews,
  type FollowedReading,
  type InboundEvent,
  inboundDedupeKey,
  waitsForNextTurn,
} from "@werft-ai/platform";
import { and, eq, max, or, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import {
  commitsPushedFor,
  countChecks,
  endWork,
  type GitHubWorkRow,
  githubNumberOf,
  holderOf,
  holdPullRequest,
  lockLastWork,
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
  dropOpenEvent,
  isUnasked,
  moveWait,
  type SessionWait,
  type WaitAsker,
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
 * What an ended row says of a wait that follows its pull request: `elsewhere`
 * where another session has it, or had it after this one. `over`: it was
 * merged or closed, and only GitHub opening it again makes it work again.
 */
async function endedAs(
  tx: Database,
  { githubRepositoryId, pullRequestNumber, endReason }: GitHubWorkRow,
): Promise<"over" | "elsewhere"> {
  if (endReason !== "merged" && endReason !== "closed") return "elsewhere";
  const holder = await holderOf(tx, { githubRepositoryId, pullRequestNumber });
  return holder === null ? "over" : "elsewhere";
}

/**
 * The wait's row of work, locked, one that is over too. Made here only for a
 * wait an earlier version armed, whose pull request had none yet.
 * `elsewhere`: another session has the pull request now. Null where GitHub's
 * number of the repository is not known.
 */
async function heldBy(
  tx: Database,
  wait: SessionWait,
  githubRepositoryId: number | null,
  now: Date,
): Promise<GitHubWorkRow | "elsewhere" | null> {
  const of = workedBy(wait);
  const last = await lockLastWork(tx, of);
  if (last !== null) {
    const elsewhere =
      last.endedAt !== null && (await endedAs(tx, last)) === "elsewhere";
    return elsewhere ? "elsewhere" : last;
  }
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

/**
 * When a person last had a turn of the session's, or null. A comment on GitHub
 * is one only where it asked for a change: a question leaves the count of
 * fixes as it is.
 */
async function lastPersonTurnAt(
  tx: Database,
  sessionId: string,
): Promise<Date | null> {
  const [row] = await tx
    .select({ at: max(turns.createdAt) })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        or(
          personWaitsOnTurn,
          sql`(${turns.requesterAuth} ->> 'method' = 'github_mention'
            AND ${turns.requesterAuth} ->> 'asks_change' = 'true')`,
        ),
      ),
    );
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
 * What the session's own wait for the checks of the commit does about this
 * failure: it is still open, or woke a turn for it already. One turn is
 * enough.
 */
async function otherWaitOn(
  tx: Database,
  sessionId: string,
  headSha: string,
  failure: number,
): Promise<"open" | "woke" | null> {
  const [row] = rowsOf<{ open: boolean; woke: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (SELECT 1 FROM agent_waits w
        WHERE w.session_id = ${sessionId}::uuid AND w.state <> 'ended'
          AND w.target_kind = 'pr_checks' AND w.commit_sha = ${headSha}) AS open,
      EXISTS (SELECT 1 FROM agent_waits w
        JOIN inbound_events e ON e.target_id = w.id
        WHERE w.session_id = ${sessionId}::uuid AND w.target_kind = 'pr_checks'
          AND e.state = 'delivered' AND e.facts ->> 'head_sha' = ${headSha}
          -- An event of an earlier version does not say which failure.
          AND coalesce(e.facts ->> 'checks', ${String(failure)}) = ${String(failure)}
      ) AS woke`),
  );
  return row?.woke ? "woke" : row?.open ? "open" : null;
}

/**
 * Whether turns looked at as many failures of the commit already as they may
 * (`CI_COMMIT_FAILURES_MAX`), this one not among them. A person's word starts
 * the count over.
 */
async function commitUsedUp(
  tx: Database,
  sessionId: string,
  headSha: string,
  failure: number,
  lastPersonAt: Date | null,
): Promise<boolean> {
  const [row] = rowsOf<{ failures: number }>(
    await tx.execute(sql`
      SELECT count(DISTINCT e.facts ->> 'checks')::integer AS failures
      FROM agent_waits w JOIN inbound_events e ON e.target_id = w.id
      WHERE w.session_id = ${sessionId}::uuid AND e.state = 'delivered'
        AND e.kind = 'pr_checks' AND e.facts ->> 'head_sha' = ${headSha}
        AND e.facts ->> 'checks' <> ${String(failure)}
        AND e.settled_at > ${lastPersonAt?.toISOString() ?? "-infinity"}::timestamptz`),
  );
  return (row?.failures ?? 0) >= CI_COMMIT_FAILURES_MAX;
}

/**
 * Ends what else of the session waits for the checks of the commit as a
 * person asked: with fixes stopped, checks that pass later start nothing.
 * Null where there is none, or who asked for the first of them.
 */
async function endAskedChecks(
  tx: Database,
  wait: SessionWait,
  { headSha, facts }: Pick<FollowedChecks, "headSha" | "facts">,
  now: Date,
): Promise<WaitAsker | null> {
  const { workspaceId, agentId } = wait;
  const asked = rowsOf<{ id: WaitId; kind: WaitAsker["kind"]; by: string }>(
    await tx.execute(sql`
      SELECT w.id, w.asked_by_kind AS kind, w.asked_by_id AS by
      FROM agent_waits w
      WHERE w.workspace_id = ${workspaceId}::uuid AND w.id <> ${wait.id}::uuid
        AND w.session_id = ${wait.place.sessionId}::uuid
        AND w.target_kind = 'pr_checks' AND w.commit_sha = ${headSha}
        AND w.state IN ('waiting', 'held') AND NOT w.unasked
      ORDER BY w.created_at, w.id FOR UPDATE`),
  );
  const events = createPostgresInboundEventStore(tx);
  for (const { id } of asked) {
    // The failure that ended it, for its list to show.
    const { open, ended } = await events.ofWait(workspaceId, id);
    if (open === null) {
      await events.record({
        id: randomUUID(),
        workspaceId,
        agentId,
        source: "github_read",
        kind: "pr_checks",
        dedupeKey: inboundDedupeKey({
          source: "github_read",
          armNumber: ended,
          seen: { kind: "pr_checks", headSha },
        }),
        target: { kind: "wait", id },
        originRef: null,
        facts,
        now,
      });
    }
    await dropOpenEvent(tx, workspaceId, id, "fix_limit", now);
    await moveWait(tx, workspaceId, id, { to: "ended", reason: "done", now });
  }
  const [first] = asked;
  return first === undefined ? null : { kind: first.kind, id: first.by };
}

/** Tells once that no more fixes are made, and what is not waited for now. */
async function fixesStopped(
  tx: Database,
  wait: SessionWait,
  checks: Pick<FollowedChecks, "headSha" | "facts">,
  tell: WaitNotices,
  now: Date,
): Promise<void> {
  const other = await endAskedChecks(tx, wait, checks, now);
  const own = !isFollowed(wait) && !wait.unasked;
  const asked = own || other !== null;
  // Called is who asked for what is over.
  const to = own || other === null ? wait : { ...wait, askedBy: other };
  await tell(tx, to, { is: "ci_stopped", ...(asked && { asked }) }, now);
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
  const personAt = await lastPersonTurnAt(tx, of.sessionId);
  const counted = work ? await countChecks(tx, work, checks, personAt) : null;
  if (failure === null) return "nothing_to_do";
  if (counted?.stoppedNow) await fixesStopped(tx, wait, checks, tell, now);
  if (counted?.stopped) return "fix_limit";
  const other = await otherWaitOn(tx, of.sessionId, headSha, failure);
  if (other === "open") return null;
  if (other === "woke") return "already_a_turn";
  return (await commitUsedUp(tx, of.sessionId, headSha, failure, personAt))
    ? "commit_limit"
    : "turn";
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

/** Whether a turn may come of it, now or with the next one there is. */
const isKept = ({ becomes }: FollowedNews) =>
  becomes === "turn" || becomes === "next_turn";

/**
 * Keeps what a read of a session's own pull request saw, once each. What was
 * open before stays so only where this read says the same of it: a turn comes
 * of nothing else.
 */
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
  const news = [...reading.news];
  const { checks_before, ...baseline }: Record<string, number> = {
    ...wait.baseline,
    ...reading.baseline,
  };
  const { checks } = reading;
  if (checks_before !== undefined) {
    if (checks?.failure != null) baseline.checks = checks.failure;
  } else if (checks !== null && work?.endedAt == null) {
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
  const open: InboundEvent[] = [];
  const told = new Set<FollowedNews>();
  for (const event of allOpen) {
    const same = news.find((one) => sameNews(event, one));
    if (same !== undefined) told.add(same);
    if (same !== undefined && isKept(same)) {
      open.push(event);
      continue;
    }
    await events.settle(wait.workspaceId, event.id, {
      state: "dropped",
      reason:
        same !== undefined
          ? (same.becomes as InboundDropReason)
          : // Checks of an older commit, or run again; or a review taken back.
            event.kind === "pr_checks"
            ? "superseded"
            : "nothing_to_do",
      now,
    });
  }
  for (const [n, one] of news.entries()) {
    if (told.has(one)) continue;
    const kept = isKept(one);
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
    if (kept) open.push(event);
    else {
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
    // Nothing to look at only while an open event is there to be judged.
    nextCheckAt: open.some(
      (event) => event.state === "received" && !waitsForNextTurn(event),
    )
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
 * A read that was refused, or that GitHub gave no answer to. What is known
 * already waits for one that does.
 */
export async function followedUnread(
  tx: Database,
  wait: SessionWait,
): Promise<void> {
  if (!isFollowed(wait)) return;
  const work = await lockWork(tx, workedBy(wait));
  if (work !== null) await updateWork(tx, work.id, { readingSince: null });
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

/**
 * The pull request the agent's own wait for checks is of: one armed before it
 * was opened names the commit alone.
 */
async function pullRequestOfChecks(tx: Database, wait: SessionWait) {
  const named = workOf(wait);
  const { target, place } = wait;
  if (named !== null || target.kind !== "pr_checks" || !target.commitSha) {
    return named;
  }
  const { sessionId } = place;
  const { repositoryId, commitSha } = target;
  const [row] = rowsOf<{ number: number }>(
    await tx.execute(sql`
      SELECT k.pull_request_number AS number FROM github_work k
      WHERE k.session_id = ${sessionId}::uuid AND k.ended_at IS NULL
        AND k.repository_id = ${repositoryId}
        AND ${commitSha} IN ${commitsPushedFor(sql`k`)}
      LIMIT 1`),
  );
  return row
    ? { sessionId, repositoryId, pullRequestNumber: row.number }
    : null;
}

/** What the counts of failed checks say of the agent's own wait for them. */
async function ownChecksStand(
  tx: Database,
  wait: SessionWait,
  { kind, facts }: InboundEvent,
  tell: WaitNotices,
  now: Date,
): Promise<"stands" | ChecksLimit> {
  if (kind !== "pr_checks") return "stands";
  const of = await pullRequestOfChecks(tx, wait);
  if (of === null) return "stands";
  const work = await lockWork(tx, of);
  if (work === null || work.repliesOffAt !== null) return "stands";
  const failure =
    typeof facts.checks === "number"
      ? facts.checks
      : facts.failed_count === 0
        ? null
        : undefined;
  if (failure === undefined) return "stands";
  const { sessionId } = of;
  const headSha = String(facts.head_sha);
  const personAt = await lastPersonTurnAt(tx, sessionId);
  const checks = { headSha, failure, facts };
  const counted = await countChecks(tx, work, checks, personAt);
  if (counted.stoppedNow) await fixesStopped(tx, wait, checks, tell, now);
  if (failure === null) return "stands";
  if (counted.stopped) return "fix_limit";
  if (!(await commitUsedUp(tx, sessionId, headSha, failure, personAt))) {
    return "stands";
  }
  // The wait ends with this, and nothing else tells who asked for it.
  if (!wait.unasked) await tell(tx, wait, { is: "checks_over" }, now);
  return "commit_limit";
}

/** How long what a read saw may start a turn: past it, it is read again. */
const READ_STANDS_MS = 5 * 60_000;

/** The counts of failed checks that keep one more from a turn. */
export type ChecksLimit = Extract<
  InboundDropReason,
  "fix_limit" | "commit_limit"
>;

/**
 * Whether a turn is to come of the wait's events now: `gone` when the session
 * has the pull request as its work no more, `read_again` when they were read
 * a while ago, or before its last turn ended, so they may be dealt with, not
 * stand any more or not be all. The agent's own wait for checks of that pull
 * request counts to the same limits.
 */
export async function followedStands(
  tx: Database,
  wait: SessionWait,
  event: InboundEvent,
  tell: WaitNotices,
  now: Date,
): Promise<"stands" | "gone" | "read_again" | ChecksLimit> {
  if (!isFollowed(wait)) return ownChecksStand(tx, wait, event, tell, now);
  const of = workedBy(wait);
  const work = await lockLastWork(tx, of);
  if (work !== null && work.endedAt !== null) {
    // A person's own ask for its reviews outlasts the work.
    const asked = !isUnasked(wait) && event.kind === "pr_review";
    if (!asked || (await endedAs(tx, work)) === "elsewhere") return "gone";
  }
  if (work === null) {
    const number = await githubNumberOf(tx, of.repositoryId);
    const holder =
      number === null
        ? null
        : await holderOf(tx, { ...of, githubRepositoryId: number });
    return holder === null ? "stands" : "gone";
  }
  const [last] = await tx
    .select({ endedAt: max(turns.endedAt) })
    .from(turns)
    .where(eq(turns.sessionId, of.sessionId));
  const { readAt } = work;
  const stands =
    readAt !== null &&
    now.getTime() - readAt.getTime() < READ_STANDS_MS &&
    !(last?.endedAt && last.endedAt > readAt);
  return stands ? "stands" : "read_again";
}
