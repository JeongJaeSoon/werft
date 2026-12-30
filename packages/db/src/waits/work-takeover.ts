import { randomUUID } from "node:crypto";
import type { WaitId } from "@werft-ai/contracts";
import type { GitHubWorkTakeOver, WorkTakenOver } from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import {
  endWork,
  type GitHubWorkRow,
  githubNumberOf,
  holderOf,
  holdPullRequest,
  workOwnerOf,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import { cancelTurnsOfWait, personWaitsOnTurn } from "../sessions/index.ts";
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

/** Whether a session of the workspace ever had the pull request. */
async function wasWorkHere(
  tx: Database,
  workspaceId: string,
  { repositoryId, number }: TakeOver,
): Promise<boolean> {
  const [row] = rowsOf<{ had: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (SELECT 1 FROM pull_requests p
        JOIN sessions s ON s.id = p.session_id
        WHERE p.repository_id = ${repositoryId} AND p.number = ${number}
          AND s.workspace_id = ${workspaceId}::uuid) AS had`),
  );
  return row?.had === true;
}

/**
 * Ends what waits on the pull request in the session that had it, and the
 * turns queued for that. Returns from where the session that follows reads:
 * what no turn was done with there is news to it.
 */
async function endWaitsOn(
  tx: Database,
  work: GitHubWorkRow,
  parts: WaitArmParts,
  now: Date,
): Promise<Record<string, number>> {
  const { sessionId, startedAt } = work;
  const open = rowsOf<WaitRow>(
    await tx.execute(sql`
      SELECT * FROM agent_waits
      WHERE session_id = ${sessionId}::uuid AND state <> 'ended'
        AND repository_id = ${work.repositoryId}
        AND pull_request_number = ${work.pullRequestNumber}
      ORDER BY id FOR UPDATE`),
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
        ? !(await wasWorkHere(tx, workspaceId, input))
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
      baseline = await endWaitsOn(tx, before, parts, now);
      await endWork(tx, before.id, "taken_over", now);
    }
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
