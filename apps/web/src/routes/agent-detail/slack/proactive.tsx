import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type components, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  CompactList,
  CompactRow,
  ConfirmDialog,
  FieldError,
  formatTimestamp,
  SettingRow,
  SettingsSection,
  Skeleton,
  Switch,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { useManagesAgent } from "../../../components/agent-access.tsx";
import { LoadFailure } from "../../../components/load-failure.tsx";
import type { Notify } from "../../../components/toast.tsx";
import {
  responseServersKey,
  UnansweredAgentsNotice,
} from "../../../components/unanswered-agents.tsx";
import {
  type Locale,
  type MessageKey,
  type Translate,
  useI18n,
} from "../../../i18n/i18n.tsx";
import { reasonCodeOf } from "../../workspace-slack.tsx";
import {
  slackKey,
  useSlackBindings,
  useSlackChannelNames,
  useSlackProactive,
} from "./queries.ts";
import {
  type Binding,
  SECTION,
  SECTION_TARGET,
  slackFailure,
  slackReason,
} from "./shared.ts";

type Proactive = components["schemas"]["AgentProactive"];

/** Past this many channels a sentence names three and counts the rest. */
const NAMED_MAX = 4;
const NAMED_SHORT = 3;
const WEEK_MS = 7 * 86_400_000;
const CHANGED = {
  slack: {
    by: "slack.proactive.changedSlackBy",
    anon: "slack.proactive.changedSlack",
  },
  web: {
    by: "slack.proactive.changedWebBy",
    anon: "slack.proactive.changedWeb",
  },
} as const satisfies Record<"slack" | "web", Record<"by" | "anon", MessageKey>>;

const joinNames = (names: readonly string[], t: Translate) =>
  names.length > NAMED_MAX
    ? t("slack.proactive.more", {
        names: names.slice(0, NAMED_SHORT).join(", "),
        count: names.length - NAMED_SHORT,
      })
    : names.join(", ");

function sentenceOf(
  data: Proactive,
  proposing: readonly string[],
  calling: readonly string[],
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
  if (proposing.length > 0 && calling.length > 0)
    return t("slack.proactive.sentence.mixed", {
      proposing: joinNames(proposing, t),
      calling: joinNames(calling, t),
    });
  if (proposing.length > 0) return t("slack.proactive.sentence.allProposing");
  if (calling.length > 0) return t("slack.proactive.sentence.allCalling");
  return t("slack.proactive.sentence.noChannels");
}

/** Who changed a channel to answer only when called, and when; empty if no one did. */
function changedLine(row: Binding, t: Translate, locale: Locale): string {
  const changed = row.listen_changed;
  if (!changed) return "";
  const at = new Date(changed.at);
  const day = new Intl.DateTimeFormat(
    locale,
    Date.now() - at.getTime() < WEEK_MS
      ? { weekday: "long" }
      : { month: "short", day: "numeric" },
  ).format(at);
  const words = CHANGED[changed.via];
  const where = t(changed.by_name === null ? words.anon : words.by, {
    name: changed.by_name ?? "",
  });
  return `${where} · ${day}`;
}

/**
 * The agent's speaking first as one line: a switch, a sentence that says what
 * it does in which channels, and the channels that answer only when called,
 * each with a way back. Whoever reads the agent's Slack tab sees it; the
 * server says who may change it.
 */
export function SlackProactiveSection({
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
  const manages = useManagesAgent();
  const [confirming, setConfirming] = useState(false);
  // A channel the read says is shared has no button; one Slack shared after
  // that read is found by its refused save, which swaps the button too.
  const [shared, setShared] = useState<ReadonlySet<string>>(new Set());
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
  const revert = useMutation({
    mutationFn: (row: Binding) =>
      unwrap(
        client.PUT("/v1/agents/{id}/slack-bindings", {
          params: { path: { id: agentId } },
          body: {
            channel_id: row.external_surface_id,
            mode: row.mode,
            listen: "free",
            home: row.home,
            ceiling: row.ceiling,
          },
        }),
      ),
    onSuccess: () => notify(t("slack.proactive.reverted")),
    onError: (failure, row) => {
      if (reasonCodeOf(failure) === "external_shared_channel")
        setShared((before) => new Set(before).add(row.id));
    },
    onSettled: () =>
      cache.invalidateQueries({ queryKey: [...key, "bindings"] }),
  });
  const live =
    bindings.data?.items.filter(
      (row) =>
        row.surface_kind !== "dm" &&
        row.status === "ready" &&
        row.mode === "on" &&
        !row.emergency_stop,
    ) ?? [];
  const calling = live.filter((row) => row.listen === "mention");
  const proposing = live.filter((row) => row.listen === "free");
  const names = useSlackChannelNames(
    agentId,
    live.map((row) => row.external_surface_id ?? ""),
    manages,
  );
  const nameOf = (row: Binding) => {
    const found = names.data?.items.find(
      (item) => item.id === row.external_surface_id && item.state === "known",
    );
    return found
      ? `#${found.name}`
      : t("slack.channelId", { id: row.external_surface_id ?? "" });
  };
  const data = read.data;
  const ready =
    data !== undefined &&
    bindings.data !== undefined &&
    !(manages && live.length > 0 && names.isPending);
  const failure =
    (data === undefined && read.error) ||
    (bindings.data === undefined && bindings.error) ||
    null;
  const off = data?.state === "off";
  const locked = off && data?.unavailable !== null;
  const refused =
    revert.isError && revert.variables && !shared.has(revert.variables.id)
      ? revert.variables
      : null;
  const flip = (checked: boolean) => {
    if (locked) return;
    if (checked && data?.switches_mention_path) setConfirming(true);
    else toggle.mutate(checked);
  };
  return (
    <SettingsSection
      id={SECTION.proactive}
      tabIndex={-1}
      className={SECTION_TARGET}
      titleAs="h3"
      title={t("slack.proactive")}
      rows={
        data && ready ? (
          <SettingRow
            title={t("slack.proactive")}
            description={sentenceOf(
              data,
              proposing.map(nameOf),
              calling.map(nameOf),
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
                {off ? (
                  <Text variant="sub">{t("slack.proactive.offNote")}</Text>
                ) : (
                  <>
                    {calling.length > 0 ? (
                      <Text variant="sub" aria-hidden="true">
                        {t("slack.proactive.listCap", {
                          count: calling.length,
                        })}
                      </Text>
                    ) : null}
                    {calling.length > 0 ? (
                      <CompactList
                        aria-label={t("slack.proactive.listCap", {
                          count: calling.length,
                        })}
                      >
                        {calling.map((row) => (
                          <CompactRow
                            key={row.id}
                            trailing={
                              row.external_shared === true ||
                              shared.has(row.id) ? (
                                <Text as="span" variant="sub">
                                  {t("slack.proactive.shared")}
                                </Text>
                              ) : data.can_manage ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  aria-label={t("slack.proactive.revertOf", {
                                    channel: nameOf(row),
                                  })}
                                  aria-disabled={revert.isPending}
                                  once={true}
                                  onClick={() => {
                                    if (!revert.isPending) revert.mutate(row);
                                  }}
                                >
                                  {t("slack.proactive.revert")}
                                </Button>
                              ) : undefined
                            }
                          >
                            <Text as="span" weight="medium">
                              {nameOf(row)}
                            </Text>
                            <Text as="span" variant="sub">
                              {changedLine(row, t, locale)}
                            </Text>
                          </CompactRow>
                        ))}
                      </CompactList>
                    ) : null}
                    <Text variant="sub">{t("slack.proactive.addNote")}</Text>
                    <Text variant="sub">{t("slack.proactive.threadNote")}</Text>
                    <UnansweredAgentsNotice agentId={agentId} />
                  </>
                )}
                {toggle.error ? (
                  <FieldError>{slackFailure(toggle.error, t)}</FieldError>
                ) : null}
                {refused ? (
                  <FieldError>
                    {t("slack.proactive.revertFailed", {
                      channel: nameOf(refused),
                      reason: slackFailure(revert.error, t),
                    })}
                  </FieldError>
                ) : null}
              </>
            }
          />
        ) : undefined
      }
    >
      {ready ? null : failure ? (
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
        <Skeleton className="h-16 w-full" label={t("status.loading.title")} />
      )}
      <ConfirmDialog
        open={confirming && data?.switches_mention_path === true}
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
    </SettingsSection>
  );
}
