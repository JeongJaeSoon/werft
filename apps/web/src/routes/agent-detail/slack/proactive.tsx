import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type components, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  ConfirmDialog,
  FieldError,
  formatTimestamp,
  SettingRow,
  Skeleton,
  Switch,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { LoadFailure } from "../../../components/load-failure.tsx";
import type { Notify } from "../../../components/toast.tsx";
import {
  responseServersKey,
  UnansweredAgentsNotice,
} from "../../../components/unanswered-agents.tsx";
import { type Locale, type Translate, useI18n } from "../../../i18n/i18n.tsx";
import { slackKey, useSlackBindings, useSlackProactive } from "./queries.ts";
import { type Binding, slackFailure, slackReason } from "./shared.ts";

type Proactive = components["schemas"]["AgentProactive"];

/** How many channels do which: the list of channels under it names them. */
function sentenceOf(
  data: Proactive,
  proposing: number,
  calling: number,
  t: Translate,
  locale: Locale,
): string {
  if (data.state === "off")
    return t(
      data.unavailable
        ? "slack.proactive.unavailable"
        : "slack.proactive.sentence.off",
    );
  if (data.state === "waiting") return t("slack.proactive.sentence.waiting");
  if (data.state === "listening")
    return t("slack.proactive.sentence.listening", {
      time: formatTimestamp(data.listening_until ?? "", locale),
    });
  if (proposing > 0 && calling > 0)
    return t("slack.proactive.sentence.mixed", { proposing, calling });
  if (proposing > 0) return t("slack.proactive.sentence.allProposing");
  if (calling > 0) return t("slack.proactive.sentence.allCalling");
  return t("slack.proactive.sentence.noChannels");
}

/**
 * The agent's speaking first as one row: a switch, and a sentence that says
 * what it does in which channels. Whoever reads the agent's Slack tab sees
 * it; the server says who may change it.
 */
export function SlackProactive({
  agentId,
  notify,
}: {
  readonly agentId: string;
  readonly notify: Notify;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const key = slackKey(client, agentId);
  const read = useSlackProactive(agentId);
  const bindings = useSlackBindings(agentId);
  const [confirming, setConfirming] = useState(false);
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
      setConfirming(false);
      notify(
        t(
          view.state === "off"
            ? "slack.proactive.savedOff"
            : "slack.proactive.savedOn",
        ),
      );
      // Turning it on may have raised the conversation switch too.
      void cache.invalidateQueries({ queryKey: [...key, "notice"] });
      void cache.invalidateQueries({ queryKey: responseServersKey(client) });
    },
    onError: () => setConfirming(false),
    // A read started during the save may hold the old value; drop it and
    // read again now that the save is done.
    onSettled: () =>
      cache.invalidateQueries({ queryKey: [...key, "proactive"] }),
  });
  const live =
    bindings.data?.items.filter(
      (row) =>
        row.surface_kind !== "dm" &&
        row.status === "ready" &&
        row.mode === "on" &&
        !row.emergency_stop,
    ) ?? [];
  const countOf = (listen: Binding["listen"]) =>
    live.filter((row) => row.listen === listen).length;
  const data = read.data;
  const title = t("slack.proactive");
  if (data === undefined || bindings.data === undefined) {
    const failure =
      (data === undefined && read.error) ||
      (bindings.data === undefined && bindings.error) ||
      null;
    return (
      <SettingRow
        title={title}
        meta={
          failure ? (
            <LoadFailure
              error={failure}
              guidance={slackReason(failure, t)}
              kept={false}
              onRetry={() => {
                for (const query of [read, bindings])
                  if (query.isError) void query.refetch();
              }}
            />
          ) : (
            <Skeleton className="h-4 w-48" label={t("status.loading.title")} />
          )
        }
      />
    );
  }
  const off = data.state === "off";
  const locked = off && data.unavailable !== null;
  const flip = (checked: boolean) => {
    if (locked) return;
    if (checked && data.switches_mention_path) setConfirming(true);
    else toggle.mutate(checked);
  };
  return (
    <>
      <SettingRow
        title={title}
        description={sentenceOf(
          data,
          countOf("free"),
          countOf("mention"),
          t,
          locale,
        )}
        control={
          data.can_manage ? (
            <Switch
              checked={!off}
              aria-disabled={toggle.isPending || locked}
              onCheckedChange={flip}
            />
          ) : undefined
        }
        meta={
          <>
            <Text variant="sub">
              {t(
                off ? "slack.proactive.offNote" : "slack.proactive.threadNote",
              )}
            </Text>
            {off ? null : <UnansweredAgentsNotice agentId={agentId} />}
            {toggle.error ? (
              <FieldError>{slackFailure(toggle.error, t)}</FieldError>
            ) : null}
          </>
        }
      />
      <ConfirmDialog
        open={confirming && data.switches_mention_path}
        onOpenChange={(open) => {
          if (!toggle.isPending) setConfirming(open);
        }}
        title={t("slack.proactive.confirmTitle")}
        consequence={t("slack.proactive.confirmBody")}
        confirmLabel={t("slack.proactive.confirm")}
        cancelLabel={t("common.cancel")}
        busy={toggle.isPending}
        onConfirm={() => toggle.mutate(true)}
      />
    </>
  );
}
