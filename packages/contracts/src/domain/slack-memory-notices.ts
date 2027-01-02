import type { UserLocale } from "../access-control/auth.ts";
import { slackLineText } from "../notices/slack-lines.ts";

type Moved = {
  /** Who moved them, by their Werft name. */
  person: string;
  /** Where they went; `other` is a folder the channel is not told of. */
  to: { kind: "everyone" } | { kind: "team"; name: string } | { kind: "other" };
  count: number;
};

const EVERYONE: Record<UserLocale, string> = {
  ko: "모두",
  en: "Everyone",
  ja: "全員",
};

/**
 * What a private channel is told once memory learned in it was moved, or moved
 * back. `members` goes only where nobody from outside the company reads it;
 * null when there is nothing to add to `plain`. Neither ever says what a file
 * is called or which folder it was in.
 */
export function memoryMovedText(
  locale: UserLocale,
  { person, to, count }: Moved,
  back = false,
): { plain: string; members: string | null } {
  const plain = back ? "back_plain" : "moved_plain";
  return {
    plain: slackLineText(locale, "memory.moved", {}, plain),
    members:
      to.kind === "other"
        ? null
        : slackLineText(
            locale,
            "memory.moved",
            {
              person,
              count,
              folder: to.kind === "everyone" ? EVERYONE[locale] : to.name,
            },
            back ? "back" : "moved",
          ),
  };
}
