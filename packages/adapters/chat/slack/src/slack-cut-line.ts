import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import type { SurfaceOutboxBody } from "@werft-ai/platform";

const CUT: Readonly<Record<UserLocale, { answer: string; writing: string }>> = {
  ko: {
    answer: "답이 길어 앞부분만 올렸습니다.",
    writing: "글이 길어 앞부분만 올렸습니다.",
  },
  ja: {
    answer: "回答が長いため、最初の部分だけを投稿しました。",
    writing: "文章が長いため、最初の部分だけを投稿しました。",
  },
  en: {
    answer: "The answer is long, so only its first part is posted here.",
    writing: "The message is long, so only its first part is posted here.",
  },
};

/** What a post that holds only the start of its text says of that. */
export function slackCutLine({
  locale,
  sender,
}: Pick<SurfaceOutboxBody, "locale" | "sender">): string {
  const words = CUT[locale ?? DEFAULT_USER_LOCALE];
  // A person's own writing goes out under their name.
  return sender === undefined ? words.answer : words.writing;
}

/** `text`, which is only the start of a longer one, with `line` to say so. */
export function withCutLine(text: string, line: string, tail?: string): string {
  if (!tail || !text.endsWith(tail)) return `${text}\n\n${line}`;
  return `${text.slice(0, -tail.length).trimEnd()}\n\n${line}\n\n${tail}`;
}
