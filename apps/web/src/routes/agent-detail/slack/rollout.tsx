import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type components, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  ConfirmDialog,
  FieldError,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  SettingsSection,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { useEffect, useId, useState } from "react";
import { LoadFailure } from "../../../components/load-failure.tsx";
import type { Notify } from "../../../components/toast.tsx";
import { useI18n } from "../../../i18n/i18n.tsx";
import { slackKey, useSlackNotice } from "./queries.ts";
import {
  SECTION,
  SECTION_TARGET,
  slackFailure,
  slackReason,
} from "./shared.ts";

type Switchboard = components["schemas"]["GetSlackNoticeResponse"];
type Rollout = Switchboard["rollout"];

const LABEL = {
  off: "slack.rollout.off",
  shadow: "slack.rollout.shadow",
  on: "slack.rollout.on",
} as const;

const SAVED = {
  off: "slack.rollout.savedOff",
  shadow: "slack.rollout.savedShadow",
  on: "slack.rollout.savedOn",
} as const;

const isRollout = (value: string): value is Rollout =>
  value === "off" || value === "shadow" || value === "on";

/**
 * The agent's conversation switch: off, shadow or on. Whoever reads the
 * agent's Slack tab sees it; the server says who may change it. On is offered
 * from shadow only, as the server takes it, and asks first.
 */
export function SlackRolloutSection({
  agentId,
  notify,
}: {
  readonly agentId: string;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const read = useSlackNotice(agentId);
  const key = [...slackKey(client, agentId), "notice"];
  const [confirming, setConfirming] = useState(false);
  const needsShadowId = useId();
  const change = useMutation({
    mutationFn: (rollout: Rollout) =>
      unwrap(
        client.POST("/v1/agents/{id}/slack/notice/rollout", {
          params: { path: { id: agentId } },
          body: { rollout },
        }),
      ),
    onSuccess: (view) => {
      cache.setQueryData(key, view);
      setConfirming(false);
      notify(t(SAVED[view.rollout]));
    },
    // Refused because the switch changed under the reader: show it now.
    onError: () => {
      setConfirming(false);
      void cache.invalidateQueries({ queryKey: key });
    },
  });
  const data = read.data;
  const canConfirm = data?.rollout === "shadow" && data.can_approve;
  // A read that shows the switch off shadow, or the reader no longer one who
  // may change it, drops the question: it never comes back on its own.
  useEffect(() => {
    if (!canConfirm) setConfirming(false);
  }, [canConfirm]);
  const pick = (value: string) => {
    if (change.isPending || !isRollout(value) || value === data?.rollout) {
      return;
    }
    if (value === "on") setConfirming(true);
    else change.mutate(value);
  };
  return (
    <SettingsSection
      id={SECTION.rollout}
      tabIndex={-1}
      className={SECTION_TARGET}
      titleAs="h3"
      title={t("slack.rolloutSection")}
      box={true}
    >
      {read.isPending ? (
        <Skeleton className="h-16 w-full" label={t("status.loading.title")} />
      ) : !data ? (
        <LoadFailure
          error={read.error}
          guidance={slackReason(read.error, t)}
          kept={false}
          onRetry={() => void read.refetch()}
        />
      ) : (
        <>
          <SettingRow
            title={t("slack.rollout")}
            description={t("slack.rolloutHint")}
            status={
              data.can_approve ? null : (
                <Text as="span" variant="sub">
                  {t(LABEL[data.rollout])}
                </Text>
              )
            }
            // Below the text, not beside it: three labels leave a phone's text
            // column a few letters wide.
            meta={
              <>
                {data.can_approve ? (
                  <SegmentedControl
                    className="mt-2 self-start"
                    aria-label={t("slack.rollout")}
                    aria-busy={change.isPending || undefined}
                    value={data.rollout}
                    onValueChange={pick}
                  >
                    <SegmentedControlItem value="off">
                      {t(LABEL.off)}
                    </SegmentedControlItem>
                    <SegmentedControlItem value="shadow">
                      {t(LABEL.shadow)}
                    </SegmentedControlItem>
                    <SegmentedControlItem
                      value="on"
                      disabled={data.rollout === "off"}
                      aria-describedby={
                        data.rollout === "off" ? needsShadowId : undefined
                      }
                    >
                      {t(LABEL.on)}
                    </SegmentedControlItem>
                  </SegmentedControl>
                ) : (
                  <Text as="span" variant="sub">
                    {t("slack.rollout.adminOnly")}
                  </Text>
                )}
                {data.can_approve && data.rollout === "off" ? (
                  <Text as="span" variant="sub" id={needsShadowId}>
                    {t("slack.rollout.onNeedsShadow")}
                  </Text>
                ) : null}
                {change.error ? (
                  <FieldError>{slackFailure(change.error, t)}</FieldError>
                ) : null}
              </>
            }
          />
          <ConfirmDialog
            open={confirming && canConfirm}
            onOpenChange={(open) => {
              if (!change.isPending) setConfirming(open);
            }}
            title={t("slack.rollout.confirmTitle")}
            consequence={t("slack.rolloutHint")}
            confirmLabel={t("slack.rollout.confirm")}
            cancelLabel={t("common.cancel")}
            busy={change.isPending}
            onConfirm={() => change.mutate("on")}
          />
        </>
      )}
    </SettingsSection>
  );
}
