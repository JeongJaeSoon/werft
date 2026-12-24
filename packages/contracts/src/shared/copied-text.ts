/** Run of characters a text may share with a message it must not copy. */
export const COPIED_TEXT_RUN = 40;

/**
 * The reason of a decision that stands in for one that kept copying a post a
 * search found. The control host says so in its reply's place, in the
 * thread's language; the words refused are sent nowhere.
 */
export const SEARCH_COPIED_REASON = "search_copied";

/** NFC, every run of white space one space, as code points. */
const codePoints = (text: string) =>
  Array.from(text.normalize("NFC").replace(/\s+/gu, " ").trim());

/**
 * Whether the text holds `COPIED_TEXT_RUN` code points in a row of a message,
 * compared after NFC and white-space folding: such a text copied it. A run
 * one of `elsewhere` holds as well was not copied of the message.
 */
export function copiesMessage(
  text: string,
  messages: readonly string[],
  elsewhere: readonly string[] = [],
): boolean {
  const points = codePoints(text);
  const fold = (texts: readonly string[]) =>
    texts
      .map((each) => codePoints(each).join(""))
      .filter((each) => each.length >= COPIED_TEXT_RUN);
  if (points.length < COPIED_TEXT_RUN) return false;
  const folded = fold(messages);
  let others: string[] | undefined;
  for (let i = 0; i + COPIED_TEXT_RUN <= points.length; i += 1) {
    const piece = points.slice(i, i + COPIED_TEXT_RUN).join("");
    if (!folded.some((message) => message.includes(piece))) continue;
    others ??= fold(elsewhere);
    if (!others.some((other) => other.includes(piece))) return true;
  }
  return false;
}
