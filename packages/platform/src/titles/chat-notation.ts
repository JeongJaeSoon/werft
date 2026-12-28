/** The names a text's Slack notation is read with; null for one not told. */
export type ChatNamer = {
  person(slackUserId: string): Promise<string | null>;
  channel(channelId: string): Promise<string | null>;
};

const NOTATION =
  /<(?:@([UW][A-Z0-9]+)|#([CGD][A-Z0-9]+)|!subteam\^[A-Z0-9]+|!(here|channel|everyone)|!date\^[^|>]*|((?:https?:\/\/|mailto:)[^|>\s]+))(?:\|([^>]*))?>/g;

const sameLink = (url: string, label: string) =>
  url.replace(/^(?:https?:\/\/|mailto:)/, "").replace(/\/$/, "") ===
  label.replace(/^https?:\/\//, "").replace(/\/$/, "");

/**
 * A Slack post's text as a person reads it there. A channel's own label is
 * never used: Slack writes a private channel's name into it, whoever reads.
 * What no name is told for goes through `unnamed`.
 */
export async function readableChatText(
  text: string,
  namer: ChatNamer,
  unnamed: (sign: "@" | "#", id: string) => string,
): Promise<string> {
  const parts: (string | Promise<string>)[] = [];
  let read = 0;
  for (const match of text.matchAll(NOTATION)) {
    const [whole, person, channel, many, url, label] = match;
    parts.push(text.slice(read, match.index));
    read = match.index + whole.length;
    if (person !== undefined) {
      parts.push(
        namer.person(person).then((name) => {
          const known = name ?? label;
          return known ? `@${known}` : unnamed("@", person);
        }),
      );
    } else if (channel !== undefined) {
      parts.push(
        namer
          .channel(channel)
          .then((name) => (name ? `#${name}` : unnamed("#", channel))),
      );
    } else if (many !== undefined) parts.push(`@${many}`);
    else if (url !== undefined) {
      const address = url.replace(/^mailto:/, "");
      parts.push(
        !label || sameLink(url, label) ? address : `${label} (${address})`,
      );
    } else parts.push(label || "@…");
  }
  if (parts.length === 0) return text;
  parts.push(text.slice(read));
  return (await Promise.all(parts)).join("");
}

/**
 * Any other text, which may quote a Slack post: as it is, but for the labels
 * of channels, whose names are told to their members alone.
 */
export const withoutChannelLabels = (text: string): string =>
  text.replace(/<#([CGD][A-Z0-9]+)\|[^>]*>/g, "<#$1>");

/** Whether a text holds notation `readableChatText` would change. */
export const hasChatNotation = (text: string): boolean =>
  text.search(NOTATION) !== -1;

/** For a title, which everyone reads alike and no screen words again. */
export const unnamedInTitle = (sign: "@" | "#"): string => `${sign}…`;

const NO_NAMES: ChatNamer = {
  person: async () => null,
  channel: async () => null,
};

/** The text without a name asked for: what the title's model is shown. */
export const chatTextWithoutNames = (text: string): Promise<string> =>
  readableChatText(text, NO_NAMES, unnamedInTitle);
