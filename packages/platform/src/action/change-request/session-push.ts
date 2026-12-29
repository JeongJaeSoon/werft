import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PushReasonCode, PushRefusal } from "@werft-ai/contracts";
import type {
  AuthorizationPolicy,
  SessionToolsGate,
} from "../../access-control/index.ts";
import { repositoryBinding } from "../../catalog/index.ts";
import {
  createSpoolDirectories,
  readToEnd,
  spoolBody,
} from "../../disk-spool.ts";
import type { GitHubMcpStore } from "../../github/ports/github-mcp.ts";
import { refusedCallActor } from "../../workers/index.ts";
import type { PushReceivable } from "../ports/git-push.ts";
import {
  NEVER_MERGES_HERE,
  type PushOutcome,
  pushRefusalError,
} from "../ports/push-outcome.ts";
import type {
  PushCommand,
  SessionPushBy,
  SessionPushRecords,
} from "../ports/session-pushes.ts";
import { gitHubCallRefusal } from "../tools/dispatch.ts";
import { actorFor, sessionBoundAuthorization } from "../tools/session-bound.ts";
import type { SessionPushPolicy } from "./push-policy.ts";
import type { PushLogger, PushSender, PushTarget } from "./push-sender.ts";
import {
  pushAdvertisement,
  pushRefusedAtOnce,
  pushReport,
  readPush,
} from "./receive-pack.ts";
import { createSessionLine } from "./session-line.ts";

/** The name the record of a push has beside those of the GitHub tools. */
const GIT_PUSH = "git_push";
/**
 * Each holds git's memory; the rest wait. Taken for one step of a push at a
 * time (its pack, then each ref), so a push of many refs keeps no other out.
 */
const PUSHES_AT_ONCE = 2;
/** Asking a remote for its refs is one short git with no objects. */
const LISTINGS_AT_ONCE = 4;
/** Many times over in what push-state.ts gives a sender to be heard of again. */
const SENDING_EVERY_MS = 30_000;

export const PUSH_NOT_LENT =
  "git push does not reach GitHub from this session: its agent has GitHub off, or its settings do not push to this repository. An owner changes that in the agent's GitHub tab; tell the requester.";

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
 * ends here: its commits are checked and sent by push-sender.ts, so nothing
 * goes to GitHub unread. The pack is held on the disk, never in memory.
 */
export function createSessionPush(deps: {
  store: Pick<
    GitHubMcpStore,
    "sessionState" | "recordToolCall" | "recordRequesterRefusal"
  >;
  tools: SessionToolsGate;
  /** Why the App's name is not lent to the attempt now; null when it is. */
  lendRefusal(attempt: Attempt): Promise<keyof typeof LEND_REFUSALS | null>;
  policy(authorization: AuthorizationPolicy): SessionPushPolicy;
  records: SessionPushRecords;
  sender: PushSender;
  receiver: PushReceivable;
  logger: PushLogger;
  tempRoot?: string;
  /** What a directory has room for; the disk's, unless told otherwise. */
  roomOf?: (directory: string) => Promise<number>;
  /** Shorter only in tests. */
  sendingEveryMs?: number;
}) {
  const { store, sender, receiver, logger } = deps;
  const withDirectory = createSpoolDirectories(
    deps.tempRoot ?? tmpdir(),
    "session-push",
  );
  const pushing = createSessionLine(PUSHES_AT_ONCE);
  const listing = createSessionLine(LISTINGS_AT_ONCE);

  /**
   * Everything judged of the session and not of the commits, as it is now.
   * Asked when a push arrives, when its turn has come and ahead of each send.
   */
  async function judge(attempt: Attempt, repositoryId: string) {
    const { sessionId, attemptId } = attempt;
    // First: it may wait for Slack, and who takes part is read as of after.
    const tools = await deps.tools({ sessionId });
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
    const lent = gitHubCallRefusal(state.requesterRefusal, tools.refused);
    if (lent !== null) {
      const { reason, message } = lent;
      await store.recordRequesterRefusal({
        ownerId: state.ownerId,
        sessionId,
        attemptId,
        tool: GIT_PUSH,
        turnId: state.turnId,
        agentId: state.agentId,
        actor: refusedCallActor(reason, state.actor),
        reason,
        message,
      });
      return { refused: message };
    }
    if (state.turnId === null) {
      return { refused: "a push goes out only while a turn runs" };
    }
    const requestId = randomUUID();
    const target = await deps.policy(sessionBoundAuthorization(sessionId))(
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
        refused: await refusedAtOnce(base, target.refusal, target.reasonCode),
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
        error,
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

  // A git or forge failure carries no secret in its message.
  const unread = (attempt: Attempt, ref: string | null) => (error: unknown) => {
    logger.warn("A session's push was not checked", {
      session_id: attempt.sessionId,
      ref,
      error,
    });
    return null;
  };

  async function take(
    attempt: Attempt,
    repositoryId: string,
    body: AsyncIterable<Uint8Array>,
    signal: AbortSignal,
    inSlot: <T>(work: () => Promise<T>) => Promise<T>,
    directory: string,
  ): Promise<string> {
    const { commands, pack } = await readPush(body);
    if (commands === null) {
      await readToEnd(pack);
      return pushRefusedAtOnce("the push could not be read");
    }
    if (commands.length === 0) return "";
    const all = (reason: string) =>
      pushReport(commands.map(({ ref }) => ({ ref, reason })));
    const arrived = await judge(attempt, repositoryId);
    if ("refused" in arrived) {
      await readToEnd(pack);
      return all(arrived.refused);
    }

    /** What the push was judged on when it came must still hold. */
    const judgedAgain = async () => {
      const now = await judge(attempt, repositoryId);
      if ("refused" in now) return now;
      if (now.record.turnId !== arrived.record.turnId) {
        return { refused: "the turn that started this push has ended" };
      }
      return bindingOf(now.target) === bindingOf(arrived.target)
        ? now
        : { refused: SETTINGS_CHANGED };
    };

    const path = join(directory, "pushed.pack");
    if (!(await spoolBody(pack, { directory, path }, deps.roomOf))) {
      logger.warn("The disk has no room for a session's push", {
        session_id: attempt.sessionId,
      });
      await ended(arrived.record, null, failed("push_failed"), NO_ROOM);
      return all(NO_ROOM);
    }
    const opened = await inSlot(async () => {
      const judged = await judgedAgain();
      if ("refused" in judged) return { refused: judged.refused };
      const { record, target } = judged;
      const allowed = await sender.access(target);
      if ("refusal" in allowed) {
        const { refusal, reasonCode } = allowed;
        return { refused: await refusedAtOnce(record, refusal, reasonCode) };
      }
      const whole = await receiver
        .open({
          directory,
          pack: path,
          objects: commands.flatMap(({ ref, commit }) =>
            isPushed(ref) && commit !== null ? [commit] : [],
          ),
          remoteUrl: target.repository.url,
          headers: allowed.headers,
        })
        .catch(unread(attempt, null));
      return { record, target, whole: whole === true };
    });
    if ("refused" in opened) return all(opened.refused);
    const { record, target, whole } = opened;
    // Under the attempt's fence and ahead of the first byte, so a push
    // of an ended attempt does not go and one cut off is still on record.
    if (whole) {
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
      if (signal.aborted) over = CUT_OFF;
      return over === undefined;
    };
    const refs: Array<{ ref: string; reason: string | null }> = [];
    for (const command of commands) {
      const { ref } = command;
      let id: string | null = null;
      let beat: ReturnType<typeof setInterval> | undefined;
      const begin = async () => {
        const begun = await deps.records.begin({ ...record, command });
        id = begun;
        beat = setInterval(() => {
          deps.records.sending(begun).catch((error: unknown) =>
            logger.warn("A push still being sent was not recorded as such", {
              session_id: record.sessionId,
              push_id: begun,
              error,
            }),
          );
        }, deps.sendingEveryMs ?? SENDING_EVERY_MS);
      };
      const end = async (
        outcome: PushOutcome,
        reason?: string,
        unknown = false,
      ) => {
        refs.push({
          ref,
          reason: await ended(record, command, outcome, reason, {
            id,
            unknown,
          }),
        });
      };
      if (!isPushed(ref)) {
        await end(failed("target_refused"));
        continue;
      }
      if (signal.aborted) over ??= CUT_OFF;
      const outcome =
        !whole || over !== undefined
          ? null
          : await inSlot(() =>
              sender.send(
                { ...target, ref },
                {
                  directory,
                  object: command.commit,
                  expected: command.previous,
                  stillAllowed,
                  begin,
                },
                { session_id: attempt.sessionId, ref },
              ),
            )
              .catch(unread(attempt, ref))
              .finally(() => clearInterval(beat));
      // GitHub's own refusal says the ref did not move; an answer that broke
      // off, or none, says nothing.
      const unknown =
        id !== null &&
        (outcome === null ||
          (outcome.state === "failed" &&
            outcome.refusal === "push_failed" &&
            outcome.reasonCode === undefined));
      if (unknown) await end(failed("push_failed"), UNKNOWN, true);
      else if (outcome === null || over !== undefined) {
        await end(failed("push_failed"), over ?? UNREAD);
      } else await end(outcome);
    }
    return pushReport(refs);
  }

  return {
    /** The answer to a push's first request: the refs it may build on. */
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
        const refs = await withDirectory((directory) =>
          receiver.refs({
            directory,
            remoteUrl: target.repository.url,
            headers: allowed.headers,
          }),
        );
        return refs === null
          ? pushRefusedAtOnce("the repository could not be read; try again")
          : pushAdvertisement(refs);
      };
      return listing(attempt.sessionId, signal, (inSlot) => inSlot(ask));
    },

    /**
     * The answer to the push itself: what became of each ref. The body is read
     * in the session's turn, so that what a session sends side by side is not
     * all held at once.
     */
    receive(
      attempt: Attempt,
      repositoryId: string,
      body: AsyncIterable<Uint8Array>,
      signal: AbortSignal,
    ): Promise<string> {
      return pushing(attempt.sessionId, signal, (inSlot) =>
        withDirectory((directory) =>
          take(attempt, repositoryId, body, signal, inSlot, directory),
        ),
      );
    },
  };
}

export type SessionGitPush = ReturnType<typeof createSessionPush>;

const UNREAD = "the push could not be checked, so it was not sent; try again";
const UNKNOWN =
  "the push was sent, but GitHub's answer did not arrive, so whether it moved is not known; look at it on GitHub before you push again";
const SETTINGS_CHANGED = "the repository's settings have changed; push again";
const NOT_SENT = { id: null, unknown: false };
const CUT_OFF = "the push was cut off before this was sent; push it again";
const NO_ROOM =
  "the server's disk has no room left for this push, so nothing was sent; push fewer commits at a time, or tell the requester that the server's operator has to make room";

const bindingOf = (target: PushTarget) =>
  repositoryBinding(target.repositoryId, target.repository);

const failed = (refusal: PushRefusal, reasonCode?: PushReasonCode) => ({
  state: "failed" as const,
  refusal,
  ...(reasonCode === undefined ? {} : { reasonCode }),
});

const isPushed = (ref: string) => /^refs\/(?:heads|tags)\/./.test(ref);

/** Why a push failed, in one line of the client's output. */
function reasonOf(outcome: Extract<PushOutcome, { state: "failed" }>): string {
  const { refusal, reasonCode, files = [], said } = outcome;
  if (outcome.runStarting) {
    return "a workflow run was just started on this branch or tag, so it takes no push for a minute; push it again after that";
  }
  if (outcome.settingsChanged) return SETTINGS_CHANGED;
  if (outcome.neverMerges) {
    return `This push would bring the commits of an open pull request into the branch that pull request merges into: push without those commits. ${NEVER_MERGES_HERE}`;
  }
  if (said !== undefined) return `GitHub turned this down: ${said}`;
  if (refusal === "internal_registry_address") {
    return `these files hold the installation's internal package registry address: ${files.join(", ")}; put the public registry's address back, commit and push again`;
  }
  if (refusal === "push_failed" && reasonCode !== undefined) {
    return `GitHub refused a change under .github/workflows, because this push has no workflows permission (${reasonCode}); an owner turns it on`;
  }
  const { message } = pushRefusalError(refusal, reasonCode);
  return [
    // Where first: what the agent looks for in a long line.
    ...(files.length === 0 ? [] : [`files: ${files.join(", ")}`]),
    reasonCode === undefined ? message : `${message} (${reasonCode})`,
  ].join("; ");
}
