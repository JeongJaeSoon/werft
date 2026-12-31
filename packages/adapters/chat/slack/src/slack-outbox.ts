import {
  DEFAULT_USER_LOCALE,
  lookAroundUnreadNotice,
  type SlackSaid,
  slackNoticeSaid,
} from "@werft-ai/contracts";
import type {
  ChannelReadGate,
  DeliveryOutcome,
  HandoffLineChannel,
  HandoffLineStore,
  SharedChannelUse,
  SurfaceOutboxBody,
  SurfaceOutboxCards,
  SurfaceOutboxClaim,
  SurfaceOutboxDelivery,
  SurfaceOutboxDue,
  SurfaceOutboxKind,
  SurfaceOutboxLost,
  SurfaceOutboxSettle,
  SurfaceOutboxWriter,
  SurfacePostRemovalStore,
} from "@werft-ai/platform";
import {
  CHANNEL_READ_WITHHELD_REASON,
  CHANNEL_SHARED_CODE,
  CODE_CHANNEL_AUDIENCE_CODE,
  LOOK_AROUND_CHANNEL_SHARED_CODE,
  LOOK_AROUND_SHARING_UNCONFIRMED_CODE,
  OUTSIDERS_PRESENT_CODE,
  OUTSIDERS_UNCONFIRMED_CODE,
  POST_UNREVIEWED_CODE,
  SURFACE_OUTBOX_KIND_TABLE,
  SURFACE_ROW_ERROR_CODE,
  type SurfaceChannelLifecycle,
  surfaceOutboxLook,
  surfaceToldKey,
} from "@werft-ai/platform";
import { publicChannelsOf } from "./channel-read-audience.ts";
import type { RowDelivery, RowDeliveryInput } from "./outbox-delivery.ts";
import { createSlackApprovalCalls } from "./slack-approval-calls.ts";
import { enqueueSlackBudgetNotices } from "./slack-budget-notice.ts";
import {
  SLACK_CARD_SETTLE_TIMING,
  settleSlackCards,
} from "./slack-card-settle.ts";
import { enqueueSlackChannelNotices } from "./slack-channel-notice.ts";
import {
  type CodeChannelGate,
  tellCodeChannelHeld,
} from "./slack-code-channel-gate.ts";
import type {
  SlackBotApi,
  SlackBotSender,
  SlackDirectMessageApi,
} from "./slack-config-api.ts";
import {
  behindHeldPost,
  createSlackEnqueueErrors,
  type SlackEnqueueErrors,
  slackEnqueueEach,
} from "./slack-enqueue-each.ts";
import { slackHandoffLines } from "./slack-handoff-outbox.ts";
import { type SlackInboxLogger, slackInboundBackoffMs } from "./slack-inbox.ts";
import {
  createSlackMayTell,
  placeSharing,
  type SlackMayTellDeps,
} from "./slack-may-tell.ts";
import {
  enqueueSlackAfterTurnReplies,
  enqueueSlackInputMirrors,
  enqueueSlackInstructions,
  enqueueSlackLateStarts,
  enqueueSlackProgress,
  enqueueSlackPrompts,
  enqueueSlackTurnAnswers,
  enqueueSlackWorkReports,
  type SlackDmOpenWait,
} from "./slack-outbox-enqueue.ts";
import { SLACK_OUTBOX_MESSAGES, sessionUrl } from "./slack-outbox-render.ts";
import { enqueueSlackOwnerPrompts } from "./slack-owner-prompts.ts";
import type { SlackPostFootReader } from "./slack-post-foot.ts";
import { takeDownSlackPosts } from "./slack-post-removals.ts";
import { escapeMrkdwn } from "./slack-prompts.ts";
import {
  faultOf,
  orderedThread,
  rowErrorWaitMs,
  SLACK_ROW_ERROR_MAX_MS,
} from "./slack-row-errors.ts";
import type { SlackCompanyRules } from "./slack-secret-mask.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";
import {
  reconcileSlackThreadStatuses,
  writeSlackThreadStatuses,
} from "./slack-session-status.ts";
import { slackFactsForMembers } from "./slack-turn-facts.ts";

/** The row settle a delivery ends in; `lease_lost` settles nothing. */
function settleOf(
  outcome: Exclude<DeliveryOutcome, { kind: "lease_lost" }>,
): SurfaceOutboxSettle {
  switch (outcome.kind) {
    case "sent":
      return { status: "sent", slackTs: outcome.ref };
    case "retry":
      return {
        status: "pending",
        errorCode: outcome.code,
        retryInMs: outcome.retryAfterMs,
      };
    case "failed":
      return outcome.retryAfterMs === undefined
        ? { status: "failed", errorCode: outcome.code }
        : {
            status: "failed",
            errorCode: outcome.code,
            retryInMs: outcome.retryAfterMs,
          };
    case "uncertain":
      return { status: "uncertain", errorCode: outcome.code };
  }
}

export type SlackOutboxDrain = {
  enqueued: number;
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
  uncertain: number;
  lost: number;
  /** Rows never sent: a source was deleted in Slack before the send. */
  voided: number;
  /** Rows held back unsent by a rate limit another row's send ran into. */
  deferred: number;
  /** Thread statuses sent. */
  statuses: number;
  /** Posted cards redrawn. */
  cards: number;
  /**
   * Web input mirrors that opened a thread a reply had already made a topic
   * of; the input took the post as its alias, its topic stayed unplaced.
   */
  topicAliasTaken: number;
  /**
   * Rows held for a web input's thread past `inputHoldMs`, closed unsent;
   * the input reads `unconfirmed`.
   */
  heldClosed: number;
  /** Links of closed sessions closed, their last report in. */
  linksClosed: number;
};

/** How long a row waits for its web input's Slack post before it closes. */
export const SLACK_INPUT_HOLD_MS = 60 * 60_000;

/** What tells who reads the channel a body goes to. */
type RowForReaders = Pick<
  SurfaceOutboxClaim,
  "workspaceId" | "agentId" | "appId" | "installationId" | "channelId" | "body"
>;

const saysToMembers = (body: SurfaceOutboxBody) =>
  body.for_members !== undefined ||
  body.routine_proposal?.members_only === true ||
  body.foot?.for_members !== undefined ||
  body.facts?.some((fact) => fact.for_members !== undefined) === true ||
  body.routine_proposal?.sources?.some(
    (source) => "unread" in source && source.unread !== undefined,
  ) === true;

/** The body with what it says to members alone in place of what it says to all. */
function bodyForMembers(body: SurfaceOutboxBody): SurfaceOutboxBody {
  const { for_members, foot, ...rest } = body;
  const said = {
    ...rest,
    ...(rest.routine_proposal && {
      routine_proposal: { ...rest.routine_proposal, says_why: true as const },
    }),
    ...(foot && {
      foot: {
        text: foot.for_members ?? foot.text,
        ...(foot.link && { link: foot.link }),
        ...(foot.web && { web: foot.web }),
      },
    }),
  };
  const { facts } = rest;
  if (facts !== undefined) {
    const { tail: _, ...apart } = said;
    return { ...apart, ...slackFactsForMembers({ ...rest, facts }) };
  }
  if (for_members === undefined) return said;
  return rest.tail === undefined
    ? { ...said, text: for_members }
    : {
        ...said,
        text: rest.text.slice(0, -rest.tail.length) + for_members,
        tail: for_members,
      };
}

/** How long one pass's posts wait, in all, to be told who reads a channel. */
export const SLACK_MEMBERS_WAIT_MS = 5_000;
// Past that, long enough for the store to say what it already knows.
const SLACK_MEMBERS_KNOWN_MS = 250;
// A channel not told to be read by members alone is not asked about for this
// long.
const SLACK_MEMBERS_UNTOLD_HOLD_MS = 60_000;

/** What posting a row is, in a channel others share, where it is not a `call`. */
const POSTS_AS: Partial<Record<SurfaceOutboxKind, SharedChannelUse>> = {
  file_post: "files",
  thread_post: "own_account",
  budget_notice: "recall",
  look_around_post: "listen",
  look_around_proposal: "listen",
};

/** How far a claimed row came: its send begun, or its row settled. */
type SendStep = "claimed" | "begun" | "settled";

/**
 * One outbox pass of the `slack` role: rows whose send outlived its lease
 * become `uncertain` (a lost reply gets a notice saying so), unanswered
 * turns are enqueued, then due rows are sent and thread statuses written,
 * in the order `statusesFirst` picks, until none is left or `deadline`
 * passes. Each row starts before its step's deadline, so a step overruns
 * it by at most one row's calls. A row is `sending` only while its request is in
 * flight, so nothing Slack may already hold is sent twice.
 */
export async function drainSlackOutbox(
  deps: SlackMayTellDeps & {
    outbox: SurfaceOutboxDelivery &
      SurfaceOutboxDue &
      SurfaceOutboxWriter &
      Pick<SurfaceOutboxCards, "cards">;
    slack: Pick<
      SlackBotApi,
      "setStatus" | "updateMessage" | "removeMessage" | "channelPlace"
    > &
      SlackBotSender &
      SlackDirectMessageApi;
    /** Null without a master key: rows wait, unsent. */
    botToken:
      | ((workspaceId: string, slackAppId: string) => Promise<string | null>)
      | null;
    /** For cards alone; see `settleSlackCards`. */
    cardToken?: Parameters<typeof settleSlackCards>[0]["cardToken"];
    /** How a claimed row reaches the channel; see `createRowDelivery`. */
    delivery: RowDelivery;
    /** The line under a sent reply, to draw it again; see `RowDeliveryDeps`. */
    foot?: SlackPostFootReader;
    /** For the cards drawn again; `delivery` has its own. */
    company?: SlackCompanyRules;
    /** Told when Slack no longer finds a channel a row was sent to. */
    bindings?: Pick<SurfaceChannelLifecycle, "channelNotFound">;
    /**
     * Whether the person a `finish_dm` row is for may read the channel its work
     * was asked in. Without it that is never known, and the row waits.
     */
    mayReadFinished?: (
      row: SurfaceOutboxClaim,
    ) => Promise<"yes" | "no" | "unknown">;
    /**
     * Channels not told to be read by members alone, each with when to ask again.
     * The role's, kept across passes; without it, this pass's alone.
     */
    readersUntold?: Map<string, number>;
    /** Defaults to `SLACK_MEMBERS_WAIT_MS`. */
    membersWaitMs?: number;
    /** Who may read the words of work moved to a code channel, as they go. */
    codeChannels?: CodeChannelGate | undefined;
    /** The lines threads have for handed-on work; absent, none is written. */
    handoffLines?: HandoffLineStore;
    /** The notices of emptied sessions; absent, none is taken down. */
    removals?: SurfacePostRemovalStore;
    /**
     * Whether an error says the store is away for every row, not one: the pass
     * then ends on it. Without it every error is its row's own.
     */
    storeDown?: (error: unknown) => boolean;
    logger: SlackInboxLogger;
    consoleOrigin: string | null;
    batchSize: number;
    leaseMs: number;
    deadline: number;
    /** Sends what is queued already, judged as ever, and does nothing else. */
    queuedOnly?: boolean;
    /** Statuses in the first third, then posts; otherwise posts in the first two thirds, then statuses. */
    statusesFirst?: boolean;
    /**
     * Defaults to `SLACK_INPUT_HOLD_MS`. Null while its setting cannot be
     * read: held rows stay held, none closed on a time nobody chose.
     */
    inputHoldMs?: number | null;
    /** The role's, kept across passes; without it, this pass's alone. */
    dmOpenWait?: SlackDmOpenWait;
    /** The same, so a post that throws as it is queued is timed over passes. */
    enqueueErrors?: SlackEnqueueErrors;
    /**
     * Closes the links of closed sessions once their last report is in, so the
     * thread's next mention opens a new link. Off (or absent), only those a
     * person ended close; the slack role sets it as the console's
     * `slack_close_links` says, each pass.
     */
    closeLinks?: boolean;
    now?: () => number;
  },
): Promise<SlackOutboxDrain> {
  const now = deps.now ?? Date.now;
  const started = now();
  const drain: SlackOutboxDrain = {
    enqueued: 0,
    claimed: 0,
    sent: 0,
    retried: 0,
    failed: 0,
    uncertain: 0,
    lost: 0,
    voided: 0,
    deferred: 0,
    statuses: 0,
    cards: 0,
    topicAliasTaken: 0,
    heldClosed: 0,
    linksClosed: 0,
  };
  // What a row's thread is told of it, once.
  const tellThread = (
    row: SurfaceOutboxLost,
    dedupeKey: string,
    body: Omit<SurfaceOutboxBody, "from" | "tells"> & SlackSaid,
  ) =>
    deps.outbox.enqueue({
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      appId: row.appId,
      installationId: row.installationId,
      kind: "failure_notice",
      channelId: row.channelId,
      threadTs: row.threadTs,
      surfaceUserId: null,
      sessionId: row.sessionId,
      sessionLinkId: row.sessionLinkId,
      body,
      dedupeKey,
      sources: row.sources ?? null,
      sourcesTurn: row.sourcesTurn ?? null,
    });
  // A reply Slack may or may not hold, or will never: the thread hears so.
  const noticeUncertain = async (row: SurfaceOutboxLost) => {
    if (row.kind !== "reply" || row.sessionId === null) return;
    const link_url = sessionUrl(deps.consoleOrigin, row.sessionId);
    const locale = row.body.locale ?? DEFAULT_USER_LOCALE;
    await tellThread(row, `uncertain:${row.id}`, {
      tells: "answer.unconfirmed",
      text: SLACK_OUTBOX_MESSAGES[locale].uncertain,
      locale,
      ...(link_url === undefined ? {} : { link_url }),
    });
  };
  // An answer given up on, to whoever waits for it. A bot that called is not
  // told: it would call again.
  const noticeGivenUp = async (row: SurfaceOutboxClaim) => {
    if (
      row.kind !== "conversation_reply" ||
      !row.personAsked ||
      surfaceOutboxLook(row) === "notice"
    ) {
      return noticeUncertain(row);
    }
    const locale = row.body.locale ?? DEFAULT_USER_LOCALE;
    await tellThread(row, `given_up:${row.id}`, {
      ...slackNoticeSaid(locale, { message: "mentionFailed" }),
      locale,
    });
  };
  const approvalCalls = createSlackApprovalCalls({
    members: deps.members,
    outbox: deps.outbox,
    slack: deps.slack,
    botToken: async (...app) => (await deps.botToken?.(...app)) ?? null,
  });
  // What could not be told now is asked again, and given up after the last try.
  const untold = (input: RowDeliveryInput, code: string): DeliveryOutcome =>
    input.attempts >= SLACK_SEND_MAX_ATTEMPTS
      ? { kind: "failed", code }
      : {
          kind: "retry",
          code,
          retryAfterMs: slackInboundBackoffMs(input.attempts),
        };
  // What a channel another organization shares does not take, as of this try;
  // null lets the row go. A line only the person who called sees always goes.
  const sharedHeld = async (
    input: RowDeliveryInput,
  ): Promise<DeliveryOutcome | null> => {
    const { kind, surfaceUserId } = input.row;
    if (kind === "notice" && surfaceUserId !== null) return null;
    const use = POSTS_AS[kind] ?? "call";
    const sharing = await placeSharing(deps, input.row, use);
    if (sharing === "internal") return null;
    if (sharing === null) {
      return untold(input, LOOK_AROUND_SHARING_UNCONFIRMED_CODE);
    }
    return {
      kind: "failed",
      code:
        use === "listen"
          ? LOOK_AROUND_CHANNEL_SHARED_CODE
          : CHANNEL_SHARED_CODE,
    };
  };
  // A line for one person that Slack refuses goes to the thread only where a
  // post would.
  const keptAlone = async (
    input: RowDeliveryInput,
  ): Promise<RowDeliveryInput> => {
    const { thread_if_refused, ...body } = input.row.body;
    return thread_if_refused === undefined ||
      (await placeSharing(deps, input.row, "call")) === "internal"
      ? input
      : { ...input, row: { ...input.row, body } };
  };
  // What a look-around says of other channels, and a line about a routine no
  // guest is to know of, goes only where, as of this try,
  // nobody is a guest or of another organization; null lets it go. A post of a
  // person's own session that they never approved, which an earlier release
  // queued, goes nowhere.
  const outsidersHeld = async (
    input: RowDeliveryInput,
  ): Promise<DeliveryOutcome | null> => {
    if (!input.row.body.members_only) return null;
    if (input.row.kind === "thread_post") {
      return { kind: "failed", code: POST_UNREVIEWED_CODE };
    }
    const outsiders = (await deps.outsidersIn?.(input.row)) ?? "unknown";
    if (outsiders === "absent") return null;
    return outsiders === "present"
      ? { kind: "failed", code: OUTSIDERS_PRESENT_CODE }
      : untold(input, OUTSIDERS_UNCONFIRMED_CODE);
  };
  // The line that work is done goes to a person only while they may read the
  // channel it was asked in; null lets it go.
  const finishHeld = async (
    input: RowDeliveryInput,
  ): Promise<DeliveryOutcome | null> => {
    const may = (await deps.mayReadFinished?.(input.row)) ?? "unknown";
    if (may === "yes") return null;
    return may === "no"
      ? { kind: "failed", code: "not_member" }
      : untold(input, "member_unconfirmed");
  };
  // What a turn read of other channels, and how long ago it searched, is
  // judged once more as its words are about to be posted. Refused, they are
  // not posted and the thread is told so instead, once; null lets the row go.
  // A line of the server's own holds none of the turn's words, though it has
  // the turn's id and may have its answer's key: it goes however late.
  const channelReadHeld = async (
    input: RowDeliveryInput,
  ): Promise<DeliveryOutcome | null> => {
    const { row } = input;
    const turnId = row.conversationTurnId ?? null;
    if (
      deps.channelReads === undefined ||
      turnId === null ||
      surfaceOutboxLook(row) === "notice"
    ) {
      return null;
    }
    let instead: Awaited<ReturnType<ChannelReadGate["recheck"]>>;
    try {
      instead = await deps.channelReads.recheck(turnId);
    } catch (error) {
      deps.logger.warn("Channel reads not judged before a Slack send", {
        id: row.id,
        error,
      });
      return untold(input, "channel_read_unconfirmed");
    }
    // Withheld as the turn decided: the row is what is said instead.
    if (instead === null || instead.text === row.body.text) return null;
    const { reason, ...body } = instead;
    await deps.outbox.enqueue({
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      appId: row.appId,
      installationId: row.installationId,
      // A `notice` is one person's to see; this is the thread's.
      kind: "failure_notice",
      channelId: row.channelId,
      threadTs: row.threadTs,
      surfaceUserId: null,
      sessionId: null,
      sessionLinkId: null,
      body: { ...body, tells: "answer.withheld" },
      dedupeKey: `${reason}:${turnId}`,
    });
    return { kind: "failed", code: reason };
  };
  const mayTell = createSlackMayTell(deps);
  // Held, a session's words stay on the web and its work goes on. The thread
  // is told, once, where; null lets the row go.
  const toldHeld = async (
    input: RowDeliveryInput,
  ): Promise<DeliveryOutcome | null> => {
    const { row } = input;
    if (!row.told) return null;
    const may = await mayTell(row.told);
    if (may === "yes") return null;
    const held: DeliveryOutcome =
      may === "no"
        ? { kind: "failed", code: CHANNEL_READ_WITHHELD_REASON }
        : untold(input, "channel_read_unconfirmed");
    // Of files held back, their thread is told by a line of its own.
    if (
      held.kind !== "failed" ||
      row.sessionLinkId === null ||
      row.kind === "file_post"
    ) {
      return held;
    }
    const locale = row.body.locale ?? DEFAULT_USER_LOCALE;
    const link_url =
      row.sessionId === null
        ? undefined
        : sessionUrl(deps.consoleOrigin, row.sessionId);
    await deps.outbox.enqueue({
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      appId: row.appId,
      installationId: row.installationId,
      kind: "failure_notice",
      channelId: row.channelId,
      threadTs: row.threadTs,
      surfaceUserId: null,
      // Not the session's words, so neither named by its title nor held as
      // they are; the link still refuses it once the thread is detached.
      sessionId: null,
      sessionLinkId: row.sessionLinkId,
      body: {
        ...slackNoticeSaid(locale, { message: "continuesOnWeb" }),
        locale,
        ...(link_url !== undefined && { link_url }),
      },
      dedupeKey: surfaceToldKey(row.sessionLinkId),
    });
    return held;
  };
  // Held while someone in the code channel is not in the channel its work came
  // from: its place is told so, and why, instead of the words.
  const codeChannelHeld = async (
    input: RowDeliveryInput,
  ): Promise<DeliveryOutcome | null> => {
    const { row } = input;
    if (row.sessionId === null) return null;
    const judged = await deps.codeChannels?.ofRow(row.id);
    if (!judged || judged.may === "yes") return null;
    const held: DeliveryOutcome =
      judged.may === "no"
        ? { kind: "failed", code: CODE_CHANNEL_AUDIENCE_CODE }
        : untold(input, CODE_CHANNEL_AUDIENCE_CODE);
    if (held.kind !== "failed" || row.kind === "file_post") return held;
    const link = sessionUrl(deps.consoleOrigin, row.sessionId);
    await tellCodeChannelHeld(deps.outbox, row, judged.audience, link);
    return held;
  };
  // Rows with a line for members alone wait, together, this long a pass for
  // Slack to tell who reads their channels; past it, a moment each for what is
  // already known. A row not told by then goes without the line, on time.
  let membersWaitMs = deps.membersWaitMs ?? SLACK_MEMBERS_WAIT_MS;
  const readersUntold = deps.readersUntold ?? new Map<string, number>();
  const channelKey = (row: HandoffLineChannel) =>
    `${row.installationId}/${row.channelId}`;
  const membersAloneNow = (row: HandoffLineChannel) =>
    Promise.all([deps.sharingOf(row, "recall"), deps.outsidersIn?.(row)]).then(
      ([sharing, outsiders]) =>
        sharing === "internal" && outsiders === "absent",
      () => false,
    );
  // Whether members alone read each such channel of a batch, all asked at once.
  // A stored answer still in force is not asked of Slack.
  const askReaders = (batch: readonly RowForReaders[]) => {
    const asked = new Map<string, Promise<boolean>>();
    for (const row of batch) {
      const key = channelKey(row);
      if (!saysToMembers(row.body) || asked.has(key)) continue;
      const untoldUntil = readersUntold.get(key);
      if (untoldUntil !== undefined && untoldUntil > now()) continue;
      asked.set(key, membersAloneNow(row));
    }
    return asked;
  };
  // A look-around's line for members, with a name for each channel it did not
  // read that is seen to be public now. Its stored line names none.
  const namingChannels = async (
    row: RowForReaders,
  ): Promise<SurfaceOutboxBody> => {
    const { look_around_news: news, ...body } = row.body;
    if (news === undefined) return body;
    const places = [...news.unread, ...news.readable];
    const token = await Promise.resolve(
      deps.botToken?.(row.workspaceId, row.appId),
    ).catch(() => null);
    const open = await publicChannelsOf(
      deps.slack,
      token ?? null,
      places.flatMap(({ channelId }) => channelId ?? []),
    );
    const named = <Place extends (typeof places)[number]>(of: Place): Place =>
      of.kind === "channel" && !(of.channelId && open.includes(of.channelId))
        ? { ...of, name: "" }
        : of;
    const { forMembers } = lookAroundUnreadNotice(
      body.locale ?? DEFAULT_USER_LOCALE,
      { unread: news.unread.map(named), readable: news.readable.map(named) },
      news.routine,
    );
    return body.foot === undefined
      ? { ...body, for_members: forMembers }
      : {
          ...body,
          foot: { ...body.foot, for_members: escapeMrkdwn(forMembers) },
        };
  };
  // The row as it goes out: with its line for members where, as of now, they
  // alone read the channel.
  const forReaders = async <Row extends RowForReaders>(
    row: Row,
    asked: Map<string, Promise<boolean>>,
  ): Promise<Row> => {
    const key = channelKey(row);
    const answer = asked.get(key);
    if (!saysToMembers(row.body) || answer === undefined) return row;
    const began = now();
    const membersAlone = await Promise.race([
      answer,
      Bun.sleep(Math.max(membersWaitMs, SLACK_MEMBERS_KNOWN_MS)).then(
        () => false,
      ),
    ]);
    membersWaitMs -= now() - began;
    if (!membersAlone) {
      asked.delete(key);
      for (const [held, until] of readersUntold) {
        if (until <= now()) readersUntold.delete(held);
      }
      readersUntold.set(key, now() + SLACK_MEMBERS_UNTOLD_HOLD_MS);
      return row;
    }
    const body = await namingChannels(row);
    // Someone may have joined since the answer: the stored list says so.
    if (!(await deps.readByMembersOnly?.(row))) return row;
    return { ...row, body: bodyForMembers(body) };
  };
  // A look-around's card names the channels that are public as it is sent.
  const namingPublic = async (
    input: RowDeliveryInput,
  ): Promise<RowDeliveryInput> => {
    const { row } = input;
    if (row.body.looked_at === undefined) return input;
    const token = await deps
      .botToken?.(row.workspaceId, row.appId)
      .catch(() => null);
    const looked_at = await publicChannelsOf(
      deps.slack,
      token ?? null,
      row.body.looked_at,
    );
    return { ...input, row: { ...row, body: { ...row.body, looked_at } } };
  };
  const handoffLines =
    deps.handoffLines &&
    slackHandoffLines({
      lines: deps.handoffLines,
      async readByMembers(channel) {
        const key = channelKey(channel);
        if ((readersUntold.get(key) ?? 0) > now()) return false;
        if (await membersAloneNow(channel)) return true;
        readersUntold.set(key, now() + SLACK_MEMBERS_UNTOLD_HOLD_MS);
        return false;
      },
      codeChannels: deps.codeChannels,
      company: deps.company,
      consoleOrigin: deps.consoleOrigin,
      storeDown: deps.storeDown,
      logger: deps.logger,
    });
  const sendHandoffLine = async (
    input: RowDeliveryInput,
  ): Promise<DeliveryOutcome> => {
    const judged = await deps.codeChannels?.ofRow(input.row.id);
    const held = judged && judged.may !== "yes" ? judged : null;
    if (held?.may === "unknown") {
      const asked = untold(input, CODE_CHANNEL_AUDIENCE_CODE);
      if (asked.kind === "retry") return asked;
    }
    const drawn = held
      ? await handoffLines?.drawHeld(input.row, held.audience)
      : await handoffLines?.draw(input.row);
    if (drawn == null) {
      // A line that was never up is not told of: its turn's answer is.
      const code = held ? CODE_CHANNEL_AUDIENCE_CODE : "handoff_line_gone";
      return { kind: "failed", code };
    }
    const outcome = await deps.delivery.direct({ ...input, row: drawn.row });
    if (outcome.kind === "sent") {
      await handoffLines?.sent(input.row, drawn.line);
    }
    return outcome;
  };
  // The kind table picks the port: a notice goes through Notifiable, a
  // decision request through Approvable, the rest the sender posts itself.
  const deliver = (input: RowDeliveryInput): Promise<DeliveryOutcome> => {
    const { calls } = input.row.body;
    return calls === undefined
      ? deliverRow(input)
      : approvalCalls.call(input, calls, deliverRow);
  };
  const deliverRow = async (
    input: RowDeliveryInput,
  ): Promise<DeliveryOutcome> => {
    const held =
      (await sharedHeld(input)) ??
      (await toldHeld(input)) ??
      (await codeChannelHeld(input));
    if (held !== null) return held;
    switch (SURFACE_OUTBOX_KIND_TABLE[input.row.kind].send) {
      case "notify":
        // An approver's direct message goes only to one still a member.
        if (input.row.kind === "approval_dm") {
          return (
            (await approvalCalls.notMember(input)) ??
            deps.delivery.notifiable.notify(
              await approvalCalls.namingChannel(input),
            )
          );
        }
        // So does one that names the private channels its person has to be in.
        return (
          (await approvalCalls.notMember(input)) ??
          deps.delivery.notifiable.notify(await keptAlone(input))
        );
      case "decision":
        return deps.delivery.approvable.requestDecision(input);
      case "direct":
        if (input.row.kind === "handoff_line") return sendHandoffLine(input);
        if (
          input.row.kind === "budget_notice" ||
          input.row.kind === "file_post" ||
          input.row.kind === "thread_post" ||
          input.row.kind === "routine_notice" ||
          input.row.kind === "look_around_post" ||
          input.row.kind === "look_around_proposal"
        ) {
          return (
            (await outsidersHeld(input)) ??
            deps.delivery.direct(await namingPublic(input))
          );
        }
        return (
          (await (input.row.kind === "finish_dm"
            ? finishHeld
            : channelReadHeld)(input)) ??
          (await outsidersHeld(input)) ??
          deps.delivery.direct(input)
        );
    }
  };
  for (const lost of await deps.outbox.expireSending()) {
    drain.uncertain += 1;
    deps.logger.warn("Slack send outlived its lease; marked uncertain", {
      id: lost.id,
      kind: lost.kind,
      channel_id: lost.channelId,
    });
  }
  for (const closed of await deps.outbox.closeUnaddressed()) {
    drain.failed += 1;
    const row = {
      id: closed.id,
      kind: closed.kind,
      channel_id: closed.channelId,
    };
    if (closed.late === "tried") {
      deps.logger.warn(
        "Slack follow-up dropped; no try sent it within a day of its answer",
        row,
      );
    } else if (closed.late === "untried") {
      deps.logger.info("Slack follow-up dropped; its answer is a day old", row);
    } else {
      deps.logger.info(
        "Slack send dropped; its thread no longer takes it",
        row,
      );
    }
  }
  const enqueueErrors = deps.enqueueErrors ?? createSlackEnqueueErrors();
  const each = slackEnqueueEach({
    outbox: deps.outbox,
    errors: enqueueErrors,
    // It has no row whose id could name it: its key does.
    tell: (ended) => noticeUncertain({ ...ended, id: ended.dedupeKey }),
    storeDown: deps.storeDown,
    logger: deps.logger,
    now,
  });
  if (!deps.queuedOnly) {
    drain.heldClosed =
      deps.inputHoldMs === null
        ? 0
        : await deps.outbox.closeOverdueHeld(
            deps.inputHoldMs ?? SLACK_INPUT_HOLD_MS,
          );
    if (drain.heldClosed > 0) {
      deps.logger.warn(
        "Slack rows held for a web input's post closed unsent; Slack never confirmed the post",
        { count: drain.heldClosed },
      );
    }
    // Also those a pass marked and died before telling, or told with a failed
    // enqueue: the notice is the dedupe key's, so it goes once.
    for (const row of await deps.outbox.untoldUncertain(deps.batchSize)) {
      try {
        await noticeUncertain(row);
      } catch (error) {
        if (deps.storeDown?.(error)) throw error;
        // The next pass tries it again.
        deps.logger.warn("Slack thread not told of an uncertain send", {
          id: row.id,
          kind: row.kind,
          channel_id: row.channelId,
          ...faultOf(error),
        });
      }
    }
    await deps.outbox.advanceAnswered();
    // First, so an answer enqueued below is claimed after what it answers.
    drain.enqueued = await enqueueSlackInstructions({
      outbox: deps.outbox,
      each,
      limit: deps.batchSize,
    });
    drain.enqueued += await enqueueSlackInputMirrors({
      outbox: deps.outbox,
      each,
      slack: deps.slack,
      botToken: deps.botToken,
      logger: deps.logger,
      limit: deps.batchSize,
      dmOpenWait: deps.dmOpenWait ?? { until: 0, streak: 0 },
      now,
    });
    drain.enqueued += await enqueueSlackLateStarts({
      outbox: deps.outbox,
      each,
      consoleOrigin: deps.consoleOrigin,
      limit: deps.batchSize,
    });
    drain.enqueued += await enqueueSlackProgress({
      outbox: deps.outbox,
      each,
      consoleOrigin: deps.consoleOrigin,
      limit: deps.batchSize,
    });
    // Before the answers: a start line goes ahead of the reply it opens.
    drain.enqueued += await enqueueSlackWorkReports({
      outbox: deps.outbox,
      each,
      consoleOrigin: deps.consoleOrigin,
      limit: deps.batchSize,
    });
    drain.enqueued += await enqueueSlackTurnAnswers({
      outbox: deps.outbox,
      each,
      notes: enqueueErrors.notes,
      consoleOrigin: deps.consoleOrigin,
      limit: deps.batchSize,
    });
    // After the answers: a follow-up waits for its turn's reply to go.
    drain.enqueued += await enqueueSlackAfterTurnReplies({
      outbox: deps.outbox,
      each,
      consoleOrigin: deps.consoleOrigin,
      limit: deps.batchSize,
    });
    drain.enqueued += await enqueueSlackPrompts({
      outbox: deps.outbox,
      each,
      consoleOrigin: deps.consoleOrigin,
      limit: deps.batchSize,
    });
    drain.enqueued += await enqueueSlackOwnerPrompts({
      outbox: deps.outbox,
      each,
      consoleOrigin: deps.consoleOrigin,
      limit: deps.batchSize,
    });
    drain.enqueued += await enqueueSlackChannelNotices({
      outbox: deps.outbox,
      each,
      limit: deps.batchSize,
    });
    drain.enqueued += await enqueueSlackBudgetNotices({
      outbox: deps.outbox,
      each,
      limit: deps.batchSize,
    });
    drain.enqueued +=
      (await handoffLines?.look(() => now() < deps.deadline)) ?? 0;
    // After the enqueues, so a link closes only past its last report's row;
    // the mark moves first past the rows just enqueued.
    await deps.outbox.advanceAnswered();
    drain.linksClosed = await deps.outbox.closeFinishedLinks(
      deps.batchSize,
      deps.closeLinks === true ? "all" : "ended_by_person",
    );
  }
  if (deps.botToken === null) return drain;

  const botTokenOf = deps.botToken;
  // Its failures only delay the statuses.
  const writeStatuses = async (until: number) => {
    const threadStatus = deps.outbox.threadStatus;
    // A status backlog keeps only half the window, so the cards always get
    // a turn.
    const statusesUntil = now() + Math.max(0, until - now()) / 2;
    if (threadStatus !== undefined) {
      try {
        await reconcileSlackThreadStatuses({ store: threadStatus });
        const statuses = await writeSlackThreadStatuses({
          store: threadStatus,
          slack: deps.slack,
          botToken: botTokenOf,
          logger: deps.logger,
          batchSize: deps.batchSize,
          deadline: statusesUntil,
          now,
        });
        drain.statuses = statuses.sent;
      } catch (error) {
        deps.logger.warn("Slack status step failed; going on", {
          error,
        });
      }
    }
    const cards = deps.outbox.cards;
    const { updateMessage, removeMessage, channelPlace, openDirectMessage } =
      deps.slack;
    if (
      deps.removals !== undefined &&
      removeMessage !== undefined &&
      updateMessage !== undefined
    ) {
      try {
        await takeDownSlackPosts({
          store: deps.removals,
          slack: { removeMessage, updateMessage, openDirectMessage },
          botToken: botTokenOf,
          logger: deps.logger,
          deadline: statusesUntil,
          now,
        });
      } catch (error) {
        deps.logger.warn("Slack notice removal failed; going on", { error });
      }
    }
    if (cards === undefined || updateMessage === undefined) return;
    try {
      const settled = await settleSlackCards({
        store: cards,
        slack: {
          updateMessage,
          ...(removeMessage && { removeMessage }),
          ...(channelPlace && { channelPlace }),
          openDirectMessage,
        },
        botToken: botTokenOf,
        ...(deps.cardToken === undefined ? {} : { cardToken: deps.cardToken }),
        logger: deps.logger,
        mayTell,
        codeChannels: deps.codeChannels,
        forReaders: async (claim) => {
          if (claim.install === undefined) return claim;
          const row = { ...claim, ...claim.install };
          return forReaders(row, askReaders([row]));
        },
        ...(deps.foot === undefined ? {} : { foot: deps.foot }),
        ...(deps.company === undefined ? {} : { company: deps.company }),
        consoleOrigin: deps.consoleOrigin,
        batchSize: SLACK_CARD_SETTLE_TIMING.batchSize,
        deadline: until,
        now,
      });
      drain.cards = settled.sent;
    } catch (error) {
      deps.logger.warn("Slack card step failed; going on", {
        error,
      });
    }
  };
  // Whichever step goes first may spend a short window on one slow call,
  // so the caller alternates them pass by pass. Each step starts a call
  // only before its deadline.
  const firstSplit = started + Math.max(0, deps.deadline - started) / 3;
  const postsUntil = deps.statusesFirst
    ? deps.deadline
    : started + Math.max(0, deps.deadline - started) * (2 / 3);
  if (deps.statusesFirst) await writeStatuses(firstSplit);

  const idsOf = (claim: SurfaceOutboxClaim) => ({
    id: claim.id,
    kind: claim.kind,
    channel_id: claim.channelId,
    attempts: claim.attempts,
  });
  const settle = async (
    claim: SurfaceOutboxClaim,
    outcome: SurfaceOutboxSettle,
  ) => {
    const settled = await deps.outbox.settle(claim, outcome);
    if (!settled) {
      drain.lost += 1;
      deps.logger.warn("Slack outbox lease lost", idsOf(claim));
      return false;
    }
    if (settled === "topic_alias_taken") {
      drain.topicAliasTaken += 1;
      deps.logger.warn(
        "Slack mirror opened a thread another topic already holds; the topics stay apart",
        idsOf(claim),
      );
    }
    drain[
      outcome.status === "pending"
        ? "retried"
        : outcome.status === "sent"
          ? "sent"
          : outcome.status
    ] += 1;
    if (outcome.status !== "sent") {
      deps.logger.warn("Slack send not delivered", {
        ...idsOf(claim),
        status: outcome.status,
        error: outcome.errorCode,
      });
    }
    return true;
  };
  // One claimed row, from what it is judged by to its settle. `at` says how
  // far it came, for when it throws.
  const sendClaimed = async (
    claim: SurfaceOutboxClaim,
    readers: Map<string, Promise<boolean>>,
    at: { step: SendStep },
  ): Promise<void> => {
    const row = await forReaders(claim, readers);
    // When Slack is asked, so a join noted after it outdates its answer.
    const askedAt = Date.now() * 1000;
    let voided = false;
    let deferred = false;
    const outcome = await deliver({
      row,
      attempts: claim.attempts,
      begin: async () => {
        const begun = await deps.outbox.beginSend(claim);
        if (begun !== "voided_by_delete" && begun !== "rate_limited") {
          if (begun !== false) at.step = "begun";
          return begun;
        }
        voided = begun === "voided_by_delete";
        deferred = begun === "rate_limited";
        return false;
      },
    });
    if (outcome.kind === "lease_lost" && deferred) {
      drain.deferred += 1;
      return;
    }
    if (outcome.kind === "lease_lost" && voided) {
      drain.voided += 1;
      deps.logger.warn("Slack send voided: a source was deleted", {
        ...idsOf(claim),
        error: "source_deleted",
      });
      return;
    }
    if (outcome.kind === "lease_lost") {
      drain.lost += 1;
      deps.logger.warn("Slack outbox lease lost before send", idsOf(claim));
      return;
    }
    const settled = await settle(claim, settleOf(outcome));
    at.step = "settled";
    if (settled && outcome.kind === "uncertain") {
      await noticeUncertain(claim);
    }
    // The channel is gone, or a private one lost the bot: its binding says
    // so, and no row goes there after this one. A DM or a user channel has
    // no binding of its own and is left alone.
    if (
      settled &&
      outcome.kind === "failed" &&
      outcome.code === "channel_not_found" &&
      !claim.channelId.startsWith("D")
    ) {
      await deps.bindings?.channelNotFound(
        claim.installationId,
        claim.channelId,
        askedAt,
      );
    }
  };
  // Ends a row whose work threw: tried again until it has thrown for
  // `SLACK_ROW_ERROR_MAX_MS`, then given up on, or `uncertain` once its send
  // began, as Slack may hold it. Whether it waits to be tried again. A store no
  // row can be worked on without is thrown on, the row untouched.
  const endThrown = async (
    claim: SurfaceOutboxClaim,
    step: SendStep,
    error: unknown,
  ): Promise<boolean> => {
    if (deps.storeDown?.(error)) throw error;
    deps.logger.warn("Slack send threw", {
      ...idsOf(claim),
      step,
      ...faultOf(error),
    });
    if (step === "settled") return false;
    const threwForMs = claim.rowErrorForMs ?? 0;
    const outcome: SurfaceOutboxSettle =
      step === "begun"
        ? { status: "uncertain", errorCode: "send_threw" }
        : threwForMs >= SLACK_ROW_ERROR_MAX_MS
          ? { status: "failed", errorCode: SURFACE_ROW_ERROR_CODE }
          : {
              status: "pending",
              errorCode: SURFACE_ROW_ERROR_CODE,
              retryInMs: rowErrorWaitMs(threwForMs),
            };
    if (outcome.status === "failed") {
      // Before its settle, so a pass that dies between leaves none untold; the
      // thread's order holds the notice until the row has ended.
      try {
        await noticeGivenUp(claim);
      } catch (untellable) {
        if (deps.storeDown?.(untellable)) throw untellable;
        deps.logger.warn("Slack thread not told of a send given up", {
          ...idsOf(claim),
          ...faultOf(untellable),
        });
      }
    }
    try {
      const settled = await settle(claim, outcome);
      if (settled && outcome.status === "uncertain") {
        await noticeUncertain(claim);
      }
    } catch (again) {
      if (deps.storeDown?.(again)) throw again;
      // Its lease ends it: tried again, or `uncertain` (expireSending).
      deps.logger.warn("Slack row that threw not settled", {
        ...idsOf(claim),
        ...faultOf(again),
      });
      return step === "claimed";
    }
    return outcome.status === "pending";
  };

  while (now() < postsUntil) {
    const batch = await deps.outbox.claim({
      limit: deps.batchSize,
      leaseMs: deps.leaseMs,
    });
    if (batch.length === 0) break;
    const readers = askReaders(batch);
    // The threads of this batch a row of which is to be tried again.
    const waiting = new Set<string>();
    for (const claim of batch) {
      // Out of time, or behind such a row or a post not queued yet: this one
      // is still pending and comes back once its lease runs out.
      if (now() >= postsUntil) break;
      const thread = orderedThread(claim);
      if (thread !== null && waiting.has(thread)) continue;
      if (behindHeldPost(enqueueErrors, claim, now(), now() - started))
        continue;
      drain.claimed += 1;
      const at: { step: SendStep } = { step: "claimed" };
      try {
        await sendClaimed(claim, readers, at);
      } catch (error) {
        const retried = await endThrown(claim, at.step, error);
        if (retried && thread !== null && claim.progressKey == null) {
          waiting.add(thread);
        }
      }
    }
  }
  if (!deps.statusesFirst && !deps.queuedOnly) {
    await writeStatuses(deps.deadline);
  }
  return drain;
}
