import {
  type GitHubConversationReadGate,
  type GitHubConversationReadKind,
  GitHubGateError,
} from "../github/ports/github-gate.ts";
import type { RoutineDraftUnread } from "../surface/ports/routine-proposal-card.ts";
import type { RoutineDraftSource } from "./routine-proposal-rules.ts";

/** Longest a draft waits to be told whether GitHub lets its places be read. */
const DRAFT_READS_WAIT_MS = 5_000;

type RepositorySource = Extract<RoutineDraftSource, { repositoryId: string }>;

/**
 * What each kind of place is read by, and the permission a refusal of it
 * means is missing. CI's second read takes the first one's permission too, so
 * it says something only once the first one passed.
 */
const READS = {
  code: [["tree", "Contents"]],
  issues: [
    ["issue", "Issues"],
    ["pull_request", "Pull requests"],
  ],
  ci: [
    ["ci_log", "Actions"],
    ["ci_status", "Checks"],
  ],
} as const satisfies Record<
  RepositorySource["kind"],
  readonly (readonly [GitHubConversationReadKind, string])[]
>;

/**
 * Marks the places of a look-around's draft that the agent cannot read now,
 * with why. What could not be told in time leaves the place as it is: a draft
 * is never held up for it.
 */
export async function withDraftUnread(
  gate: Pick<GitHubConversationReadGate, "conversationRead">,
  agent: { workspaceId: string; agentId: string },
  sources: readonly RoutineDraftSource[],
  waitMs = DRAFT_READS_WAIT_MS,
): Promise<RoutineDraftSource[]> {
  const refusalOf = async (
    repositoryId: string,
    kind: GitHubConversationReadKind,
  ) => {
    try {
      await gate.conversationRead({
        workspaceId: agent.workspaceId,
        agentId: agent.agentId,
        repositoryId,
        kind,
      });
      return null;
    } catch (error) {
      return error instanceof GitHubGateError ? error.reasonCode : null;
    }
  };
  const unreadOf = async ({
    kind,
    repositoryId,
  }: RepositorySource): Promise<RoutineDraftUnread | undefined> => {
    const lacks: string[] = [];
    for (const [read, permission] of READS[kind]) {
      const reason = await refusalOf(repositoryId, read);
      if (reason === "feature_off" || reason === "over_workspace_ceiling") {
        return "turned_off";
      }
      if (reason === "app_permission_missing") {
        lacks.push(permission);
        if (kind === "ci") break;
      }
    }
    return lacks.length === 0 ? undefined : { lacks };
  };
  const signal = AbortSignal.timeout(waitMs);
  const late = new Promise<undefined>((resolve) => {
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  return Promise.all(
    sources.map(async (source) => {
      if (!("repositoryId" in source)) return source;
      const unread = await Promise.race([unreadOf(source), late]);
      return unread === undefined ? source : { ...source, unread };
    }),
  );
}
