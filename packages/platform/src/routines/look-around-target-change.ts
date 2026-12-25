import type {
  GitHubApi,
  GitHubTimelineEntry,
} from "../action/ports/github-api.ts";
import type { GitHubConversationReadGate } from "../github/ports/github-gate.ts";
import {
  type LookAroundChangeReader,
  readWithin,
} from "./look-around-target-check.ts";

/** A GitHub App of the workspace, removed ones too: agents act as it. */
export type WerftGitHubApp = { appId: number; slug: string };

/** How many pages back from the newest one read of a timeline goes. */
const TIMELINE_PAGES = 5;

// These name who was told of a change, not who made one.
const NOT_CHANGES = new Set(["mentioned", "subscribed", "unsubscribed"]);

const BOT_EMAIL = /^\d+\+(.+\[bot\])@users\.noreply\.github\.com$/;

/**
 * Whether one of `apps` made the entry in its own name. What a person did
 * through an App, with their own GitHub account, is theirs.
 */
function madeByApp(
  entry: GitHubTimelineEntry,
  apps: readonly WerftGitHubApp[],
): boolean {
  const login = entry.actor?.isBot
    ? entry.actor.login
    : BOT_EMAIL.exec(entry.authorEmail ?? "")?.[1];
  return (
    login !== undefined &&
    apps.some(
      ({ appId, slug }) => appId === entry.appId || `${slug}[bot]` === login,
    )
  );
}

async function lastChange(
  api: Pick<GitHubApi, "listItemTimeline">,
  number: number,
  apps: readonly WerftGitHubApp[],
): Promise<number | null> {
  const first = await api.listItemTimeline(number, 1);
  const oldest = Math.max(1, first.lastPage - TIMELINE_PAGES + 1);
  for (let page = first.lastPage; page >= oldest; page -= 1) {
    const { entries } =
      page === 1 ? first : await api.listItemTimeline(number, page);
    const changes = entries.filter(
      (entry) => !NOT_CHANGES.has(entry.event) && !madeByApp(entry, apps),
    );
    if (changes.length > 0) {
      return Math.max(...changes.map(({ at }) => at.getTime()));
    }
  }
  return oldest === 1 ? 0 : null;
}

/** Reads it as `lookAroundTargetReader` reads a target. Never throws. */
export function lookAroundChangeReader(deps: {
  github: Pick<GitHubConversationReadGate, "conversationRead">;
  apps(workspaceId: string): Promise<readonly WerftGitHubApp[]>;
  timeoutMs: number;
}): LookAroundChangeReader {
  const read: LookAroundChangeReader = async (scope, target) => {
    const [sourceId, , value]: [string, string, unknown] = JSON.parse(target);
    const source = scope.sources.find(({ id }) => id === sourceId);
    if (
      source === undefined ||
      !("repositoryId" in source) ||
      typeof value !== "number"
    ) {
      return null;
    }
    const apps = await deps.apps(scope.workspaceId);
    // An issues token may not see a pull request.
    for (const kind of ["issue", "pull_request"] as const) {
      const grant = await deps.github.conversationRead({
        workspaceId: scope.workspaceId,
        agentId: scope.agentId,
        repositoryId: source.repositoryId,
        kind,
      });
      if (grant === null) return null;
      try {
        return await lastChange(grant.api, value, apps);
      } catch (error) {
        if ((error as { status?: unknown })?.status !== 404) throw error;
      }
    }
    return null;
  };
  return (scope, target) => readWithin(read(scope, target), null, deps);
}
