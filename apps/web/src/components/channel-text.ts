import type { components } from "@werft-ai/client";
import type { Translate } from "../i18n/i18n.tsx";

/**
 * A Slack channel as the server told this reader of it. One whose name it
 * withheld is said to be private and no more; one it has no name of is its id.
 */
export function channelText(
  t: Translate,
  channel: {
    /** Null when it is withheld with the name. */
    readonly id: string | null;
    readonly name: string | null;
    readonly is_private?: boolean | undefined;
  },
): string {
  if (channel.name !== null) return `#${channel.name}`;
  return channel.is_private || channel.id === null
    ? t("slack.privateChannel")
    : channel.id;
}

/**
 * An agent's home channel and the label before it. A private one whose name is
 * withheld says it is a channel itself, so its label does not.
 */
export function homeChannelText(
  t: Translate,
  items: Parameters<typeof lookedUpText>[1],
  home: { readonly id: string; readonly isPrivate: boolean },
): readonly [label: string, channel: string] {
  const found = items?.find((one) => one.id === home.id);
  const name = found?.state === "known" ? found.name : null;
  const is_private = home.isPrivate || found?.state === "unknown";
  return [
    t(name === null && is_private ? "slack.homeShort" : "slack.home"),
    channelText(t, { id: home.id, name, is_private }),
  ];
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
