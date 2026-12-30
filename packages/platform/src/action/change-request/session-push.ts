import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PushReasonCode, PushRefusal } from "@werft-ai/contracts";
import { type AgentError, agentError } from "@werft-ai/contracts/agent-error";
import type {
  AuthorizationPolicy,
  SessionToolsGate,
} from "../../access-control/index.ts";
import type { ToldErrorStore } from "../../access-control/ports/told-errors.ts";
import { repositoryBinding } from "../../catalog/index.ts";
import {
  createSpoolDirectories,
  readToEnd,
  spoolBody,
} from "../../disk-spool.ts";
import type { GitHubMcpStore } from "../../github/ports/github-mcp.ts";
import { refusedCallActor } from "../../workers/index.ts";
import type { PushReceivable } from "../ports/git-push.ts";
import type { PushOutcome } from "../ports/push-outcome.ts";
import type {
  PushCommand,
  SessionPushBy,
  SessionPushRecords,
} from "../ports/session-pushes.ts";
import { gitHubCallRefusal } from "../tools/dispatch.ts";
import { actorFor, sessionBoundAuthorization } from "../tools/session-bound.ts";
import { LEND_ERRORS, pushErrorOf, pushLineOf } from "./push-errors.ts";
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
  lendRefusal(attempt: Attempt): Promise<keyof typeof LEND_ERRORS | null>;
  policy(authorization: AuthorizationPolicy): SessionPushPolicy;
  records: SessionPushRecords;
  /** Where what the agent was told is kept: git shows it one line of it. */
  told: Pick<ToldErrorStore, "keep">;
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
      return { refused: agentError("PUSH_NOT_ALLOWED") };
    }
    if (notLent !== null) return { refused: agentError(LEND_ERRORS[notLent]) };
    if (state.readsOnly) {
      return { refused: agentError("LOOK_AROUND_READS_ONLY") };
    }
    const lent = gitHubCallRefusal(state.requesterRefusal, tools.refused);
    if (lent !== null) {
      const { reason, error } = lent;
      await store.recordRequesterRefusal({
        ownerId: state.ownerId,
        sessionId,
        attemptId,
        tool: GIT_PUSH,
        turnId: state.turnId,
        agentId: state.agentId,
        actor: refusedCallActor(reason, state.actor),
        reason,
        message: error.message,
      });
      return { refused: error };
    }
    if (state.turnId === null) return { refused: agentError("NO_TURN_YET") };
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
    told = outcome.state === "pushed" ? null : pushErrorOf(outcome),
    sent: { id: string | null; unknown: boolean } = NOT_SENT,
  ): Promise<AgentError | null> {
    const reason = told && pushLineOf(told);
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
    return told;
  }

  /** The end of a push whose refs are not looked at. */
  async function refusedAtOnce(
    push: SessionPushBy,
    refusal: PushRefusal,
    reasonCode?: PushReasonCode,
  ): Promise<AgentError> {
    const outcome = failed(refusal, reasonCode);
    const told = pushErrorOf(outcome);
    await ended(push, null, outcome, told);
    return told;
  }

  /** The error as git's line has it, the whole of it kept for the agent. */
  async function lineOf(
    attempt: Attempt,
    repositoryId: string,
    error: AgentError,
  ): Promise<string> {
    await deps.told
      .keep(attempt, [{ error, names: [`repository/${repositoryId}`] }])
      .catch((cause: unknown) => {
        logger.warn("What a session was told of its push was not kept", {
          session_id: attempt.sessionId,
          error: cause,
        });
      });
    return pushLineOf(error);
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
      return pushRefusedAtOnce(agentError("PUSH_NOT_READ").message);
    }
    if (commands.length === 0) return "";
    const all = async (error: AgentError) => {
      const reason = await lineOf(attempt, repositoryId, error);
      return pushReport(commands.map(({ ref }) => ({ ref, reason })));
    };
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
        return { refused: agentError("PUSH_TURN_ENDED") };
      }
      return bindingOf(now.target) === bindingOf(arrived.target)
        ? now
        : { refused: agentError("PUSH_SETTINGS_CHANGED") };
    };

    const path = join(directory, "pushed.pack");
    if (!(await spoolBody(pack, { directory, path }, deps.roomOf))) {
      logger.warn("The disk has no room for a session's push", {
        session_id: attempt.sessionId,
      });
      const noRoom = agentError("PUSH_NO_ROOM");
      await ended(arrived.record, null, failed("push_failed"), noRoom);
      return all(noRoom);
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
        return all(agentError("LEASE_EXPIRED"));
      }
    }

    /** Why the refs still to come do not go either. */
    let over: AgentError | undefined;
    const stillAllowed = async () => {
      const now = await judgedAgain();
      if ("refused" in now) over = now.refused;
      if (signal.aborted) over = agentError("PUSH_CUT_OFF");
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
        error?: AgentError,
        unknown = false,
      ) => {
        const told = await ended(record, command, outcome, error, {
          id,
          unknown,
        });
        refs.push({
          ref,
          reason: told && (await lineOf(attempt, repositoryId, told)),
        });
      };
      if (!isPushed(ref)) {
        await end(failed("target_refused"));
        continue;
      }
      if (signal.aborted) over ??= agentError("PUSH_CUT_OFF");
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
      if (unknown) {
        await end(failed("push_failed"), agentError("PUSH_UNANSWERED"), true);
      } else if (outcome === null || over !== undefined) {
        await end(failed("push_failed"), over);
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
      const none = async (error: AgentError) =>
        pushRefusedAtOnce(await lineOf(attempt, repositoryId, error));
      const ask = async () => {
        const judged = await judge(attempt, repositoryId);
        if ("refused" in judged) return none(judged.refused);
        const { record, target } = judged;
        const allowed = await sender.access(target);
        if ("refusal" in allowed) {
          const { refusal, reasonCode } = allowed;
          return none(await refusedAtOnce(record, refusal, reasonCode));
        }
        const refs = await withDirectory((directory) =>
          receiver.refs({
            directory,
            remoteUrl: target.repository.url,
            headers: allowed.headers,
          }),
        );
        return refs === null
          ? none(agentError("PUSH_REMOTE_NOT_READ"))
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

const NOT_SENT = { id: null, unknown: false };

const bindingOf = (target: PushTarget) =>
  repositoryBinding(target.repositoryId, target.repository);

const failed = (refusal: PushRefusal, reasonCode?: PushReasonCode) => ({
  state: "failed" as const,
  refusal,
  ...(reasonCode === undefined ? {} : { reasonCode }),
});

const isPushed = (ref: string) => /^refs\/(?:heads|tags)\/./.test(ref);
