import {
  Link as RouterLink,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { type components, isApiError } from "@werft-ai/client";
import type { AgentDetail } from "@werft-ai/contracts";
import {
  Badge,
  formatSettingLabel,
  Link,
  MoreLink,
  NativeSelect,
  NativeSelectOption,
  RelativeTime,
  SettingsSection,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { ChevronLeft } from "lucide-react";
import { useId } from "react";
import { REPOSITORY_INSTRUCTIONS_MAX_BYTES } from "../../../auth/limits.ts";
import { LoadFailure } from "../../../components/load-failure.tsx";
import { reasonCode } from "../../../components/refusal.ts";
import {
  PHONE_LINE,
  PHONE_ROW,
  WRAPPED_CELL,
} from "../../../components/stacked-cells.ts";
import { useI18n } from "../../../i18n/i18n.tsx";
import {
  proposalResultLabel,
  proposalStatus,
} from "../conversation-turn-detail.tsx";
import {
  ANSWER_LABEL,
  judgmentAnswerOf,
  judgmentReasonOf,
  REASON_LABEL,
} from "./judgment-reasons.ts";
import {
  useSlackChannelNames,
  useSlackInstructionsHead,
  useSlackJudgments,
  useSlackNotice,
} from "./queries.ts";
import { SECTION, SECTION_TARGET, slackReason } from "./shared.ts";

const NUMBER = `${PHONE_LINE} max-md:text-left`;

/**
 * The channel's judgments put off to a later batch: stopped before the model
 * while its one call place was held, and recorded with that reason.
 */
const deferredOf = (channel: {
  reasons: readonly { reason: string; count: number }[];
}) =>
  channel.reasons.find((reason) => reason.reason === "concurrency_limited")
    ?.count ?? 0;

/**
 * The instruction file M1 judges with: the active settings' snapshot, and
 * whether the repository's branch has moved past it (`newer`; false when
 * GitHub was not read). A refusal no retry mends (`headRefusal`, the read's
 * reason code) says where to fix it; one that may mend says nothing.
 */
function InstructionsLine({
  settings,
  newer,
  headRefusal,
}: {
  readonly settings: AgentDetail["active_settings"];
  readonly newer: boolean;
  readonly headRefusal: unknown;
}) {
  const { t, locale } = useI18n();
  const snapshot = settings?.instructions_snapshot;
  const lines: string[] = [];
  if (!settings) lines.push(t("slack.judgments.noSettings"));
  else if (snapshot == null) lines.push(t("slack.judgments.noSnapshot"));
  else if (snapshot.kind === "no_repository")
    lines.push(t("slack.judgments.noRepository"));
  else if (snapshot.kind === "read_failed")
    lines.push(t("agent.settingsHistory.instructionsReadFailed"));
  else {
    const vars = {
      settings: formatSettingLabel(settings.label, locale),
      commit: snapshot.commit.slice(0, 7),
    };
    lines.push(
      t(
        snapshot.kind === "absent"
          ? "slack.judgments.instructionsAbsent"
          : "slack.judgments.instructions",
        vars,
      ),
    );
    if (newer) lines.push(t("slack.judgments.instructionsNewer"));
    if (headRefusal === "github_refused")
      lines.push(t("slack.judgments.headRefused"));
    if (headRefusal === "github_api_base")
      lines.push(t("slack.judgments.headApiBase"));
    if (snapshot.kind === "refused")
      lines.push(
        t("agent.settingsHistory.instructionsRefused", {
          size: REPOSITORY_INSTRUCTIONS_MAX_BYTES / 1024,
        }),
      );
    if (snapshot.kind === "text" && snapshot.truncated)
      lines.push(t("agent.settingsHistory.instructionsTruncated"));
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {lines.map((line) => (
        <Text key={line} variant="sub" className="wrap-anywhere">
          {line}
        </Text>
      ))}
    </div>
  );
}

type Judgments = components["schemas"]["GetSlackJudgmentsResponse"];

/** Rows the tab shows before the link to them all. */
const LATEST = 4;

function useChannelName(agentId: string, data: Judgments | undefined) {
  const { t } = useI18n();
  const names = useSlackChannelNames(
    agentId,
    data?.channels.map((channel) => channel.channel_id) ?? [],
  );
  return (id: string) => {
    const found = names.data?.items.find(
      (item) => item.id === id && item.state === "known",
    );
    return found ? `#${found.name}` : t("slack.channelId", { id });
  };
}

const refused = (judgments: ReturnType<typeof useSlackJudgments>) =>
  (judgments.error as { code?: string } | null)?.code === "FORBIDDEN";

/** The judgments this viewer may see, or null when there are none to show. */
const shownOf = (
  judgments: ReturnType<typeof useSlackJudgments>,
  manages: boolean,
): Judgments | null =>
  manages && !refused(judgments) && judgments.data?.channels.length
    ? judgments.data
    : null;

/** Why there is no judgment to show. */
function NoJudgments({
  judgments,
  manages,
}: {
  readonly judgments: ReturnType<typeof useSlackJudgments>;
  readonly manages: boolean;
}) {
  const { t } = useI18n();
  if (!manages || refused(judgments))
    return <Text variant="sub">{t("slack.judgments.forbidden")}</Text>;
  if (judgments.isPending)
    return <Skeleton lines={3} label={t("slack.judgments.loading")} />;
  if (judgments.data === undefined)
    return (
      <LoadFailure
        error={judgments.error}
        guidance={slackReason(judgments.error, t)}
        kept={false}
        onRetry={() => void judgments.refetch()}
      />
    );
  return (
    <div className="flex flex-col gap-1">
      <Text weight="medium">{t("slack.judgments.empty")}</Text>
      <Text variant="sub">{t("slack.judgments.emptyHint")}</Text>
    </div>
  );
}

/**
 * The newest judgments of whether to step into a channel's messages, on the
 * tab. The filters, the counts and the rest are behind the link.
 */
export function SlackJudgments({
  agentId,
  manages,
}: {
  readonly agentId: string;
  /** Admin or the agent's admin: who the server answers. */
  readonly manages: boolean;
}) {
  const { t } = useI18n();
  const judgments = useSlackJudgments(agentId, manages);
  const nameOf = useChannelName(agentId, judgments.data);
  const data = shownOf(judgments, manages);
  return (
    <SettingsSection
      id={SECTION.judgments}
      tabIndex={-1}
      className={SECTION_TARGET}
      titleAs="h3"
      title={t("slack.judgments")}
      description={t("slack.judgments.hint", {
        days: judgments.data?.window_days ?? 7,
      })}
      actions={
        manages ? (
          <MoreLink asChild size="control">
            <RouterLink
              to="/agents/$id"
              params={{ id: agentId }}
              search={{ tab: "slack", judge: "all" }}
            >
              {t("agentSlack.judgments.all")}
            </RouterLink>
          </MoreLink>
        ) : undefined
      }
    >
      {data ? (
        <RecentJudgments items={data.recent.slice(0, LATEST)} nameOf={nameOf} />
      ) : (
        <NoJudgments judgments={judgments} manages={manages} />
      )}
    </SettingsSection>
  );
}

/** Each judgment a link to its Slack message; `outcome` adds what became of it. */
function RecentJudgments({
  items,
  nameOf,
  outcome = false,
}: {
  readonly items: Judgments["recent"];
  readonly nameOf: (id: string) => string;
  readonly outcome?: boolean;
}) {
  const { t, locale } = useI18n();
  return (
    <TableContainer label={t("slack.judgments.recent")} framed>
      <Table aria-label={t("slack.judgments.recent")} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={0}>
              {t("slack.judgments.when")}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {t("slack.channelColumn")}
            </TableHead>
            <TableHead scope="col" ratio={0}>
              {t("slack.judgments.decision")}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {t("slack.judgments.reason")}
            </TableHead>
            {outcome ? (
              <TableHead scope="col" ratio={1}>
                {t("slack.judgments.answer")}
              </TableHead>
            ) : null}
            <TableHead scope="col" ratio={0} variant="actions">
              <span className="sr-only">{t("slack.judgments.message")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <TableRow key={item.id} className={PHONE_ROW}>
              <TableCell className={PHONE_LINE}>
                <RelativeTime value={item.judged_at} locale={locale} />
              </TableCell>
              <TableCell
                keepOnPhone
                className={WRAPPED_CELL}
                data-label={t("slack.channelColumn")}
              >
                {nameOf(item.channel_id)}
              </TableCell>
              <TableCell
                keepOnPhone
                className={PHONE_LINE}
                data-label={t("slack.judgments.decision")}
              >
                <Badge variant={item.decision === "speak" ? "green" : "gray"}>
                  {t(
                    item.decision === "speak"
                      ? "slack.judgments.speak"
                      : "slack.judgments.quiet",
                  )}
                </Badge>
              </TableCell>
              <TableCell
                keepOnPhone
                className={WRAPPED_CELL}
                data-label={t("slack.judgments.reason")}
              >
                {t(REASON_LABEL[item.reason])}
              </TableCell>
              {outcome ? (
                <TableCell
                  keepOnPhone
                  className={WRAPPED_CELL}
                  data-label={t("slack.judgments.answer")}
                >
                  {item.proposal
                    ? `${t("agent.conversations.decision.propose_task")} · ${proposalStatus(t, item.proposal)}`
                    : item.answer
                      ? t(ANSWER_LABEL[item.answer])
                      : item.answered_with_later
                        ? t("slack.judgments.answeredWithLater")
                        : t("slack.judgments.answerNone")}
                </TableCell>
              ) : null}
              <TableCell
                keepOnPhone
                variant="actions"
                className={NUMBER}
                data-label={t("slack.judgments.message")}
              >
                <Link
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  variant="table"
                  aria-label={t("slack.judgments.openOf", {
                    channel: nameOf(item.channel_id),
                  })}
                >
                  {t("slack.judgments.open")}
                </Link>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

/**
 * Every judgment the server keeps for the window, in place of the tab: what
 * the agent judges with, the counts per channel, then the list with its
 * filters. Only the channels this reader may see are in it and in its counts.
 */
export function SlackAllJudgments({
  agentId,
  activeSettings,
  manages,
}: {
  readonly agentId: string;
  readonly activeSettings: AgentDetail["active_settings"];
  readonly manages: boolean;
}) {
  const { t } = useI18n();
  // The reason is in the URL, so a reload or a shared link keeps the list.
  const reason = judgmentReasonOf(
    useSearch({ from: "/authed/agents/$id" }).judgment_reason,
  );
  const navigate = useNavigate({ from: "/agents/$id" });
  const answer = judgmentAnswerOf(
    useSearch({ from: "/authed/agents/$id" }).judgment_answer,
  );
  const reasonId = useId();
  const answerId = useId();
  const judgments = useSlackJudgments(agentId, manages, { reason, answer });
  const snapshot = activeSettings?.instructions_snapshot;
  const head = useSlackInstructionsHead(
    agentId,
    activeSettings?.id ?? null,
    manages && snapshot != null && "commit" in snapshot,
  );
  const rollout = useSlackNotice(agentId).data?.rollout;
  const nameOf = useChannelName(agentId, judgments.data);
  const data = shownOf(judgments, manages);
  return (
    <section
      id={SECTION.judgments}
      tabIndex={-1}
      aria-label={t("slack.judgments")}
      className={`flex min-w-0 flex-col gap-8 ${SECTION_TARGET}`}
    >
      <Link asChild className="inline-flex items-center gap-1 self-start">
        <RouterLink
          to="/agents/$id"
          params={{ id: agentId }}
          search={{ tab: "slack" }}
          hash={SECTION.judgments}
        >
          <ChevronLeft
            aria-hidden="true"
            className="size-4"
            strokeWidth={1.5}
          />
          {t("agent.tabs.slack")}
        </RouterLink>
      </Link>
      <SettingsSection
        titleAs="h3"
        title={t("agentSlack.judgments.summary")}
        description={
          <>
            {rollout === undefined ? null : (
              <p className="m-0">
                {t(
                  rollout === "on"
                    ? "slack.judgments.hintOn"
                    : "slack.judgments.hintQuiet",
                )}
              </p>
            )}
            <p className="m-0">{t("slack.judgments.knobs")}</p>
          </>
        }
      >
        <div className="flex min-w-0 flex-col gap-[var(--werft-space-block)]">
          <InstructionsLine
            settings={activeSettings}
            newer={
              !head.isError && head.data?.state === "read" && head.data.newer
            }
            headRefusal={isApiError(head.error) ? reasonCode(head.error) : null}
          />
          {!data ? (
            <NoJudgments judgments={judgments} manages={manages} />
          ) : (
            <>
              <Text variant="sub">{t("slack.judgments.visibleOnly")}</Text>
              {data.proposals && data.proposals.count > 0 ? (
                <Text variant="sub">
                  {[
                    t("slack.judgments.proposals", {
                      days: data.window_days,
                      count: data.proposals.count,
                    }),
                    ...data.proposals.results.map((row) =>
                      t("slack.judgments.proposalResultCount", {
                        result: proposalResultLabel(t, row.result),
                        count: row.count,
                      }),
                    ),
                  ].join(" · ")}
                </Text>
              ) : null}
              {data.shadow_speech &&
              (data.shadow_speech.speak > 0 ||
                data.shadow_speech.quiet_called > 0) ? (
                <Text variant="sub">
                  {[
                    t("slack.judgments.shadowSpeak", {
                      count: data.shadow_speech.speak,
                    }),
                    t("slack.judgments.shadowSpeakCalled", {
                      count: data.shadow_speech.speak_called,
                    }),
                    t("slack.judgments.shadowQuietCalled", {
                      count: data.shadow_speech.quiet_called,
                    }),
                    t("slack.judgments.shadowSpeechHint"),
                  ].join(" · ")}
                </Text>
              ) : null}
            </>
          )}
        </div>
      </SettingsSection>
      {data ? (
        <>
          <SettingsSection titleAs="h3" title={t("slack.judgments.byChannel")}>
            <TableContainer label={t("slack.judgments.byChannel")} framed>
              <Table aria-label={t("slack.judgments.byChannel")} stackOnPhone>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col" ratio={1}>
                      {t("slack.channelColumn")}
                    </TableHead>
                    {(
                      [
                        "slack.judgments.count",
                        "slack.judgments.deferred",
                        "slack.judgments.unlistenedDropped",
                        "slack.judgments.unjudgedDropped",
                        "slack.judgments.speakRate",
                      ] as const
                    ).map((key) => (
                      <TableHead
                        key={key}
                        scope="col"
                        ratio={0}
                        variant="numeric"
                      >
                        {t(key)}
                      </TableHead>
                    ))}
                    <TableHead scope="col" ratio={2}>
                      {t("slack.judgments.reasons")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.channels.map((channel) => (
                    <TableRow
                      key={`${channel.slack_team_id}:${channel.channel_id}`}
                      className={PHONE_ROW}
                    >
                      <TableCell className={WRAPPED_CELL}>
                        <Text as="span" weight="medium">
                          {nameOf(channel.channel_id)}
                        </Text>
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        variant="numeric"
                        className={NUMBER}
                        data-label={t("slack.judgments.count")}
                      >
                        {channel.judgments}
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        variant="numeric"
                        className={NUMBER}
                        data-label={t("slack.judgments.deferred")}
                      >
                        {deferredOf(channel)}
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        variant="numeric"
                        className={NUMBER}
                        data-label={t("slack.judgments.unlistenedDropped")}
                      >
                        {/* An api before the count sends none. */}
                        {channel.unlistened_dropped ?? 0}
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        variant="numeric"
                        className={NUMBER}
                        data-label={t("slack.judgments.unjudgedDropped")}
                      >
                        {channel.unjudged_dropped ?? 0}
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        variant="numeric"
                        className={NUMBER}
                        data-label={t("slack.judgments.speakRate")}
                      >
                        {t("slack.judgments.speakOf", {
                          percent: Math.round(
                            (channel.speak / Math.max(channel.judgments, 1)) *
                              100,
                          ),
                          speak: channel.speak,
                        })}
                      </TableCell>
                      <TableCell keepOnPhone className={WRAPPED_CELL}>
                        <span className="flex flex-wrap gap-1">
                          {channel.reasons.map((reason) => (
                            <Badge key={reason.reason} variant="gray">
                              {t("slack.judgments.reasonCount", {
                                reason: t(REASON_LABEL[reason.reason]),
                                count: reason.count,
                              })}
                            </Badge>
                          ))}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </SettingsSection>
          <SettingsSection
            titleAs="h3"
            title={t("slack.judgments")}
            description={t("slack.judgments.hint", { days: data.window_days })}
          >
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={reasonId}>
                <Text as="span" variant="sub">
                  {t("slack.judgments.reasonFilter")}
                </Text>
              </label>
              <NativeSelect
                id={reasonId}
                className="w-auto max-w-full"
                value={reason ?? ""}
                onChange={(event) => {
                  const next = judgmentReasonOf(event.target.value);
                  void navigate({
                    search: ({ judgment_reason: _, ...rest }) =>
                      next ? { ...rest, judgment_reason: next } : rest,
                    replace: true,
                  });
                }}
              >
                <NativeSelectOption value="">
                  {t("slack.judgments.reasonAll")}
                </NativeSelectOption>
                {(
                  Object.keys(REASON_LABEL) as (keyof typeof REASON_LABEL)[]
                ).map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {t(REASON_LABEL[value])}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <label htmlFor={answerId}>
                <Text as="span" variant="sub">
                  {t("slack.judgments.answerFilter")}
                </Text>
              </label>
              <NativeSelect
                id={answerId}
                className="w-auto max-w-full"
                value={answer ?? ""}
                onChange={(event) => {
                  const next = judgmentAnswerOf(event.target.value);
                  void navigate({
                    search: ({ judgment_answer: _, ...rest }) =>
                      next ? { ...rest, judgment_answer: next } : rest,
                    replace: true,
                  });
                }}
              >
                <NativeSelectOption value="">
                  {t("slack.judgments.answerAll")}
                </NativeSelectOption>
                {(
                  Object.keys(ANSWER_LABEL) as (keyof typeof ANSWER_LABEL)[]
                ).map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {t(ANSWER_LABEL[value])}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            {judgments.isPlaceholderData ? (
              <Skeleton lines={3} label={t("slack.judgments.loading")} />
            ) : (reason || answer) && data.recent.length === 0 ? (
              <Text variant="sub">{t("slack.judgments.recentNone")}</Text>
            ) : (
              <RecentJudgments items={data.recent} nameOf={nameOf} outcome />
            )}
          </SettingsSection>
        </>
      ) : null}
    </section>
  );
}
