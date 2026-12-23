import { useNavigate, useSearch } from "@tanstack/react-router";
import { isApiError } from "@werft-ai/client";
import type { AgentDetail } from "@werft-ai/contracts";
import {
  Badge,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  Link,
  NativeSelect,
  NativeSelectOption,
  RelativeTime,
  SettingsSection,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { useId } from "react";
import { REPOSITORY_INSTRUCTIONS_MAX_BYTES } from "../../../auth/limits.ts";
import { LoadFailure } from "../../../components/load-failure.tsx";
import { reasonCode } from "../../../components/refusal.ts";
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

// Channel, then the counts (numbers end-aligned), then the reasons.
const CHANNEL_COLUMNS =
  "minmax(8rem,1fr) max-content max-content max-content max-content max-content minmax(0,2fr)";

/**
 * The channel's judgments put off to a later batch: stopped before the model
 * while its one call place was held, and recorded with that reason.
 */
const deferredOf = (channel: {
  reasons: readonly { reason: string; count: number }[];
}) =>
  channel.reasons.find((reason) => reason.reason === "concurrency_limited")
    ?.count ?? 0;
// When, channel, decision and reason, then the link.
const RECENT_COLUMNS =
  "max-content minmax(6rem,1fr) max-content minmax(0,1fr) minmax(0,1fr) max-content";

/**
 * The instruction file M1 judges with: the active release's snapshot, and
 * whether the repository's branch has moved past it (`newer`; false when
 * GitHub was not read). A refusal no retry mends (`headRefusal`, the read's
 * reason code) says where to fix it; one that may mend says nothing.
 */
function InstructionsLine({
  release,
  newer,
  headRefusal,
}: {
  readonly release: AgentDetail["active_release"];
  readonly newer: boolean;
  readonly headRefusal: unknown;
}) {
  const { t } = useI18n();
  const snapshot = release?.instructions_snapshot;
  const lines: string[] = [];
  if (!release) lines.push(t("slack.judgments.noRelease"));
  else if (snapshot == null) lines.push(t("slack.judgments.noSnapshot"));
  else if (snapshot.kind === "no_repository")
    lines.push(t("slack.judgments.noRepository"));
  else if (snapshot.kind === "read_failed")
    lines.push(t("agent.releases.instructionsReadFailed"));
  else {
    const vars = {
      release: release.label,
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
        t("agent.releases.instructionsRefused", {
          size: REPOSITORY_INSTRUCTIONS_MAX_BYTES / 1024,
        }),
      );
    if (snapshot.kind === "text" && snapshot.truncated)
      lines.push(t("agent.releases.instructionsTruncated"));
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

/**
 * M1's shadow judgments of the agent's channels: counts per channel and the
 * newest records, each a link to its Slack message and a reason code. Only
 * the channels this reader may see are in it and in its totals.
 */
export function SlackJudgments({
  agentId,
  activeRelease,
  manages,
}: {
  readonly agentId: string;
  readonly activeRelease: AgentDetail["active_release"];
  /** Admin or the agent's admin: who the server answers. */
  readonly manages: boolean;
}) {
  const { t, locale } = useI18n();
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
  const snapshot = activeRelease?.instructions_snapshot;
  const head = useSlackInstructionsHead(
    agentId,
    activeRelease?.id ?? null,
    manages && snapshot != null && "commit" in snapshot,
  );
  const data = judgments.data;
  // The switch is read once for the tab; this shares the rollout section's query.
  const rollout = useSlackNotice(agentId).data?.rollout;
  const names = useSlackChannelNames(
    agentId,
    data?.channels.map((channel) => channel.channel_id) ?? [],
  );
  const nameOf = (id: string) => {
    const found = names.data?.items.find(
      (item) => item.id === id && item.state === "known",
    );
    return found ? `#${found.name}` : t("slack.channelId", { id });
  };
  const forbidden =
    !manages ||
    (judgments.error as { code?: string } | null)?.code === "FORBIDDEN";
  return (
    <SettingsSection
      id={SECTION.judgments}
      tabIndex={-1}
      className={SECTION_TARGET}
      titleAs="h3"
      title={t("slack.judgments")}
      description={
        <>
          <p className="m-0">
            {t("slack.judgments.hint", { days: data?.window_days ?? 7 })}
          </p>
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
          release={activeRelease}
          newer={
            !head.isError && head.data?.state === "read" && head.data.newer
          }
          headRefusal={isApiError(head.error) ? reasonCode(head.error) : null}
        />
        {forbidden ? (
          <Text variant="sub">{t("slack.judgments.forbidden")}</Text>
        ) : judgments.isPending ? (
          <Skeleton lines={3} label={t("slack.judgments.loading")} />
        ) : judgments.error && !data ? (
          <LoadFailure
            error={judgments.error}
            guidance={slackReason(judgments.error, t)}
            kept={false}
            onRetry={() => void judgments.refetch()}
          />
        ) : !data || data.channels.length === 0 ? (
          <div className="flex flex-col gap-1">
            <Text weight="medium">{t("slack.judgments.empty")}</Text>
            <Text variant="sub">{t("slack.judgments.emptyHint")}</Text>
          </div>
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
            <GridTable
              aria-label={t("slack.judgments.byChannel")}
              columns={CHANNEL_COLUMNS}
              align={["start", "end", "end", "end", "end", "end", "start"]}
              narrowAt={640}
              narrowCards={true}
              framed
            >
              <GridTableHeader>
                <GridTableColumnHeader>
                  {t("slack.channelColumn")}
                </GridTableColumnHeader>
                <GridTableColumnHeader>
                  {t("slack.judgments.count")}
                </GridTableColumnHeader>
                <GridTableColumnHeader>
                  {t("slack.judgments.deferred")}
                </GridTableColumnHeader>
                <GridTableColumnHeader>
                  {t("slack.judgments.unlistenedDropped")}
                </GridTableColumnHeader>
                <GridTableColumnHeader>
                  {t("slack.judgments.unjudgedDropped")}
                </GridTableColumnHeader>
                <GridTableColumnHeader>
                  {t("slack.judgments.speakRate")}
                </GridTableColumnHeader>
                <GridTableColumnHeader>
                  {t("slack.judgments.reasons")}
                </GridTableColumnHeader>
              </GridTableHeader>
              {data.channels.map((channel) => (
                <GridTableRow
                  key={`${channel.slack_team_id}:${channel.channel_id}`}
                >
                  <GridTableCell className="py-3">
                    <Text as="span" weight="medium" className="wrap-anywhere">
                      {nameOf(channel.channel_id)}
                    </Text>
                  </GridTableCell>
                  <GridTableCell
                    cardLabel={t("slack.judgments.count")}
                    className="tabular-nums"
                  >
                    {channel.judgments}
                  </GridTableCell>
                  <GridTableCell
                    cardLabel={t("slack.judgments.deferred")}
                    className="tabular-nums"
                  >
                    {deferredOf(channel)}
                  </GridTableCell>
                  <GridTableCell
                    cardLabel={t("slack.judgments.unlistenedDropped")}
                    className="tabular-nums"
                  >
                    {/* An api before the count sends none. */}
                    {channel.unlistened_dropped ?? 0}
                  </GridTableCell>
                  <GridTableCell
                    cardLabel={t("slack.judgments.unjudgedDropped")}
                    className="tabular-nums"
                  >
                    {channel.unjudged_dropped ?? 0}
                  </GridTableCell>
                  <GridTableCell
                    cardLabel={t("slack.judgments.speakRate")}
                    className="tabular-nums"
                  >
                    {t("slack.judgments.speakOf", {
                      percent: Math.round(
                        (channel.speak / Math.max(channel.judgments, 1)) * 100,
                      ),
                      speak: channel.speak,
                    })}
                  </GridTableCell>
                  <GridTableCell cardLabel={t("slack.judgments.reasons")}>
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
                  </GridTableCell>
                </GridTableRow>
              ))}
            </GridTable>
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
              <GridTable
                aria-label={t("slack.judgments.recent")}
                columns={RECENT_COLUMNS}
                align={["start", "start", "start", "start", "start", "end"]}
                narrowAt={640}
                narrowCards={true}
                framed
              >
                <GridTableHeader>
                  <GridTableColumnHeader>
                    {t("slack.judgments.when")}
                  </GridTableColumnHeader>
                  <GridTableColumnHeader>
                    {t("slack.channelColumn")}
                  </GridTableColumnHeader>
                  <GridTableColumnHeader>
                    {t("slack.judgments.decision")}
                  </GridTableColumnHeader>
                  <GridTableColumnHeader>
                    {t("slack.judgments.reason")}
                  </GridTableColumnHeader>
                  <GridTableColumnHeader>
                    {t("slack.judgments.answer")}
                  </GridTableColumnHeader>
                  <GridTableColumnHeader>
                    <span className="sr-only">
                      {t("slack.judgments.message")}
                    </span>
                  </GridTableColumnHeader>
                </GridTableHeader>
                {data.recent.map((item) => (
                  <GridTableRow key={item.id}>
                    <GridTableCell className="py-3">
                      <RelativeTime value={item.judged_at} locale={locale} />
                    </GridTableCell>
                    <GridTableCell cardLabel={t("slack.channelColumn")}>
                      <span className="wrap-anywhere">
                        {nameOf(item.channel_id)}
                      </span>
                    </GridTableCell>
                    <GridTableCell cardLabel={t("slack.judgments.decision")}>
                      <Badge
                        variant={item.decision === "speak" ? "green" : "gray"}
                      >
                        {t(
                          item.decision === "speak"
                            ? "slack.judgments.speak"
                            : "slack.judgments.quiet",
                        )}
                      </Badge>
                    </GridTableCell>
                    <GridTableCell cardLabel={t("slack.judgments.reason")}>
                      {t(REASON_LABEL[item.reason])}
                    </GridTableCell>
                    <GridTableCell cardLabel={t("slack.judgments.answer")}>
                      {item.proposal
                        ? `${t("agent.conversations.decision.propose_task")} · ${proposalStatus(t, item.proposal)}`
                        : item.answer
                          ? t(ANSWER_LABEL[item.answer])
                          : t("slack.judgments.answerNone")}
                    </GridTableCell>
                    <GridTableCell cardLabel={t("slack.judgments.message")}>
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
                    </GridTableCell>
                  </GridTableRow>
                ))}
              </GridTable>
            )}
          </>
        )}
      </div>
    </SettingsSection>
  );
}
