import type { SlackMemberCheckCause, SlackUserKind } from "@werft-ai/contracts";

/**
 * Whether a Werft user is, right now, a member of a channel the agent's Slack
 * install can see. False whenever that cannot be told: no live install or Slack
 * link, no bot token, the bot out of the channel, Slack failing or rate
 * limiting, a channel past the member limit. Never throws, so a caller hides
 * what it cannot confirm.
 */
export interface ChannelMemberCheckable {
  isMember(input: ChannelMemberQuestion): Promise<boolean>;
  /**
   * isMember with the unknown kept apart: `unconfirmed` whenever isMember
   * would answer false without knowing. For a check that must not widen
   * anything on a guess (a requester taken to have left).
   */
  membership(input: ChannelMemberQuestion): Promise<ChannelMembership>;
  /**
   * membership read from the cached list alone, for a read across sessions
   * (a list, a count): Slack is never asked while the caller waits.
   * `pending` when no list is cached: one is read in the background, and a
   * later read answers. A list close to its TTL answers and is read again
   * in the background.
   */
  cachedMembership(
    input: ChannelMemberQuestion,
  ): Promise<ChannelMembership | "pending">;
  /**
   * membership for whether someone may answer a request, with what waiting
   * cannot change kept apart as `unknowable`: no Slack link or live install,
   * no bot token configured, a channel past the member limit. `unconfirmed`
   * is left for what may answer later (Slack failing or rate limiting, a
   * store failing). A check that cannot tell the two apart answers
   * `unconfirmed`, as membership does. A failure of Werft's own storage
   * the caller marks as such throws, as in membership.
   */
  answerMembership(input: ChannelMemberQuestion): Promise<AnswerMembership>;
}

/**
 * The same answers for one read (`ReadingPolicy`), dropped with it: many
 * questions of the store go together.
 */
export interface ChannelMemberReads<
  Asked extends keyof ChannelMemberCheckable = keyof ChannelMemberCheckable,
> {
  forOneRead(): Pick<ChannelMemberCheckable, Asked>;
}

export type ChannelMemberQuestion = {
  workspaceId: string;
  agentId: string;
  channelId: string;
  userId: string;
};

export type ChannelMembership = "member" | "not_member" | "unconfirmed";

export type AnswerMembership = ChannelMembership | "unknowable";

/** A channel's cached member list; `checkedAt` is the database's clock. */
export type ChannelMemberRead = {
  memberIds: readonly string[] | null;
  checkedAt: Date;
  /** When the list `memberIds` holds was read from Slack; null with none. */
  fetchedAt: Date | null;
  /** The channel's latest void still kept, whether a list answers or not. */
  voidedAt: Date | null;
};

/**
 * The member lists read from Slack, kept `SLACK_MEMBER_CACHE_TTL_MS`. Only
 * Slack user ids and times; never what anyone wrote.
 */
export interface ChannelMemberStore {
  /**
   * The agent's live install (the newest active identity on a verified
   * install) and the user's active Slack link in that install's team.
   */
  subject(input: {
    workspaceId: string;
    agentId: string;
    userId: string;
  }): Promise<{ installationId: string; slackUserId: string } | null>;
  /**
   * The list read within the TTL and not voided since; null otherwise.
   * `checkedAt` is what a read from Slack after this passes to `remember`.
   */
  cached(installationId: string, channelId: string): Promise<ChannelMemberRead>;
  /**
   * Stores a list Slack answered for a read that began at `checkedAt`, as
   * read when it ends, so it answers a full TTL from then. Dropped, and then
   * the list must not answer either: `overtaken` when the channel was voided
   * since, a list was kept since, or the install was revoked or verified
   * again since; `stale` when the read took longer than a void is kept, so
   * one may have come and gone.
   */
  remember(
    installationId: string,
    channelId: string,
    memberIds: readonly string[],
    checkedAt: Date,
  ): Promise<"kept" | "overtaken" | "stale">;
  /** Voids the channel's list: someone joined or left it. */
  forget(installationId: string, channelId: string): Promise<void>;
}

/**
 * What keeps an install's app from reading any channel's members, as its last
 * read found, kept until Slack answers one. A failure of one channel alone is
 * not kept here.
 */
export interface SurfaceMemberCheckStore {
  failed(
    ref: { installationId: string; channelId: string },
    cause: SlackMemberCheckCause,
    againInSeconds: number,
  ): Promise<void>;
  answered(installationId: string): Promise<void>;
  /**
   * What the workspace's people are told of its live installs: of several
   * failing, one whose team the person has a linked account in goes first.
   * It never depends on what is kept from them. Null with none failing.
   */
  failureFor(input: {
    workspaceId: string;
    userId: string;
  }): Promise<SurfaceMemberCheckFailure | null>;
}

export type SurfaceMemberCheckFailure = {
  installationId: string;
  agentId: string;
  /** The channel whose read failed, to read again; never told to anyone. */
  channelId: string;
  cause: SlackMemberCheckCause;
  againAt: Date;
  /** Whether `againAt` has come, by the database's clock. */
  due: boolean;
  /** Whether the person has an account linked in the install's team. */
  linked: boolean;
};

/** What one person of an install's team is to it, as Slack last said. */
export type SurfacePersonKind = { slackUserId: string; kind: SlackUserKind };

/**
 * Who each person of an install's Slack team is to it, from a whole
 * `users.list` read and the `user_change` and `team_join` events since. Ids
 * and kinds only, never a name or the rest of a profile.
 */
export interface SurfacePeopleKindStore {
  /**
   * The kinds the store knows of `slackUserIds`, and when the install's
   * latest whole read began (null before one). `checkedAt` is the database's
   * clock, and what a whole read begun now passes to `rememberRead`.
   */
  kindsOf(
    installationId: string,
    slackUserIds: readonly string[],
  ): Promise<{
    readAt: Date | null;
    checkedAt: Date;
    kinds: ReadonlyMap<string, SlackUserKind>;
  }>;
  /**
   * Keeps a whole read that began at `startedAt`, past a kind an event told
   * later. `overtaken` when the install was revoked or verified again since;
   * `stale` when the read took longer than `SLACK_PEOPLE_KINDS_MAX_AGE_MS`.
   */
  rememberRead(
    installationId: string,
    people: readonly SurfacePersonKind[],
    startedAt: Date,
  ): Promise<"kept" | "overtaken" | "stale">;
  /**
   * One person's kind as an event at `seenAt` told it, for a verified
   * install, read whole or not yet; a kind told later stays, and within a
   * second of each other a guest or external wins.
   */
  applyChange(
    input: SurfacePersonKind & { installationId: string; seenAt: Date },
  ): Promise<void>;
}
