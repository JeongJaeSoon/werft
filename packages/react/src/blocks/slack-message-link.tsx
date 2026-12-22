import type { SlackStartChannel } from "@werft-ai/contracts";
import { Link } from "@werft-ai/ui";
import type { JSX } from "react";
import { type BlockText, useBlockText } from "./text.ts";

/** Opens the Slack message an input came from, in a new tab. */
export function SlackMessageLink({
  href,
}: {
  readonly href: string;
}): JSX.Element {
  const { t } = useBlockText();
  return (
    <Link
      href={href}
      target="_blank"
      newTabLabel={t("session.slackLink.newTab")}
      className="whitespace-nowrap"
    >
      {t("session.slackLink")}
    </Link>
  );
}

/**
 * "Slack #payments-ops": the channel an input came from, by name. A private
 * channel the viewer is not in, or one Slack could not name, is "Slack" alone.
 */
export function slackChannelWords(
  t: BlockText,
  channel: SlackStartChannel | null | undefined,
): string {
  return channel?.name
    ? t("session.channel.slackNamed", { name: channel.name })
    : t("session.channel.slack");
}

/**
 * Where a Slack input came from, in the grey of the line it sits in; it opens
 * the Slack message when Slack gave a link for it.
 */
export function SlackSource({
  channel,
  permalink,
}: {
  readonly channel: SlackStartChannel | null | undefined;
  readonly permalink: string | null | undefined;
}): JSX.Element {
  const { t } = useBlockText();
  const words = slackChannelWords(t, channel);
  if (!permalink) return <span className="text-muted-foreground">{words}</span>;
  return (
    <Link
      href={permalink}
      target="_blank"
      newTabLabel={t("session.slackLink.newTab")}
      underline="always"
      className="whitespace-nowrap font-normal text-muted-foreground decoration-1 decoration-current/40 hover:decoration-current"
    >
      {words}
    </Link>
  );
}
