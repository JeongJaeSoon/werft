import { createHash } from "node:crypto";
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

/**
 * Reads from GitHub the marks look-around routines compare soon and keeps
 * them, with the read-only token a turn of an agent that watches the
 * repository reads with. A mark that could not be read is kept as none, so
 * the run opens.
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
        const api = await apiFor(due, "ci_status");
        const runs = await api.listFinishedWorkflowRuns();
        // None says nothing: the repository's CI may run outside GitHub.
        return runs.length === 0
          ? null
          : createHash("sha256").update(JSON.stringify(runs)).digest("hex");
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
