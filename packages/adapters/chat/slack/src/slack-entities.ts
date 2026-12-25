import { withoutBotMention } from "./slack-mention.ts";

/**
 * Slack escapes only `&`, `<` and `>` in a message's text. Read in one
 * pass, so `&amp;amp;` is the text `&amp;` and no other HTML entity is touched.
 * Run it last: Slack notation (`<@U1>`, `<url|text>`) is read on the raw text,
 * so an escaped `&lt;@U1&gt;` never becomes a mention.
 */
export function unescapeSlackText(text: string): string {
  return text.replace(/&(amp|lt|gt);/g, (_, name: string) =>
    name === "amp" ? "&" : name === "lt" ? "<" : ">",
  );
}

/** An invisible character that keeps `<` and what follows from being read as one. */
const WORD_JOINER = "\u2060";

/** An escaped `<` that opens the form of a mention, not markup (`<!DOCTYPE`). */
const TYPED_MENTION =
  /&lt;(?=@[A-Z0-9]|!(?:here|channel|everyone)[|&>]|!subteam\^)/g;

/**
 * A post's text as it is held to be judged: decoded, with a mention its writer
 * only typed (`&lt;@U1&gt;`) still told from one Slack made, which is read
 * there after the escapes are gone.
 */
export const heldSlackText = (text: string): string =>
  unescapeSlackText(text.replace(TYPED_MENTION, `&lt;${WORD_JOINER}`));

/** A held text (`heldSlackText`) as its writer typed it. */
export const typedSlackText = (held: string): string =>
  held.replaceAll(`<${WORD_JOINER}`, "<");

/**
 * What one post asks. A held text an edit changed (`edited`) is decoded
 * already; the agent's mention is still taken out of it, as an edit may add
 * one (a stop, say).
 */
export function requestTextOf(
  text: string,
  edited: string | undefined,
  botUserId: string,
): string {
  return edited === undefined
    ? unescapeSlackText(withoutBotMention(text, botUserId))
    : typedSlackText(withoutBotMention(edited, botUserId));
}
