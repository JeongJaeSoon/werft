import {
  type AuthorizationSubject,
  parseSessionId,
  type SlackNoticeMessage,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import {
  callerOf,
  messageOrigin,
  RETRYABLE_SESSION_CODES,
} from "../conversations/index.ts";
import type { SessionService } from "../sessions/index.ts";
import type {
  AccountAskChosen,
  AccountAskPassStore,
} from "./ports/account-ask-pass-store.ts";
import type { ThreadPersonalSessionStore } from "./ports/thread-personal-session-store.ts";

/** How long a choice that cannot be done yet is tried again. */
const GIVE_UP_AFTER_MS = 60 * 60_000;

export type OwnAccountWorkDeps = {
  store: Pick<AccountAskPassStore, "chosen" | "done">;
  sessions: Pick<SessionService, "createSession" | "appendMessage">;
  threadSessions: Pick<ThreadPersonalSessionStore, "stricten">;
  /** The person's own post as Slack has it now; null once it is gone. */
  readPost(ask: AccountAskChosen): Promise<string | null>;
  /** The person judged as a mention of theirs in that channel is, now. */
  judge(
    ask: AccountAskChosen,
  ): Promise<
    | { status: "allowed"; subject: AuthorizationSubject }
    | { status: "refused" | "dropped" }
  >;
  /** A line to that person alone, in the thread. */
  tell(ask: AccountAskChosen, message: SlackNoticeMessage): Promise<void>;
  logger: { warn(message: string, fields?: Record<string, unknown>): void };
};

/**
 * Does what a person chose of a question about their own account: an allowed
 * one opens their own session with the post they asked with, attached to that
 * thread for them alone, or goes on in the one they have there. Nobody
 * else's words go into it. Safe to call again for one question: the session
 * and its message are keyed by it, and a question done is not done twice.
 *
 * What passes is thrown, for the next pass; what does not is told to them.
 */
export function createOwnAccountWork(deps: OwnAccountWorkDeps) {
  async function start(ask: AccountAskChosen): Promise<"ended" | "opened"> {
    const text = await deps.readPost(ask);
    if (text === null) return "ended";
    const judged = await deps.judge(ask);
    if (judged.status === "dropped") return "ended";
    if (judged.status !== "allowed" || ask.releaseId === null) {
      await deps.tell(ask, "proposalNotStarted");
      return "ended";
    }
    if (ask.hidden) {
      await deps.tell(ask, "writeInNewThread");
      return "ended";
    }
    const caller = callerOf(
      judged.subject,
      {
        workspaceId: ask.workspaceId,
        requesterUserId: ask.requesterUserId,
        thread: { installationId: ask.installationId },
      },
      crypto.randomUUID(),
    );
    const idempotencyKey = `mcp_ask:${ask.id}`;
    const origin = messageOrigin(ask.message, {
      written: [
        {
          place: {
            teamId: ask.teamId,
            // Not the question's: work may move to a code channel in between.
            channelId: ask.message.channel_id,
            ts: ask.message.ts,
          },
          writer: { kind: "slack_user", id: ask.requesterSlackUserId },
        },
      ],
    });
    if (ask.attached === null) {
      // The session, its thread and the question's end are written together.
      await deps.sessions.createSession(caller, {
        idempotencyKey,
        body: { agent_release_id: ask.releaseId, message: text },
        shareScope: "private",
        accountAskId: ask.id,
        origin,
      });
      return "opened";
    }
    const { sessionId, postMode } = ask.attached;
    // Only ever stricter: what they chose for one server holds for the
    // thread's one session.
    if (ask.choice === "review" && postMode === "allow") {
      await deps.threadSessions.stricten(parseSessionId(sessionId));
    }
    await deps.sessions.appendMessage(caller, sessionId, {
      idempotencyKey,
      body: { message: text, mode: "enqueue" },
      origin,
    });
    return "ended";
  }

  return async function carryOut(askId: string): Promise<void> {
    const ask = await deps.store.chosen(askId);
    if (ask === null) return;
    if (ask.choice === "decline") return deps.store.done(askId);
    try {
      if ((await start(ask)) === "ended") await deps.store.done(askId);
    } catch (error) {
      const final =
        error instanceof SessionServiceError &&
        !RETRYABLE_SESSION_CODES.has(error.code);
      // Another try of the same question may have opened the session first.
      if ((await deps.store.chosen(askId)) === null) return;
      if (!final && ask.waitedMs < GIVE_UP_AFTER_MS) throw error;
      deps.logger.warn("Own-account work not started", {
        event: "slack.own_account.not_started",
        ask_id: askId,
        error: final ? error.code : "gave_up",
      });
      await deps.tell(ask, final ? "proposalNotStarted" : "failed");
      await deps.store.done(askId);
    }
  };
}
