import {
  SLACK_MEMBER_CACHE_TTL_MS,
  type SlackMemberCheckCause,
} from "@werft-ai/contracts";
import type {
  AgentIdentityStore,
  AnswerMembership,
  ChannelMemberCheckable,
  ChannelMemberQuestion,
  ChannelMemberRead,
  ChannelMemberReads,
  ChannelMemberStore,
  ChannelMembership,
  SurfaceCardSettleStore,
  SurfaceMemberCheckFailure,
  SurfaceMemberCheckStore,
} from "@werft-ai/platform";
import { z } from "zod";
import { SLACK_CARD_SETTLE_TIMING } from "./slack-card-settle.ts";
import { lifecycleChannelOf } from "./slack-channel-lifecycle.ts";
import {
  SlackApiError,
  type SlackChannelMemberApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import { agentForSlackEvent } from "./slack-decision.ts";
import type { SlackInboundHandler, SlackInboxLogger } from "./slack-inbox.ts";
import {
  memberCheckCauseOf,
  memberCheckNeedsPerson,
} from "./slack-member-check-cause.ts";

/**
 * Every member of a channel, page after page. A cursor this read already
 * followed, or a page that names another cursor yet adds no one, means Slack
 * is not moving forward: the read ends there with the pages it took.
 */
export async function readChannelMemberPages(
  slack: SlackChannelMemberApi,
  botToken: string,
  channelId: string,
): Promise<
  | { memberIds: ReadonlySet<string>; pages: number }
  | { stalledAfterPages: number }
> {
  const members = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  let pages = 0;
  do {
    const answer = await slack.channelMembers(botToken, { channelId, cursor });
    pages += 1;
    const before = members.size;
    for (const id of answer.memberIds) members.add(id);
    cursor = answer.nextCursor;
    if (cursor !== null) {
      if (members.size === before || cursors.has(cursor)) {
        return { stalledAfterPages: pages };
      }
      cursors.add(cursor);
    }
  } while (cursor !== null);
  return { memberIds: members, pages };
}

/** Why a member check answered false without knowing; logged, never shown. */
export type SlackMemberCheckUnconfirmed =
  | "no_slack_link"
  | "no_bot_token"
  | "rate_limited"
  | "slack_error"
  | "slack_unanswered"
  | "slack_cursor_stalled"
  | "overtaken"
  | "stale_read"
  | "failed";

/** A Slack account asked about directly, in a given install of the agent. */
export type SlackMemberQuestion = Omit<ChannelMemberQuestion, "userId"> & {
  installationId: string;
  slackUserId: string;
};

// What waiting does not change: the person or the install stays as it is
// until someone sets it up again.
const LASTING: ReadonlySet<SlackMemberCheckUnconfirmed> = new Set([
  "no_slack_link",
  "no_bot_token",
]);

type MembershipRead = "member" | "not_member" | SlackMemberCheckUnconfirmed;

const membershipOf = (read: MembershipRead): ChannelMembership =>
  read === "member" || read === "not_member" ? read : "unconfirmed";

export type SlackChannelMembers = ChannelMemberCheckable &
  ChannelMemberReads & {
    /**
     * `rateLimited` is told the wait Slack named when its 429 is why the
     * answer is `unconfirmed`.
     */
    membership(
      input: ChannelMemberQuestion,
      rateLimited?: (retryAfterSeconds: number) => void,
    ): Promise<ChannelMembership>;
    answerMembership(input: ChannelMemberQuestion): Promise<AnswerMembership>;
    /** membership as Slack says now, whatever list is kept. */
    membershipNow(input: ChannelMemberQuestion): Promise<ChannelMembership>;
    /**
     * membership for one Slack account rather than a Werft user: what a
     * message addressed to that account would reach.
     */
    slackMembership(input: SlackMemberQuestion): Promise<ChannelMembership>;
    /** Reads the channel's list again in the background: a member event. */
    refill(ref: SlackChannelRef): void;
    /**
     * Reads the channel's list in the background, unless it is being read or
     * a failed read is still held. Settles once no such read is under way.
     */
    fill(ref: SlackChannelRef): Promise<void>;
    /**
     * Whether the channel's list could not be read just now for what only a
     * person can put right (`memberCheckNeedsPerson`).
     */
    refused(ref: SlackChannelRef): boolean;
    /**
     * Why a Slack app of the workspace cannot tell who is in its channels, for
     * the person told; null while every one can. Once Slack may be asked again,
     * the read that failed is made again in the background.
     */
    appFailure(input: {
      workspaceId: string;
      userId: string;
    }): Promise<Pick<
      SurfaceMemberCheckFailure,
      "cause" | "againAt" | "linked"
    > | null>;
    /** Settles once no background read is waiting or running. */
    idle(): Promise<void>;
  };

function unconfirmedOf(error: unknown): SlackMemberCheckUnconfirmed {
  if (error instanceof SlackRateLimitedError) return "rate_limited";
  if (error instanceof SlackApiError) {
    return error.answered ? "slack_error" : "slack_unanswered";
  }
  return "failed";
}

/** What a question about a person and a channel reads of the store. */
type AskedStore = Pick<ChannelMemberStore, "subject" | "cached">;

/** One channel's list in one install of the agent. */
export type SlackChannelRef = {
  workspaceId: string;
  agentId: string;
  installationId: string;
  channelId: string;
};

// Lists read from Slack in the background at once; the rest wait their turn,
// one per channel.
const FILLS_AT_ONCE = 8;
// A list this close to its TTL still answers and is read again behind it.
const REFRESH_AHEAD_MS = 60_000;
// A channel whose background read could not tell is answered unconfirmed
// for this long rather than pending, so a list does not wait on it forever.
// A 429 holds it as long as Slack said instead.
const FILL_FAILED_HOLD_SECONDS = 60;
const holdSecondsOf = (error: unknown) =>
  error instanceof SlackRateLimitedError
    ? error.retryAfterSeconds
    : FILL_FAILED_HOLD_SECONDS;
// The most channels held at once; past it the oldest hold goes first, and
// that channel is only read again sooner.
const FILLS_FAILED_HELD_MAX = 1_024;

/**
 * The member check over Slack's `conversations.members`, one list per
 * channel of an install, cached `SLACK_MEMBER_CACHE_TTL_MS`. Every page is
 * read before the list is kept: a list cut short would hide real members.
 * `cachedMembership` never waits on Slack: what it does not find is read in
 * the background in this process, at most `FILLS_AT_ONCE` at once.
 */
export function createSlackChannelMembers(deps: {
  store: ChannelMemberStore;
  /** The store for one read, which asks of many channels together. */
  storeForOneRead?: () => AskedStore;
  /**
   * Told how each read of Slack ended. Absent where a read may end for a
   * reason of the caller's own, which says nothing of the app.
   */
  checks?: SurfaceMemberCheckStore;
  slack: SlackChannelMemberApi;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
  logger: Pick<SlackInboxLogger, "warn">;
  /**
   * A failure of Werft's own store, rethrown rather than read as
   * unconfirmed, so the policy answers it undecided.
   */
  storageUnavailable?: (error: unknown) => boolean;
  now?: () => number;
}): SlackChannelMembers {
  const now = deps.now ?? Date.now;
  const warnUnconfirmed = (
    ref: Omit<SlackChannelRef, "installationId">,
    reason: SlackMemberCheckUnconfirmed,
    error?: unknown,
  ) => {
    deps.logger.warn("Slack channel members unconfirmed; not a member", {
      event: "slack.member_check.unconfirmed",
      reason,
      workspace_id: ref.workspaceId,
      agent_id: ref.agentId,
      channel_id: ref.channelId,
      ...(error instanceof SlackApiError ? { slack_error: error.code } : {}),
    });
  };

  const keyOf = (ref: SlackChannelRef) =>
    `${ref.installationId}/${ref.channelId}`;
  type ListRead = ReadonlySet<string> | SlackMemberCheckUnconfirmed;
  const lists = new Map<string, { checkedAt: Date; read: Promise<ListRead> }>();

  // A channel already being read is not read again: the question waits on
  // that read. One that began before the channel's latest void will be
  // refused, so a question after the void starts a read of its own.
  function sharedList(
    ref: SlackChannelRef,
    cached: Pick<ChannelMemberRead, "checkedAt" | "voidedAt">,
  ): Promise<ListRead> {
    const key = keyOf(ref);
    const running = lists.get(key);
    if (
      running !== undefined &&
      (cached.voidedAt === null || cached.voidedAt < running.checkedAt)
    ) {
      return running.read;
    }
    const read = toldList(ref, cached.checkedAt).finally(() => {
      if (lists.get(key)?.read === read) lists.delete(key);
    });
    lists.set(key, { checkedAt: cached.checkedAt, read });
    return read;
  }

  async function toldList(
    ref: SlackChannelRef,
    checkedAt: Date,
  ): Promise<ListRead> {
    try {
      const list = await readList(ref, checkedAt);
      await tell(ref, list === "no_bot_token" ? "disconnected" : null);
      return list;
    } catch (error) {
      await tell(ref, memberCheckCauseOf(error), holdSecondsOf(error));
      throw error;
    }
  }

  // Never throws: the read's own answer stands whether or not this was kept.
  async function tell(
    ref: SlackChannelRef,
    cause: SlackMemberCheckCause | null,
    againInSeconds = FILL_FAILED_HOLD_SECONDS,
  ): Promise<void> {
    try {
      await (cause === null
        ? deps.checks?.answered(ref.installationId)
        : deps.checks?.failed(ref, cause, againInSeconds));
    } catch (error) {
      deps.logger.warn("How a Slack member read ended could not be kept", {
        event: "slack.member_check.not_kept",
        workspace_id: ref.workspaceId,
        agent_id: ref.agentId,
        error,
      });
    }
  }

  // The whole list from Slack, kept for a read that began at `checkedAt`;
  // or why it is not known.
  async function readList(
    ref: SlackChannelRef,
    checkedAt: Date,
  ): Promise<ListRead> {
    const botToken = await deps.botToken(ref.workspaceId, ref.agentId);
    if (botToken === null) return "no_bot_token";
    const began = now();
    const read = await readChannelMemberPages(
      deps.slack,
      botToken,
      ref.channelId,
    );
    if ("stalledAfterPages" in read) {
      deps.logger.warn("Slack channel member pages stopped moving", {
        event: "slack.member_check.cursor_stalled",
        workspace_id: ref.workspaceId,
        agent_id: ref.agentId,
        channel_id: ref.channelId,
        pages: read.stalledAfterPages,
      });
      return "slack_cursor_stalled";
    }
    const members = read.memberIds;
    // A list the store refused answers nothing. Overtaken (a member event,
    // a revoke) is read again behind it; a read too long to be kept is
    // held like any other failure.
    const kept = await deps.store.remember(
      ref.installationId,
      ref.channelId,
      [...members],
      checkedAt,
    );
    if (kept === "stale") {
      deps.logger.warn("Slack channel member read took too long to keep", {
        event: "slack.member_check.stale_read",
        workspace_id: ref.workspaceId,
        agent_id: ref.agentId,
        channel_id: ref.channelId,
        pages: read.pages,
        elapsed_ms: now() - began,
      });
      return "stale_read";
    }
    return kept === "overtaken" ? "overtaken" : members;
  }

  // The person's account in the agent's live install; a store that failed
  // is apart from no link, since it may answer later.
  async function subjectOf(
    input: ChannelMemberQuestion,
    store: AskedStore,
  ): Promise<
    { installationId: string; slackUserId: string } | "no_slack_link" | "failed"
  > {
    let subject: { installationId: string; slackUserId: string } | null;
    try {
      subject = await store.subject(input);
    } catch (error) {
      if (deps.storageUnavailable?.(error)) throw error;
      return "failed";
    }
    // Not warned of: it is how the person is set up, and each list they open
    // would say it again.
    return subject ?? "no_slack_link";
  }

  async function membershipRead(
    input: ChannelMemberQuestion,
    store: AskedStore,
    rateLimited?: (retryAfterSeconds: number) => void,
  ): Promise<MembershipRead> {
    const subject = await subjectOf(input, store);
    return typeof subject === "string"
      ? subject
      : slackMembershipRead({ ...input, ...subject }, store, rateLimited);
  }

  async function slackMembership(
    input: SlackMemberQuestion,
  ): Promise<ChannelMembership> {
    return membershipOf(await slackMembershipRead(input, deps.store));
  }

  async function slackMembershipRead(
    input: SlackMemberQuestion,
    store: AskedStore,
    rateLimited?: (retryAfterSeconds: number) => void,
  ): Promise<MembershipRead> {
    const of = (member: boolean): MembershipRead =>
      member ? "member" : "not_member";
    try {
      const read = await store.cached(input.installationId, input.channelId);
      if (read.memberIds !== null) {
        return of(read.memberIds.includes(input.slackUserId));
      }
      const list = await sharedList(input, read);
      if (list === "overtaken") {
        // A newer read was kept first, and its list answers; a void leaves
        // none, and the person stays out.
        const after = await store.cached(input.installationId, input.channelId);
        if (after.memberIds !== null) {
          return of(after.memberIds.includes(input.slackUserId));
        }
      }
      if (typeof list === "string") {
        warnUnconfirmed(input, list);
        return list;
      }
      return of(list.has(input.slackUserId));
    } catch (error) {
      if (deps.storageUnavailable?.(error)) throw error;
      if (error instanceof SlackRateLimitedError && error.retryAfterStated) {
        rateLimited?.(error.retryAfterSeconds);
      }
      const reason = unconfirmedOf(error);
      warnUnconfirmed(input, reason, error);
      return reason;
    }
  }

  const fills = new Map<string, Promise<void>>();
  const failedUntil = new Map<string, { until: number; refused: boolean }>();
  const waiting: (() => void)[] = [];
  let reading = 0;
  async function slot(): Promise<void> {
    if (reading < FILLS_AT_ONCE) {
      reading += 1;
      return;
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  function free(): void {
    const next = waiting.shift();
    if (next === undefined) reading -= 1;
    else next();
  }
  function hold(
    key: string,
    refused: boolean,
    seconds = FILL_FAILED_HOLD_SECONDS,
  ): void {
    const at = now();
    for (const [held, { until }] of failedUntil) {
      if (until <= at) failedUntil.delete(held);
    }
    failedUntil.delete(key);
    if (failedUntil.size >= FILLS_FAILED_HELD_MAX) {
      const oldest = failedUntil.keys().next();
      if (!oldest.done) failedUntil.delete(oldest.value);
    }
    failedUntil.set(key, { until: at + seconds * 1_000, refused });
  }
  // Whether a failed read still holds the channel; a hold past is dropped.
  function holding(key: string): boolean {
    const held = failedUntil.get(key);
    if (held === undefined) return false;
    if (held.until > now()) return true;
    failedUntil.delete(key);
    return false;
  }
  function fill(ref: SlackChannelRef): void {
    const key = keyOf(ref);
    if (fills.has(key)) return;
    const run = (async () => {
      await slot();
      try {
        const read = await deps.store.cached(ref.installationId, ref.channelId);
        const list = await sharedList(ref, read);
        if (typeof list === "string") {
          warnUnconfirmed(ref, list);
          // Overtaken is a void or a newer list, whose own read follows or
          // was kept: no failure. A stale read has none behind it.
          if (list !== "overtaken") hold(key, list === "no_bot_token");
        } else {
          failedUntil.delete(key);
        }
      } catch (error) {
        warnUnconfirmed(ref, unconfirmedOf(error), error);
        hold(key, memberCheckNeedsPerson(error), holdSecondsOf(error));
      } finally {
        free();
        fills.delete(key);
      }
    })();
    fills.set(key, run);
  }

  /** The questions, put to `store`; what a read of Slack finds is shared. */
  const askedOf = (
    store: AskedStore,
  ): Pick<
    SlackChannelMembers,
    "isMember" | "membership" | "answerMembership" | "cachedMembership"
  > => ({
    async isMember(input) {
      return (await membershipRead(input, store)) === "member";
    },
    async membership(
      input: ChannelMemberQuestion,
      rateLimited?: (retryAfterSeconds: number) => void,
    ) {
      return membershipOf(await membershipRead(input, store, rateLimited));
    },
    async answerMembership(input) {
      const read = await membershipRead(input, store);
      return read !== "member" && read !== "not_member" && LASTING.has(read)
        ? "unknowable"
        : membershipOf(read);
    },
    async cachedMembership(input) {
      const subject = await subjectOf(input, store);
      if (typeof subject === "string") return "unconfirmed";
      const ref = { ...input, installationId: subject.installationId };
      let read: Awaited<ReturnType<ChannelMemberStore["cached"]>>;
      try {
        read = await store.cached(ref.installationId, ref.channelId);
      } catch (error) {
        if (deps.storageUnavailable?.(error)) throw error;
        return "unconfirmed";
      }
      if (read.memberIds !== null) {
        if (
          read.fetchedAt !== null &&
          read.fetchedAt.getTime() +
            SLACK_MEMBER_CACHE_TTL_MS -
            read.checkedAt.getTime() <
            REFRESH_AHEAD_MS &&
          !holding(keyOf(ref))
        ) {
          fill(ref);
        }
        return read.memberIds.includes(subject.slackUserId)
          ? "member"
          : "not_member";
      }
      if (holding(keyOf(ref))) return "unconfirmed";
      fill(ref);
      return "pending";
    },
  });

  return {
    ...askedOf(deps.store),
    forOneRead: () => askedOf(deps.storeForOneRead?.() ?? deps.store),
    membershipNow: (input) =>
      askedOf({
        subject: (question) => deps.store.subject(question),
        cached: async (installationId, channelId) => ({
          ...(await deps.store.cached(installationId, channelId)),
          memberIds: null,
        }),
      }).membership(input),
    slackMembership,
    refill(ref) {
      failedUntil.delete(keyOf(ref));
      fill(ref);
    },
    async fill(ref) {
      const key = keyOf(ref);
      if (!holding(key)) fill(ref);
      await fills.get(key);
    },
    refused: (ref) => failedUntil.get(keyOf(ref))?.refused === true,
    async appFailure({ workspaceId, userId }) {
      const failure =
        (await deps.checks?.failureFor({ workspaceId, userId })) ?? null;
      if (failure === null) return null;
      const { installationId, agentId, channelId, cause, againAt, linked } =
        failure;
      const ref = { workspaceId, agentId, installationId, channelId };
      if (failure.due && !holding(keyOf(ref))) fill(ref);
      return { cause, againAt, linked };
    },
    async idle() {
      while (fills.size > 0) await Promise.all([...fills.values()]);
    },
  };
}

const memberChangeSchema = z.object({
  type: z.enum([
    "member_joined_channel",
    "member_left_channel",
    "channel_left",
    "group_left",
  ]),
  channel: z.string().min(1),
});

// Slack tells a channel made private as a message in it.
const madePrivateSchema = z.object({
  type: z.literal("message"),
  subtype: z.literal("channel_convert_to_private"),
  channel: z.string().min(1),
});

/**
 * The `slack` role's first handler: anyone joining or leaving a channel,
 * the bot included, the channel made private, or the channel being
 * archived, unarchived, renamed or deleted, voids that channel's member
 * list for this app's install before the event goes on to `next`. Someone
 * joining or leaving, or the channel made private, then has the list read
 * again in the background (`refill`), so lists across sessions find it; the
 * void alone already keeps someone who left out. Someone joining or leaving
 * also redraws the channel's push, tool permission and question cards,
 * whose requester may be the one.
 */
export function createSlackMemberCacheInvalidator(deps: {
  agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
  members: Pick<ChannelMemberStore, "forget">;
  refill?: (ref: SlackChannelRef) => void;
  cards?: Pick<SurfaceCardSettleStore, "markChoiceCardsDueIn">;
  next: SlackInboundHandler;
}): SlackInboundHandler {
  return async (claim) => {
    const event = (claim.payload as { event?: unknown }).event;
    const parsed = memberChangeSchema.safeParse(event);
    const madePrivate = madePrivateSchema.safeParse(event);
    // An archive, a rename or a delete voids the list too: who may read the
    // channel is asked again.
    const channel = parsed.success
      ? parsed.data.channel
      : madePrivate.success
        ? madePrivate.data.channel
        : lifecycleChannelOf(event);
    if (channel !== null) {
      const agent = await agentForSlackEvent(deps.agents, {
        appId: claim.appId,
        teamId: claim.teamId,
        agentId: claim.agentId,
      });
      if (agent.status === "resolved") {
        await deps.members.forget(agent.installationId, channel);
        if (parsed.success || madePrivate.success) {
          deps.refill?.({
            workspaceId: agent.workspaceId,
            agentId: agent.agentId,
            installationId: agent.installationId,
            channelId: channel,
          });
        }
        if (parsed.success) {
          await deps.cards?.markChoiceCardsDueIn({
            installationId: agent.installationId,
            channelId: channel,
            windowMs: SLACK_CARD_SETTLE_TIMING.windowMs,
          });
        }
      }
    }
    return deps.next(claim);
  };
}
