/**
 * Text a reviewer cannot see: control characters other than tab and line
 * ends (a NUL included), zero-width and invisible operators, bidi marks and
 * controls, and tag characters.
 */
export const HIDDEN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is the point
  /[\u{0}-\u{8}\u{B}\u{C}\u{E}-\u{1F}\u{7F}\u{61C}\u{180E}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{FEFF}\u{E0000}-\u{E007F}]/gu;

// What else is drawn as nothing: variation selectors, blank fillers, soft
// hyphens, C1 controls and annotation marks.
const BLANK =
  /[\p{Default_Ignorable_Code_Point}\u{80}-\u{9F}\u{FFF9}-\u{FFFB}]/u;

// The joiners, selectors and tags of an emoji are seen as that emoji. The
// flag that knows whole sequences is no part of the compile target's syntax.
const PICTURE =
  "\\p{Extended_Pictographic}\\p{Emoji_Modifier}?[\\u{FE0E}\\u{FE0F}]?";
const EMOJI = new RegExp(
  `${PICTURE}(?:\\u{200D}${PICTURE})+|\\p{Extended_Pictographic}[\\u{FE0E}\\u{FE0F}]|\\p{RGI_Emoji}`,
  "gv",
);

/**
 * Whether the text holds a character a person reading it does not see, or
 * one that changes the order they read it in. An emoji's own do not count.
 */
export function holdsUnseen(text: string): boolean {
  const rest = text.replace(EMOJI, " ");
  return rest.search(HIDDEN) !== -1 || rest.search(BLANK) !== -1;
}
