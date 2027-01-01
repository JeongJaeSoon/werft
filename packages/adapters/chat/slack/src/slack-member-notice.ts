import type {
  MemberNoticeClaim,
  MemberNoticeOver,
  MemberNoticeSettle,
  MemberNoticeStore,
} from "@werft-ai/platform";
import { SLACK_CARD_SETTLE_TIMING } from "./slack-card-settle.ts";
import {
  SlackApiError,
  type SlackBotSender,
  type SlackSendResponse,
} from "./slack-config-api.ts";
import { type SlackInboxLogger, slackInboundBackoffMs } from "./slack-inbox.ts";
import { slackPersonNotice } from "./slack-person-notice.ts";
import {
  classifySlackSendResult,
  SLACK_SEND_MAX_ATTEMPTS,
} from "./slack-send-result.ts";
import { SLACK_TOKEN_REVOKED_CODES } from "./slack-token-gone.ts";

const channelOf = (body: unknown) =>
  typeof body === "object" &&
  body !== null &&
  "channel" in body &&
  typeof body.channel === "string"
    ? { channelId: body.channel }
    : {};

/** What Slack's answer to try number `attempts` leaves the notice as. */
export function slackMemberNoticeSettle(
  attempts: number,
  response: SlackSendResponse,
): MemberNoticeSettle {
  const { httpStatus, retryAfterHeader, body } = response;
  const serverError = httpStatus >= 500;
  // Slack may hold the message: an answer it gave no reason in, and no time
  // to come back at, is not sent again.
  if (
    body === null &&
    retryAfterHeader === null &&
    (httpStatus < 300 || serverError)
  ) {
    return { status: "uncertain", errorCode: "unreadable_answer" };
  }
  const outcome = classifySlackSendResult({
    // A server error that names its time waits as a rate limit does.
    httpStatus: serverError && retryAfterHeader !== null ? 429 : httpStatus,
    retryAfterHeader,
    body,
    attempts,
  });
  switch (outcome.kind) {
    case "sent":
      return {
        status: "sent",
        slackTs: outcome.ts,
        ...channelOf(response.body),
      };
    case "failed":
      return {
        status: "failed",
        errorCode: outcome.code,
        disconnected: SLACK_TOKEN_REVOKED_CODES.has(outcome.code),
      };
    case "retry_after":
      return retryOrFail(
        attempts,
        serverError ? `http_${httpStatus}` : "rate_limited",
        outcome.waitMs,
      );
    case "retry":
      return retryOrFail(
        attempts,
        outcome.code,
        slackInboundBackoffMs(attempts),
      );
  }
}

const retryOrFail = (
  attempts: number,
  errorCode: string,
  retryInMs: number,
): MemberNoticeSettle =>
  attempts >= SLACK_SEND_MAX_ATTEMPTS
    ? { status: "failed", errorCode }
    : { status: "pending", errorCode, retryInMs };

type SendDeps = {
  slack: Pick<SlackBotSender, "postMessage">;
  consoleOrigin: string | null;
};
type NoticeLogger = Pick<SlackInboxLogger, "warn">;

// Under no name of its own: the app's, which its DM is listed by.
async function post(
  deps: SendDeps,
  claim: MemberNoticeClaim,
  token: string,
): Promise<MemberNoticeSettle> {
  try {
    const response = await deps.slack.postMessage(token, {
      channelId: claim.slackUserId,
      threadTs: "",
      ...slackPersonNotice(claim.notice, {
        ...claim,
        consoleOrigin: deps.consoleOrigin,
      }),
    });
    return slackMemberNoticeSettle(claim.attempts, response);
  } catch (error) {
    // No answer came: the message may have reached Slack.
    return {
      status: "uncertain",
      errorCode: error instanceof SlackApiError ? error.code : "send_threw",
    };
  }
}

const logUnsent = (
  logger: NoticeLogger,
  claim: MemberNoticeClaim,
  result: Exclude<MemberNoticeSettle, { status: "sent" }>,
) =>
  logger.warn("Slack member notice not sent", {
    id: claim.id,
    kind: claim.kind,
    status: result.status,
    error: result.errorCode,
  });

/**
 * Sends the last notice of an app that was just taken out, with the token it
 * had. It is tried once and never throws: the app is out either way.
 */
export function createSlackLastNotice(
  deps: SendDeps & {
    store: Pick<MemberNoticeStore, "settle">;
    logger: NoticeLogger;
  },
) {
  return async (claim: MemberNoticeClaim, token: string): Promise<void> => {
    const answer = await post(deps, claim, token);
    // Nothing sends it again: the app it would go through is out.
    const result: MemberNoticeSettle =
      answer.status === "pending"
        ? { status: "failed", errorCode: answer.errorCode }
        : answer;
    if (result.status !== "sent") logUnsent(deps.logger, claim, result);
    await deps.store.settle(claim, result).catch((error: unknown) =>
      deps.logger.warn("Slack member notice not settled", {
        id: claim.id,
        error,
      }),
    );
  };
}
export type SlackLastNotice = ReturnType<typeof createSlackLastNotice>;

/**
 * Sends the notices the workspaces' own Slack apps owe their members, each in
 * a direct message, one at a time.
 */
export function createSlackMemberNotices(
  deps: SendDeps & {
    slack: Required<Pick<SlackBotSender, "editMessage">>;
    store: MemberNoticeStore;
    botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
    logger: NoticeLogger;
  },
) {
  const send = async (
    claim: MemberNoticeClaim,
  ): Promise<MemberNoticeSettle> => {
    const token = await deps
      .botToken(claim.workspaceId, claim.slackAppId)
      .catch(() => null);
    if (token === null) {
      return retryOrFail(
        claim.attempts,
        "no_bot_token",
        slackInboundBackoffMs(claim.attempts),
      );
    }
    return post(deps, claim, token);
  };
  /** How long until the edit is tried again; null when it is not. */
  const redraw = async (over: MemberNoticeOver): Promise<number | null> => {
    const { backoffMs, maxAttempts } = SLACK_CARD_SETTLE_TIMING;
    const next =
      over.attempts >= maxAttempts
        ? null
        : (backoffMs[over.attempts - 1] ?? null);
    try {
      const token = await deps.botToken(over.workspaceId, over.slackAppId);
      if (token === null) return next;
      const result = slackMemberNoticeSettle(
        over.attempts,
        await deps.slack.editMessage(token, {
          channelId: over.channelId,
          ts: over.slackTs,
          ...slackPersonNotice(over.notice, {
            ...over,
            consoleOrigin: deps.consoleOrigin,
          }),
        }),
      );
      if (result.status === "sent") return null;
      deps.logger.warn("Slack member notice not changed", {
        id: over.id,
        error: result.errorCode,
      });
      if (result.status === "failed" || next === null) return null;
      return result.status === "pending"
        ? Math.max(next, result.retryInMs)
        : next;
    } catch (error) {
      deps.logger.warn("Slack member notice not changed", {
        id: over.id,
        error: error instanceof SlackApiError ? error.code : "edit_threw",
      });
      return next;
    }
  };
  return {
    async sweep(options: {
      limit: number;
      deadline: number;
    }): Promise<{ sent: number; unsent: number }> {
      await deps.store.collect(options.limit);
      // Tried again on the next pass; the other notices go out meanwhile.
      await deps.store.collectScopeAsks().catch((error: unknown) =>
        deps.logger.warn("Slack approval notices not queued", {
          error: error instanceof Error ? error.message : "error",
        }),
      );
      await deps.store.collectMemorySecrets().catch((error: unknown) =>
        deps.logger.warn("Slack memory notices not queued", {
          error: error instanceof Error ? error.name : "error",
        }),
      );
      const swept = { sent: 0, unsent: 0 };
      for (let taken = 0; taken < options.limit; taken += 1) {
        if (Date.now() >= options.deadline) break;
        const claim = await deps.store.claim();
        if (claim === null) break;
        const result = await send(claim);
        await deps.store.settle(claim, result);
        if (result.status === "sent") {
          swept.sent += 1;
          continue;
        }
        swept.unsent += 1;
        logUnsent(deps.logger, claim, result);
      }
      for (let taken = 0; taken < options.limit; taken += 1) {
        if (Date.now() >= options.deadline) break;
        const over = await deps.store.claimOver();
        if (over === null) break;
        await deps.store.settleOver(over, await redraw(over));
      }
      return swept;
    },
  };
}
