import { SLACK_TEXT_MAX } from "./slack-outbox-render.ts";

/**
 * The most of a row's text the guard reads: more than the 50 sections of
 * 3,000 characters a post's blocks can show, so whatever goes out whole now
 * is read whole, while a longer text costs the guard no more.
 */
export const SLACK_GUARD_TEXT_MAX = SLACK_TEXT_MAX * 4;

/**
 * The text cut to what the guard reads, never between a surrogate pair. A
 * `tail` it ends with is kept: the cut comes out of what is before it.
 */
export function slackGuardSource(text: string, tail?: string): string {
  if (text.length <= SLACK_GUARD_TEXT_MAX) return text;
  const after = tail && text.endsWith(tail) ? `\n\n${tail}` : "";
  const room = SLACK_GUARD_TEXT_MAX - after.length;
  const last = text.charCodeAt(room - 1);
  const pair = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, room - (pair ? 1 : 0)) + after;
}
