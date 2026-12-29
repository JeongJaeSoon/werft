import {
  type AuthorizationSubject,
  DEFAULT_USER_LOCALE,
  slackMcpWaitText,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import {
  type CodeChannelJudge,
  callerOf,
  keptFromCodeChannel,
  messageOrigin,
  RETRYABLE_SESSION_CODES,
} from "../conversations/index.ts";
import type { SessionService } from "../sessions/index.ts";
import type {
  ConnectionWaitDue,
  ConnectionWaitStore,
} from "./ports/connection-wait-store.ts";

/**
 * Goes on with work that stopped for want of an account of an MCP server, in
 * its own session, once the account is there. What is stored says so, never
 * the news of a connection: heard twice, or by a process started since, the
 * work goes on once, its message keyed by the wait. The person who asked is
 * judged as a message of theirs is now, and the session's budget as for any.
 * What does not go on says nothing more: they are told where other work began
 * (`takeUp`), and of nothing else.
 */
export function createConnectionWaitPass(deps: {
  store: ConnectionWaitStore;
  sessions: Pick<SessionService, "appendMessage">;
  codeChannels: CodeChannelJudge;
  /** The person judged as a message of theirs in that place is, now. */
  judge(
    wait: ConnectionWaitDue,
  ): Promise<
    | { status: "allowed"; subject: AuthorizationSubject }
    | { status: "refused" | "dropped" }
  >;
  logger: { warn(message: string, fields?: Record<string, unknown>): void };
}) {
  const { store } = deps;

  /** Whether it goes on: not for one its person may not ask for now. */
  async function goOn(wait: ConnectionWaitDue): Promise<boolean> {
    const asked = wait.message;
    const judged = await deps.judge(wait);
    if (
      judged.status !== "allowed" ||
      judged.subject.actor_user_id !== wait.requesterUserId ||
      (await keptFromCodeChannel(deps.codeChannels, wait, {
        channelId: asked.channel_id,
        threadTs:
          asked.channel_id === wait.channelId
            ? wait.threadTs
            : (asked.thread_ts ?? asked.ts),
      }))
    ) {
      return false;
    }
    await deps.sessions.appendMessage(
      callerOf(
        judged.subject,
        {
          workspaceId: wait.workspaceId,
          requesterUserId: wait.requesterUserId,
          thread: { installationId: wait.installationId },
        },
        crypto.randomUUID(),
      ),
      wait.sessionId,
      {
        idempotencyKey: `mcp_connected:${wait.id}`,
        body: {
          message: slackMcpWaitText(
            wait.locale ?? DEFAULT_USER_LOCALE,
            "goOn",
            {
              server: wait.serverName,
              again: wait.again,
            },
          ),
          mode: "enqueue",
        },
        origin: messageOrigin(wait.message, {
          written: [
            {
              place: {
                teamId: wait.teamId,
                channelId: wait.message.channel_id,
                ts: wait.message.ts,
              },
              writer: { kind: "slack_user", id: wait.requesterSlackUserId },
            },
          ],
        }),
      },
    );
    return true;
  }

  return async function pass(by: {
    limit: number;
    deadline: number;
  }): Promise<{ wentOn: number }> {
    let wentOn = 0;
    for (const id of await store.due(by.limit)) {
      if (Date.now() >= by.deadline) break;
      try {
        const wait = await store.takeUp(id);
        if (wait === null) continue;
        const went = await goOn(wait);
        await store.end(id, went ? "went_on" : "ended");
        if (went) wentOn += 1;
      } catch (error) {
        const final =
          error instanceof SessionServiceError &&
          !RETRYABLE_SESSION_CODES.has(error.code);
        deps.logger.warn(
          final
            ? "Work not gone on with after its server was connected"
            : "Connected work left for the next pass",
          {
            event: "slack.connection_wait",
            wait_id: id,
            error:
              error instanceof SessionServiceError
                ? error.code
                : error instanceof Error
                  ? error.name
                  : "error",
          },
        );
        if (final) await store.end(id, "ended");
      }
    }
    return { wentOn };
  };
}
