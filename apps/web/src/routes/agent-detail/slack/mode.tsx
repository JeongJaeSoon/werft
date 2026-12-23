import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type components, isApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  FieldError,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { useId } from "react";
import { LoadFailure } from "../../../components/load-failure.tsx";
import { responseServersKey } from "../../../components/unanswered-agents.tsx";
import { type MessageKey, useI18n } from "../../../i18n/i18n.tsx";
import { slackKey, useSlackNotice } from "./queries.ts";
import { slackFailure, slackReason } from "./shared.ts";

type Rollout = components["schemas"]["GetSlackNoticeResponse"]["rollout"];

const ROLLOUT_LABEL = {
  off: "agentSlack.mode.off",
  shadow: "agentSlack.mode.shadow",
  on: "agentSlack.mode.on",
} as const satisfies Record<Rollout, MessageKey>;
const ROLLOUTS = Object.keys(ROLLOUT_LABEL) as Rollout[];

/**
 * How the agent converses in Slack, saved as it is picked. Only a workspace
 * admin picks; the agent's admins read the value and who can change it. The
 * server takes `on` from `shadow` only, so from `off` it is held and says why.
 */
export function SlackConversationMode({
  agentId,
}: {
  readonly agentId: string;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const key = slackKey(client, agentId);
  const read = useSlackNotice(agentId);
  const whyId = useId();
  const save = useMutation({
    // A read still in flight would land after the save and undo it.
    onMutate: () => cache.cancelQueries({ queryKey: [...key, "notice"] }),
    mutationFn: (rollout: Rollout) =>
      unwrap(
        client.POST("/v1/agents/{id}/slack/notice/rollout", {
          params: { path: { id: agentId } },
          body: { rollout },
        }),
      ),
    onSuccess: (view) => cache.setQueryData([...key, "notice"], view),
    // Someone else may have moved it, and suggesting first follows it.
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: [...key, "proactive"] });
      void cache.invalidateQueries({ queryKey: responseServersKey(client) });
      return cache.invalidateQueries({ queryKey: [...key, "notice"] });
    },
  });
  // The server answers this switch to fewer people than the tab.
  if (isApiError(read.error) && read.error.code === "FORBIDDEN") return null;
  const title = t("agentSlack.mode.title");
  if (read.data === undefined)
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
  const { rollout: stored, can_approve: canChange } = read.data;
  const held = (value: Rollout) => value === "on" && stored === "off";
  return (
    <SettingRow
      stackOnPhone={canChange}
      title={title}
      description={t("agentSlack.mode.hint")}
      meta={
        <>
          {!canChange ? (
            <Text variant="sub">{t("agentSlack.mode.adminOnly")}</Text>
          ) : stored === "on" ? (
            <Text variant="sub">{t("agentSlack.mode.leaveOn")}</Text>
          ) : stored === "off" ? (
            <Text id={whyId} variant="sub">
              {t("agentSlack.mode.needsShadow")}
            </Text>
          ) : null}
          {save.error ? (
            <FieldError>{slackFailure(save.error, t)}</FieldError>
          ) : null}
        </>
      }
      actions={
        canChange ? (
          <SegmentedControl
            aria-label={title}
            aria-busy={save.isPending || undefined}
            value={save.isPending ? save.variables : stored}
            onValueChange={(next) => {
              const rollout = next as Rollout;
              if (!save.isPending && rollout !== stored && !held(rollout))
                save.mutate(rollout);
            }}
          >
            {ROLLOUTS.map((value) => (
              <SegmentedControlItem
                key={value}
                value={value}
                // Still a Tab stop, so that a keyboard reaches the reason.
                aria-disabled={held(value) || undefined}
                aria-describedby={held(value) ? whyId : undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              >
                {t(ROLLOUT_LABEL[value])}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        ) : (
          <Text as="span">{t(ROLLOUT_LABEL[stored])}</Text>
        )
      }
    />
  );
}
