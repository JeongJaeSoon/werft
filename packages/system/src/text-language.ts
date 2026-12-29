export type TextLanguage = "ko" | "en" | "ja";

// What says nothing of the language around it: a quoted line, code, a link, a
// Slack control, and a name with a path, a dot, a number or an underscore in
// it. A name is read whole and judged after, so a long one takes no longer than
// its length.
const CODE_OR_NAME =
  /^>.*$|```[\s\S]*?```|`[^`]*`|<[^<>\n]*>|https?:\/\/\S+|[\w.#@/-]+/gm;
const NOT_A_WORD = /[^A-Za-z-]/;
const HANGUL = /\p{Script=Hangul}+/gu;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]+/gu;
const LATIN = /[A-Za-z][A-Za-z'’-]*/g;
/** The fewest Latin words that read as English and not as names. */
const LATIN_WORDS_MIN = 3;
/** How much of a text is read: enough to say its language. */
export const LANGUAGE_READ_MAX = 4_000;

const count = (text: string, pattern: RegExp) =>
  text.match(pattern)?.length ?? 0;

/**
 * Which of the console's languages the start of a text reads as, by its
 * script; null when it does not say. Korean and Japanese text carries English names, so each
 * run of theirs weighs two Latin words.
 */
export function textLanguage(text: string): TextLanguage | null {
  const prose = text
    .slice(0, LANGUAGE_READ_MAX)
    .replace(CODE_OR_NAME, (part) => (NOT_A_WORD.test(part) ? " " : part));
  const korean = count(prose, HANGUL);
  const japanese = count(prose, JAPANESE);
  const latin = count(prose, LATIN);
  const most = Math.max(korean, japanese);
  if (most > 0 && most * 2 >= latin) return korean >= japanese ? "ko" : "ja";
  return latin >= LATIN_WORDS_MIN ? "en" : null;
}
