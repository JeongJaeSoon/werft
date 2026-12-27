/**
 * How long a channel's member list read from Slack answers the member check.
 * Events cannot keep it right on their own: a deleted channel sends none, so
 * this expiry is what bounds a stale answer.
 */
export const SLACK_MEMBER_CACHE_TTL_MS = 5 * 60_000;
