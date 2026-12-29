import {
  normalizeSessionTitle,
  SESSION_TITLE_MAX_GRAPHEMES,
  titleGraphemes,
} from "@werft-ai/contracts";
import {
  type CompanyRules,
  checkedWith,
  maskAnswer,
  partsAroundHidden,
  SecretFilterError,
  showsHidden,
  type TextOwner,
  type WorkspaceRulesOf,
} from "@werft-ai/system";
import { chatTextWithoutNames, tellsSomething } from "./nameless-text.ts";

/** A text without its Slack names; "" when what is left says nothing. */
function withoutNames(text: string): string {
  const said = chatTextWithoutNames(text);
  return said !== text && !tellsSomething(said) ? "" : said;
}

/**
 * The title a session gets from its first message when none was given.
 * Deterministic and model-free: the people and channels a Slack message names
 * are left out, as anybody reads a title; whitespace collapsed, then cut on a
 * grapheme boundary so an emoji or a combined character is never split. Null
 * when nothing is left, or nothing that says what the message is about.
 */
export const deriveSessionTitle = (text: string): string | null =>
  cutToTitle(onOneLine(text));

const onOneLine = (text: string): string =>
  normalizeSessionTitle(withoutNames(text));

function cutToTitle(normalized: string): string | null {
  if (normalized === "") return null;
  const parts = titleGraphemes(normalized);
  if (parts.length <= SESSION_TITLE_MAX_GRAPHEMES) return normalized;
  const kept = parts
    .slice(0, SESSION_TITLE_MAX_GRAPHEMES - 1)
    .join("")
    .trimEnd();
  return `${kept}…`;
}

/** What of a text a title is cut from. */
const READ_MAX = 64 * 1024;

/**
 * The title of a text, as `deriveSessionTitle` cuts it once its secret values
 * are hidden. Null as well when they could not be told.
 */
export type TitleOf = (text: string) => Promise<string | null>;

/** Reads the rules once: a title may be cut where the store cannot be read. */
export async function titlesFor(
  rulesOf: WorkspaceRulesOf | undefined,
  owner: TextOwner,
): Promise<TitleOf> {
  let rules: CompanyRules | null;
  try {
    rules = (await rulesOf?.(owner)) ?? null;
  } catch {
    return async () => null;
  }
  return async (text) => {
    // The ids in Slack's names are no value a rule is for.
    const said = withoutNames(text.slice(0, READ_MAX));
    let title: string | null;
    try {
      title = await checkedWith(rules && { rules }, () =>
        cutToTitle(
          // Again on one line, where a value broken over two is whole.
          maskAnswer(normalizeSessionTitle(maskAnswer(said))),
        ),
      );
    } catch (error) {
      if (!(error instanceof SecretFilterError)) throw error;
      return null;
    }
    // Blanks left so little that a value may go on past what was read.
    return text.length > READ_MAX && !title?.endsWith("…") ? null : title;
  };
}

/** With no `titleIn` of the caller's, under Werft's own rules alone. */
export async function derivedTitle(
  titleIn: TitleOf | undefined,
  owner: TextOwner,
  text: string,
): Promise<string | null> {
  return (titleIn ?? (await titlesFor(undefined, owner)))(text);
}

/**
 * Whether a title is one cut from the text, with or without its values hidden:
 * by which rules they were is no longer known.
 */
export function isTitleOf(title: string | null, text: string): boolean {
  if (title === null || title === deriveSessionTitle(text)) return true;
  // A cut may leave the start of a marker.
  const shown = title.replace(/(?:\[[^\]]*)?…$/, "");
  if (!showsHidden(shown) && !/\[[^\]]*…$/.test(title)) return false;
  const whole = onOneLine(text);
  let at = 0;
  return partsAroundHidden(shown).every((part, nth) => {
    const start = whole.indexOf(part, at);
    at = start + part.length;
    return nth === 0 ? start === 0 : start >= 0;
  });
}
