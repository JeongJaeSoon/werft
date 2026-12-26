/**
 * Where the text of an answer's turn holds what it is made of, as offsets:
 * the answer's own words up to `words`, then the posts quoted after them,
 * oldest first.
 */
export type AnswerParts = {
  words: number;
  posts: readonly { own: boolean; at: number; end: number }[];
};

/** What a person asked for, and what the agent had asked them back about it. */
export type AskedWords = { text: string; askedBack?: string };

const unquoted = (text: string) => text.replace(/^> ?/gmu, "");

const joined = (texts: readonly string[]) =>
  texts.filter((text) => text.trim() !== "").join("\n\n");

/**
 * A turn's text with the person's own words told apart from the agent's: their
 * posts in the order they wrote them, the answer last. The whole text is
 * theirs where nothing was quoted beside it.
 */
export function askedWordsOf(
  text: string,
  parts: AnswerParts | undefined,
): AskedWords {
  if (parts === undefined) return { text };
  const said = (own: boolean) =>
    parts.posts
      .filter((post) => post.own === own)
      .map(({ at, end }) => unquoted(text.slice(at, end)));
  const askedBack = joined(said(true));
  return {
    text: joined([...said(false), text.slice(0, parts.words)]),
    ...(askedBack === "" ? {} : { askedBack }),
  };
}
