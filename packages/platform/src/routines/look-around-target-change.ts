import { createHash } from "node:crypto";
import { IMAGE_GIT_AUTHOR } from "@werft-ai/contracts";
import type {
  GitHubActor,
  GitHubApi,
  GitHubTimelineEntry,
} from "../action/ports/github-api.ts";
import type { GitHubConversationReadGate } from "../github/ports/github-gate.ts";
import {
  type LookAroundChangeReader,
  readWithin,
} from "./look-around-target-check.ts";
import {
  LOOK_AROUND_CHANGE_UNREAD,
  type LookAroundTargetChange,
} from "./look-around-targets.ts";

/** A GitHub App of the workspace, removed ones too: agents act as it. */
export type WerftGitHubApp = { appId: number; slug: string };

/** How many pages back from the newest one read of a timeline goes. */
const TIMELINE_PAGES = 5;

// These name who was told of a change, not who made one.
const NOT_CHANGES = new Set(["mentioned", "subscribed", "unsubscribed"]);

const BOT_EMAIL = /^\d+\+(.+\[bot\])@users\.noreply\.github\.com$/;

/**
 * Who of a timeline is one of `apps` in its own name. What a person did
 * through an App, with their own GitHub account, is theirs.
 */
function ownOf(
  entries: readonly GitHubTimelineEntry[],
  apps: readonly WerftGitHubApp[],
) {
  const bots = new Set([
    ...apps.map(({ slug }) => `${slug}[bot]`),
    // An App renamed since goes by its id.
    ...entries.flatMap(({ actor, appId }) =>
      actor?.isBot && apps.some((app) => app.appId === appId)
        ? [actor.login]
        : [],
    ),
  ]);
  return {
    actor: (by: GitHubActor | null) => by?.isBot === true && bots.has(by.login),
    email: (email: string | null) =>
      email === IMAGE_GIT_AUTHOR.email ||
      bots.has(BOT_EMAIL.exec(email ?? "")?.[1] ?? ""),
  };
}

async function changeOf(
  api: Pick<GitHubApi, "listItemTimeline" | "listItemEdits">,
  number: number,
  apps: readonly WerftGitHubApp[],
): Promise<LookAroundTargetChange> {
  const first = await api.listItemTimeline(number, 1);
  const oldest = Math.max(1, first.lastPage - TIMELINE_PAGES + 1);
  const later = Array.from(
    { length: first.lastPage - Math.max(oldest, 2) + 1 },
    (_, n) => api.listItemTimeline(number, first.lastPage - n),
  );
  const entries = [first, ...(await Promise.all(later))].flatMap(
    (page) => page.entries,
  );
  const { texts, whole } = await api.listItemEdits(
    number,
    entries.flatMap(({ editable }) => editable ?? []),
  );

  const own = ownOf(entries, apps);
  const times = [0];
  const undated: string[] = [];
  for (const { event, at, actor, email, key } of entries) {
    if (NOT_CHANGES.has(event) || own.actor(actor) || own.email(email)) {
      continue;
    }
    if (at === null) undated.push(key);
    else times.push(at.getTime());
  }
  for (const { id, latest, total } of texts) {
    const others = latest.filter(({ editor }) => !own.actor(editor));
    times.push(...others.map(({ at }) => at.getTime()));
    // Someone else's may be among the ones not read.
    if (others.length === 0 && total > latest.length) {
      undated.push(`${id} ${total}`);
    }
  }
  return {
    at: Math.max(...times),
    undated:
      oldest > 1 || !whole
        ? null
        : undated.length === 0
          ? ""
          : createHash("sha256")
              .update(JSON.stringify(undated.sort()))
              .digest("hex"),
  };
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
      return LOOK_AROUND_CHANGE_UNREAD;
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
      if (grant === null) return LOOK_AROUND_CHANGE_UNREAD;
      try {
        return await changeOf(grant.api, value, apps);
      } catch (error) {
        if ((error as { status?: unknown })?.status !== 404) throw error;
      }
    }
    return LOOK_AROUND_CHANGE_UNREAD;
  };
  return (scope, target) =>
    readWithin(read(scope, target), LOOK_AROUND_CHANGE_UNREAD, deps);
}
