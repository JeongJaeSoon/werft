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
  type WaitArmRefusal,
  type WaitArmRequest,
  type WaitArmStore,
  type WaitCall,
  waitExpired,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { pushOnItsWayTo, sessionPushOf } from "../action/index.ts";
import { dbNow } from "../db-clock.ts";
import { causeOfTurn } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, routines, sessions, turns } from "../schema.ts";
import { attemptRequestersOf, givenUpContext } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  armWait,
  cancelWait,
  dropOpenEvent,
  getWait,
  isSessionWait,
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
 * What names the pull request beside its repository: its number or the push
 * that opens it, and for checks the session's push still on its way to its
 * branch, whose failure the wait must hear of.
 */
async function pushOf(
  tx: Database,
  sessionId: string,
  target: WaitArmRequest["target"],
  { headBranch }: WaitArmRequest["reading"],
) {
  if ("pushIntentId" in target) {
    const { pushIntentId: intentId } = target;
    const push = await sessionPushOf(tx, { sessionId, intentId });
    if (push === null) throw new Error("the push is not the session's");
    return {
      pullRequestNumber: null,
      push: { intentId, branch: push.branch },
    };
  }
  const { repositoryId, pullRequestNumber } = target;
  const intentId =
    headBranch === undefined
      ? null
      : await pushOnItsWayTo(tx, {
          sessionId,
          repositoryId,
          branch: headBranch,
        });
  return {
    pullRequestNumber,
    push: intentId && headBranch ? { intentId, branch: headBranch } : null,
  };
}

export function createPostgresWaitArmStore(
  db: Database,
  parts: WaitArmParts,
): WaitArmStore {
  return {
    readRefused: (call) => requestersRefused(db, call),

    arm: (call, { id, target, reading, note, until }) =>
      db.transaction(async (tx) => {
        const refused = (reason: WaitArmRefusal) => ({
          outcome: "refused" as const,
          reason,
        });
        const agent = await lockedAgentOf(tx, call.sessionId);
        const [turn] = await tx
          .select()
          .from(turns)
          .where(
            and(
              eq(turns.sessionId, call.sessionId),
              eq(turns.attemptId, call.attemptId),
              eq(turns.status, "running"),
            ),
          );
        if (agent === undefined || turn === undefined) {
          return refused("no_turn");
        }
        if (givenUpContext(agent, turn.sequence)) return refused("restarted");
        const outsider = await requestersRefused(tx, call);
        if (outsider !== null) return refused(outsider);
        const { workspaceId, agentId } = agent;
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
        const push = await pushOf(tx, call.sessionId, target, reading);
        const armed = await armWait(tx, {
          id,
          workspaceId,
          agentId,
          place: {
            sessionId: call.sessionId as SessionId,
            armedTurnSequence: turn.sequence,
          },
          target: { kind, repositoryId, ...push },
          baseline: reading.baseline,
          note,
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
        await parts.tell(tx, armed, { is: "armed" }, now);
        return {
          outcome: "armed",
          expiresAt: armed.expiresAt,
          asker: { workspaceId, agentId, askedBy },
        };
      }),

    pushOf: (call, intentId) =>
      sessionPushOf(db, { sessionId: call.sessionId, intentId }),

    takeBack: (call, target) =>
      db.transaction(async (tx) => {
        const agent = await lockedAgentOf(tx, call.sessionId);
        if (agent === undefined) return 0;
        const { workspaceId } = agent;
        let onIt: SQL;
        if ("pushIntentId" in target) {
          const push = await sessionPushOf(tx, {
            sessionId: call.sessionId,
            intentId: target.pushIntentId,
          });
          if (push === null) return 0;
          onIt = sql`w.repository_id = ${push.repositoryId}
            AND (w.push_branch = ${push.branch}
              OR w.pull_request_number = ${push.pullRequestNumber}::integer)`;
        } else {
          const { pullRequestNumber, repositoryName } = target;
          onIt = sql`w.pull_request_number = ${pullRequestNumber}
            AND (${repositoryName}::text IS NULL
              OR lower(r.owner || '/' || r.name) = ${repositoryName})`;
        }
        const open = rowsOf<{ id: WaitId }>(
          await tx.execute(sql`
            SELECT w.id FROM agent_waits w
            LEFT JOIN catalog_repositories r ON r.id = w.repository_id
            WHERE w.workspace_id = ${workspaceId}::uuid
              AND w.session_id = ${call.sessionId}::uuid
              AND w.state <> 'ended' AND w.target_kind = ${target.kind}
              AND ${onIt}`),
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
