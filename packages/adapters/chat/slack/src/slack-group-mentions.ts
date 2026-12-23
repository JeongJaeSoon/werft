import { mapCodeAndText } from "./slack-presentation.ts";

// Group notifications as Slack controls, and the bare words an app could
// have Slack turn into them. The agent never calls a whole channel or group.
const GROUP_CONTROL =
  /(^|(?<![ \t])[ \t]+)?(?:<!(?:here|channel|everyone)(?:\|[^<>\n]*)?>|<!subteam\^[^<>\n]*>)([ \t]+)?/gim;
const GROUP_WORD =
  /(^|(?<![ \t])[ \t]+)?(?<![A-Za-z0-9@.])@(?:here|channel|everyone)(?![A-Za-z0-9])([ \t]+)?/gim;

// One space stays where the mention stood between two words.
const dropSpaced = (_: string, before?: string, after?: string) =>
  before && after ? " " : "";

/**
 * The text without group mentions, outside code: code shows them as written and
 * escaped, so they notify no one there.
 */
export function stripSlackGroupMentions(text: string): string {
  return mapCodeAndText(
    text,
    (part) =>
      part.replace(GROUP_CONTROL, dropSpaced).replace(GROUP_WORD, dropSpaced),
    (code) => code,
  );
}
