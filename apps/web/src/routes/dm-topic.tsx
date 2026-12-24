import {
  type InfiniteData,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { isApiError, unwrap } from "@werft-ai/client";
import type {
  AnswerChannelsRead,
  DmMessage,
  ListDmTopicsResponse,
  ReadDmTopicResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Markdown, OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Button,
  ChatList,
  ChatMessage,
  EmptyState,
  formatTimestamp,
  Link,
  Skeleton,
  StatusDot,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { useEffect, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { AgentBudgetLink } from "../components/budget-zero.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { DmComposer } from "./dm-composer.tsx";
import {
  dmOn,
  endedKey,
  mirrorLine,
  mirrorPending,
  missingBody,
  notStartedKey,
  type Outcome,
  outcomeOf,
  queuedLineDueIn,
  refetchWhileOpen,
  rolloutOn,
  TOPIC_STATUS,
  waitLine,
} from "./dm-state.ts";

/**
 * One topic of the caller's own DM: each message, then its answer or why
 * there is none. Read again while a turn of it waits or runs, or a Slack
 * mirror of it is on its way.
 */
export function DmTopicPane({
  agentId,
  topicId,
  agentName,
  budgetZero,
}: {
  readonly agentId: string;
  readonly topicId: string;
  /** Null until the agent list is read. */
  readonly agentName: string | null;
  readonly budgetZero: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const topic = useInfiniteQuery({
    queryKey: scopedKey(client, "dm-topic", agentId, topicId),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/agents/{id}/dm/topics/{topic_id}", {
          params: {
            path: { id: agentId, topic_id: topicId },
            query: pageParam ? { cursor: pageParam } : {},
          },
        }),
      ) as Promise<ReadDmTopicResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: (query) =>
      refetchWhileOpen(
        (query.state.data?.pages[0]?.topic.open ?? false) ||
          (query.state.data?.pages.some((page) =>
            mirrorPending(page.messages),
          ) ??
            false),
        query.state.error,
      ),
  });
  const queryClient = useQueryClient();
  const head = topic.data?.pages[0]?.topic;
  const headId = head?.id ?? null;
  const headUrl = head?.slack_thread?.url ?? null;
  const headTask = head?.task_session_id ?? null;
  // The list row was read while its Slack mirror was still on its way, and the
  // list is not read again while no turn is open: it takes what this read shows.
  useEffect(() => {
    if (headId === null) return;
    const slackThread = headUrl === null ? null : { url: headUrl };
    queryClient.setQueryData<InfiniteData<ListDmTopicsResponse>>(
      scopedKey(client, "dm-topics", agentId),
      (old) => {
        const stale = old?.pages.some((page) =>
          page.items.some(
            (item) =>
              item.id === headId &&
              (item.slack_thread?.url !== headUrl ||
                item.task_session_id !== headTask),
          ),
        );
        if (old === undefined || !stale) return old;
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            items: page.items.map((item) =>
              item.id === headId
                ? {
                    ...item,
                    slack_thread: slackThread,
                    task_session_id: headTask,
                  }
                : item,
            ),
          })),
        };
      },
    );
  }, [queryClient, client, agentId, headId, headUrl, headTask]);
  if (topic.isPending) {
    return <Skeleton lines={4} label={t("status.loading.title")} />;
  }
  // Another person's topic, another agent's, or none: the API says 404 alike.
  // One gone while open reads the same: what was drawn is not kept.
  if (isApiError(topic.error, "NOT_FOUND")) {
    return (
      <div data-status="not-found" className="flex flex-col gap-1">
        <Text weight="medium">{t("dm.notFound.topicTitle")}</Text>
        <Text variant="sub">{t("dm.notFound.topicBody")}</Text>
      </div>
    );
  }
  const data = topic.data;
  if (data === undefined) {
    return (
      <LoadFailure error={topic.error} onRetry={() => void topic.refetch()} />
    );
  }
  // Pages come newest first; each page is oldest first.
  const messages = [...data.pages].reverse().flatMap((page) => page.messages);
  const on = dmOn(data.pages[0]);
  const thread = data.pages[0]?.topic.slack_thread?.url ?? null;
  const task = data.pages[0]?.topic.task_session_id ?? null;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {topic.isError ? (
        <LoadFailure
          error={topic.error}
          kept
          stale={t("dm.messages.stale")}
          onRetry={() => void topic.refetch()}
        />
      ) : null}
      {thread || task ? (
        <Text
          as="p"
          variant="meta"
          className="flex flex-wrap justify-end gap-x-3 self-end"
        >
          {task ? (
            <Link asChild underline="always">
              <RouterLink to="/sessions/$id" params={{ id: task }}>
                {t("dm.topic.taskSession")}
              </RouterLink>
            </Link>
          ) : null}
          {thread ? (
            <Link
              href={thread}
              target="_blank"
              newTabLabel={t("dm.newTab")}
              underline="always"
              data-slot="dm-thread"
            >
              {t("dm.slackLink")}
            </Link>
          ) : null}
        </Text>
      ) : null}
      {topic.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-center"
          disabled={topic.isFetchingNextPage}
          onClick={() => void topic.fetchNextPage()}
        >
          {t("dm.messages.earlier")}
        </Button>
      ) : null}
      {messages.length === 0 ? (
        <EmptyState size="sm" title={t("dm.topic.noMessage")} />
      ) : (
        <Messages
          agentId={agentId}
          messages={messages}
          agentName={agentName ?? t("dm.messages.agent")}
        />
      )}
      <DmComposer
        agentId={agentId}
        topicId={topicId}
        off={!on}
        notOn={!rolloutOn(data.pages[0])}
        budgetZero={budgetZero}
      />
    </div>
  );
}

/**
 * Now, taken at each render: a message that arrives later is measured from
 * this moment, not from when the topic opened. Renders again when the
 * queued line falls due so it shows without a new answer.
 */
function useNowFor(outcomes: readonly Outcome[]): number {
  const [, rerender] = useState(0);
  const now = Date.now();
  const dueIns = outcomes
    .map((outcome) => queuedLineDueIn(outcome, now))
    .filter((due): due is number => due !== null);
  const next = dueIns.length === 0 ? null : Math.min(...dueIns);
  useEffect(() => {
    if (next === null) return;
    const id = setTimeout(() => rerender((n) => n + 1), next + 50);
    return () => clearTimeout(id);
  }, [next]);
  return now;
}

function Messages({
  agentId,
  messages,
  agentName,
}: {
  readonly agentId: string;
  readonly messages: readonly DmMessage[];
  readonly agentName: string;
}) {
  const { t, locale } = useI18n();
  const outcomes = messages.map(outcomeOf);
  const now = useNowFor(outcomes);
  const time = (iso: string) => (
    <time dateTime={iso}>{formatTimestamp(iso, locale)}</time>
  );
  // Each answer's tables get their own name: one name for all fails landmark-unique.
  let replies = 0;
  return (
    <ChatList aria-label={t("dm.messages.title")}>
      {messages.flatMap((message, index) => {
        const outcome = outcomes[index] as Outcome;
        const key = message.id ?? `${message.sent_at}-${index}`;
        const answer = message.turns.at(-1);
        const items = [
          <li key={`m-${key}`}>
            <ChatMessage
              side="self"
              author={t(
                message.source === "web"
                  ? "dm.messages.meWeb"
                  : "dm.messages.meSlack",
              )}
              time={time(message.sent_at)}
              footer={<MessageFooter agentId={agentId} message={message} />}
            >
              {message.body === null ? (
                <span className="italic">{t(missingBody(message))}</span>
              ) : (
                <div dir="auto">{message.body}</div>
              )}
            </ChatMessage>
          </li>,
        ];
        if (outcome.kind === "reply") {
          replies += 1;
          items.push(
            <li key={`a-${key}`}>
              <ChatMessage
                side="other"
                author={agentName}
                time={answer?.ended_at ? time(answer.ended_at) : undefined}
                footer={
                  answer?.channels_read ? (
                    <ChannelsReadLine read={answer.channels_read} />
                  ) : null
                }
              >
                {outcome.answer === null ? (
                  <span className="italic">{t("dm.answer.unavailable")}</span>
                ) : (
                  <div dir="auto">
                    <Markdown
                      text={outcome.answer}
                      tableLabel={t("dm.answer.table", { n: replies })}
                      newTabLabel={t("dm.newTab")}
                    />
                  </div>
                )}
              </ChatMessage>
            </li>,
          );
        } else {
          items.push(
            <li key={`n-${key}`}>
              <OutcomeNote agentId={agentId} outcome={outcome} now={now} />
            </li>,
          );
        }
        return items;
      })}
    </ChatList>
  );
}

// As many as the line Slack shows names; a test keeps it the contract's value.
export const CHANNELS_NAMED = 3;

/**
 * The other channels the answer was made from, as the server kept them:
 * Slack shows the same line under the same answer.
 */
function ChannelsReadLine({ read }: { readonly read: AnswerChannelsRead }) {
  const { t, locale } = useI18n();
  const comma = locale === "ja" ? "、" : ", ";
  const list = (shown: readonly string[]) => {
    const channels = shown.slice(0, CHANNELS_NAMED).join(comma);
    const count = shown.length - CHANNELS_NAMED;
    return count > 0
      ? t("dm.answer.channelsMore", { channels, count })
      : channels;
  };
  const name = (channel: { id: string; name: string | null }) =>
    `#${channel.name ?? channel.id}`;
  return (
    <Text variant="meta" className="px-1 wrap-anywhere">
      {[
        read.history.length > 0 &&
          t("dm.answer.read", {
            channels: list(
              read.history.map((channel) =>
                t(
                  channel.days === 1
                    ? "dm.answer.readDays.one"
                    : "dm.answer.readDays",
                  { channel: name(channel), days: channel.days },
                ),
              ),
            ),
          }),
        read.search.length > 0 &&
          t("dm.answer.found", { channels: list(read.search.map(name)) }),
      ]
        .filter(Boolean)
        .join(" · ")}
    </Text>
  );
}

function OutcomeNote({
  agentId,
  outcome,
  now,
}: {
  readonly agentId: string;
  readonly outcome: Exclude<Outcome, { kind: "reply" }>;
  readonly now: number;
}) {
  const { t, locale } = useI18n();
  const setsBudget = useHasPermission("agent.budget.manage");
  if (outcome.kind === "none") return null;
  if (outcome.kind === "answering") {
    const line = waitLine(outcome, now);
    return (
      <output
        data-outcome="answering"
        className="flex flex-col gap-1 text-control"
      >
        <StatusText status={TOPIC_STATUS.answering.dot}>
          {t(TOPIC_STATUS.answering.label)}
        </StatusText>
        {line ? (
          <Text as="span" variant="meta">
            {t(line)}
          </Text>
        ) : null}
      </output>
    );
  }
  const [key, failed]: [MessageKey, boolean] =
    outcome.kind === "noReply"
      ? ["dm.noReply", false]
      : outcome.kind === "handedToTask"
        ? ["dm.handedToTask", false]
        : outcome.kind === "notStarted"
          ? [notStartedKey(outcome.reason), outcome.reason !== "can_start"]
          : [endedKey(outcome.reason), outcome.reason !== "dm_turned_off"];
  const short = outcome.kind === "ended" ? outcome.short : undefined;
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  return (
    // The words say it failed; the dot only repeats it.
    <Text
      as="p"
      variant="meta"
      data-outcome={outcome.kind}
      data-failed={failed || undefined}
      className="flex items-baseline gap-2"
    >
      {failed ? <StatusDot status="failed" className="shrink-0" /> : null}
      <span>
        {short === undefined
          ? t(key)
          : short.cost !== null && short.left !== null
            ? t(
                setsBudget
                  ? "dm.ended.budgetReserve"
                  : "dm.ended.budgetReserveAsk",
                { cost: usd(short.cost), left: usd(short.left) },
              )
            : t("dm.ended.budgetShort")}
        {/* Only who may read the budget is told the cost. */}
        {short !== undefined && short.cost !== null ? (
          <>
            {" "}
            <AgentBudgetLink agentId={agentId} />
          </>
        ) : null}
      </span>
    </Text>
  );
}

function MessageFooter({
  agentId,
  message,
}: {
  readonly agentId: string;
  readonly message: DmMessage;
}) {
  const { t } = useI18n();
  const mirror = mirrorLine(message);
  const slackUrl = message.slack?.url ?? null;
  if (mirror === null && slackUrl === null) return null;
  return (
    <Text
      as="span"
      variant="meta"
      className="flex flex-wrap items-center justify-end gap-x-3"
    >
      {mirror ? (
        <span data-mirror={message.mirror}>
          {t(mirror)}
          {message.mirror === "unconfirmed" && message.id !== null ? (
            <MirrorResend agentId={agentId} messageId={message.id} />
          ) : null}
        </span>
      ) : null}
      {slackUrl ? (
        <Link
          href={slackUrl}
          target="_blank"
          newTabLabel={t("dm.newTab")}
          underline="always"
        >
          {t("dm.slackLink")}
        </Link>
      ) : null}
    </Text>
  );
}

/** Sends an unconfirmed Slack mirror again; nothing sends it on its own. */
function MirrorResend({
  agentId,
  messageId,
}: {
  readonly agentId: string;
  readonly messageId: string;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<MessageKey | null>(null);
  const resend = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await unwrap(
        client.POST("/v1/agents/{id}/dm/messages/{message_id}/mirror", {
          params: { path: { id: agentId, message_id: messageId } },
        }),
      );
    } catch (error) {
      // Not unconfirmed any more: Slack has it, or a send is on its way.
      if (!isApiError(error, "REVISION_CONFLICT")) {
        setFailed(isApiError(error) ? errorKey(error.code) : "error.UNKNOWN");
      }
    } finally {
      setBusy(false);
    }
    await queryClient.invalidateQueries({
      queryKey: scopedKey(client, "dm-topic", agentId),
    });
  };
  return (
    <>
      {" · "}
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto p-0 text-caption"
        disabled={busy}
        once={true}
        onClick={() => void resend()}
      >
        {t("dm.mirror.resend")}
      </Button>
      {failed ? (
        <span role="alert" className="block">
          {t(failed)}
        </span>
      ) : null}
    </>
  );
}
