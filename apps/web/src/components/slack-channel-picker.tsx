import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { isApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Button, FieldError, Input, Text } from "@werft-ai/ui";
import { useId, useState } from "react";
import { queryKeysOf } from "../api/queries.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { parseSlackChannelId } from "./team-channel.ts";

/** What is typed, and the channel it names (null while it names none). */
export type ChannelPick = {
  readonly text: string;
  readonly channelId: string | null;
  /** The text stands for a set channel this reader may not be told of. */
  readonly untold?: true;
};

/** The pick a pasted channel id or link makes; a name names none yet. */
export const pickOf = (text: string): ChannelPick => ({
  text,
  channelId: parseSlackChannelId(text),
});

/**
 * Names a Slack channel for a team: type part of a public channel's name to
 * search the workspace's installed Slack app, or paste a channel id or link,
 * the only way to name a private channel. Where no app is installed the
 * search is gone and only the paste is left.
 */
export function SlackChannelPicker({
  teamId,
  pick,
  onChange,
  label,
  invalid = false,
  readOnly = false,
}: {
  readonly teamId: string;
  readonly pick: ChannelPick;
  readonly onChange: (next: ChannelPick) => void;
  readonly label: string;
  /** The caller found the text unusable, as a save of it would. */
  readonly invalid?: boolean;
  readonly readOnly?: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const id = useId();
  const search =
    pick.channelId === null && !pick.untold && pick.text.trim() !== ""
      ? pick.text.trim()
      : null;
  const found = useQuery({
    queryKey: [...queryKeysOf(client).team(teamId), "slack-channels", search],
    queryFn: () =>
      unwrap(
        client.GET("/v1/teams/{team_id}/slack-channels", {
          params: {
            path: { team_id: teamId },
            query: { q: search ?? "", limit: 8 },
          },
        }),
      ),
    enabled: search !== null,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });
  // Kept once seen: the next keystroke asks again, and until the answer comes
  // the search guidance would otherwise flash back.
  const [noApp, setNoApp] = useState(false);
  if (!noApp && isApiError(found.error, "SLACK_NOT_INSTALLED")) setNoApp(true);
  const items = found.data?.items ?? [];
  const settled = search !== null && !found.isFetching;
  const nothing = settled && !found.isError && items.length === 0;
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        name="managing-slack-channel"
        className="max-w-80"
        autoComplete="off"
        spellCheck={false}
        placeholder={t("teams.channel.placeholder")}
        value={pick.text}
        readOnly={readOnly}
        aria-label={label}
        aria-invalid={invalid || nothing || undefined}
        aria-describedby={`${id}-${noApp ? "hint" : "search"}`}
        onChange={(event) => onChange(pickOf(event.target.value))}
      />
      {noApp ? null : (
        <Text id={`${id}-search`} variant="meta">
          {t("teams.channel.hintSearch")}
        </Text>
      )}
      {search !== null && items.length > 0 ? (
        <ul aria-label={t("teams.channel.results")} className="flex flex-col">
          {items.map((channel) => (
            <li key={channel.id}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full max-w-80 justify-start"
                title={`#${channel.name}`}
                onClick={() =>
                  onChange({ text: `#${channel.name}`, channelId: channel.id })
                }
              >
                {/* A channel name runs to 80 characters. */}
                <span className="min-w-0 truncate">{`#${channel.name}`}</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {noApp ? (
        <Text id={`${id}-hint`} variant="meta">
          {t("teams.channel.hintNoApp")}
        </Text>
      ) : null}
      <FieldError>
        {invalid || nothing ? t("teams.channel.invalid") : undefined}
      </FieldError>
    </div>
  );
}
