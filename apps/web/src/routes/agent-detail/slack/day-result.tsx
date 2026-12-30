import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { ShadowDayResult } from "@werft-ai/contracts";
import { queryKeysOf, shadowDayResultsQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Card,
  Link as ExternalLink,
  formatTimestamp,
  RefusalNote,
  RowAction,
  RowLines,
  RowList,
  RowListItem,
  Section,
  StatValue,
  Text,
} from "@werft-ai/ui";
import { useRole } from "../../../auth/guard.tsx";
import { agentRefusal } from "../../../components/agent-refusal.ts";
import { lookedUpText } from "../../../components/channel-text.ts";
import type { useToast } from "../../../components/toast.tsx";
import { useI18n } from "../../../i18n/i18n.tsx";
import { useSlackBindings, useSlackChannelNames } from "./queries.ts";

/**
 * What a new agent's first day heard, for the owners who may turn speaking
 * first off. Empty, failed and not-yours all draw nothing.
 */
export function SlackDayResult({
  agentId,
  notify,
}: {
  readonly agentId: string;
  readonly notify: ReturnType<typeof useToast>["notify"];
}) {
  const { client } = useWerft();
  const results = useQuery(shadowDayResultsQuery(client));
  const result = results.isError
    ? undefined
    : results.data?.items.find((item) => item.agent_id === agentId);
  return result ? <DayResult result={result} notify={notify} /> : null;
}

function DayResult({
  result,
  notify,
}: {
  readonly result: ShadowDayResult;
  readonly notify: ReturnType<typeof useToast>["notify"];
}) {
  const { client } = useWerft();
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const names = useSlackChannelNames(
    result.agent_id,
    result.examples.map((example) => example.channel_id),
  );
  // It proposes only where it hears every message. Unread, nothing is said of
  // now: whoever may turn it off is told of every channel.
  const proposes = useSlackBindings(result.agent_id).data?.items.some(
    (row) =>
      row.surface_kind !== "dm" &&
      row.status === "ready" &&
      row.mode === "on" &&
      row.listen === "free" &&
      row.emergency_stop == null,
  );
  const role = useRole();
  const turnOff = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.PUT("/v1/agents/{id}/slack/proactive", {
          params: { path: { id: result.agent_id } },
          body: { enabled: false },
        }),
      ),
    onSuccess: async () => {
      notify(t("home.day.turnedOff"));
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).shadowDayResults,
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).agent(result.agent_id),
        }),
      ]);
    },
  });
  const channelName = (id: string) =>
    lookedUpText(t, names.data?.items, id) ?? id;
  const counts = [
    ["home.day.judged", result.judged],
    ["home.day.wouldSpeak", result.would_speak],
    ["home.day.quiet", result.quiet],
  ] as const;
  return (
    <Section
      className="min-w-0"
      data-slot="slack-day-result"
      titleAs="h3"
      title={t("home.day.title", { name: result.name })}
    >
      <Card className="flex flex-col gap-4 p-4">
        <Text variant="meta">
          {[
            t("home.day.description", {
              judged: new Intl.NumberFormat(locale).format(result.judged),
              ended: formatTimestamp(result.ended_at, locale),
            }),
            ...(proposes === undefined
              ? []
              : [t(proposes ? "home.day.proposes" : "home.day.noChannel")]),
            t("home.day.mayTurnOff"),
            t("slack.judgments.visibleOnly"),
          ].join(" ")}
        </Text>
        <dl className="m-0 grid grid-cols-3 gap-4">
          {counts.map(([key, value]) => (
            <div key={key} className="flex min-w-0 flex-col">
              <dt>
                <Text variant="meta">{t(key)}</Text>
              </dt>
              <dd className="m-0">
                <StatValue>{value}</StatValue>
              </dd>
            </div>
          ))}
        </dl>
        {result.examples.length > 0 ? (
          <RowList variant="joined" aria-label={t("home.day.examples")}>
            {result.examples.map((example) => (
              <RowListItem key={example.url}>
                <RowLines>
                  <Text className="[overflow-wrap:anywhere]">
                    {t("home.day.example", {
                      channel: channelName(example.channel_id),
                      time: formatTimestamp(example.judged_at, locale),
                    })}
                  </Text>
                </RowLines>
                <RowAction asChild variant="outline">
                  <ExternalLink
                    href={example.url}
                    target="_blank"
                    newTabLabel={t("shell.docsNewTab")}
                  >
                    {t("home.day.open")}
                  </ExternalLink>
                </RowAction>
              </RowListItem>
            ))}
          </RowList>
        ) : (
          <Text>{t("home.day.none")}</Text>
        )}
        <Text variant="meta">{t("home.day.footer")}</Text>
        <div className="flex flex-wrap gap-2">
          <RowAction
            variant="outline"
            busy={turnOff.isPending && t("common.working")}
            onClick={() => turnOff.mutate()}
          >
            {t("home.day.turnOff")}
          </RowAction>
          {turnOff.error ? (
            <RefusalNote>{agentRefusal(t, turnOff.error, role)}</RefusalNote>
          ) : null}
          <RowAction asChild variant="outline">
            <Link
              to="/agents/$id"
              params={{ id: result.agent_id }}
              search={{ tab: "slack" }}
              hash="slack-judgments"
            >
              {t("home.day.records")}
            </Link>
          </RowAction>
        </div>
      </Card>
    </Section>
  );
}
