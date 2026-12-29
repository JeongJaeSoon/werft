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

/** A person or channel as Slack writes it in a message, its name if given. */
const SLACK_REFERENCE = /<([@#])[A-Z0-9]+(?:\|([^<>|]*))?>/g;

const onOneLine = (text: string): string =>
  normalizeSessionTitle(
    text.replace(SLACK_REFERENCE, (_, sign: string, name?: string) =>
      name ? sign + name : "",
    ),
  );

/**
 * The title a session gets from its first message when none was given.
 * Deterministic and model-free: a Slack person or channel reads by its name,
 * and is left out when the message has only its id; whitespace collapsed,
 * then cut on a grapheme boundary so an emoji or a combined character is
 * never split. Null when nothing is left.
 */
export function deriveSessionTitle(text: string): string | null {
  const normalized = onOneLine(text);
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
    let title: string | null;
    try {
      title = await checkedWith(rules && { rules }, () =>
        deriveSessionTitle(
          // Again on one line, where a value broken over two is whole.
          maskAnswer(onOneLine(maskAnswer(text.slice(0, READ_MAX)))),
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
