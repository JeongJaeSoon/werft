/**
 * Whether Slack text mentions the bot. Slack writes a user mention as
 * `<@ID>` or `<@ID|name>`, so an id counts only when the bar or the
 * bracket ends it: another user whose id begins with the bot's is no mention.
 */
export function mentionsBot(text: string, botUserId: string): boolean {
  return text.includes(`<@${botUserId}>`) || text.includes(`<@${botUserId}|`);
}
