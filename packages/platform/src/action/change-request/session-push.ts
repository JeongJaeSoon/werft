import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PushReasonCode, PushRefusal } from "@werft-ai/contracts";
import { messageOf } from "@werft-ai/runtime-core";
import type { AuthorizationPolicy } from "../../access-control/index.ts";
import { repositoryBinding } from "../../catalog/index.ts";
import type { GitHubMcpStore } from "../../github/ports/github-mcp.ts";
import { refusedCallActor } from "../../workers/index.ts";
import type { PushReceivable } from "../ports/git-push.ts";
import { type PushOutcome, pushRefusalError } from "../ports/push-requests.ts";
import type {
  PushCommand,
  SessionPushBy,
  SessionPushRecords,
} from "../ports/session-pushes.ts";
import { REQUESTER_REFUSAL_HINTS } from "../tools/dispatch.ts";
import { actorFor, sessionBoundAuthorization } from "../tools/session-bound.ts";
import type { PushExecutorLogger } from "./push-executor.ts";
import type { PushRequestService } from "./push-request-service.ts";
import type { PushSender, PushTarget } from "./push-sender.ts";
import {
  pushAdvertisement,
  pushRefusedAtOnce,
  pushReport,
  readPush,
} from "./receive-pack.ts";
import { createSessionLine } from "./session-line.ts";

const BRANCH = "refs/heads/";
/** The name the record of a push has beside those of the GitHub tools. */
const GIT_PUSH = "git_push";
const PUSH_TIME_MS = 12 * 60_000;
/** Each holds git's memory and a copy of the repository; the rest wait. */
const PUSHES_AT_ONCE = 2;
/** Asking a remote for its branches is one short git with no objects. */
const LISTINGS_AT_ONCE = 4;
const LISTING_TIME_MS = 60_000;
/** Each ref is a check, a send and a receipt of its own. */
const REFS_A_PUSH = 50;

export const PUSH_NOT_LENT =
  "git push does not reach GitHub here. Push and open pull requests with the platform's GitHub tools (mcp__github__request_push, mcp__github__open_pull_request). If this agent has no GitHub tools, an administrator turns GitHub on in the agent's GitHub tab.";

const LEND_REFUSALS = {
  not_lent: PUSH_NOT_LENT,
  access_lost:
    "whoever asked for this work can no longer use this session, so nothing is pushed for them",
  budget_spent:
    "this agent's monthly budget is 0 or spent, so nothing is pushed until it is raised or the next month starts",
};

type Attempt = { sessionId: string; attemptId: string };

/**
 * A session's own `git push`, in the GitHub App's name. The client's request
 * ends here: its commits are checked and sent by the same function as a push
 * request's (push-sender.ts), so nothing goes to GitHub unread and neither
 * way lets through what the other refuses.
 */
export function createSessionPush(deps: {
  store: Pick<
    GitHubMcpStore,
    "sessionState" | "recordToolCall" | "recordRequesterRefusal"
  >;
  /** Why the App's name is not lent to the attempt now; null when it is. */
  lendRefusal(attempt: Attempt): Promise<keyof typeof LEND_REFUSALS | null>;
  pushRequests: (
    authorization: AuthorizationPolicy,
  ) => Pick<PushRequestService, "judgeSessionPush">;
  records: SessionPushRecords;
  sender: PushSender;
  receiver: PushReceivable;
  logger: PushExecutorLogger;
  tempRoot?: string;
  /** How long a push may take once its turn has come. */
  pushTimeMs?: number;
}) {
  const { store, sender, receiver, logger } = deps;
  const pushing = createSessionLine(PUSHES_AT_ONCE);
  const listing = createSessionLine(LISTINGS_AT_ONCE);

  /**
   * Everything judged of the session and not of the commits, as it is now.
   * Asked when a push arrives, when its turn has come and ahead of each send.
   */
  async function judge(attempt: Attempt, repositoryId: string) {
    const { sessionId, attemptId } = attempt;
    const [state, notLent] = await Promise.all([
      store.sessionState(sessionId, attemptId),
      deps.lendRefusal(attempt),
    ]);
    if (state === null || state.actor === null) {
      return { refused: PUSH_NOT_LENT };
    }
    if (notLent !== null) return { refused: LEND_REFUSALS[notLent] };
    if (state.readsOnly) {
      return { refused: "a look-around run only reads" };
    }
    if (state.requesterRefusal !== null) {
      const message = REQUESTER_REFUSAL_HINTS[state.requesterRefusal];
      await store.recordRequesterRefusal({
        ownerId: state.ownerId,
        sessionId,
        attemptId,
        tool: GIT_PUSH,
        turnId: state.turnId,
        agentId: state.agentId,
        actor: refusedCallActor(state.requesterRefusal, state.actor),
        reason: state.requesterRefusal,
        message,
      });
      return { refused: message };
    }
    if (state.turnId === null) {
      return { refused: "a push goes out only while a turn runs" };
    }
    const requestId = randomUUID();
    const target = await deps
      .pushRequests(sessionBoundAuthorization(sessionId))
      .judgeSessionPush(
        actorFor(state.ownerId, state.actor, requestId),
        sessionId,
        repositoryId,
      );
    const base = {
      ownerId: state.ownerId,
      sessionId,
      turnId: state.turnId,
      actor: state.actor,
      requestId,
      repositoryId,
      policyApproval: null,
      policyFields: null,
    };
    if (target.status !== "ok") {
      return {
        refused: await refusedAtOnce(
          base,
          target.refusal,
          target.fields.reason_code,
        ),
      };
    }
    const { session, entry, policyApproval } = target;
    return {
      record: { ...base, policyApproval, policyFields: session.policyFields },
      target: { sessionId, repositoryId, repository: entry },
    };
  }

  /** Records how a ref ended and gives back what the client is told of it. */
  async function ended(
    push: SessionPushBy,
    command: PushCommand | null,
    outcome: PushOutcome,
    reason = outcome.state === "pushed" ? null : reasonOf(outcome),
    sent: { id: string | null; unknown: boolean } = NOT_SENT,
  ): Promise<string | null> {
    try {
      await deps.records.end({ ...push, ...sent, command, outcome, reason });
    } catch (error) {
      // What went out cannot be taken back. Its row says it was sent, and the
      // line how it ended.
      logger.warn("How a session's push ended was not recorded", {
        session_id: push.sessionId,
        turn_id: push.turnId,
        repository_id: push.repositoryId,
        ref: command?.ref ?? null,
        commit: command?.commit ?? null,
        previous_commit:
          outcome.state === "pushed" ? outcome.previousCommit : null,
        state: outcome.state,
        error: messageOf(error),
      });
    }
    return reason;
  }

  /** The end of a push whose refs are not looked at. */
  async function refusedAtOnce(
    push: SessionPushBy,
    refusal: PushRefusal,
    reasonCode?: PushReasonCode,
  ): Promise<string> {
    const outcome = failed(refusal, reasonCode);
    const reason = reasonOf(outcome);
    await ended(push, null, outcome, reason);
    return reason;
  }

  async function withDirectory<T>(
    work: (path: string) => Promise<T>,
    root = deps.tempRoot ?? tmpdir(),
  ) {
    const directory = await mkdtemp(join(root, "session-push-"));
    try {
      return await work(directory);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  }

  // A git or forge failure carries no secret in its message.
  const unread = (attempt: Attempt, ref: string | null) => (error: unknown) => {
    logger.warn("A session's push was not checked", {
      session_id: attempt.sessionId,
      ref,
      error: messageOf(error),
    });
    return null;
  };

  async function take(
    attempt: Attempt,
    repositoryId: string,
    body: Uint8Array,
    signal: AbortSignal,
    inSlot: (work: () => Promise<string>) => Promise<string>,
  ): Promise<string> {
    const push = readPush(body, REFS_A_PUSH);
    if (push === null) return pushRefusedAtOnce("the push could not be read");
    if (push === "too_many") {
      const judged = await judge(attempt, repositoryId);
      if ("refused" in judged) return pushRefusedAtOnce(judged.refused);
      await ended(judged.record, null, failed("target_refused"), TOO_MANY);
      return pushRefusedAtOnce(TOO_MANY);
    }
    const { commands, pack } = push;
    if (commands.length === 0) return "";
    const all = (reason: string) =>
      pushReport(commands.map(({ ref }) => ({ ref, reason })));
    const arrived = await judge(attempt, repositoryId);
    if ("refused" in arrived) return all(arrived.refused);

    /** What the push was judged on when it came must still hold. */
    const judgedAgain = async () => {
      const now = await judge(attempt, repositoryId);
      if ("refused" in now) return now;
      if (now.record.turnId !== arrived.record.turnId) {
        return { refused: "the turn that started this push has ended" };
      }
      return bindingOf(now.target) === bindingOf(arrived.target)
        ? now
        : { refused: "the repository's settings have changed; push again" };
    };

    const sendAll = async (directory: string) => {
      const deadline = Date.now() + (deps.pushTimeMs ?? PUSH_TIME_MS);
      const judged = await judgedAgain();
      if ("refused" in judged) return all(judged.refused);
      const { record, target } = judged;
      const end = async (
        command: PushCommand,
        outcome: PushOutcome,
        reason?: string,
        sent?: { id: string | null; unknown: boolean },
      ) => ({
        ref: command.ref,
        reason: await ended(record, command, outcome, reason, sent),
      });
      const pushes = commands.map((command) => ({
        command,
        refused: refRefusal(command),
      }));
      const commits = pushes.flatMap(({ command: { commit }, refused }) =>
        refused === undefined && commit !== null ? [commit] : [],
      );
      const opened =
        commits.length === 0
          ? null
          : await receiver
              .open({ directory, pack, commits, deadline })
              .catch(unread(attempt, null));
      // Under the attempt's fence and ahead of the first byte, so a push
      // of an ended attempt does not go and one cut off is still on record.
      if (opened !== null) {
        const { outcome } = await store.recordToolCall({
          ...record,
          ...attempt,
          tool: GIT_PUSH,
        });
        if (outcome !== "recorded") {
          return all("this worker no longer holds the session");
        }
      }
      /** Why the refs still to come do not go either. */
      let over: string | undefined;
      const stillAllowed = async () => {
        const now = await judgedAgain();
        if ("refused" in now) over = now.refused;
        return over === undefined;
      };
      const refs: Array<{ ref: string; reason: string | null }> = [];
      for (const { command, refused } of pushes) {
        const { ref, commit } = command;
        if (refused !== undefined || commit === null) {
          refs.push(await end(command, failed("target_refused"), refused));
          continue;
        }
        signal.throwIfAborted();
        if (Date.now() >= deadline) over ??= LATE;
        let id: string | null = null;
        const outcome =
          opened === null || over !== undefined
            ? null
            : // Its copy of the repository goes before the next ref's comes.
              await withDirectory(
                (own) =>
                  sender.send(
                    { ...target, branch: ref.slice(BRANCH.length) },
                    {
                      directory: own,
                      bundles: [opened.bundle],
                      commit,
                      remoteBase: {
                        commits: opened.needs,
                        fetch: true,
                        needs: [],
                      },
                      deadline,
                      stillAllowed,
                      begin: async (previousCommit) => {
                        id = await deps.records.begin({
                          ...record,
                          command,
                          previousCommit,
                        });
                      },
                    },
                    { session_id: attempt.sessionId, ref },
                  ),
                directory,
              ).catch(unread(attempt, ref));
        // GitHub's own refusal says the branch did not move; an answer that
        // broke off, or none, says nothing.
        const unknown =
          id !== null &&
          (outcome === null ||
            (outcome.state === "failed" &&
              outcome.refusal === "push_failed" &&
              outcome.reasonCode === undefined));
        refs.push(
          outcome === null || over !== undefined || unknown
            ? await end(
                command,
                failed("push_failed"),
                unknown ? UNKNOWN : (over ?? UNREAD),
                { id, unknown },
              )
            : await end(command, outcome, undefined, { id, unknown }),
        );
      }
      return pushReport(refs);
    };
    return inSlot(() => withDirectory(sendAll));
  }

  return {
    /** The answer to a push's first request: the branches it may build on. */
    advertise(
      attempt: Attempt,
      repositoryId: string,
      signal: AbortSignal,
    ): Promise<string> {
      const ask = async () => {
        const judged = await judge(attempt, repositoryId);
        if ("refused" in judged) return pushRefusedAtOnce(judged.refused);
        const { record, target } = judged;
        const allowed = await sender.access(target);
        if ("refusal" in allowed) {
          const { refusal, reasonCode } = allowed;
          return pushRefusedAtOnce(
            await refusedAtOnce(record, refusal, reasonCode),
          );
        }
        const branches = await withDirectory((directory) =>
          receiver.branches({
            directory,
            remoteUrl: target.repository.url,
            headers: allowed.headers,
            deadline: Date.now() + LISTING_TIME_MS,
          }),
        );
        return branches === null
          ? pushRefusedAtOnce("the repository could not be read; try again")
          : pushAdvertisement(branches);
      };
      return listing(attempt.sessionId, signal, (inSlot) => inSlot(ask));
    },

    /**
     * The answer to the push itself: what became of each ref; null for a body
     * past what is read. It is read in the session's turn, so that what a
     * session sends side by side is not all held at once.
     */
    receive(
      attempt: Attempt,
      repositoryId: string,
      read: () => Promise<Uint8Array | null>,
      signal: AbortSignal,
    ): Promise<string | null> {
      return pushing(attempt.sessionId, signal, async (inSlot) => {
        const body = await read();
        return body === null
          ? null
          : take(attempt, repositoryId, body, signal, inSlot);
      });
    },
  };
}

export type SessionGitPush = ReturnType<typeof createSessionPush>;

const UNREAD =
  "the push could not be checked, so it was not sent; try again, or use mcp__github__request_push";
const UNKNOWN =
  "the push was sent, but GitHub's answer did not arrive, so whether the branch moved is not known; look at the branch on GitHub before you push again";
const NOT_SENT = { id: null, unknown: false };
const LATE =
  "the push ran out of time before this branch, so it was not sent; push it again";
const TOO_MANY = `one push takes at most ${REFS_A_PUSH} branches; push them in parts, a few branches at a time`;

const bindingOf = (target: PushTarget) =>
  repositoryBinding(target.repositoryId, target.repository);

const failed = (refusal: PushRefusal, reasonCode?: PushReasonCode) => ({
  state: "failed" as const,
  refusal,
  ...(reasonCode === undefined ? {} : { reasonCode }),
});

function refRefusal({ ref, commit }: PushCommand): string | undefined {
  if (!ref.startsWith(BRANCH)) {
    return "only branches are pushed from a session, never a tag or another ref; ask a person to make the tag";
  }
  return commit === null
    ? "branches are not deleted from a session; ask a person to delete it on GitHub"
    : undefined;
}

/** Why a push failed, in one line of the client's output. */
function reasonOf(outcome: Extract<PushOutcome, { state: "failed" }>): string {
  const { refusal, reasonCode, mismatches = [], files = [] } = outcome;
  if (outcome.runStarting) {
    return "a workflow run was just started on this branch, so it takes no push for a minute; push it again after that";
  }
  if (refusal === "non_fast_forward") {
    return "the remote branch has commits this push does not build on, and the platform never force-pushes; fetch the branch, build on it and push again";
  }
  if (refusal === "internal_registry_address") {
    return `these files hold the installation's internal package registry address: ${files.join(", ")}; put the public registry's address back, commit and push again`;
  }
  if (refusal === "push_failed" && reasonCode !== undefined) {
    return `GitHub refused a change under .github/workflows, because this push has no workflows permission (${reasonCode}); an administrator turns it on`;
  }
  const { message } = pushRefusalError(refusal, reasonCode);
  const commits = mismatches.map(
    ({ commit, problems }) => `${commit.slice(0, 12)} (${problems.join(", ")})`,
  );
  return [
    // Where first: what the agent looks for in a long line.
    ...(files.length === 0 ? [] : [`files: ${files.join(", ")}`]),
    reasonCode === undefined ? message : `${message} (${reasonCode})`,
    ...commits,
  ].join("; ");
}
