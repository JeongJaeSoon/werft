import type { SlackMemberCheckCause } from "@werft-ai/contracts";
import { SlackApiError, SlackRateLimitedError } from "./slack-api-error.ts";
import { isTokenRefused } from "./slack-channel-join.ts";

// Slack's answers about the one channel asked for, or about its pages.
const BOT_IS_OUT = new Set(["channel_not_found", "not_in_channel"]);
const ONE_CHANNEL: ReadonlySet<string> = new Set([
  ...BOT_IS_OUT,
  "fetch_members_failed",
  "invalid_cursor",
]);

const CAUSE_OF: ReadonlyMap<string, SlackMemberCheckCause> = new Map([
  ["token_revoked", "disconnected"],
  ["account_inactive", "disconnected"],
  ["invalid_auth", "credentials"],
  ["not_authed", "credentials"],
  ["token_expired", "credentials"],
  ["missing_scope", "missing_scope"],
]);

/**
 * What a failed member read says of the whole app; null when Slack answered
 * about that channel alone, which also says the app itself is answered.
 */
export function memberCheckCauseOf(
  error: unknown,
): SlackMemberCheckCause | null {
  if (error instanceof SlackRateLimitedError) return "rate_limited";
  if (!(error instanceof SlackApiError)) return "unknown";
  switch (error.failure) {
    case "unreachable":
    case "timeout":
      return error.failure;
    case "http_status":
    case "unexpected_answer":
      return "unreadable";
    case "slack_error":
      return ONE_CHANNEL.has(error.code)
        ? null
        : (CAUSE_OF.get(error.code) ?? "unknown");
  }
}

/**
 * Whether a member read failed for what only a person can put right: Slack
 * takes nothing from the app as it is, or the bot is out of the channel.
 */
export const memberCheckNeedsPerson = (error: unknown): boolean =>
  isTokenRefused(error) ||
  (error instanceof SlackApiError &&
    error.answered &&
    BOT_IS_OUT.has(error.code));
