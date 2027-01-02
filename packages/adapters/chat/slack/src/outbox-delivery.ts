import {
  DEFAULT_USER_LOCALE,
  SLACK_DM_THREAD_REQUIRED_CODE,
  SLACK_EPHEMERAL_UNREACHABLE,
  SLACK_INPUT_MIRROR_EVENT_TYPE,
  SLACK_USER_CHANNEL_CODE,
  type SlackSaid,
  slackLineText,
  slackNoticeOpensSession,
  slackOutboxChannelRefused,
  slackOutboxDmThreadRefused,
} from "@werft-ai/contracts";
import type {
  Approvable,
  DeliveryInput,
  DeliveryOutcome,
  Notifiable,
  SurfaceAiLabel,
  SurfaceOutboxBegun,
  SurfaceOutboxBody,
  SurfaceOutboxClaim,
  SurfaceOutboxPostedAs,
  SurfaceOutboxSettle,
} from "@werft-ai/platform";
import {
  APPROVAL_WAIT_DEDUPE_PREFIX,
  asWerftNotice,
  connectPathOf,
  SURFACE_EDIT_RATE_LIMITED_CODE,
  SURFACE_PROGRESS_STOPPED_CODE,
  SURFACE_RATE_LIMITED_CODE,
  surfaceOutboxFrom,
} from "@werft-ai/platform";
import { checkedAside } from "@werft-ai/system";
import { slackAiLabelSuffix } from "./slack-ai-label.ts";
import {
  SlackApiError,
  type SlackBotSender,
  type SlackDirectMessageApi,
  type SlackSendResponse,
} from "./slack-config-api.ts";
import { slackCutLine, withCutLine } from "./slack-cut-line.ts";
import { slackDmFoot } from "./slack-dm-foot.ts";
import { slackGuardSource } from "./slack-guard-source.ts";
import { type SlackInboxLogger, slackInboundBackoffMs } from "./slack-inbox.ts";
import { slackOutboxFoot } from "./slack-outbox-foot.ts";
import {
  type SlackTextGuard,
  sessionUrl,
  slackOutboxAiLabel,
  slackOutboxGuard,
  slackOutboxPresentation,
  slackOutboxText,
} from "./slack-outbox-render.ts";
import { withNoticeOrigin } from "./slack-person-notice.ts";
import type { SlackPostFootReader } from "./slack-post-foot.ts";
import { SLACK_REACTION_NAME } from "./slack-reaction.ts";
import { slackRoutineProposalBody } from "./slack-routine-proposal.ts";
import { slackMaskedRow } from "./slack-secret-mask.ts";
import {
  classifySlackSendResult,
  SLACK_SEND_MAX_ATTEMPTS,
} from "./slack-send-result.ts";
import {
  missingScope,
  slackNamedPost,
  slackPostSender,
} from "./slack-sender-name.ts";
import { slackWerftSaid } from "./slack-werft-said.ts";

/** The longest Retry-After the outbox honours before asking again. */
export const SLACK_RETRY_AFTER_MAX_MS = 5 * 60_000;

/** Errors of Slack's own after which it may have done what was asked. */
const IN_DOUBT: ReadonlySet<string> = new Set([
  "fatal_error",
  "internal_error",
  "request_timeout",
  "service_unavailable",
]);

export function slackOutboxSettleFor(
  attempts: number,
  response: SlackSendResponse,
  /** A progress message waits out the whole Retry-After. */
  progress = false,
): SurfaceOutboxSettle {
  const retryAfterMaxMs = progress
    ? Number.POSITIVE_INFINITY
    : SLACK_RETRY_AFTER_MAX_MS;
  // A 2xx or 5xx whose answer could not be read: Slack may hold the
  // message, so this is no failure to retry. A 4xx, 429 included, is
  // judged by its status and Retry-After alone.
  if (
    response.body === null &&
    ((response.httpStatus >= 200 && response.httpStatus < 300) ||
      response.httpStatus >= 500)
  ) {
    return { status: "uncertain", errorCode: "unreadable_answer" };
  }
  const outcome = classifySlackSendResult({
    httpStatus: response.httpStatus,
    retryAfterHeader: response.retryAfterHeader,
    body: response.body,
    attempts,
  });
  switch (outcome.kind) {
    case "sent":
      return { status: "sent", slackTs: outcome.ts };
    case "failed":
      return { status: "failed", errorCode: outcome.code };
    // Never failed: the store does not count the call as an attempt.
    case "retry_after":
      return {
        status: "pending",
        errorCode: SURFACE_RATE_LIMITED_CODE,
        retryInMs: Math.min(outcome.waitMs, retryAfterMaxMs),
      };
    case "retry":
      return {
        status: "pending",
        errorCode: outcome.code,
        retryInMs: slackInboundBackoffMs(attempts),
      };
  }
}

export function slackInstructionFallbackText(
  body: SurfaceOutboxBody,
  text: string,
  username: string,
  guard?: SlackTextGuard,
): string {
  const named = `${username}\n`;
  return body.text.startsWith(named)
    ? text
    : slackOutboxText({ ...body, text: named + body.text }, guard);
}

/**
 * The outbox sender's way out to the channel. `notifiable` and `approvable`
 * are the ports; `direct` carries the rows no port exists for (an
 * instruction, a reply, a welcome), which the sender has always posted itself.
 */
export type RowDelivery = {
  notifiable: Notifiable<SurfaceOutboxClaim> & {
    notify: (input: RowDeliveryInput) => Promise<DeliveryOutcome>;
  };
  approvable: Approvable<SurfaceOutboxClaim> & {
    requestDecision: (input: RowDeliveryInput) => Promise<DeliveryOutcome>;
  };
  direct: (input: RowDeliveryInput) => Promise<DeliveryOutcome>;
};

/**
 * A row's delivery, whose begin may also say who the row goes out as, read
 * when its send began (`beginSend`), and for a progress update the post it
 * edits; `true` posts as the app.
 */
export type RowDeliveryInput = Omit<
  DeliveryInput<SurfaceOutboxClaim>,
  "begin"
> & { begin: () => Promise<boolean | SurfaceOutboxBegun> };

export type RowDeliveryDeps = {
  slack: Pick<
    SlackBotSender,
    | "postMessage"
    | "postEphemeral"
    | "userImage"
    | "editMessage"
    | "deleteMessage"
    | "addReaction"
    | "postFiles"
  > &
    Partial<SlackDirectMessageApi>;
  /** Null when the app has no readable token: the row waits, unsent. */
  botToken: (workspaceId: string, slackAppId: string) => Promise<string | null>;
  consoleOrigin: string | null;
  /** The line under a reply or a question, read before each send. */
  foot?: SlackPostFootReader;
  /** Told of the Slack references a row's text lost to its scope. */
  logger?: Pick<SlackInboxLogger, "warn">;
};

/** The row settle each outcome stands for, and back: one to one. */
function outcomeOf(settle: SurfaceOutboxSettle): DeliveryOutcome {
  switch (settle.status) {
    case "sent":
      return { kind: "sent", ref: settle.slackTs };
    case "pending":
      return {
        kind: "retry",
        code: settle.errorCode,
        retryAfterMs: settle.retryInMs,
      };
    case "failed":
      return settle.retryInMs === undefined
        ? { kind: "failed", code: settle.errorCode }
        : {
            kind: "failed",
            code: settle.errorCode,
            retryAfterMs: settle.retryInMs,
          };
    case "uncertain":
      return { kind: "uncertain", code: settle.errorCode };
  }
}

// Why Slack took no edit: the post is gone, or still there and frozen.
const editRefusal = (response: SlackSendResponse) => {
  const error =
    typeof response.body === "object" && response.body !== null
      ? (response.body as { error?: unknown }).error
      : undefined;
  if (error === "message_not_found") return "gone";
  if (error === "cant_update_message" || error === "edit_window_closed") {
    return "frozen";
  }
  return null;
};

// Slack took nothing: it refused the blocks themselves.
const blocksRefused = (response: SlackSendResponse) => {
  const error =
    typeof response.body === "object" && response.body !== null
      ? (response.body as { error?: unknown }).error
      : undefined;
  return error === "invalid_blocks" || error === "msg_blocks_too_long";
};

// Nothing but formatting marks left: Slack would show an empty message.
const isBlank = (text: string) => /^[\s*_~`>#|-]*$/.test(text);

/** Whether Slack would show nothing of a text that says something. */
export const slackShowsNothing = (text: string, guard: SlackTextGuard) =>
  !isBlank(text) && isBlank(slackOutboxText({ text: guard(text) }, guard));

/**
 * The row with its secrets hidden and the one guard its text goes through: on
 * its Markdown here, and again on the text Slack reads once rendered (the
 * render can join pieces), every way it goes out after.
 */
async function guardedRow(
  unmasked: Pick<SurfaceOutboxClaim, "kind" | "channelId" | "body"> & {
    conversationScope?: SurfaceOutboxClaim["conversationScope"];
  },
) {
  const row = await checkedAside(() =>
    slackMaskedRow({
      ...unmasked,
      body: slackRoutineProposalBody(unmasked.body),
    }),
  );
  const { guard: rowGuard, dropped } = slackOutboxGuard({
    ...row,
    conversationScope: row.conversationScope ?? null,
  });
  // A text the guard emptied still says the answer is done; one that was
  // only marks to begin with goes as it was.
  let changed = false;
  const guard = (text: string) => {
    const kept = rowGuard(text);
    if (kept !== text) changed = true;
    return kept;
  };
  const emptied = (text: string) => changed && isBlank(text);
  const empty = slackLineText(
    row.body.locale ?? DEFAULT_USER_LOCALE,
    "answer.empty",
    {},
  );
  const orEmpty = (body: SurfaceOutboxBody, text: string) =>
    emptied(text)
      ? asWerftNotice({ ...body, text: empty, tells: "answer.empty" })
      : null;
  const { text, tail } = row.body;
  // Cut before the guard, whose time grows with what it reads.
  const source = slackGuardSource(text, tail);
  const kept = row.body.blocks === undefined ? guard(source) : null;
  // What is left may fit a post once rendered: nothing else would say then
  // that it is not all.
  const trimmed = source !== text;
  const told = (kept: string) =>
    trimmed ? withCutLine(kept, slackCutLine(row.body), tail) : kept;
  return {
    guard,
    dropped,
    trimmed,
    body:
      kept === null
        ? row.body
        : (orEmpty(row.body, kept) ?? { ...row.body, text: told(kept) }),
    /** The body as it goes out, its line and the text that carries both. */
    words(
      kind: SurfaceOutboxClaim["kind"],
      said: SurfaceOutboxBody,
      aiLabel?: SurfaceAiLabel,
    ) {
      const quote = said.tells === undefined ? said.foot?.quote : undefined;
      const body =
        quote === undefined
          ? said
          : { ...said, text: `> ${quote}\n\n${said.text}` };
      const foot = slackOutboxFoot(body, guard);
      const reserve = slackAiLabelSuffix(
        body.locale,
        slackOutboxAiLabel({ kind, body }, aiLabel),
        foot,
      ).length;
      const rendered =
        // A card's text is escaped already, whoever sees it.
        (kind === "input_notice" || kind === "notice") &&
        body.blocks !== undefined
          ? body.text
          : slackOutboxText(body, guard, reserve);
      const shown = orEmpty(body, rendered) ?? body;
      const label = slackOutboxAiLabel({ kind, body: shown }, aiLabel);
      const suffix = slackAiLabelSuffix(body.locale, label, foot);
      const answer =
        shown === body
          ? rendered
          : slackOutboxText(shown, guard, suffix.length);
      return { shown, label, text: answer + suffix };
    },
  };
}

/** A reply whose words give way to Werft's own notice, as escaped mrkdwn. */
export function slackReplyInstead({ tells, text }: SlackSaid): {
  text: string;
  blocks: unknown[];
} {
  return { text, blocks: slackWerftSaid(tells, text) ?? [] };
}

/** A sent post as it is drawn again, with the line it should carry now. */
export async function slackPostAgain(
  row: Pick<SurfaceOutboxClaim, "kind" | "channelId" | "body"> & {
    conversationScope?: SurfaceOutboxClaim["conversationScope"];
  },
  foot: SurfaceOutboxBody["foot"] | null,
  aiLabel: SurfaceAiLabel | undefined,
): Promise<{ text: string; blocks: unknown[]; guard: SlackTextGuard }> {
  const guarded = await guardedRow(row);
  const { foot: _, ...said } = guarded.body;
  const linked =
    foot?.link && !guarded.trimmed
      ? { ...said, link_when_cut: true as const }
      : said;
  const { shown, label, text } = guarded.words(
    row.kind,
    foot == null ? linked : { ...linked, foot },
    aiLabel,
  );
  const drawn = slackOutboxPresentation(
    { kind: row.kind, body: shown },
    guarded.guard,
    label,
  );
  return {
    text,
    blocks: drawn.kind === "blocks" ? drawn.blocks : [],
    guard: guarded.guard,
  };
}

export function createRowDelivery(deps: RowDeliveryDeps): RowDelivery {
  // An instruction goes under its sender's name and profile image. An app
  // installed before chat:write.customize may be refused the name; Slack
  // posted nothing then, so it goes once more as the app.
  // Read before begin, so a slow users.info spends no send lease.
  const senderImage = (botToken: string, claim: SurfaceOutboxClaim) =>
    (claim.kind !== "instruction" && claim.kind !== "input_mirror") ||
    claim.body.sender?.slack_user_id === undefined
      ? Promise.resolve(null)
      : deps.slack
          .userImage(botToken, claim.body.sender.slack_user_id)
          .catch(() => null);
  // A row for a person goes in the app's own DM with them: under a name, a post
  // to a user id lands in Slack's DM with them instead. The row keeps the user
  // id, so each try opens the DM again, which posts nothing. One the app may
  // not open (no `im:write`), or Slack did not, is posted to the user id.
  const placeOf = async (botToken: string, claim: SurfaceOutboxClaim) => {
    const { id, kind } = claim;
    const channelId =
      claim.body.by_dm === true && claim.surfaceUserId !== null
        ? claim.surfaceUserId
        : claim.channelId;
    if (!/^[UW]/.test(channelId) || deps.slack.openDirectMessage === undefined)
      return channelId;
    try {
      return await deps.slack.openDirectMessage(botToken, channelId);
    } catch (error) {
      const code = error instanceof SlackApiError ? error.code : null;
      if (code !== "missing_scope") {
        deps.logger?.warn("Slack DM not opened; posted to the user id", {
          id,
          kind,
          error_code: code,
        });
      }
      return channelId;
    }
  };
  // Read before begin as well; a post goes without the line rather than wait.
  const footOf = async (botToken: string, claim: SurfaceOutboxClaim) => {
    if (claim.kind !== "reply" && claim.kind !== "input_notice") return null;
    const { id, channelId, body } = claim;
    return (
      (await deps
        .foot?.({ id, channelId, locale: body.locale }, botToken)
        .catch(() => null)) ?? null
    );
  };
  const postMessage = async (
    botToken: string,
    claim: SurfaceOutboxClaim,
    text: string,
    iconUrl: string | null,
    guard: SlackTextGuard,
    postedAs: (SurfaceOutboxPostedAs & { alsoInTalk?: true }) | null,
    label: SurfaceAiLabel | undefined,
    channelId = claim.channelId,
  ) => {
    const target = {
      channelId,
      threadTs: claim.threadTs,
      text,
      ...(postedAs?.alsoInTalk && { broadcast: true as const }),
    };
    const presentation = slackOutboxPresentation(claim, guard, label);
    if (presentation.kind !== "instruction") {
      // Under its sender's name, a task's row under its title too.
      const post = slackNamedPost(
        (input: Parameters<SlackBotSender["postMessage"]>[1]) =>
          deps.slack.postMessage(botToken, input),
        slackPostSender(surfaceOutboxFrom(claim), postedAs, claim.body.locale),
      );
      if (presentation.kind === "text") return post(target);
      let response = await post({ ...target, blocks: presentation.blocks });
      if (presentation.simpler !== undefined && blocksRefused(response)) {
        response = await post({ ...target, blocks: presentation.simpler });
      }
      if (!presentation.fallback) return response;
      // Slack posted nothing when it refused the blocks (an app or workspace
      // without table support); the same reply goes once more as plain text.
      return blocksRefused(response) ? post(target) : response;
    }
    const { sender } = presentation;
    // A mirror's post names its request, so the post Slack sends back can.
    const metadata =
      claim.kind === "input_mirror" && claim.correlationId != null
        ? {
            metadata: {
              event_type: SLACK_INPUT_MIRROR_EVENT_TYPE,
              event_payload: { correlation_id: claim.correlationId },
            },
          }
        : {};
    const response = await deps.slack.postMessage(botToken, {
      ...target,
      ...metadata,
      personsWords: true,
      username: sender.username,
      ...(iconUrl === null ? {} : { iconUrl }),
    });
    if (!missingScope(response)) return response;
    // Posted as the app, the sender's name moves into the text; a row queued
    // before the name left the text has it there already.
    return deps.slack.postMessage(botToken, {
      ...target,
      ...metadata,
      personsWords: true,
      text: slackInstructionFallbackText(
        claim.body,
        text,
        sender.username,
        guard,
      ),
    });
  };

  // A progress update edits the post the last one left. A post Slack lost
  // goes up again once, its ts the message's from then on; the next loss
  // stops the message, as does a post Slack keeps but takes no edit of.
  const editProgress = async (
    botToken: string,
    claim: SurfaceOutboxClaim,
    text: string,
    guard: SlackTextGuard,
    postedAs: SurfaceOutboxPostedAs,
    progress: { ts: string; reposted: boolean },
    label: SurfaceAiLabel | undefined,
    // Told when the edit gives way to a new post.
    reposting: () => void,
  ): Promise<SlackSendResponse | "stopped"> => {
    const { editMessage } = deps.slack;
    if (editMessage === undefined) return "stopped";
    const presentation = slackOutboxPresentation(claim, guard, label);
    const edit = (blocks: unknown[] | undefined) =>
      editMessage.call(deps.slack, botToken, {
        channelId: claim.channelId,
        ts: progress.ts,
        text,
        ...(blocks === undefined ? {} : { blocks }),
      });
    // An empty list takes an earlier update's blocks off a labelled post, and
    // off a line of handed-on work, which may show words no longer to be read.
    const textOnly =
      label === undefined &&
      claim.body.progress === undefined &&
      claim.kind !== "handoff_line"
        ? undefined
        : [];
    let edited = await edit(
      presentation.kind === "blocks" ? presentation.blocks : textOnly,
    );
    if (
      presentation.kind === "blocks" &&
      presentation.simpler !== undefined &&
      blocksRefused(edited)
    ) {
      edited = await edit(presentation.simpler);
    }
    if (
      presentation.kind === "blocks" &&
      presentation.fallback &&
      blocksRefused(edited)
    ) {
      edited = await edit(textOnly);
    }
    const refused = editRefusal(edited);
    if (refused === null) return edited;
    // A line of handed-on work may show words, which go into a post known to
    // stand alone: one that Slack lost is not put up again.
    if (
      refused === "frozen" ||
      progress.reposted ||
      claim.kind === "handoff_line"
    ) {
      return "stopped";
    }
    reposting();
    return postMessage(botToken, claim, text, null, guard, postedAs, label);
  };

  // A row only its reader sees.
  const postEphemeral = async (
    botToken: string,
    claim: SurfaceOutboxClaim,
    userId: string,
    text: string,
    guard: SlackTextGuard,
    postedAs: SurfaceOutboxPostedAs | null,
    label: SurfaceAiLabel | undefined,
  ) => {
    const post = slackNamedPost(
      (input: Parameters<SlackBotSender["postEphemeral"]>[1]) =>
        deps.slack.postEphemeral(botToken, input),
      slackPostSender(surfaceOutboxFrom(claim), postedAs, claim.body.locale),
    );
    const target = {
      channelId: claim.channelId,
      userId,
      // "" is the channel itself; a post Slack falls back to keeps the thread.
      threadTs: claim.body.alone_in_channel === true ? "" : claim.threadTs,
      text,
    };
    const presentation = slackOutboxPresentation(claim, guard, label);
    if (presentation.kind !== "blocks") return post(target);
    const response = await post({ ...target, blocks: presentation.blocks });
    return blocksRefused(response) ? post(target) : response;
  };

  // A reaction is the same however often it is asked for: Slack answers
  // `already_reacted` to one it holds, so a call with no readable answer is
  // asked again rather than left uncertain. `missing_scope` (an install from
  // before `reactions:write`) ends the row, as any error no retry clears.
  const react = async (
    botToken: string,
    claim: SurfaceOutboxClaim,
    attempts: number,
  ): Promise<DeliveryOutcome> => {
    const again = (code: string): DeliveryOutcome =>
      attempts >= SLACK_SEND_MAX_ATTEMPTS
        ? { kind: "failed", code }
        : {
            kind: "retry",
            code,
            retryAfterMs: slackInboundBackoffMs(attempts),
          };
    if (deps.slack.addReaction === undefined) {
      return { kind: "failed", code: "unsupported" };
    }
    let response: SlackSendResponse;
    try {
      response = await deps.slack.addReaction(botToken, {
        channelId: claim.channelId,
        ts: claim.threadTs,
        name: SLACK_REACTION_NAME,
      });
    } catch (error) {
      return again(error instanceof SlackApiError ? error.code : "send_threw");
    }
    const body = response.body as { ok?: unknown; error?: unknown } | null;
    // A 2xx or 5xx with no readable answer; a 429's Retry-After is the
    // classifier's to honour.
    if (
      body === null &&
      (response.httpStatus < 300 || response.httpStatus >= 500)
    ) {
      return again(`http_${response.httpStatus}`);
    }
    if (body?.ok === true || body?.error === "already_reacted") {
      return { kind: "sent", ref: claim.threadTs };
    }
    return outcomeOf(slackOutboxSettleFor(attempts, response));
  };

  // Shows files Slack holds unseen, in one post. The call is made once: asked
  // again it could show them twice, so only a refusal for the rate limit is,
  // and an answer that leaves doubt is `uncertain`. Slack names no post in its
  // answer, so the row keeps its thread's, as a reaction's does.
  const postFiles = async (
    botToken: string,
    claim: SurfaceOutboxClaim,
    attempts: number,
  ): Promise<DeliveryOutcome> => {
    if (deps.slack.postFiles === undefined) {
      return { kind: "failed", code: "unsupported" };
    }
    let response: SlackSendResponse;
    try {
      response = await deps.slack.postFiles(botToken, {
        channelId: claim.channelId,
        threadTs: claim.threadTs,
        files: claim.body.files ?? [],
      });
    } catch (error) {
      return {
        kind: "uncertain",
        code: error instanceof SlackApiError ? error.code : "send_threw",
      };
    }
    const body = response.body as { ok?: unknown; error?: unknown } | null;
    if (body?.ok === true) return { kind: "sent", ref: claim.threadTs };
    if (response.httpStatus === 429 || body?.error === "ratelimited") {
      return outcomeOf(slackOutboxSettleFor(attempts, response));
    }
    const code =
      typeof body?.error === "string"
        ? body.error
        : `http_${response.httpStatus}`;
    const refused =
      response.httpStatus < 500 &&
      (body === null
        ? response.httpStatus >= 400
        : body.ok === false && !IN_DOUBT.has(code));
    return { kind: refused ? "failed" : "uncertain", code };
  };

  const deliver = async (input: RowDeliveryInput): Promise<DeliveryOutcome> => {
    const { row, attempts } = input;
    const {
      guard,
      dropped,
      trimmed,
      body: said,
      words,
    } = await guardedRow(row);
    let claim = { ...row, body: said };
    const logDropped = () => {
      if (dropped.size === 0) return;
      deps.logger?.warn(
        "Slack send dropped references outside its conversation",
        {
          id: claim.id,
          kind: claim.kind,
          channel_id: claim.channelId,
          session_id: claim.sessionId,
          dropped: [...dropped],
        },
      );
    };
    // Before the token and any Slack call: such a row never goes out.
    if (slackOutboxChannelRefused(claim)) {
      return { kind: "failed", code: SLACK_USER_CHANNEL_CODE };
    }
    // Nor does a row that would stand at the top of a DM, however written.
    if (slackOutboxDmThreadRefused(claim)) {
      return { kind: "failed", code: SLACK_DM_THREAD_REQUIRED_CODE };
    }
    // A post is its own words or nothing: none stand in for them.
    if (
      claim.kind === "thread_post" &&
      slackShowsNothing(row.body.text, guard)
    ) {
      return { kind: "failed", code: "empty_text" };
    }
    let botToken: string | null;
    try {
      botToken = await deps.botToken(claim.workspaceId, claim.appId);
    } catch {
      botToken = null;
    }
    if (botToken === null) {
      return attempts >= SLACK_SEND_MAX_ATTEMPTS
        ? { kind: "failed", code: "no_bot_token" }
        : {
            kind: "retry",
            code: "no_bot_token",
            retryAfterMs: slackInboundBackoffMs(attempts),
          };
    }
    const iconUrl = await senderImage(botToken, claim);
    const under = await footOf(botToken, claim);
    const foot = under?.foot ?? slackDmFoot(claim);
    const place = await placeOf(botToken, claim);
    const begun = await input.begin();
    if (begun === false) return { kind: "lease_lost" };
    const postedAs =
      begun === true
        ? null
        : claim.kind === "approval_dm"
          ? // The work's title is told where the work is, not here.
            { ...begun, taskTitle: null }
          : begun;
    if (postedAs?.text !== undefined) {
      claim = { ...claim, body: { ...claim.body, text: postedAs.text } };
    }
    if (claim.kind === "reaction") return react(botToken, claim, attempts);
    if (claim.kind === "file_post") {
      return postFiles(botToken, claim, attempts);
    }

    // A card's text is its own, escaped and linked already.
    // A model notice links the session, where the fix is made; so does a line
    // that asks for what is done there. An approval wait links it too, where
    // the request is answered, and an agent owner's line, where the level it
    // ran at is told.
    const linkedSession =
      claim.kind === "agent_admin_dm"
        ? (claim.body.session_id ?? null)
        : claim.sessionId;
    const modelLink =
      (claim.kind === "model_notice" ||
        claim.kind === "approval_dm" ||
        claim.kind === "agent_admin_dm" ||
        (claim.body.tells !== undefined &&
          slackNoticeOpensSession(claim.body.tells)) ||
        claim.dedupeKey.startsWith(APPROVAL_WAIT_DEDUPE_PREFIX)) &&
      linkedSession !== null
        ? sessionUrl(deps.consoleOrigin, linkedSession)
        : undefined;
    // [Open settings] on the Docker notice, to the agent the button blocks; a
    // guest pause's line opens where the channel is turned on again.
    const { docker_agent_id: dockerAgent, channels_agent_id: channelsAgent } =
      claim.body;
    const settingsAgent = dockerAgent ?? channelsAgent;
    const { connects } = claim.body;
    const link =
      connects !== undefined && deps.consoleOrigin !== null
        ? new URL(
            connectPathOf(connects.account, claim.agentId, connects.server),
            deps.consoleOrigin,
          ).toString()
        : settingsAgent !== undefined && deps.consoleOrigin !== null
          ? new URL(
              `/agents/${settingsAgent}?tab=${dockerAgent === undefined ? "slack" : "runtime"}`,
              deps.consoleOrigin,
            ).toString()
          : modelLink;
    const body = {
      ...withNoticeOrigin(claim.body, deps.consoleOrigin),
      ...(link === undefined ? {} : { link_url: link }),
      ...(foot === null ? {} : { foot }),
    };
    // The progress message leads on from there; all of a cut answer is there.
    if (claim.kind === "reply" && foot?.link && !trimmed) {
      body.link_when_cut = true;
    }
    // The text: the notification, and the post when blocks cannot carry it.
    const instead =
      under?.instead === undefined ? null : slackReplyInstead(under.instead);
    const { shown, label, text } =
      instead === null
        ? words(claim.kind, body, postedAs?.aiLabel)
        : { shown: instead, label: undefined, text: instead.text };
    // The row as it goes out, so its blocks hold what its text does.
    const byDm = claim.body.by_dm === true;
    const going = {
      ...claim,
      body: shown,
      // The thread is the channel's, not the DM's.
      ...(byDm ? { threadTs: "" } : {}),
    };
    // Whether the call Slack answered was chat.update: its rate limit is
    // the install's, a post's the channel's.
    let edited = false;
    const send = async () => {
      const progress = postedAs?.progress;
      if (claim.kind === "notice" && claim.surfaceUserId !== null && !byDm) {
        const alone = await postEphemeral(
          botToken,
          going,
          claim.surfaceUserId,
          text,
          guard,
          postedAs,
          label,
        );
        // Refused for good, or its person is one Slack shows no ephemeral
        // to: the line goes to the thread, where it can still be read.
        const settled = slackOutboxSettleFor(attempts, alone);
        return claim.body.thread_if_refused === true &&
          (settled.status === "failed" ||
            (settled.status === "pending" &&
              SLACK_EPHEMERAL_UNREACHABLE.has(settled.errorCode)))
          ? postMessage(botToken, going, text, iconUrl, guard, postedAs, label)
          : alone;
      }
      if (postedAs !== null && progress?.ts != null) {
        edited = true;
        return editProgress(
          botToken,
          going,
          text,
          guard,
          postedAs,
          { ts: progress.ts, reposted: progress.reposted },
          label,
          () => {
            edited = false;
          },
        );
      }
      return postMessage(
        botToken,
        going,
        text,
        iconUrl,
        guard,
        postedAs,
        label,
        place,
      );
    };
    try {
      const response = await send();
      logDropped();
      if (response === "stopped") {
        return { kind: "failed", code: SURFACE_PROGRESS_STOPPED_CODE };
      }
      const settle = slackOutboxSettleFor(
        attempts,
        response,
        claim.progressKey != null,
      );
      return outcomeOf(
        edited &&
          settle.status === "pending" &&
          settle.errorCode === SURFACE_RATE_LIMITED_CODE
          ? { ...settle, errorCode: SURFACE_EDIT_RATE_LIMITED_CODE }
          : settle,
      );
    } catch (error) {
      logDropped();
      // No answer came: the request may have reached Slack.
      return {
        kind: "uncertain",
        code: error instanceof SlackApiError ? error.code : "send_threw",
      };
    }
  };

  return {
    notifiable: { notify: deliver },
    approvable: { requestDecision: deliver },
    direct: deliver,
  };
}
