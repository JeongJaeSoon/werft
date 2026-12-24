/**
 * Whether Slack text mentions the bot. Slack writes a user mention as
 * `<@ID>` or `<@ID|name>`, so an id counts only when the bar or the
 * bracket ends it: another user whose id begins with the bot's is no mention.
 */
export function mentionsBot(text: string, botUserId: string): boolean {
  return text.includes(`<@${botUserId}>`) || text.includes(`<@${botUserId}|`);
}

/**
 * The text a turn gets: the bot's own mention taken out, with or without
 * the display name Slack may put after a `|`.
 */
export function withoutBotMention(text: string, botUserId: string): string {
  return text
    .replace(new RegExp(`<@${botUserId}(?:\\|[^>]*)?>`, "g"), "")
    .trim();
}

/**
 * The channel a line for a post's writers goes to, and whether the post is in
 * the channel itself: the thread under it is one nobody has opened yet.
 */
export function placeOf(
  channelId: string,
  dm: boolean,
  threadTs: string,
  ts: string,
): { channelId: string; aloneInChannel?: true } {
  return !dm && threadTs === ts
    ? { channelId, aloneInChannel: true }
    : { channelId };
}
