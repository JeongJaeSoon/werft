import { useMutation, useQueryClient } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  formatClockTime,
  RefusalNote,
  SettingRow,
  Skeleton,
  Switch,
  Text,
} from "@werft-ai/ui";
import { LoadFailure } from "../../../components/load-failure.tsx";
import type { Notify } from "../../../components/toast.tsx";
import {
  responseServersKey,
  UnansweredAgentsNotice,
} from "../../../components/unanswered-agents.tsx";
import { useI18n } from "../../../i18n/i18n.tsx";
import { slackKey, useSlackProactive } from "./queries.ts";
import { slackFailure, slackReason } from "./shared.ts";

/**
 * What a new agent does until its first day is over: it answers when called,
 * and when it starts suggesting first. Nothing once it does, or is turned off.
 */
export function SlackFirstDay({ agentId }: { readonly agentId: string }) {
  const { t, locale } = useI18n();
  const data = useSlackProactive(agentId).data;
  if (data?.state !== "waiting" && data?.state !== "listening") return null;
  return (
    <p className="m-0 rounded-card bg-muted px-3 py-2.5 text-control text-muted-foreground">
      {data.state === "waiting"
        ? t("slack.proactive.firstDay.waiting")
        : t("slack.proactive.firstDay.listening", {
            time: formatClockTime(data.listening_until ?? "", locale, true),
          })}
    </p>
  );
}

/**
 * The agent's speaking first as one switch. Whoever reads the agent's Slack
 * tab sees it; the server says who may change it.
 */
export function SlackProactive({
  agentId,
  notify,
}: {
  readonly agentId: string;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const key = slackKey(client, agentId);
  const read = useSlackProactive(agentId);
  const toggle = useMutation({
    // A read still in flight would land after the save and undo it.
    onMutate: () => cache.cancelQueries({ queryKey: [...key, "proactive"] }),
    mutationFn: (enabled: boolean) =>
      unwrap(
        client.PUT("/v1/agents/{id}/slack/proactive", {
          params: { path: { id: agentId } },
          body: { enabled },
        }),
      ),
    onSuccess: (view) => {
      cache.setQueryData([...key, "proactive"], view);
      notify(
        t(
          view.state === "off"
            ? "slack.proactive.savedOff"
            : "slack.proactive.savedOn",
        ),
      );
      // Turning it on may have changed how the agent answers too.
      void cache.invalidateQueries({ queryKey: [...key, "conversation"] });
      void cache.invalidateQueries({ queryKey: responseServersKey(client) });
    },
    // A read started during the save may hold the old value; drop it and
    // read again now that the save is done.
    onSettled: () =>
      cache.invalidateQueries({ queryKey: [...key, "proactive"] }),
  });
  const data = read.data;
  const title = t("slack.proactive");
  if (data === undefined)
    return (
      <SettingRow
        title={title}
        meta={
          read.error ? (
            <LoadFailure
              error={read.error}
              guidance={slackReason(read.error, t)}
              kept={false}
              onRetry={() => void read.refetch()}
            />
          ) : (
            <Skeleton className="h-4 w-48" label={t("status.loading.title")} />
          )
        }
      />
    );
  const off = data.state === "off";
  const locked = off && data.unavailable !== null;
  return (
    <SettingRow
      title={title}
      description={t(
        locked ? "slack.proactive.unavailable" : "slack.proactive.hint",
      )}
      control={
        data.can_manage ? (
          <Switch
            checked={!off}
            aria-disabled={toggle.isPending || locked}
            onCheckedChange={(checked) => {
              if (!locked) toggle.mutate(checked);
            }}
          />
        ) : undefined
      }
      actions={
        data.can_manage ? undefined : (
          <Text as="span" variant="sub">
            {t(off ? "slack.off" : "slack.on")}
          </Text>
        )
      }
      meta={
        <>
          {off ? null : <UnansweredAgentsNotice agentId={agentId} />}
          {toggle.error ? (
            <RefusalNote>{slackFailure(toggle.error, t)}</RefusalNote>
          ) : null}
        </>
      }
    />
  );
}
