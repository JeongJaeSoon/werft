import type { SurfaceOutboxBody, SurfaceOutboxClaim } from "@werft-ai/platform";
import { slackCutLine } from "./slack-cut-line.ts";
import { SLACK_TEXT_MAX } from "./slack-outbox-render.ts";

/**
 * Whether a row carries what a person typed on the web into their own DM. It
 * goes out letter for letter, as the web shows it: no mark-up is read in it,
 * and what would call people stands there as written and calls no one.
 */
export const typedForDm = (
  row: Pick<SurfaceOutboxClaim, "kind" | "channelId">,
): boolean =>
  row.kind === "input_mirror" ||
  (row.kind === "instruction" && row.channelId.startsWith("D"));

/**
 * Such words as `text` of a post Slack reads no mark-up in (`mrkdwn: false`),
 * which still reads what stands in angle brackets.
 */
export function slackTypedText(body: SurfaceOutboxBody): string {
  const text = body.text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  if (text.length <= SLACK_TEXT_MAX) return text;
  const said = `…\n\n${slackCutLine(body)}`;
  // Neither an escape nor a surrogate pair is cut in two.
  const kept = text
    .slice(0, SLACK_TEXT_MAX - said.length)
    .replace(/&[a-z]{0,3}$|[\ud800-\udbff]$/, "");
  return kept + said;
}
