import type { SlackMemberCheckCause } from "@werft-ai/contracts";
import { SlackApiError, SlackRateLimitedError } from "./slack-api-error.ts";

// Slack's answers about the one channel asked for, or about its pages.
const ONE_CHANNEL: ReadonlySet<string> = new Set([
  "channel_not_found",
  "not_in_channel",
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
