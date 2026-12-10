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
