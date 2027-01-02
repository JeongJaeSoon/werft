import { randomUUID } from "node:crypto";
import {
  type AgentId,
  requesterAuthSchema,
  type SessionId,
  type WaitId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  agentWorkBudget,
  attemptRequesterRefusal,
  expiresAtOnArm,
  type FollowedPullRequest,
  timeChainOver,
  WAIT_CHAIN_SAME_ANSWERS,
  WAIT_TIME_GRACE_MS,
  type WaitArmOutcome,
  type WaitArmRefusal,
  type WaitArmRequest,
  type WaitArmStore,
  type WaitCall,
  waitExpired,
  waitTimeAt,
} from "@werft-ai/platform";
import { and, desc, eq, gt, ne, sql } from "drizzle-orm";
import {
  cancelFollowUpOfSession,
  followUpSetForTurn,
  lockFollowUpsOfSession,
} from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import {
  causeOfTurn,
  lockWork,
  updateWork,
  workArmed,
  worksToArm,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  routines,
  sessionOutcomes,
  sessionPushes,
  sessions,
  turns,
} from "../schema.ts";
import {
  attemptRequestersOf,
  carryingOnNeedsPerson,
  givenUpContext,
  insertAgentActReceipt,
  isPullRequestRow,
  personWaitsOnTurn,
  requesterRootOf,
  resultTextOf,
  sessionHidingOf,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { agentWaits } from "./schema.ts";
import {
  armWait,
  cancelWait,
  dropOpenEvent,
  getWait,
  isSessionWait,
  listOpenWaitsOfPlace,
  moveWait,
  reviewWorkedThrough,
  type WaitAsker,
  type WaitNotices,
} from "./wait-store.ts";

/** What arming a wait asks another domain. */
export type WaitArmParts = {
  /** The agent's own budget as it stands, null for none. */
  budgetOf(
    tx: Database,
    workspaceId: string,
    agentId: string,
  ): Promise<
    | (NonNullable<Parameters<typeof agentWorkBudget>[0]> & {
        limit: { costUsd: number | null; tokens?: number | null };
      })
    | null
  >;
  tell: WaitNotices;
};

/** The session's agent and workspace, its row locked as the wakes lock it. */
async function lockedAgentOf(tx: Database, sessionId: string) {
  const [agent] = await tx
    .select({
      workspaceId: agents.workspaceId,
      agentId: agents.id,
      contextRestartRequestedAt: sessions.contextRestartRequestedAt,
      contextResetTurnSequence: sessions.contextResetTurnSequence,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, sessionId))
    .for("update", { of: sessions });
  return agent as
    | (typeof agent & { workspaceId: WorkspaceId; agentId: AgentId })
    | undefined;
}

/**
 * The person a turn is for: who sent the input it carries on, or who made
 * the routine that did. Null for a key's and a bot's.
 */
async function askerOf(
  tx: Database,
  turn: { sessionId: string; sequence: number },
): Promise<WaitAsker | null> {
  const cause = await causeOfTurn(tx, { sessionId: turn.sessionId, turn });
  if (!cause?.id) return null;
  if (cause.kind === "user") return { kind: "user", id: cause.id };
  if (cause.kind !== "routine") return null;
  const [routine] = await tx
    .select({ madeBy: routines.createdByUserId })
    .from(routines)
    .where(eq(routines.id, cause.id));
  return routine?.madeBy ? { kind: "user", id: routine.madeBy } : null;
}

/** As every path that lends a credential judges who asked for the turns. */
async function requestersRefused(
  db: Database,
  { sessionId, attemptId }: WaitCall,
): Promise<"no_turn" | "outsider" | null> {
  const asked = await attemptRequestersOf(db, { sessionId, attemptId });
  const refused = attemptRequesterRefusal(asked, { connecting: false });
  if (refused === null) return null;
  return refused === "attempt_no_turn" ? "no_turn" : "outsider";
}

/**
 * The commit and the pull request the wait is on: a commit's is the newest
 * the session has from a branch it pushed that commit to. It is what one
 * wait is told from another by, so a fix pushed to the branch goes on in
 * the same wait.
 */
async function subjectOf(
  tx: Database,
  sessionId: string,
  target: WaitArmRequest["target"],
) {
  if (target.commitSha === undefined) {
    return { pullRequestNumber: target.pullRequestNumber };
  }
  const { commitSha, repositoryId } = target;
  const [found] = await tx
    .select({ number: sessionOutcomes.externalId })
    .from(sessionOutcomes)
    .innerJoin(
      sessionPushes,
      and(
        eq(sessionPushes.sessionId, sessionOutcomes.sessionId),
        eq(sessionPushes.repositoryId, sessionOutcomes.repositoryId),
        eq(
          sessionPushes.ref,
          sql`'refs/heads/' || (${sessionOutcomes.metadata} ->> 'head')`,
        ),
      ),
    )
    .where(
      and(
        isPullRequestRow(sessionOutcomes.type),
        eq(sessionOutcomes.sessionId, sessionId),
        eq(sessionOutcomes.repositoryId, repositoryId),
        eq(sessionPushes.commit, commitSha),
      ),
    )
    .orderBy(desc(sessionOutcomes.createdAt))
    .limit(1);
  return {
    commitSha,
    pullRequestNumber: found?.number ? Number(found.number) : null,
  };
}

/**
 * Whether the session had a wait for the reviews of the pull request since it
 * became its work: taken over again, it is followed again.
 */
async function hadReviewWait(
  tx: Database,
  sessionId: string,
  { repositoryId, pullRequestNumber }: FollowedPullRequest,
): Promise<boolean> {
  const [had] = await tx
    .select({ id: agentWaits.id })
    .from(agentWaits)
    .where(
      and(
        eq(agentWaits.sessionId, sessionId as SessionId),
        eq(agentWaits.targetKind, "pr_review"),
        eq(agentWaits.repositoryId, repositoryId),
        eq(agentWaits.pullRequestNumber, pullRequestNumber),
        sql`${agentWaits.createdAt} >= coalesce((SELECT k.started_at
          FROM github_work k WHERE k.session_id = ${sessionId}::uuid
            AND k.repository_id = ${repositoryId}
            AND k.pull_request_number = ${pullRequestNumber}
            AND k.ended_at IS NULL), '-infinity')`,
      ),
    )
    .limit(1);
  return had !== undefined;
}

/**
 * Whether the turns waits woke have gone on by themselves for long enough
 * that a person has to ask for the next time (`timeChainOver`).
 */
async function chainOver(
  tx: Database,
  sessionId: string,
  now: Date,
): Promise<boolean> {
  const [person] = await tx
    .select({ sequence: turns.sequence, at: turns.createdAt })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), personWaitsOnTurn))
    .orderBy(desc(turns.sequence))
    .limit(1);
  const woken = await tx
    .select({ resultJson: turns.resultJson })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        gt(turns.sequence, person?.sequence ?? 0),
        eq(turns.status, "completed"),
        sql`${turns.requesterAuth} ->> 'method' = 'wait'`,
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(WAIT_CHAIN_SAME_ANSWERS);
  return timeChainOver({
    now,
    lastPersonAt: person?.at ?? null,
    answers: woken.reverse().map((turn) => resultTextOf(turn.resultJson)),
  });
}

async function openTimeOf(
  tx: Database,
  workspaceId: WorkspaceId,
  sessionId: string,
) {
  const open = await listOpenWaitsOfPlace(tx, workspaceId, {
    sessionId: sessionId as SessionId,
  });
  for (const { id, state, target } of open) {
    if (target.kind === "time") return { id, state, dueAt: target.dueAt };
  }
  return null;
}

const refused = (reason: WaitArmRefusal) => ({
  outcome: "refused" as const,
  reason,
});

/** The turn a wait is armed for: the one an attempt runs, or one it ran. */
type ArmingCall = WaitCall | { sessionId: string; turnSequence: number };

/** What arms a session's waits, with the parts of its caller. */
export function armingWith(db: Database, parts: WaitArmParts) {
  /**
   * The turn the call runs and who a wait it arms is for, under the session's
   * lock, or why it may arm none. `unasked`: the server arms it by itself.
   */
  const armingTurn = async (
    tx: Database,
    call: ArmingCall,
    { unasked }: { unasked: boolean },
  ) => {
    const { sessionId } = call;
    const agent = await lockedAgentOf(tx, sessionId);
    const [turn] = await tx
      .select()
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, sessionId),
          "attemptId" in call
            ? and(
                eq(turns.attemptId, call.attemptId),
                eq(turns.status, "running"),
              )
            : eq(turns.sequence, call.turnSequence),
        ),
      );
    if (agent === undefined || turn === undefined || !turn.attemptId) {
      return refused("no_turn");
    }
    // Hiding a session turns off what it waits for, as a person's cancel does.
    if ((await sessionHidingOf(tx, sessionId)) !== null) {
      return refused("turned_off");
    }
    if (givenUpContext(agent, turn.sequence)) return refused("restarted");
    const outsider = await requestersRefused(tx, {
      sessionId,
      attemptId: turn.attemptId,
    });
    if (outsider !== null) return refused(outsider);
    const { workspaceId, agentId } = agent;
    if (
      unasked &&
      (await carryingOnNeedsPerson(tx, {
        sessionId,
        root: requesterRootOf(turn),
      }))
    ) {
      return refused("outsider");
    }
    const auth = requesterAuthSchema.safeParse(turn.requesterAuth).data;
    // Null where no wait woke the turn.
    const wokenBy =
      auth?.method === "wait"
        ? await getWait(tx, workspaceId, auth.wait_id)
        : null;
    if (wokenBy?.endReason === "cancelled_by_person") {
      return refused("turned_off");
    }
    const askedBy = wokenBy?.askedBy ?? (await askerOf(tx, turn));
    if (askedBy === null) return refused("no_person");
    const budget = await parts.budgetOf(tx, workspaceId, agentId);
    if (
      budget === null ||
      agentWorkBudget(budget) === "none" ||
      budget.limit.costUsd === 0 ||
      budget.limit.tokens === 0
    ) {
      return refused("no_budget");
    }
    return {
      outcome: "may" as const,
      workspaceId,
      agentId,
      turn,
      wokenBy,
      askedBy,
      ofNoPerson: auth?.method === "wait" && auth.unasked === true,
    };
  };

  /**
   * Arms what the running turn asks for or, with a note of null, what the
   * server follows by itself: that one only where a turn it wakes could go on.
   */
  const arm = (
    call: ArmingCall,
    {
      id,
      target,
      reading,
      note,
      until,
    }: Omit<WaitArmRequest, "note"> & { note: string | null },
  ): Promise<WaitArmOutcome> =>
    db.transaction(async (tx) => {
      const arming = await armingTurn(tx, call, { unasked: note === null });
      if (arming.outcome === "refused") return arming;
      const { workspaceId, agentId, turn, wokenBy, askedBy } = arming;
      const now = await dbNow(tx);
      // The agent's own turn never moves an end date a person's set.
      const byWokenTurn = turn.requesterKind === "agent";
      const expiresAt = expiresAtOnArm({
        now,
        asked: until,
        current: wokenBy?.expiresAt ?? null,
        byWokenTurn,
      });
      if (waitExpired(now, expiresAt)) return refused("past_end");
      const { kind, repositoryId } = target;
      const subject = await subjectOf(tx, call.sessionId, target);
      const armed = await armWait(tx, {
        id,
        workspaceId,
        agentId,
        place: {
          sessionId: call.sessionId as SessionId,
          armedTurnSequence: turn.sequence,
        },
        target: { kind, repositoryId, ...subject },
        baseline: reading.baseline,
        note,
        followsReviews: note === null,
        unasked: note === null || arming.ofNoPerson,
        askedBy,
        expiresAt,
        byWokenTurn,
        // Or a turn that keeps failing would start the count over by
        // waiting on something else.
        failureShapes: wokenBy?.failureShapes ?? [],
        nextCheckAt: new Date(now.getTime() + reading.againInMs),
        now,
      });
      if (armed === null || !isSessionWait(armed)) {
        throw new Error("the wait is another workspace's");
      }
      await dropOpenEvent(tx, workspaceId, armed.id, "superseded", now);
      const followed = note === null;
      await parts.tell(tx, armed, { is: "armed", followed }, now);
      // Not one the server follows by itself: nobody asked the agent for it.
      if (note !== null) {
        await insertAgentActReceipt(tx, {
          operation: "arm_wait",
          workspaceId,
          agentId,
          askedBy,
          at: { sessionId: call.sessionId, turnSequence: turn.sequence },
          result: { wait_id: armed.id, waits_for: kind },
        });
      }
      return {
        outcome: "armed",
        expiresAt: armed.expiresAt,
        asker: { workspaceId, agentId, askedBy },
      };
    });

  /** Follows a pull request of the session's, unless it was followed before. */
  async function follow(
    call: ArmingCall,
    { id, againInMs, ...pullRequest }: FollowInput,
  ): Promise<void> {
    if (!(await hadReviewWait(db, call.sessionId, pullRequest))) {
      await arm(call, {
        id,
        target: { kind: "pr_review", ...pullRequest },
        // Its baseline is when it became the session's work.
        reading: { baseline: {}, againInMs },
        note: null,
        until: null,
      });
    }
    await workArmed(db, { sessionId: call.sessionId, ...pullRequest });
  }

  return { armingTurn, arm, follow };
}

type FollowInput = Parameters<WaitArmStore["followReviews"]>[1];

/** How many pull requests left unfollowed one pass takes up. */
const LEFT_OVER_AT_ONCE = 50;
const LEFT_OVER_AGAIN_MS = 5 * 60_000;

/**
 * Follows the pull requests whose session's turn never came to it. One that
 * may not be followed is let go: it stays the session's work.
 */
export async function followLeftOver(
  db: Database,
  parts: WaitArmParts,
  onError: (sessionId: string, error: unknown) => void,
): Promise<void> {
  const left = await worksToArm(db, LEFT_OVER_AT_ONCE);
  const { follow } = armingWith(db, parts);
  for (const { sessionId, turnSequence, ...work } of left) {
    try {
      if (work.repliesOffAt !== null) {
        await updateWork(db, work.id, { armAt: null });
        continue;
      }
      // Tried again later if this fails, behind the others.
      await updateWork(db, work.id, {
        armAt: new Date(Date.now() + LEFT_OVER_AGAIN_MS),
      });
      await follow(
        { sessionId, turnSequence },
        {
          id: randomUUID() as WaitId,
          repositoryId: work.repositoryId,
          pullRequestNumber: work.pullRequestNumber,
          againInMs: 0,
        },
      );
    } catch (error) {
      onError(sessionId, error);
    }
  }
}

export function createPostgresWaitArmStore(
  db: Database,
  parts: WaitArmParts,
): WaitArmStore {
  const { armingTurn, arm, follow } = armingWith(db, parts);

  return {
    readRefused: (call) => requestersRefused(db, call),
    arm,

    async armTime(call, { id, at, note }, timeZoneOf) {
      const judge = (tx: Database) => armingTurn(tx, call, { unasked: false });
      const asking = await db.transaction(judge);
      if (asking.outcome === "refused") return asking;
      const { workspaceId, agentId, askedBy } = asking;
      const timeZone = await timeZoneOf({ workspaceId, agentId, askedBy });
      return db.transaction(async (tx) => {
        await lockFollowUpsOfSession(tx, call.sessionId);
        const arming = await judge(tx);
        if (arming.outcome === "refused") return arming;
        const { turn, wokenBy } = arming;
        // The zone read is of the person the first turn was for.
        if (turn.id !== asking.turn.id) return refused("no_turn");
        if (await followUpSetForTurn(tx, turn)) {
          return { outcome: "refused", reason: "set_in_thread" };
        }
        const now = await dbNow(tx);
        if (wokenBy !== null && (await chainOver(tx, call.sessionId, now))) {
          return { outcome: "refused", reason: "chain_over" };
        }
        const dueAt = waitTimeAt(now, at, timeZone);
        if (typeof dueAt === "string") {
          return { outcome: "refused", reason: dueAt };
        }
        // A row of its own, so the line that told of the one before is over.
        const before = await openTimeOf(tx, workspaceId, call.sessionId);
        if (before !== null) {
          await moveWait(tx, workspaceId, before.id, {
            to: "ended",
            reason: before.state === "waking" ? "done" : "cancelled_by_agent",
            now,
          });
          await dropOpenEvent(tx, workspaceId, before.id, "superseded", now);
        }
        const inThread =
          askedBy.kind === "user"
            ? await cancelFollowUpOfSession(tx, {
                workspaceId,
                sessionId: call.sessionId,
                userId: askedBy.id,
              })
            : null;
        const armed = await armWait(tx, {
          id,
          workspaceId,
          agentId,
          place: {
            sessionId: call.sessionId as SessionId,
            armedTurnSequence: turn.sequence,
          },
          target: { kind: "time", dueAt },
          baseline: {},
          note,
          unasked: arming.ofNoPerson,
          askedBy,
          expiresAt: new Date(dueAt.getTime() + WAIT_TIME_GRACE_MS),
          byWokenTurn: false,
          failureShapes: wokenBy?.failureShapes ?? [],
          nextCheckAt: dueAt,
          now,
        });
        if (armed === null || !isSessionWait(armed)) {
          throw new Error("the wait is another workspace's");
        }
        await parts.tell(tx, armed, { is: "armed" }, now);
        return {
          outcome: "armed",
          dueAt,
          timeZone,
          replaced:
            before === null || before.state === "waking"
              ? inThread
              : before.dueAt,
        };
      });
    },

    takeBackTime: (call) =>
      db.transaction(async (tx) => {
        await lockFollowUpsOfSession(tx, call.sessionId);
        const agent = await lockedAgentOf(tx, call.sessionId);
        if (agent === undefined) return null;
        const { workspaceId } = agent;
        const [turn] = await tx
          .select({ sessionId: turns.sessionId, sequence: turns.sequence })
          .from(turns)
          .where(
            and(
              eq(turns.sessionId, call.sessionId),
              eq(turns.attemptId, call.attemptId),
              eq(turns.status, "running"),
            ),
          );
        const asker = turn === undefined ? null : await askerOf(tx, turn);
        const inThread =
          asker?.kind === "user"
            ? await cancelFollowUpOfSession(tx, {
                workspaceId,
                sessionId: call.sessionId,
                userId: asker.id,
              })
            : null;
        const open = await openTimeOf(tx, workspaceId, call.sessionId);
        if (open === null) return inThread;
        const now = await dbNow(tx);
        await cancelWait(tx, workspaceId, open.id, "agent", now);
        await dropOpenEvent(tx, workspaceId, open.id, "target_ended", now);
        return open.dueAt;
      }),

    followReviews: follow,

    followAgain: (call, { id, ...pullRequest }) =>
      db.transaction(async (tx) => {
        const { sessionId } = call;
        await lockedAgentOf(tx, sessionId);
        const [asked] = await tx
          .select({ sequence: turns.sequence })
          .from(turns)
          .where(
            and(
              eq(turns.sessionId, sessionId),
              eq(turns.attemptId, call.attemptId),
              eq(turns.status, "running"),
              personWaitsOnTurn,
            ),
          );
        if (asked === undefined) {
          return { outcome: "refused", reason: "not_asked_now" };
        }
        const work = await lockWork(tx, { sessionId, ...pullRequest });
        if (work === null) {
          return { outcome: "refused", reason: "not_its_work" };
        }
        const arms = armingWith(tx, parts);
        const asking = await arms.armingTurn(tx, call, { unasked: true });
        if (asking.outcome === "refused") return asking;
        const [open] = await tx
          .select({
            askedByKind: agentWaits.askedByKind,
            askedById: agentWaits.askedById,
            followsReviews: agentWaits.followsReviews,
          })
          .from(agentWaits)
          .where(
            and(
              eq(agentWaits.sessionId, sessionId as SessionId),
              ne(agentWaits.state, "ended"),
              eq(agentWaits.targetKind, "pr_review"),
              eq(agentWaits.repositoryId, pullRequest.repositoryId),
              eq(agentWaits.pullRequestNumber, pullRequest.pullRequestNumber),
            ),
          );
        // One row stands for both, so another person's stays as they asked.
        if (
          open !== undefined &&
          (open.askedByKind !== asking.askedBy.kind ||
            open.askedById !== asking.askedBy.id)
        ) {
          return {
            outcome: "refused",
            reason: open.followsReviews ? "on_for_another" : "asked_by_another",
          };
        }
        const [before] = await tx
          .select({
            baseline: sql<Record<string, number>>`${reviewWorkedThrough()}`,
          })
          .from(agentWaits)
          .where(
            and(
              eq(agentWaits.sessionId, sessionId as SessionId),
              eq(agentWaits.followsReviews, true),
              eq(agentWaits.repositoryId, pullRequest.repositoryId),
              eq(agentWaits.pullRequestNumber, pullRequest.pullRequestNumber),
            ),
          )
          .orderBy(desc(agentWaits.createdAt))
          .limit(1);
        const armed = await arms.arm(call, {
          id,
          target: { kind: "pr_review", ...pullRequest },
          reading: { baseline: before?.baseline ?? {}, againInMs: 0 },
          note: null,
          until: null,
        });
        if (armed.outcome === "armed") {
          await updateWork(tx, work.id, { repliesOffAt: null, armAt: null });
        }
        return armed;
      }),

    takeBack: (call, target) =>
      db.transaction(async (tx) => {
        const agent = await lockedAgentOf(tx, call.sessionId);
        if (agent === undefined) return 0;
        const { workspaceId } = agent;
        const { repositoryName } = target;
        const onIt =
          target.commitSha === undefined
            ? sql`w.pull_request_number = ${target.pullRequestNumber}`
            : sql`w.commit_sha = ${target.commitSha}`;
        const open = rowsOf<{ id: WaitId }>(
          await tx.execute(sql`
            SELECT w.id FROM agent_waits w
            LEFT JOIN catalog_repositories r ON r.id = w.repository_id
            WHERE w.workspace_id = ${workspaceId}::uuid
              AND w.session_id = ${call.sessionId}::uuid
              AND w.state <> 'ended' AND w.target_kind = ${target.kind}
              AND ${onIt}
              AND (${repositoryName}::text IS NULL
                OR lower(r.owner || '/' || r.name) = ${repositoryName})`),
        );
        const now = await dbNow(tx);
        for (const { id } of open) {
          await cancelWait(tx, workspaceId, id, "agent", now);
          await dropOpenEvent(tx, workspaceId, id, "target_ended", now);
        }
        return open.length;
      }),
  };
}
