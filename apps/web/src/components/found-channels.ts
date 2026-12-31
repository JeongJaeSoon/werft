import type { AnswerChannelsRead } from "@werft-ai/contracts";
import { formatTableDateTime } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";
import { channelText } from "./channel-text.ts";

// As many as the line Slack shows names; a test keeps it the contract's value.
export const CHANNELS_NAMED = 3;

/** The channels of a line that says where something was read or found. */
export function useFoundChannels() {
  const { t, locale } = useI18n();
  const list = (shown: readonly string[]) => {
    const channels = shown
      .slice(0, CHANNELS_NAMED)
      .join(locale === "ja" ? "、" : ", ");
    const count = shown.length - CHANNELS_NAMED;
    return count > 0
      ? t("dm.answer.channelsMore", { channels, count })
      : channels;
  };
  /** Those a search found posts in, with the day; null for none. */
  const found = ({
    search,
    found_at,
  }: Pick<AnswerChannelsRead, "found_at"> & {
    readonly search: readonly Parameters<typeof channelText>[1][];
  }) =>
    found_at === undefined
      ? null
      : {
          channels: list(search.map((channel) => channelText(t, channel))),
          day: formatTableDateTime(found_at, locale, { dateAlone: true }),
        };
  return { list, found };
}
