import { useMutation, useQueryClient } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { FieldError, SettingRow, Switch, Text } from "@werft-ai/ui";
import { useManagesAgent } from "../../../components/agent-access.tsx";
import { LoadFailure } from "../../../components/load-failure.tsx";
import type { Notify } from "../../../components/toast.tsx";
import { useI18n } from "../../../i18n/i18n.tsx";
import { slackKey, useSlackSettings } from "./queries.ts";
import { slackFailure, slackReason } from "./shared.ts";

export function SlackMentionOnly({
  agentId,
  notify,
}: {
  readonly agentId: string;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const manages = useManagesAgent();
  const settings = useSlackSettings(agentId);
  const update = useMutation({
    onMutate: async () => {
      // A read still in flight would land after the save and undo it.
      await cache.cancelQueries({
        queryKey: [...slackKey(client, agentId), "settings"],
      });
    },
    mutationFn: (checked: boolean) =>
      unwrap(
        client.PUT("/v1/agents/{id}/slack/app/settings", {
          params: {
            path: { id: agentId },
            header: { "Idempotency-Key": crypto.randomUUID() },
          },
          body: { mention_only: checked },
        }),
      ),
    onSuccess: (saved) => {
      cache.setQueryData([...slackKey(client, agentId), "settings"], saved);
      notify(
        t(
          saved.mention_only
            ? "slack.mentionOnlySavedOn"
            : "slack.mentionOnlySavedOff",
        ),
      );
    },
    // A read started during the save may hold the old value; drop it and
    // read again now that the save is done.
    onSettled: () =>
      cache.invalidateQueries({
        queryKey: [...slackKey(client, agentId), "settings"],
      }),
  });
  const lost = settings.isError && !settings.data;
  return (
    <SettingRow
      title={t("slack.mentionOnly")}
      description={t("slack.mentionOnlyHint")}
      status={
        <Text as="span" variant="sub">
          {lost
            ? "—"
            : settings.data
              ? t(settings.data.mention_only ? "slack.on" : "slack.off")
              : null}
        </Text>
      }
      meta={
        settings.error || update.error ? (
          <>
            {settings.error ? (
              <LoadFailure
                error={settings.error}
                guidance={slackReason(settings.error, t)}
                kept={settings.data !== undefined}
                onRetry={() => void settings.refetch()}
              />
            ) : null}
            {update.error ? (
              <FieldError>{slackFailure(update.error, t)}</FieldError>
            ) : null}
          </>
        ) : undefined
      }
      control={
        lost || !manages ? null : (
          <Switch
            aria-label={t("slack.mentionOnly")}
            checked={settings.data?.mention_only ?? false}
            aria-disabled={!settings.isSuccess || update.isPending}
            onCheckedChange={(checked) => {
              if (settings.isSuccess && !update.isPending)
                update.mutate(checked);
            }}
          />
        )
      }
    />
  );
}
