import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ApiError, unwrap } from "@werft-ai/client";
import type { ShadowDayResult } from "@werft-ai/contracts";
import { queryKeysOf, shadowDayResultsQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Card,
  ErrorState,
  Link as ExternalLink,
  formatTimestamp,
  RowAction,
  RowLines,
  RowList,
  RowListItem,
  Section,
  StatValue,
  Text,
} from "@werft-ai/ui";
import { useToast } from "../components/toast.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { subjectParticle } from "../i18n/korean-particle.ts";
import { useSlackChannelNames } from "./agent-detail/slack/queries.ts";

/**
 * What a new agent's first day heard, for the admins who may turn speaking
 * first off. Empty, failed and not-yours all draw nothing, so the rest of
 * home reads as it did; the toast of a turn-off lives here because the card
 * itself is gone by then.
 */
export function HomeDayResult() {
  const { client } = useWerft();
  const { t } = useI18n();
  const { notify, toast } = useToast(t("common.dismiss"));
  const results = useQuery(shadowDayResultsQuery(client));
  const items = results.isError ? [] : (results.data?.items ?? []);
  return (
    <>
      {items.map((item) => (
        <DayResult key={item.agent_id} result={item} notify={notify} />
      ))}
      {toast}
    </>
  );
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
  const turnOff = useMutation({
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
  const channelName = (id: string) => {
    const found = names.data?.items.find((one) => one.id === id);
    return found?.state === "known" ? `#${found.name}` : id;
  };
  const counts = [
    ["home.day.judged", result.judged],
    ["home.day.wouldSpeak", result.would_speak],
    ["home.day.quiet", result.quiet],
  ] as const;
  return (
    <Section
      className="min-w-0"
      data-slot="home-day-result"
      title={t("home.day.title", {
        // Korean marks the name as the subject with a particle it decides.
        name:
          locale === "ko"
            ? `${result.name}${subjectParticle(result.name)}`
            : result.name,
      })}
    >
      <Card className="flex flex-col gap-4 p-4">
        <Text variant="meta">
          {t("home.day.description", {
            since: formatTimestamp(result.ended_at, locale),
          })}{" "}
          {t("slack.judgments.visibleOnly")}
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
        {turnOff.isError ? (
          <ErrorState
            title={t("home.day.turnOffFailed")}
            message={t(
              errorKey(
                turnOff.error instanceof ApiError
                  ? turnOff.error.code
                  : "UNKNOWN",
              ),
            )}
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          <RowAction
            variant="outline"
            disabled={turnOff.isPending}
            onClick={() => turnOff.mutate()}
          >
            {t("home.day.turnOff")}
          </RowAction>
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
