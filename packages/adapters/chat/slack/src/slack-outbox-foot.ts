import type { SurfaceOutboxBody } from "@werft-ai/platform";
import type { SlackTextGuard } from "./slack-outbox-render.ts";

/**
 * What Werft says of the work under the post, its words guarded as the text
 * is. The links are Werft's own, to a post of the same channel and to the web.
 */
export function slackOutboxFoot(
  body: SurfaceOutboxBody,
  guard: SlackTextGuard = (text) => text,
): string | undefined {
  if (body.foot === undefined) return undefined;
  const { text, link, web } = body.foot;
  const parts = [
    ...(text === "" ? [] : [guard(text)]),
    ...[link, web].flatMap((to) => (to ? [`<${to.url}|${to.label}>`] : [])),
  ];
  return parts.length === 0 ? undefined : parts.join(" · ");
}
