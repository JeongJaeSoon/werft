/** The names a text's Slack notation is read with; null for one not told. */
export type ChatNamer = {
  person(slackUserId: string): Promise<string | null>;
  channel(channelId: string): Promise<string | null>;
};

// Slack escapes a "<" of the words themselves, so none stands inside one.
export const NOTATION =
  /<(?:@([UW][A-Z0-9]+)|#([CGD][A-Z0-9]+)|!subteam\^[A-Z0-9]+|!(here|channel|everyone)|!date\^[^|<>]*|((?:https?:\/\/|mailto:)[^|<>\s]+))(?:\|([^<>]*))?>/g;

const sameLink = (url: string, label: string) =>
  url.replace(/^(?:https?:\/\/|mailto:)/, "").replace(/\/$/, "") ===
  label.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** A link: its words, if it has its own, and where it goes. */
export function chatLinkText(url: string, label: string | undefined): string {
  const address = url.replace(/^mailto:/, "");
  return !label || sameLink(url, label) ? address : `${label} (${address})`;
}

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
    else if (url !== undefined) parts.push(chatLinkText(url, label));
    else parts.push(label || "@…");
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
