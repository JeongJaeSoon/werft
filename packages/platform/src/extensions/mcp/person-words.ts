const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">" };

/** `<@U1>`, `<#C1|name>` and `<!here>`, which an agent reads as a name or not. */
const MENTION = /<[@#!][^<>]*>/g;
/** `<url|label>` as Slack writes a link, and `[label](url)`. */
const LINK = /<([^<>|\s]+)\|([^<>]*)>|\[([^[\]]*)\]\(([^()\s]+)\)/g;

/** Of one letter alone, nobody could say whose word it is. */
const FEWEST_LETTERS = 2;

const lettersOf = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "");

/** The letters of a text, with its links whole, by label and by address. */
function readingsOf(text: string): string[] {
  const plain = text
    .replace(/&(amp|lt|gt);/g, (_all, name: string) => ENTITIES[name] ?? "")
    .replace(MENTION, " ");
  return [
    plain,
    plain.replace(LINK, (_all, _url, label, name) => label ?? name),
    plain.replace(LINK, (_all, url, _label, _name, to) => url ?? to),
  ].map(lettersOf);
}

/**
 * Whether `words` stand in one of the texts `written`, letter for letter:
 * spaces, line breaks, punctuation, letter case and the marks of links and
 * emphasis do not count, as a quote seldom keeps them.
 */
export function wordsStandIn(
  words: string,
  written: readonly string[],
): boolean {
  const quotes = readingsOf(words).filter(
    (quote) => quote.length >= FEWEST_LETTERS,
  );
  return (
    quotes.length > 0 &&
    written.some((text) =>
      readingsOf(text).some((reading) =>
        quotes.some((quote) => reading.includes(quote)),
      ),
    )
  );
}
