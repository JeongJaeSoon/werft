import { randomUUID } from "node:crypto";
import type { WaitId } from "@werft-ai/contracts";
import type { GitHubWorkTakeOver, WorkTakenOver } from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import {
  commitsPushedFor,
  endGuestOf,
  endWork,
  type GitHubWorkRow,
  githubNumberOf,
  holderOf,
  holdPullRequest,
  workOwnerOf,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import {
  cancelTurnsOfWait,
  isPullRequestRow,
  personWaitsOnTurn,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { armingWith, type WaitArmParts } from "./wait-arm.ts";
import { isSessionWait, recordOf, type WaitRow } from "./wait-store.ts";
import { endWait } from "./wait-wakes.ts";

type TakeOver = Parameters<GitHubWorkTakeOver["takeOver"]>[0];

/** Whether a person asked for the turn the attempt runs. */
async function askedByPerson(
  tx: Database,
  { sessionId, attemptId }: TakeOver,
): Promise<{ sequence: number } | null> {
  const [turn] = await tx
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.attemptId, attemptId),
        eq(turns.status, "running"),
        personWaitsOnTurn,
      ),
    );
  return turn ?? null;
}

/** Whether a turn of the session is under way, one that waits for a person too. */
async function atWork(tx: Database, sessionId: string): Promise<boolean> {
  const [turn] = await tx
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        inArray(turns.status, ["running", "needs_input"]),
      ),
    )
    .limit(1);
  return turn !== undefined;
}

/**
 * Whether a session of the workspace opened the pull request, or had it as its
 * work. One that only found it open did neither.
 */
async function wasWorkHere(
  tx: Database,
  workspaceId: string,
  githubRepositoryId: number,
  { repositoryId, number }: TakeOver,
): Promise<boolean> {
  const [row] = rowsOf<{ had: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (SELECT 1 FROM session_outcomes p
        JOIN sessions s ON s.id = p.session_id
        JOIN receipts r ON r.id = p.receipt_id
        WHERE ${isPullRequestRow(sql`p.type`)}
          AND p.repository_id = ${repositoryId}
          AND p.external_id = ${String(number)}
          AND s.workspace_id = ${workspaceId}::uuid
          AND r.operation = 'open_pull_request'
          AND r.result ->> 'created' = 'true')
      OR EXISTS (SELECT 1 FROM github_work k
        WHERE k.github_repository_id = ${githubRepositoryId}
          AND k.pull_request_number = ${number} AND k.role = 'holder'
          AND k.workspace_id = ${workspaceId}::uuid) AS had`),
  );
  return row?.had === true;
}

/**
 * Ends what waits on the pull request in the session that had it, on a commit
 * of its branch alone too, and the turns queued for that. Returns from where
 * the session that follows reads: what no turn was done with there is news to
 * it.
 */
async function endWaitsOn(
  tx: Database,
  work: GitHubWorkRow,
  headSha: string,
  parts: WaitArmParts,
  now: Date,
): Promise<Record<string, number>> {
  const { sessionId, startedAt } = work;
  const open = rowsOf<WaitRow>(
    await tx.execute(sql`
      SELECT w.* FROM agent_waits w JOIN github_work k ON k.id = ${work.id}
      WHERE w.session_id = ${sessionId}::uuid AND w.state <> 'ended'
        AND w.repository_id = ${work.repositoryId}
        AND (w.pull_request_number = ${work.pullRequestNumber}
          OR (w.pull_request_number = 0 AND (w.commit_sha = ${headSha}
            OR w.commit_sha IN ${commitsPushedFor(sql`k`)})))
      ORDER BY w.id FOR UPDATE OF w`),
  )
    .map(recordOf)
    .filter(isSessionWait);
  let baseline: Record<string, number> = {};
  for (const wait of open) {
    if (wait.followsReviews) baseline = wait.baseline;
    await cancelTurnsOfWait(tx, { sessionId, waitId: wait.id, now });
    await endWait(tx, wait, "place_gone", parts, now);
  }
  const since = startedAt.getTime();
  return { submitted_at: since, commented_at: since, ...baseline };
}

/** `parts` is what arming the wait of the session that follows takes. */
export function createPostgresWorkTakeOver(
  db: Database,
  parts: WaitArmParts,
): GitHubWorkTakeOver {
  async function taking(
    tx: Database,
    input: TakeOver,
  ): Promise<WorkTakenOver | "moved"> {
    const { sessionId, attemptId, repositoryId, number } = input;
    const githubRepositoryId =
      input.githubRepositoryId ?? (await githubNumberOf(tx, repositoryId));
    if (githubRepositoryId === null) return "unknown";
    const at = { githubRepositoryId, pullRequestNumber: number };
    const seen = await holderOf(tx, at);
    // Both sessions, in one order however two of them take from each other.
    const both = [sessionId, ...(seen === null ? [] : [seen.sessionId])];
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(inArray(sessions.id, both))
      .orderBy(sessions.id)
      .for("update");
    const before = await holderOf(tx, at);
    if (before?.id !== seen?.id) return "moved";
    if (before?.sessionId === sessionId) return "own";
    const owner = await workOwnerOf(tx, sessionId);
    if (owner === null) return "unknown";
    const { workspaceId, agentId } = owner;
    if (
      before === null
        ? !(await wasWorkHere(tx, workspaceId, githubRepositoryId, input))
        : before.workspaceId !== workspaceId
    ) {
      return "unknown";
    }
    const turn = await askedByPerson(tx, input);
    if (turn === null) return "not_asked";
    const now = await dbNow(tx);
    let baseline: Record<string, number> = {};
    if (before !== null) {
      if (await atWork(tx, before.sessionId)) return "busy";
      baseline = await endWaitsOn(tx, before, input.headSha, parts, now);
      await endWork(tx, before.id, "taken_over", now);
    }
    await endGuestOf(tx, at, agentId, now);
    const held = await holdPullRequest(tx, {
      sessionId,
      workspaceId,
      agentId,
      repositoryId,
      ...at,
      startedBy: "taken_over",
      turnSequence: turn.sequence,
      armAt: null,
    });
    if (held === null) return "moved";
    if (input.follow) {
      await armingWith(tx, parts).arm(
        { sessionId, attemptId },
        {
          id: randomUUID() as WaitId,
          target: {
            kind: "pr_review",
            repositoryId,
            pullRequestNumber: number,
          },
          reading: { baseline, againInMs: 0 },
          note: null,
          until: null,
        },
      );
    }
    return "taken";
  }

  return {
    async takeOver(input) {
      // Another may take it, or open it, between the read and the locks.
      for (let tries = 0; tries < 3; tries += 1) {
        const taken = await db.transaction((tx) => taking(tx, input));
        if (taken !== "moved") return taken;
      }
      return "busy";
    },
  };
}
