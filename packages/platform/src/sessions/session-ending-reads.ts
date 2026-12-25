import {
  ANSWERABLE_PENDING_REQUESTS_MAX,
  type EndingNoticeItem,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  watchReaderOf,
  watchViewerOf,
} from "../access-control/index.ts";
import { ForgeCredentialError } from "../action/ports/forge.ts";
import {
  GitHubCallError,
  type GitHubGate,
  GitHubGateError,
  type GitHubGrant,
  GitHubUnavailableError,
} from "../github/ports/github-gate.ts";
import { type Polling, startPolling } from "../polling.ts";
import type {
  EndingAnswer,
  EndingLook,
  EndingNoticeStore,
  SessionEndingReadStore,
} from "./ports/session-endings.ts";
import type { SessionOutcomeStore } from "./ports/session-outcomes.ts";

// An ended session's work outside goes through two passes, as a wait does.
// This one, beside the API, asks GitHub what became of the pushes and pull
// requests no one could confirm, and only reads. The reconciler's settles the
// ending with what it said and tells the person whose work it was.

const READ_PASS_EVERY_MS = 15_000;
/** Past any read's own time; one a dead process held is read again after. */
const READ_LEASE_MS = 2 * 60_000;
const READS_AT_ONCE = 10;
/** How long after GitHub gave no answer, or the hourly share was spent. */
const READ_AGAIN_MS = 60_000;
/** A full page may hide the one looked for on the next. */
const PULL_REQUESTS_LISTED_MAX = 30;

type Logger = {
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

export function createSessionEndingReads(deps: {
  store: SessionEndingReadStore;
  gate: Pick<GitHubGate, "grant">;
  quota: Pick<SessionOutcomeStore, "spend" | "noteRateLimit">;
  logger: Logger;
}) {
  const { store, gate, quota, logger } = deps;

  /** Whether the commit is on the branch, by the branch as it is now. */
  async function pushed(
    { api }: GitHubGrant,
    { branch, commit }: EndingLook,
  ): Promise<boolean> {
    try {
      const head = await api.getBranchHead(branch);
      return (
        head.commitSha === commit ||
        (await api.isAncestor(commit, head.commitSha))
      );
    } catch (error) {
      if (!(error instanceof GitHubCallError) || error.status !== 404) {
        throw error;
      }
      // GitHub also answers so for a repository it does not show: one it
      // shows has no such branch, or no such commit.
      await api.getRepository();
      return false;
    }
  }

  async function opened(
    { api }: GitHubGrant,
    { branch, commit }: EndingLook,
  ): Promise<EndingAnswer["outcome"]> {
    const listed = await api.findPullRequestsForBranch(branch, {
      limit: PULL_REQUESTS_LISTED_MAX,
    });
    // An open one is of the branch as it is now, with the commit on it.
    if (listed.some((it) => it.state === "open" || it.headSha === commit)) {
      return "done";
    }
    return listed.length < PULL_REQUESTS_LISTED_MAX ? "not_done" : "unknown";
  }

  /** Null when GitHub could not be asked now, which is no answer. */
  async function read(
    sessionId: string,
    look: EndingLook,
  ): Promise<EndingAnswer["outcome"] | null> {
    let unit: string | null = null;
    try {
      // Judged as the session's own work on the repository is.
      const grant = await gate.grant({
        sessionId,
        purpose: look.kind === "push" ? "clone" : "pull_request_read",
        repositoryId: look.repositoryId,
        actor: null,
      });
      if (grant === null) return "unknown";
      unit = await grant.unit();
      // A branch head, whether the commit is on it, and the repository.
      if (!(await quota.spend(unit, look.kind === "push" ? 3 : 1))) return null;
      if (look.kind === "pull_request") return await opened(grant, look);
      return (await pushed(grant, look)) ? "done" : "not_done";
    } catch (error) {
      // The session may not see the repository now: nothing to ask again.
      if (error instanceof GitHubGateError) return "unknown";
      if (error instanceof GitHubCallError) {
        if (unit !== null && error.retryAt !== null) {
          await quota.noteRateLimit(unit, {
            limit: error.rateLimit?.limit ?? null,
            pausedUntil: error.retryAt,
          });
        }
        return null;
      }
      if (
        error instanceof ForgeCredentialError ||
        error instanceof GitHubUnavailableError
      ) {
        return null;
      }
      throw error;
    }
  }

  async function runOnce(stopped: () => boolean = () => false): Promise<void> {
    // A claimed ending is not due again within the pass, so this ends.
    while (!stopped()) {
      const due = await store.claimUnread({
        limit: READS_AT_ONCE,
        leaseMs: READ_LEASE_MS,
      });
      if (due.length === 0) return;
      await Promise.all(
        due.map(async ({ endingId, sessionId, looks }) => {
          const answers: EndingAnswer[] = [];
          for (const look of looks) {
            const outcome = await read(sessionId, look).catch(
              (error: unknown) => {
                logger.warn("Ended session's work not read", {
                  session_id: sessionId,
                  error: error instanceof Error ? error.name : "error",
                });
                return null;
              },
            );
            if (outcome !== null) {
              answers.push({ pushRequestId: look.pushRequestId, outcome });
            }
          }
          await store.record(endingId, answers, READ_AGAIN_MS);
        }),
      );
    }
  }

  return {
    runOnce,
    start: (): Polling =>
      startPolling(READ_PASS_EVERY_MS, runOnce, (error) =>
        logger.warn("Ended session read pass failed", {
          error: error instanceof Error ? error.name : "error",
        }),
      ),
  };
}

/**
 * The sessions whose unconfirmed work a person's inbox lists, closed or cut
 * off by an expired request, until they open each. One they can no longer see
 * is listed without its title.
 */
export function createEndingNoticeService({
  authorization,
  notices,
}: {
  authorization: AuthorizationPolicy;
  notices: EndingNoticeStore;
}) {
  return {
    async list(caller: Caller): Promise<EndingNoticeItem[]> {
      const rows = await notices.list({
        workspaceId: caller.ownerId,
        userId: watchReaderOf(caller),
        viewer: await watchViewerOf(authorization, caller),
        limit: ANSWERABLE_PENDING_REQUESTS_MAX,
      });
      return rows.map((row) => ({
        id: row.id,
        session_id: row.sessionId,
        session: row.session,
        agent_name: row.agentName,
        asked_as: row.as,
        cause: row.cause,
        ended_at: row.endedAt.toISOString(),
        work_kinds: row.workKinds,
        told_at: row.toldAt.toISOString(),
      }));
    },

    async markSeen(caller: Caller, id: string): Promise<void> {
      const userId = watchReaderOf(caller);
      if (!(await notices.markSeen({ userId, id }))) throw NOT_FOUND();
    },
  };
}
export type EndingNoticeService = ReturnType<typeof createEndingNoticeService>;
