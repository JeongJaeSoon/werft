import type { components } from "@werft-ai/client";
import type { Translate } from "../i18n/i18n.tsx";

/**
 * A Slack channel as the server told this reader of it. One whose name it
 * withheld is said to be private, with its id; one it has no name of is its
 * id alone.
 */
export function channelText(
  t: Translate,
  channel: {
    readonly id: string;
    readonly name: string | null;
    readonly is_private?: boolean | undefined;
  },
): string {
  if (channel.name !== null) return `#${channel.name}`;
  return channel.is_private
    ? t("slack.privateChannel", { id: channel.id })
    : channel.id;
}

/**
 * The same of a channel looked up by id: `unknown` is a name withheld. Null
 * while the lookup has not answered.
 */
export function lookedUpText(
  t: Translate,
  items:
    | components["schemas"]["LookupSlackChannelsResponse"]["items"]
    | undefined,
  id: string,
): string | null {
  const found = items?.find((one) => one.id === id);
  return found === undefined
    ? null
    : channelText(t, {
        id,
        name: found.state === "known" ? found.name : null,
        is_private: true,
      });
}
