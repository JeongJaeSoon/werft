import { messageOf } from "@werft-ai/runtime-core";
import type { PushLook, PushLookStore } from "../action/ports/push-looks.ts";
import {
  GitHubCallError,
  type GitHubGrant,
} from "../github/ports/github-gate.ts";
import { type Polling, startPolling } from "../polling.ts";
import { createGitHubAsks, type GitHubAskDeps } from "./github-asks.ts";

const PASS_EVERY_MS = 15_000;
const LOOKS_AT_ONCE = 10;
/** GitHub's clock and this server's may differ by this much. */
const CLOCK_SLACK_MS = 60_000;
const BRANCH_REF = "refs/heads/";
const TAG_REF = "refs/tags/";

type Look<Of extends PushLook["of"]> = Extract<PushLook, { of: Of }>;

/** `read`, or null for what GitHub does not have in a repository it shows. */
async function orGone<T>(
  { api }: GitHubGrant,
  read: () => Promise<T>,
): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof GitHubCallError) || error.status !== 404) {
      throw error;
    }
    // GitHub also answers so for a repository it does not show.
    await api.getRepository();
    return null;
  }
}

/**
 * Whether GitHub took the push, by what the ref holds now. "unknown" when the
 * ref holds something else that does not say: a commit GitHub has may have
 * been there and gone, or have come by another push.
 */
async function pushed(
  grant: GitHubGrant,
  { ref, previous, commit }: Look<"push">,
): Promise<boolean | "unknown"> {
  const { api } = grant;
  if (!ref.startsWith(BRANCH_REF)) {
    const tag = ref.slice(TAG_REF.length);
    const target = await api.getTagTarget(tag);
    if (target === null) await api.getRepository();
    if (target === commit) return true;
    return target === previous ? false : "unknown";
  }
  const head = await orGone(grant, () =>
    api.getBranchHead(ref.slice(BRANCH_REF.length)),
  );
  const now = head?.commitSha ?? null;
  if (now === commit) return true;
  if (commit === null) return now === previous ? false : "unknown";
  if (!(await api.hasCommit(commit))) return false;
  return now !== null && (await api.isAncestor(commit, now)) ? true : "unknown";
}

/**
 * Asks GitHub what became of the pushes, and of the pull requests opened of
 * them, whose answer never came: the server that sent them stopped, or the
 * answer broke off. It only reads; nothing is sent again.
 */
export function createPushLooks(
  deps: GitHubAskDeps & {
    store: PushLookStore;
    logger: {
      warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
    };
  },
) {
  const { store, logger } = deps;
  const asked = createGitHubAsks(deps);

  async function look(at: PushLook): Promise<void> {
    const { sessionId, repositoryId, pushId } = at;
    if (at.of === "push") {
      const answer = await asked(
        // The ref, the repository, the commit, and whether the ref has it.
        { sessionId, repositoryId, purpose: "clone", requests: 4 },
        (grant) => pushed(grant, at),
      );
      if (typeof answer === "boolean") await store.endPush(pushId, answer);
      return;
    }
    const opened = await asked(
      { sessionId, repositoryId, purpose: "pull_request_read", requests: 1 },
      ({ api }) => api.pullRequestsOpenedFrom(at.branch),
    );
    if (opened === null || opened === "unknown") return;
    // None was open as it was sent, so the newest since is the call's.
    const since = at.sentAt.getTime() - CLOCK_SLACK_MS;
    const found = opened.find(({ openedAt }) => openedAt.getTime() >= since);
    await store.endPullRequest(pushId, found ?? null);
  }

  async function runOnce(stopped: () => boolean = () => false): Promise<void> {
    // One claimed is not due again within the pass, so this ends.
    while (!stopped()) {
      const due = await store.claim(LOOKS_AT_ONCE);
      if (due.length === 0) return;
      await Promise.all(
        due.map((at) =>
          look(at).catch((error: unknown) =>
            logger.warn("A push's end was not read", {
              session_id: at.sessionId,
              push_id: at.pushId,
              error: error instanceof Error ? error.name : "error",
            }),
          ),
        ),
      );
    }
  }

  return {
    runOnce,
    start: (): Polling =>
      startPolling(PASS_EVERY_MS, runOnce, (error) =>
        logger.warn("Push look pass failed", { error: messageOf(error) }),
      ),
  };
}
