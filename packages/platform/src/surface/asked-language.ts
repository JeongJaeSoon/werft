import type { UserLocale } from "@werft-ai/contracts";
import { LANGUAGE_NAMES } from "../agents/index.ts";
import {
  ASKED_BACK_LINE,
  PROPOSED_TASK_LINE,
  READING_LABEL,
  STARTER_WORDS_LABEL,
  WOKEN_TASK_LINE,
} from "../conversations/index.ts";
import { textLanguage } from "../text-language.ts";
import { EARLIER_POSTS_LABEL } from "./own-account-work.ts";

/** What the platform puts after a person's words in the message of a turn. */
const AFTER_WORDS = [READING_LABEL, ASKED_BACK_LINE, EARLIER_POSTS_LABEL];

/** The language a first message was given with, at the start of its line. */
const GIVEN = new RegExp(
  `^(?:The person wrote|This was offered to people) in (${Object.values(LANGUAGE_NAMES).join("|")})\\. `,
  "m",
);

const localeNamed = (name: string | undefined): UserLocale | null =>
  (Object.keys(LANGUAGE_NAMES) as UserLocale[]).find(
    (locale) => LANGUAGE_NAMES[locale] === name,
  ) ?? null;

/**
 * The language a turn that is no person's going on was asked for in, read
 * from its message: of the person's own words where it has some, not of what
 * the platform wrote around them. Null when they do not say.
 */
export function askedLanguage(message: string): UserLocale | null {
  const given = localeNamed(GIVEN.exec(message)?.[1]);
  if (
    message.startsWith(PROPOSED_TASK_LINE) ||
    message.startsWith(WOKEN_TASK_LINE)
  ) {
    const [, said] = message.split(`\n\n${STARTER_WORDS_LABEL}\n`);
    return (said === undefined ? null : textLanguage(said)) ?? given;
  }
  const words = AFTER_WORDS.reduce(
    (text, label) => text.split(`\n\n${label}\n`)[0] ?? text,
    message,
  );
  return textLanguage(words) ?? given;
}

/** The English name alone was missed more often. */
const OWN_NAME: Readonly<Record<UserLocale, string>> = {
  ko: " (한국어)",
  en: "",
  ja: " (日本語)",
};

/**
 * Said after the input of a turn the platform wrote, whose language is
 * nobody's: a model takes the last message it reads for the person's.
 */
export const askedInLine = (language: UserLocale): string => {
  const name = `${LANGUAGE_NAMES[language]}${OWN_NAME[language]}`;
  return `The person this work is for asked for it in ${name}. Write to them in ${name}, your final answer above all, whatever language the text above and what you read are in, unless your settings or your instructions name another language to answer in, or they write to you in another.`;
};
