import type {
  LookAroundSource,
  LookAroundTargetKey,
  LookAroundTargetState,
  TaskProposalWithdrawnReason,
} from "@werft-ai/contracts";
import type { GitHubConversationReadGate } from "../github/ports/github-gate.ts";

/**
 * A look-around target as the server reads it now. "gone": its repository
 * reads with the same token and the item does not; "moved": an issue
 * transferred away, not followed; "unknown": no answer to go by (an error,
 * a limit, no access, a repository that does not read, too slow);
 * "unchecked": an item the server has no way to read (a workflow, a
 * connector's item, a place the routine no longer watches).
 */
export type LookAroundTargetReading =
  | LookAroundTargetState
  | "gone"
  | "moved"
  | "unknown"
  | "unchecked";

export type LookAroundTargetScope = {
  workspaceId: string;
  agentId: string;
  sources: readonly LookAroundSource[];
};

export type LookAroundTargetReader = (
  scope: LookAroundTargetScope,
  target: LookAroundTargetKey,
) => Promise<LookAroundTargetReading>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a target key names: `lookAroundTargetKey`'s parts again. */
function partsOf(
  target: LookAroundTargetKey,
): [string, string, string | number] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(target);
  } catch {
    return null;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 3 ||
    typeof parsed[0] !== "string" ||
    typeof parsed[1] !== "string" ||
    (typeof parsed[2] !== "string" && typeof parsed[2] !== "number")
  ) {
    return null;
  }
  return [parsed[0], parsed[1], parsed[2]];
}

/**
 * Reads a target with the agent's own read-only GitHub token, as its turns
 * read; a past task from Werft's records, in the agent's workspace. Never
 * throws, and answers "unknown" after `timeoutMs`.
 */
export function lookAroundTargetReader(deps: {
  github: Pick<GitHubConversationReadGate, "conversationRead">;
  /** Whether `taskId` is a task of the agent, in its workspace. */
  taskSeen(
    workspaceId: string,
    agentId: string,
    taskId: string,
  ): Promise<boolean>;
  timeoutMs: number;
}): LookAroundTargetReader {
  const read = async (
    scope: LookAroundTargetScope,
    target: LookAroundTargetKey,
  ): Promise<LookAroundTargetReading> => {
    const parts = partsOf(target);
    if (parts === null) return "unchecked";
    const [sourceId, kind, value] = parts;
    const source = scope.sources.find((s) => s.id === sourceId);
    if (source === undefined) return "unchecked";
    if (kind === "task" && typeof value === "string") {
      if (!UUID.test(value)) return "gone";
      return (await deps.taskSeen(scope.workspaceId, scope.agentId, value))
        ? "open"
        : "gone";
    }
    if (kind !== "number" || typeof value !== "number") return "unchecked";
    if (!("repositoryId" in source)) return "unchecked";
    const ask = {
      workspaceId: scope.workspaceId,
      agentId: scope.agentId,
      repositoryId: source.repositoryId,
    };
    const issue = await deps.github.conversationRead({ ...ask, kind: "issue" });
    if (issue === null) return "unknown";
    const state = await issue.api.itemState(value);
    if (state !== "not_found") return state;
    // An issues token may not see a pull request: asked again as one.
    const pull = await deps.github.conversationRead({
      ...ask,
      kind: "pull_request",
    });
    if (pull === null) return "unknown";
    try {
      const { pullRequest } = await pull.api.getPullRequest(value);
      return pullRequest.state === "open" ? "open" : "closed";
    } catch (error) {
      if ((error as { status?: unknown })?.status !== 404) throw error;
    }
    // Not found as either: gone only when the repository itself reads.
    await issue.api.getRepository();
    return "gone";
  };
  return async (scope, target) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"unknown">((resolve) => {
      timer = setTimeout(() => resolve("unknown"), deps.timeoutMs);
    });
    try {
      return await Promise.race([
        read(scope, target).catch(() => "unknown" as const),
        late,
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
}

export type LookAroundTargetVerdict =
  | { kind: "keep" }
  | { kind: "unknown" }
  | {
      kind: "withdraw";
      reason: Extract<
        TaskProposalWithdrawnReason,
        "target_gone" | "target_closed"
      >;
    };

/**
 * What a target read now says of its open proposal, given its state when
 * proposed (null when it was not read then). Only one proposed open and
 * closed since is withdrawn for being closed.
 */
export function lookAroundTargetVerdict(
  proposed: LookAroundTargetState | null,
  now: LookAroundTargetReading,
): LookAroundTargetVerdict {
  if (now === "gone") return { kind: "withdraw", reason: "target_gone" };
  if (now === "closed" && proposed === "open") {
    return { kind: "withdraw", reason: "target_closed" };
  }
  if (now === "unknown") return { kind: "unknown" };
  return { kind: "keep" };
}
