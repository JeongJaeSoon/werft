import type {
  LookAroundSource,
  LookAroundTargetKey,
  LookAroundTargetState,
  LookAroundWithdrawnReason,
} from "@werft-ai/contracts";
import type { GitHubConversationReadGate } from "../github/ports/github-gate.ts";

/**
 * A look-around target as the server reads it now. "gone": its repository
 * reads with the same token and the item does not, or was transferred out of
 * it; "renamed": the repository itself moved, not followed; "unknown": no
 * answer to go by (an error, a limit, no access, a repository that does not
 * read, too slow); "unchecked": an item the server has no way to read (a
 * workflow, a connector's item, a place the routine no longer watches).
 */
export type LookAroundTargetReading =
  | LookAroundTargetState
  | "gone"
  | "renamed"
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

/**
 * When an issue or pull request was last changed by anyone but the
 * workspace's own Apps, in epoch ms: 0 when only they did, null when it could
 * not be read.
 */
export type LookAroundChangeReader = (
  scope: LookAroundTargetScope,
  target: LookAroundTargetKey,
) => Promise<number | null>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    // As `lookAroundTargetKey` wrote it: only an issue or pull request's
    // value is a number.
    const [sourceId, kind, value]: [string, string, string | number] =
      JSON.parse(target);
    const source = scope.sources.find((s) => s.id === sourceId);
    if (source === undefined) return "unchecked";
    if (kind === "task") {
      const taskId = String(value);
      return UUID.test(taskId) &&
        (await deps.taskSeen(scope.workspaceId, scope.agentId, taskId))
        ? "open"
        : "gone";
    }
    if (typeof value !== "number" || !("repositoryId" in source)) {
      return "unchecked";
    }
    const ask = {
      workspaceId: scope.workspaceId,
      agentId: scope.agentId,
      repositoryId: source.repositoryId,
    };
    const issue = await deps.github.conversationRead({ ...ask, kind: "issue" });
    if (issue === null) return "unknown";
    const state = await issue.api.itemState(value);
    if (state === "transferred") return "gone";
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
  return (scope, target) => readWithin(read(scope, target), "unknown", deps);
}

/** What `read` comes to, or `unread` when it fails or takes too long. */
export async function readWithin<T>(
  read: Promise<T>,
  unread: T,
  { timeoutMs }: { timeoutMs: number },
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(unread), timeoutMs);
  });
  try {
    return await Promise.race([read.catch(() => unread), late]);
  } finally {
    clearTimeout(timer);
  }
}

export type LookAroundTargetVerdict =
  | { kind: "keep" }
  | { kind: "unknown" }
  | { kind: "withdraw"; reason: LookAroundWithdrawnReason };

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
