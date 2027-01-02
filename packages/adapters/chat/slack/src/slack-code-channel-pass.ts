import {
  CODE_CHANNEL_NAME_MAX,
  CODE_CHANNEL_REFUSAL_NOTICE,
  type CodeChannelRefusal,
  finalReplyText,
  SLACK_CHANNEL_THREAD_TS,
  type SlackNotice,
  slackMessageUrl,
  slackNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type CodeChannelPullRequest,
  type CodeChannelStore,
  type CodeChannelToEnd,
  type CodeChannelToOpen,
  type CodeChannelToShut,
  type CodeChannelToTell,
  codeChannelKeys,
  type HandoffLineStore,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import type { SlackCodeChannelApi } from "./slack-code-channel-api.ts";
import type { CodeChannelGate } from "./slack-code-channel-gate.ts";
import {
  SlackApiError,
  type SlackBotApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { createSlackMayTell, type SlackMayTellDeps } from "./slack-may-tell.ts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";
import { sessionUrl } from "./slack-outbox-render.ts";
import { slackWerftSaid } from "./slack-werft-said.ts";

/** What Slack's own refusals come to; any other it gives is `open_failed`. */
const REFUSED: Readonly<Record<string, CodeChannelRefusal>> = {
  feature_disabled: "disabled",
  missing_scope: "not_approved",
  not_allowed_token_type: "not_approved",
  origin_channel_externally_shared: "shared",
  restricted_action: "restricted",
  user_not_enabled: "user_not_enabled",
};

// Slack's own trouble, which passes.
const PASSING = new Set([
  "internal_error",
  "fatal_error",
  "service_unavailable",
  "request_timeout",
  "team_added_to_org",
]);

const OPEN_TRIES = 6;
const NAME_TRIES = 3;
const OPEN_AGAIN_MS = 5_000;
const END_LOOK_MS = 3_000;
const END_AGAIN_MS = 30_000;
const END_AGAIN_MAX_MS = 60 * 60_000;
/** Some four hours. */
const SHUT_TRIES = 10;
const PULL_REQUEST_AGAIN_MS = 60_000;

const passes = (error: unknown): boolean =>
  !(error instanceof SlackApiError) ||
  !error.answered ||
  error instanceof SlackRateLimitedError ||
  PASSING.has(error.code);

const waitOf = (error: unknown, otherwise: number): number =>
  error instanceof SlackRateLimitedError
    ? error.retryAfterSeconds * 1000
    : otherwise;

type Row =
  | CodeChannelToOpen
  | CodeChannelToTell
  | CodeChannelToEnd
  | CodeChannelPullRequest;

/**
 * The pass's step for work in code channels, before the outbox so its lines go
 * in the same pass: opens what was asked for, says what became of it, shows a
 * pull request, and ends a channel whose work is over. Each row is its own: one
 * that fails is looked at again, and leaves the others theirs.
 */
export function createSlackCodeChannelPass(
  deps: SlackMayTellDeps & {
    store: CodeChannelStore;
    lines: Pick<HandoffLineStore, "finish">;
    slack: SlackCodeChannelApi & Pick<SlackBotApi, "channelPlace">;
    codeChannels: Pick<CodeChannelGate, "ofLink">;
    outbox: Pick<SurfaceOutboxWriter, "enqueue">;
    notices: Pick<SlackNoticeSink, "record">;
    botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
    consoleOrigin: string | null;
    logger: Pick<SlackInboxLogger, "info" | "warn">;
    /** How long a pass keeps a row from the others. */
    leaseMs: number;
    now?: () => number;
  },
) {
  const { store, slack } = deps;
  const now = deps.now ?? Date.now;
  const mayTell = createSlackMayTell(deps);

  const withPullRequest = (
    row: Pick<Row, "locale" | "sessionId">,
    notice: SlackNotice,
    {
      url,
      repository,
      number,
    }: Pick<CodeChannelPullRequest, "url" | "repository" | "number">,
  ) => {
    const console = sessionUrl(deps.consoleOrigin, row.sessionId);
    return `${slackNoticeText(row.locale, notice)} <${url}|${repository}#${number}>${
      console === undefined ? "" : ` · <${console}|${CONSOLE[row.locale]}>`
    }`;
  };

  /**
   * A line of Werft's own: none of the session's words, so no rule holds it
   * but where `at` names the session.
   */
  const line = (
    row: Row,
    at: {
      channelId: string;
      threadTs: string;
      linkId: string | null;
      sessionId?: string;
    },
    dedupeKey: string,
    notice: SlackNotice,
    mrkdwn?: string,
  ) => {
    const { locale } = row;
    // The guard takes a channel out of the text, so the text says it in words.
    const text = slackNoticeText(locale, notice).replaceAll(
      `<#${notice.channel}>`,
      CODE_CHANNEL[locale],
    );
    const link_url = sessionUrl(deps.consoleOrigin, row.sessionId);
    // Naming a channel or a person that the text guard would take out.
    const said =
      mrkdwn === undefined ? null : slackWerftSaid(notice.message, mrkdwn);
    return deps.outbox.enqueue({
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      appId: row.slackAppId,
      installationId: row.installationId,
      kind: "failure_notice",
      channelId: at.channelId,
      threadTs: at.threadTs,
      surfaceUserId: null,
      sessionId: at.sessionId ?? null,
      sessionLinkId: at.linkId,
      body: {
        tells: notice.message,
        text,
        locale,
        ...(said === null
          ? link_url !== undefined && { link_url }
          : { blocks: said }),
      },
      dedupeKey,
    });
  };

  const inOrigin = (row: Row, linkId: string | null) => ({
    channelId: row.originChannelId,
    threadTs: row.originThreadTs,
    linkId,
  });

  const logged = (row: Row | CodeChannelToShut, error: unknown) => ({
    code_channel_id: row.id,
    ...("sessionId" in row && { session_id: row.sessionId }),
    ...(error instanceof SlackApiError
      ? { method: error.method, code: error.code, details: error.details }
      : { error }),
  });

  async function open(row: CodeChannelToOpen): Promise<void> {
    const token = await deps.botToken(row.workspaceId, row.slackAppId);
    if (token === null) return store.refuse(row.id, "open_failed");
    const shut = (channelId: string) =>
      slack.archiveCodeChannel(token, channelId).catch((error: unknown) => {
        deps.logger.warn("Slack code channel not used left open", {
          ...logged(row, error),
          channel_id: channelId,
        });
      });
    const placeOf = async (channelId: string) =>
      await slack.channelPlace?.(token, channelId);
    let { channelId } = row;
    // Whether what fails now is Slack asked what a channel is.
    let asking = true;
    try {
      // Asked now: what the channel was when the binding last heard may have
      // changed, and a private one's words must not go where all may read.
      const origin = await placeOf(row.originChannelId);
      if (origin === undefined) return store.refuse(row.id, "kind_unknown");
      if (origin.kind === "dm") return store.refuse(row.id, "direct");
      if (origin.sharing !== "internal") {
        if (channelId !== null) await shut(channelId);
        return store.refuse(row.id, "shared");
      }
      const originPrivate = origin.kind !== "public_channel";
      asking = false;
      if (channelId === null) {
        const made = await slack.createCodeChannel(token, {
          name: originPrivate ? UNTITLED[row.locale] : nameOf(row),
          isPrivate: originPrivate,
          sessionId: row.id,
          originChannelId: row.originChannelId,
          originMessageTs: row.originThreadTs,
        });
        channelId = made.channelId;
        await store.opened(row.id, channelId);
      }
      asking = true;
      const place = await placeOf(channelId);
      asking = false;
      const isPrivate = place?.kind === "private_channel";
      if (originPrivate && !isPrivate) {
        await shut(channelId);
        return store.refuse(row.id, "kind_unknown");
      }
      // Named after the work once it is known to be private.
      if (originPrivate && nameOf(row) !== UNTITLED[row.locale]) {
        await slack
          .renameCodeChannel(token, { channelId, name: nameOf(row) })
          .catch((error: unknown) => {
            // Tried again with the row, but not for long: the work waits.
            if (passes(error) && row.attempts < NAME_TRIES) throw error;
            deps.logger.warn(
              "Slack code channel left untitled",
              logged(row, error),
            );
          });
      }
      // Slack brings in who wrote the thread's first message. Of a private
      // channel no one else can find the way in; of a public one, by its link.
      if (isPrivate) {
        await slack
          .invite(token, { channelId, userId: row.requestedSlackUserId })
          .catch((error: unknown) => {
            if (
              error instanceof SlackApiError &&
              error.code === "already_in_channel"
            ) {
              return;
            }
            deps.logger.warn(
              "Asker not brought to a code channel",
              logged(row, error),
            );
          });
      }
      const moved = await store.move(row.id, { originPrivate, isPrivate });
      if (moved === "hidden") return;
      if (moved === "gone") {
        await shut(channelId);
        return store.refuse(row.id, "ended");
      }
      deps.logger.info("Slack code channel opened", {
        code_channel_id: row.id,
        session_id: row.sessionId,
        channel_id: channelId,
      });
    } catch (error) {
      deps.logger.warn("Slack code channel not opened", logged(row, error));
      if (passes(error) && row.attempts < OPEN_TRIES) {
        return store.retry(
          row.id,
          waitOf(error, OPEN_AGAIN_MS * 2 ** (row.attempts - 1)),
        );
      }
      if (channelId !== null) await shut(channelId);
      const code = error instanceof SlackApiError ? error.code : "";
      return store.refuse(
        row.id,
        REFUSED[code] ?? (asking ? "kind_unknown" : "open_failed"),
      );
    }
  }

  async function tell(row: CodeChannelToTell): Promise<void> {
    if (row.state === "refused") {
      await deps.notices.record({
        workspaceId: row.workspaceId,
        agentId: row.agentId,
        installationId: row.installationId,
        slackAppId: row.slackAppId,
        teamId: row.teamId,
        channelId: row.originChannelId,
        threadTs: row.originThreadTs,
        slackUserId: row.requestedSlackUserId,
        reason: `code_channel_${row.reason}`,
        notice: { message: CODE_CHANNEL_REFUSAL_NOTICE[row.reason] },
        onceKey: codeChannelKeys.refused(row.id),
      });
    } else if (row.state === "returned") {
      await line(
        row,
        inOrigin(row, row.linkId),
        codeChannelKeys.returned(row.id),
        { message: "codeChannelArchived" },
      );
    } else {
      const opened: SlackNotice = { message: "codeChannelOpened" };
      const origin = slackMessageUrl(row.originChannelId, row.originThreadTs);
      await line(
        row,
        {
          channelId: row.channelId,
          threadTs: SLACK_CHANNEL_THREAD_TS,
          linkId: row.linkId,
        },
        codeChannelKeys.opened(row.id),
        opened,
        `<@${row.requestedSlackUserId}> ${slackNoticeText(row.locale, opened)} <${origin}|${ORIGIN[row.locale]}>`,
      );
      if (!row.onProgress) {
        const moved: SlackNotice = {
          message: "codeChannelMoved",
          channel: row.channelId,
          time: row.openedAt,
        };
        // Of no link: the thread's own closed as the work moved.
        await line(
          row,
          inOrigin(row, null),
          codeChannelKeys.moved(row.id),
          moved,
          slackNoticeText(row.locale, moved),
        );
      }
    }
    await store.told(row.id);
  }

  /** Tells the thread of an end whose result the code channel does not hold. */
  async function tellEnd(row: CodeChannelToEnd): Promise<void> {
    const at = inOrigin(row, row.linkId);
    const key = codeChannelKeys.end(row.id, now());
    const ended: SlackNotice = { message: ENDED[row.reason] };
    if (row.reason !== "completed" && row.reason !== "ended_on_web") {
      await line(row, at, key, ended);
      return;
    }
    const { result, pullRequest } = await store.unsaidOfEnd(row.id);
    const answer = result === null ? "" : finalReplyText(result.events);
    if (result !== null && answer !== "") {
      const link_url = sessionUrl(deps.consoleOrigin, row.sessionId);
      const text =
        pullRequest === null || answer.includes(pullRequest.url)
          ? answer
          : `${answer}\n\n${pullRequest.url}`;
      await deps.outbox.enqueue({
        workspaceId: row.workspaceId,
        agentId: row.agentId,
        appId: row.slackAppId,
        installationId: row.installationId,
        kind: "reply",
        channelId: at.channelId,
        threadTs: at.threadTs,
        surfaceUserId: null,
        sessionId: row.sessionId,
        sessionLinkId: row.linkId,
        body: {
          text,
          locale: row.locale,
          ...(link_url !== undefined && { link_url }),
        },
        dedupeKey: key,
        sources: result.sources,
        sourcesTurn: result.turnId,
      });
      return;
    }
    if (pullRequest === null) {
      await line(row, at, key, ended);
      return;
    }
    // It names what the session made, so it goes by the rule of its answers.
    await line(
      row,
      { ...at, sessionId: row.sessionId },
      key,
      ended,
      withPullRequest(row, ended, pullRequest),
    );
  }

  // Told first, archived once Slack holds what was told: an archive no one was
  // told of would take the only place the result is read.
  async function end(row: CodeChannelToEnd): Promise<void> {
    const told = await store.endTold(row.id);
    if (told === "waiting") return store.retry(row.id, END_LOOK_MS);
    if (told === "none") {
      const queued =
        (row.reason === "completed" || row.reason === "ended_on_web") &&
        (await store.queueResult(row.id));
      if (!queued) await tellEnd(row);
      return store.retry(
        row.id,
        row.attempts <= 1
          ? END_LOOK_MS
          : Math.min(END_AGAIN_MS * 2 ** (row.attempts - 2), END_AGAIN_MAX_MS),
      );
    }
    // What stays readable in the archive says how handed-on work ended, and no
    // more than who is in it may read. The archive waits for no failed edit.
    try {
      if ((await deps.lines.finish(row.id)) === "waiting") {
        return store.retry(row.id, END_LOOK_MS);
      }
    } catch (error) {
      deps.logger.warn(
        "Lines of a code channel not looked at",
        logged(row, error),
      );
    }
    const token = await deps.botToken(row.workspaceId, row.slackAppId);
    if (token === null) return store.retry(row.id, END_AGAIN_MAX_MS);
    try {
      await slack.archiveCodeChannel(token, row.channelId);
    } catch (error) {
      if (!(error instanceof SlackApiError) || !ARCHIVED.has(error.code)) {
        deps.logger.warn("Slack code channel not archived", logged(row, error));
        return store.retry(
          row.id,
          waitOf(
            error,
            Math.min(END_AGAIN_MS * 2 ** row.attempts, END_AGAIN_MAX_MS),
          ),
        );
      }
    }
    await store.archived(row.id);
  }

  // The conversation is gone already, so what Slack answers changes only what
  // becomes of the channel. It is logged by code alone, as nothing of the
  // conversation is to be kept.
  async function shutDeleted(row: CodeChannelToShut): Promise<void> {
    let failed = "no_token";
    let wait = 0;
    try {
      const token = await deps.botToken(row.workspaceId, row.slackAppId);
      if (token !== null) {
        await slack.archiveCodeChannel(token, row.channelId);
        return await store.shut(row.id);
      }
    } catch (error) {
      failed = error instanceof SlackApiError ? error.code : "no_answer";
      if (ARCHIVED.has(failed) || failed === "not_in_channel") {
        return store.shut(row.id);
      }
      wait = waitOf(error, 0);
    }
    if (row.attempts < SHUT_TRIES) {
      return store.retry(
        row.id,
        wait || Math.min(END_AGAIN_MS * 2 ** row.attempts, END_AGAIN_MAX_MS),
      );
    }
    deps.logger.warn("Slack code channel of a deleted conversation left open", {
      code_channel_id: row.id,
      code: failed,
    });
    await store.shut(row.id, failed);
  }

  async function showPullRequest(row: CodeChannelPullRequest): Promise<void> {
    // It says what the session did, so who reads there is judged as for its
    // answers, whatever kind of channel the work came from.
    const may =
      (await deps.sharingOf(row, "tools")) === "internal" &&
      (await deps.codeChannels.ofLink(row.linkId)) === "yes" &&
      (row.told === null || (await mayTell(row.told)) === "yes");
    if (!may) return store.retry(row.id, PULL_REQUEST_AGAIN_MS);
    const token = await deps.botToken(row.workspaceId, row.slackAppId);
    if (token === null) return store.retry(row.id, END_AGAIN_MAX_MS);
    // The link is always there: the tab needs Slack's GitHub app, and each
    // person's own GitHub account, to show anything.
    const said: SlackNotice = { message: "codeChannelPullRequest" };
    await line(
      row,
      {
        channelId: row.channelId,
        threadTs: SLACK_CHANNEL_THREAD_TS,
        linkId: row.linkId,
      },
      codeChannelKeys.pullRequest(row.id, row.url),
      said,
      withPullRequest(row, said, row),
    );
    if (row.url.startsWith("https://github.com/")) {
      try {
        await slack.showPullRequest(token, {
          channelId: row.channelId,
          url: row.url,
          viewKey: `${row.repository}#${row.number}`,
          status: row.state,
        });
      } catch (error) {
        deps.logger.warn(
          "Slack pull request tab not shown",
          logged(row, error),
        );
        if (passes(error)) {
          return store.retry(row.id, waitOf(error, PULL_REQUEST_AGAIN_MS));
        }
      }
    }
    await store.pullRequestShown(row.id, row.shows);
  }

  return async (options: {
    limit: number;
    deadline: number;
  }): Promise<{ opened: number; told: number; ended: number }> => {
    const { limit } = options;
    const each = async <T extends Row | CodeChannelToShut>(
      rows: readonly T[],
      run: (row: T) => Promise<void>,
    ): Promise<number> => {
      let ran = 0;
      for (const row of rows) {
        // What is left is held no longer than the lease.
        if (now() >= options.deadline) break;
        try {
          await run(row);
          ran += 1;
        } catch (error) {
          deps.logger.warn(
            "Slack code channel step failed",
            logged(row, error),
          );
        }
      }
      return ran;
    };
    const opened = await each(await store.toOpen(limit, deps.leaseMs), open);
    const told = await each(await store.toTell(limit), tell);
    await store.markEnded();
    const ended = await each(await store.toEnd(limit, deps.leaseMs), end);
    await each(await store.toShut(limit, deps.leaseMs), shutDeleted);
    await each(await store.pullRequestsToShow(limit), showPullRequest);
    return { opened, told, ended };
  };
}

const ENDED = {
  completed: "codeChannelDone",
  ended_on_web: "codeChannelEndedOnWeb",
  cancelled: "codeChannelCancelled",
  abandoned: "codeChannelLeftIdle",
  failed: "codeChannelFailed",
} as const satisfies Record<CodeChannelToEnd["reason"], SlackNotice["message"]>;

/** What Slack answers of a channel nothing is left to archive in. */
const ARCHIVED = new Set([
  "already_archived",
  "channel_not_found",
  "is_archived",
]);

const ORIGIN: Record<UserLocale, string> = {
  ko: "원래 스레드",
  ja: "元のスレッド",
  en: "Original thread",
};

/** In place of `{channel}` in codeChannelMoved, before that line's own "channel" where it has one. */
const CODE_CHANNEL: Record<UserLocale, string> = {
  ko: "코드",
  ja: "コード",
  en: "a code channel",
};

const CONSOLE: Record<UserLocale, string> = {
  ko: "웹에서 열기",
  ja: "Web で開く",
  en: "Open on the web",
};

const UNTITLED: Record<UserLocale, string> = {
  ko: "맡긴 일",
  ja: "依頼した作業",
  en: "Requested work",
};

/** The channel's name: what the work is called, on one line. */
export function nameOf(
  row: Pick<CodeChannelToOpen, "title" | "locale">,
): string {
  const title = (row.title ?? "").replace(/\s+/g, " ").trim();
  return [...(title || UNTITLED[row.locale])]
    .slice(0, CODE_CHANNEL_NAME_MAX)
    .join("");
}
