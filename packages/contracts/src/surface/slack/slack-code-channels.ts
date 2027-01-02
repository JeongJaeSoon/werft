/**
 * The thread a Slack code channel is to Werft: the channel itself. Slack never
 * mints this ts, so it names no message; what is sent to it goes to the
 * channel, in no thread.
 */
export const SLACK_CHANNEL_THREAD_TS = "0000000000.000000";

/** Whether `threadTs` is a code channel itself, not a thread in a channel. */
export const isChannelThread = (threadTs: string): boolean =>
  threadTs === SLACK_CHANNEL_THREAD_TS;

/**
 * Where work asked to move to a code channel stands. `asked`: Slack has not
 * said yet; `open`: the work goes on there; `refused`: it stays in its thread;
 * `ended`: the work is over, its end not yet told in the origin thread;
 * `archived`: told, and the channel archived; `returned`: a person archived
 * the channel, and the work is back in its thread.
 */
export const CODE_CHANNEL_STATES = [
  "asked",
  "open",
  "refused",
  "ended",
  "archived",
  "returned",
] as const;
export type CodeChannelState = (typeof CODE_CHANNEL_STATES)[number];

/** Why work stays in its thread, as its asker is told. */
export const CODE_CHANNEL_REFUSALS = [
  "not_approved",
  "disabled",
  "shared",
  "direct",
  "private_session",
  "restricted",
  "user_not_enabled",
  "kind_unknown",
  "no_thread",
  "ended",
  "not_permitted",
  "open_failed",
] as const;
/**
 * Why a person's ask was refused. `not_permitted` calls off the move of one
 * whose access ended, which no one is told.
 */
export type CodeChannelRefusal = Exclude<
  (typeof CODE_CHANNEL_REFUSALS)[number],
  "not_permitted"
>;
/** What an ask is refused for at once; Slack's failure to open comes later. */
export type CodeChannelAskRefusal = Exclude<CodeChannelRefusal, "open_failed">;

/** What the person who asked is told of each reason the work stays. */
export const CODE_CHANNEL_REFUSAL_NOTICE = {
  not_approved: "codeChannelNotApproved",
  disabled: "codeChannelDisabled",
  shared: "codeChannelShared",
  direct: "codeChannelDirect",
  private_session: "codeChannelPrivateSession",
  restricted: "codeChannelRestricted",
  user_not_enabled: "codeChannelUserNotEnabled",
  kind_unknown: "codeChannelKindUnknown",
  no_thread: "codeChannelNoThread",
  ended: "codeChannelEnded",
  open_failed: "codeChannelOpenFailed",
} as const satisfies Record<CodeChannelRefusal, `codeChannel${string}`>;

/** Slack's bound on a code channel's name. */
export const CODE_CHANNEL_NAME_MAX = 200;
