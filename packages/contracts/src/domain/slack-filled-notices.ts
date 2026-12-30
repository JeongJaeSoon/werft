import type { UserLocale } from "../access-control/auth.ts";
import { SLACK_NOTICE_MESSAGES, slackNoticeText } from "./slack-notices.ts";

/** An address as code, so Slack makes no link of a host the session chose. */
export const addressCode = ({ host, port }: { host: string; port: number }) =>
  `\`${host.includes(":") ? `[${host}]` : host}:${port}\``;

/** One of the lines about asking for an address, the address filled in. */
export const addressAskText = (
  locale: UserLocale,
  message:
    | "addressAsk"
    | "addressAsked"
    | "addressAskedBefore"
    | "addressAskOpen"
    | "addressAskShut",
  address: { host: string; port: number },
): string =>
  SLACK_NOTICE_MESSAGES[locale][message].replace("{address}", () =>
    addressCode(address),
  );

/** How many refused addresses a turn's line names before it counts the rest. */
export const EGRESS_DENIED_NAMED = 5;

/**
 * The line under a turn's answer naming the addresses the egress refused in
 * it, with the agent's page where a manager asks for them when there is one.
 * Each address is code, so Slack makes no link of a host the session chose.
 */
export function egressDeniedText(
  locale: UserLocale,
  addresses: readonly { host: string; port: number }[],
  link?: string,
): string {
  const copy = SLACK_NOTICE_MESSAGES[locale];
  const named = addresses
    .slice(0, EGRESS_DENIED_NAMED)
    .map(addressCode)
    .join(", ");
  const rest = addresses.length - EGRESS_DENIED_NAMED;
  const hosts =
    rest > 0
      ? copy.egressDeniedMore
          .replace("{hosts}", () => named)
          .replace("{count}", String(rest))
      : named;
  const line = copy.egressDenied.replace("{hosts}", () => hosts);
  return link === undefined
    ? line
    : `${line}\n[${copy.egressDeniedPage}](${link})`;
}

/**
 * The line a channel that turned public hears, in the notice languages a
 * channel post carries (it has no one reader), Korean first.
 */
export function slackChannelNowPublicText(count: number): string {
  return (["ko", "ja"] as const)
    .map((locale) =>
      slackNoticeText(locale, { message: "channelNowPublic", count }),
    )
    .join("\n");
}

/**
 * The line a channel's thread gets when a person sets it to "only when
 * mentioned": `person` and `bot` are the Slack mentions of whoever pressed
 * and of the agent's bot, filled in as given.
 */
export function listenChangedText(
  locale: UserLocale,
  who: { person: string; bot: string },
): string {
  return SLACK_NOTICE_MESSAGES[locale].listenChanged
    .replaceAll("{person}", () => who.person)
    .replaceAll("{bot}", () => who.bot);
}

export function replyUndeliveredText(
  locale: UserLocale,
  people: readonly string[],
): string {
  return SLACK_NOTICE_MESSAGES[locale].replyUndelivered.replaceAll(
    "{people}",
    () => people.join(" "),
  );
}

/**
 * What is added to that line once it is undone. `agentOff`: the agent's
 * speaking first is off, so the channel hears every message again but no
 * suggestion will go out.
 */
export function listenUndoneText(
  locale: UserLocale,
  input: { person: string; agentOff: boolean },
): string {
  const messages = SLACK_NOTICE_MESSAGES[locale];
  return messages[
    input.agentOff ? "listenUndoneAgentOff" : "listenUndone"
  ].replaceAll("{person}", () => input.person);
}
