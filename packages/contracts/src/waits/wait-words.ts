import { z } from "zod";

// The words a wait is written in: something the agent hangs on to carry on
// with its work once an outside thing happens.

export const waitIdSchema = z.guid().brand<"WaitId">();
export type WaitId = z.infer<typeof waitIdSchema>;

/**
 * Where a wait is. One row goes from arming to its end: a woken turn that
 * arms again puts the same row back to `waiting`, so who asked, the end date
 * and the failures seen carry over without being copied.
 */
export const WAIT_STATE_VALUES = [
  "waiting",
  "waking",
  "held",
  "ended",
] as const;
export type WaitState = (typeof WAIT_STATE_VALUES)[number];

/** What a wait waits for: `time` is a set time coming, in a session. */
export const WAIT_TARGET_KIND_VALUES = [
  "pr_checks",
  "pr_review",
  "pr_merged",
  "slack_reply",
  "time",
] as const;
export type WaitTargetKind = (typeof WAIT_TARGET_KIND_VALUES)[number];

/** Why a wait stopped short of waking; it stays listed until a person acts. */
export const WAIT_HELD_REASON_VALUES = [
  // Woken turns failed the same way three times.
  "same_failure",
  // The agent's month reached the share its own work may spend.
  "budget",
  // Its session reached the limit the installation holds every session to.
  "session_limit",
  // Its session waits on a person, stopped, or has a turn cut off.
  "work_stopped",
  // An emergency stop of its agent, channel or workspace. Turning that on
  // again does not lift it: a person who asks for more there does.
  "emergency_stopped",
] as const;
export type WaitHeldReason = (typeof WAIT_HELD_REASON_VALUES)[number];

/**
 * What a `same_failure` hold really was, where its woken turns were refused
 * the model and did not break: the agent's month (`budget`), the session's
 * own limit, a model of unknown price, more than one of those (`limits`), or
 * some of those and some failures (`mixed`).
 */
export const WAIT_HELD_CAUSE_VALUES = [
  "budget",
  "session_limit",
  "unknown_price",
  "limits",
  "mixed",
] as const;
export type WaitHeldCause = (typeof WAIT_HELD_CAUSE_VALUES)[number];

/** Why a wait ended. */
export const WAIT_END_REASON_VALUES = [
  // The woken turn ended without arming again.
  "done",
  // Its end date passed, waiting or held.
  "expired",
  "cancelled_by_person",
  "cancelled_by_agent",
  // The turn that asked for its push did not complete, so nothing was pushed.
  "push_cancelled",
  // Its session closed, or the agent was deleted or left its channel, or the
  // message it rests on was deleted.
  "place_gone",
  // Its channel is shared with another organization now.
  "channel_shared",
  // The agent may no longer read its repository.
  "repository_gone",
  // The person who asked can no longer use the agent or reach the session.
  "asker_gone",
  // What it waited for came, in work someone not known to be a member took
  // part in: a person has to write for it to go on.
  "needs_person",
  // A person started its session over. The one end a person may take back:
  // the wait is armed again as it was, and is theirs from then on.
  "restarted",
] as const;
export type WaitEndReason = (typeof WAIT_END_REASON_VALUES)[number];

/** What starting a session over ends, that a person may arm again. */
export const REARM_TYPE_VALUES = ["wait", "follow_up"] as const;
export type RearmType = (typeof REARM_TYPE_VALUES)[number];

/** Why what a restart ended may not be armed again. */
export const REARM_BLOCK_VALUES = [
  // Someone did already.
  "rearmed",
  // Its end date, or the time it was set for, has come.
  "past",
  // Its pull request was closed, or merged under a wait for anything else.
  "pull_request_closed",
  // The same thing is waited for already.
  "taken",
  // Its note is gone: a message it rested on was deleted, or its Slack app.
  "note_deleted",
] as const;
export type RearmBlock = (typeof REARM_BLOCK_VALUES)[number];

/** The holds and ends the person who asked must hear of: they may have to act. */
export type WaitStopReason =
  | Exclude<WaitHeldReason, "work_stopped" | "emergency_stopped">
  | Extract<WaitEndReason, "expired" | "asker_gone" | "needs_person">;

// The inbound event box: one row for each thing from outside on its way to
// becoming an agent's turn, kept as the record of what moved the agent.

/**
 * Where an inbound event came from: GitHub as the server read it, Slack, or
 * Werft itself, whose push for the session did not go through or whose clock
 * reached the time set.
 */
export const INBOUND_SOURCE_VALUES = [
  "github_read",
  "slack",
  "werft_push",
  "werft_clock",
] as const;
export type InboundSource = (typeof INBOUND_SOURCE_VALUES)[number];

/** What happened: the same words as what a wait waits for. */
export const INBOUND_KIND_VALUES = WAIT_TARGET_KIND_VALUES;
export type InboundKind = WaitTargetKind;

/** What an inbound event was for: a wait, or nothing waiting on it. */
export const INBOUND_TARGET_KIND_VALUES = ["wait", "none"] as const;
export type InboundTargetKind = (typeof INBOUND_TARGET_KIND_VALUES)[number];

/**
 * Where an inbound event is. It stays `received` while what it is for is
 * held; `delivered` (one turn stood up), `dropped` (a rule kept it from
 * one) and `failed` (it broke on the way) are its end.
 */
export const INBOUND_STATE_VALUES = [
  "received",
  "delivered",
  "dropped",
  "failed",
] as const;
export type InboundState = (typeof INBOUND_STATE_VALUES)[number];

/** Why an inbound event was dropped by rule, not by a fault. */
export const INBOUND_DROP_REASON_VALUES = [
  // A review by someone with no write access to the repository.
  "not_repository_writer",
  // A bot's, a guest's, or a reply from a channel shared with another org.
  "not_a_person",
  // The reply was a mention, so it already went its own way to a turn.
  "already_a_turn",
  // What it was for ended or was turned off meanwhile.
  "target_ended",
  // What it was for was held, and its end date passed.
  "expired",
  // A new commit came while it was held, so what was seen is stale.
  "superseded",
  // The person who asked can no longer use the agent or left the channel.
  "asker_gone",
  // Told to the person who asked instead: they have to write for more.
  "needs_person",
  // Checks that passed, or an approval with no words.
  "nothing_to_do",
  // Checks that failed on a commit someone else pushed.
  "not_own_commit",
  // Checks that failed after the agent stopped mending them.
  "fix_limit",
  // Checks run again on a commit whose failures were looked at twice.
  "commit_limit",
] as const;
export type InboundDropReason = (typeof INBOUND_DROP_REASON_VALUES)[number];
