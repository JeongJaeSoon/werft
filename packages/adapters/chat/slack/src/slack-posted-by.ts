import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import type { SurfaceOutboxClaim } from "@werft-ai/platform";
import { escapeSlackControls } from "./slack-presentation.ts";

const WORDS: Readonly<Record<UserLocale, (name: string) => string>> = {
  ko: (name) => `${name}님이 올림`,
  ja: (name) => `${name}さんが投稿`,
  en: (name) => `Posted by ${name}`,
};

// A name past this is cut: the line stays one short line.
const NAME_MAX = 80;

type Post = Pick<SurfaceOutboxClaim, "kind" | "body">;

/**
 * The line under a result a personal session posted to its thread: who
 * posted it, and nothing else. It names no account and no server, which the
 * post does not know. Null for any other row.
 */
export function slackPostedByText(post: Post): string | null {
  if (post.kind !== "thread_post") return null;
  const name = [...(post.body.posted_by?.replace(/\s+/g, " ").trim() ?? "")];
  if (name.length === 0) return null;
  const shown =
    name.length <= NAME_MAX
      ? name.join("")
      : `${name.slice(0, NAME_MAX - 1).join("")}…`;
  return WORDS[post.body.locale ?? DEFAULT_USER_LOCALE](shown);
}

/** The line as a context block: plain text, so a name is never a link or mention. */
export function slackPostedByBlocks(post: Post): unknown[] {
  const text = slackPostedByText(post);
  return text === null
    ? []
    : [
        {
          type: "context",
          elements: [{ type: "plain_text", text, emoji: false }],
        },
      ];
}

/** The line as a post's text takes it after its own words; "" without one. */
export function slackPostedBySuffix(
  post: Post,
  guard: (text: string) => string = (text) => text,
): string {
  const text = slackPostedByText(post);
  return text === null ? "" : `\n\n${escapeSlackControls(guard(text))}`;
}
