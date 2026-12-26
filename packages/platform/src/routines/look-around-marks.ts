import { createHash } from "node:crypto";
import type { GitHubListedRun } from "../action/ports/github-api.ts";
import {
  type GitHubConversationReadGate,
  type GitHubConversationReadKind,
  GitHubGateError,
} from "../github/ports/github-gate.ts";
import type {
  LookAroundMarkDue,
  LookAroundMarkStore,
} from "./ports/look-around-mark-store.ts";

/** How many marks one pass takes, and how many of them it reads at once. */
const MARKS_PER_PASS = 200;
const MARK_READS_AT_ONCE = 4;
/** How many open pull requests' checks one CI mark reads. */
const PULL_HEADS = 10;
/**
 * A workflow run made longer ago can come to no other result: GitHub runs one
 * again for 30 days after it was first run, and lets one take 35.
 */
const RUN_SETTLED_MS = 66 * 24 * 60 * 60_000;

const digestOf = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * The results of a repository's workflow runs, or null when they do not say
 * how its CI stands until they change: it has none, one is not finished, or
 * one the list leaves out may still end otherwise.
 */
function settledRuns(
  { runs, total }: { runs: readonly GitHubListedRun[]; total: number },
  nowMs: number,
) {
  const last = runs.at(-1);
  if (last === undefined || runs.some((run) => run.status !== "completed")) {
    return null;
  }
  const newestFirst = runs.every(
    (run, n) => run.createdAt <= (runs[n - 1] ?? run).createdAt,
  );
  const olderSettled =
    newestFirst && nowMs - last.createdAt.getTime() > RUN_SETTLED_MS;
  return total <= runs.length || olderSettled
    ? runs.map(({ id, attempt, conclusion }) => [id, attempt, conclusion])
    : null;
}

/**
 * Reads from GitHub the marks look-around routines compare soon and keeps
 * them, with the read-only token a turn of an agent that watches the
 * repository reads with. Two marks alike say a run would read the same in
 * both: where that cannot be told, and where a mark could not be read, none
 * is kept, so the run opens.
 */
export async function readLookAroundMarks(deps: {
  store: Pick<LookAroundMarkStore, "due" | "claim" | "record">;
  github: Pick<GitHubConversationReadGate, "conversationRead">;
  logger: { warn(message: string, fields?: Record<string, unknown>): void };
}): Promise<void> {
  const apiFor = async (
    due: LookAroundMarkDue,
    kind: GitHubConversationReadKind,
  ) => {
    for (const agentId of due.agentIds) {
      const grant = await deps.github
        .conversationRead({
          workspaceId: due.workspaceId,
          repositoryId: due.repositoryId,
          agentId,
          kind,
        })
        .catch((error: unknown) => {
          // This agent may not read it; another that watches it may.
          if (error instanceof GitHubGateError) return null;
          throw error;
        });
      if (grant !== null) return grant.api;
    }
    throw new Error("no agent may read it");
  };
  const markOf = async (due: LookAroundMarkDue): Promise<string | null> => {
    switch (due.kind) {
      case "code": {
        const api = await apiFor(due, "tree");
        return (await api.getBranchHead(due.branch)).commitSha;
      }
      case "ci": {
        const ci = await apiFor(due, "ci_status");
        const runs = settledRuns(await ci.listWorkflowRuns(), Date.now());
        if (runs === null) return null;
        // A run reads each check of a commit, and these runs tell of the
        // checks GitHub Actions made alone.
        const pulls = await apiFor(due, "pull_request");
        const heads = await pulls.listOpenPullRequestHeads(PULL_HEADS + 1);
        if (heads.length > PULL_HEADS) return null;
        const alone = await Promise.all(
          [`heads/${due.branch}`, ...heads].map((ref) =>
            ci.checkedByActionsAlone(ref),
          ),
        );
        return alone.every((only) => only) ? digestOf(runs) : null;
      }
      case "issues": {
        const issues = await apiFor(due, "issue");
        // An issues token may not see pull requests.
        const pulls = await apiFor(due, "pull_request");
        return JSON.stringify([
          await issues.lastChangedItem("issues"),
          await pulls.lastChangedItem("pulls"),
        ]);
      }
    }
  };
  const readOne = async (due: LookAroundMarkDue) => {
    const { workspaceId, repositoryId, kind } = due;
    const key = { workspaceId, repositoryId, kind };
    const failed = (error: unknown) => {
      deps.logger.warn("Look-around mark not read", {
        repository_id: repositoryId,
        kind,
        error: error instanceof Error ? error.name : "unknown",
      });
      return null;
    };
    try {
      if (!(await deps.store.claim(key))) return;
      await deps.store.record(key, await markOf(due).catch(failed));
    } catch (error) {
      failed(error);
    }
  };
  const due = await deps.store.due(MARKS_PER_PASS);
  for (let from = 0; from < due.length; from += MARK_READS_AT_ONCE) {
    await Promise.all(due.slice(from, from + MARK_READS_AT_ONCE).map(readOne));
  }
}
