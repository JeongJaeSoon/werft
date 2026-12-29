import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  AgentListItem,
  AnswerChannelsRead,
  DmConversationMessage,
  DmHiddenTopic,
  DmMessage,
  ListDmMessagesResponse,
  ReadDmTopicResponse,
  SessionDetail,
} from "@werft-ai/contracts";
import { sessionQuery } from "@werft-ai/core";
import { useSessionTurns, useWerft } from "@werft-ai/react";
import {
  AgentFace,
  Markdown,
  MessageFileCards,
  OPERATIONS_MESSAGES,
  shortSessionId,
  useFollowEnd,
  withoutFileNames,
} from "@werft-ai/react/components";
import {
  Button,
  Card,
  CHAT_INDENT,
  ChatDay,
  ChatList,
  ChatMessage,
  chatLooks,
  EmptyState,
  formatClockTime,
  formatDay,
  Link,
  RefusalNote,
  Skeleton,
  type SpokenLine,
  StatusDot,
  StatusText,
  Text,
} from "@werft-ai/ui";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { AgentBudgetLink } from "../components/budget-zero.tsx";
import { channelText } from "../components/channel-text.ts";
import { useFoundChannels } from "../components/found-channels.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  HiddenTopicText,
  MissingTopic,
  TopicHideRequest,
} from "../components/own-conversation-hiding.tsx";
import { useSentPress } from "../components/sent-press.ts";
import { SessionStateText } from "../components/session-state.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { DmComposer } from "./dm-composer.tsx";
import {
  DM_REFETCH_MS,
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
  taskRefusedKey,
  waitLine,
} from "./dm-state.ts";
import { TaskDraft } from "./dm-task-draft.tsx";

/** Messages one read asks for: each topic among them is a Slack thread to read. */
const MESSAGES_PAGE = 20;

/** What both reads answer: the whole conversation, or one topic of it. */
interface MessagesPage {
  readonly messages: readonly DmConversationMessage[];
  readonly next_cursor: string | null;
  readonly hidden_topics?: readonly DmHiddenTopic[] | undefined;
  readonly open: boolean;
  readonly dm_enabled?: boolean | undefined;
  readonly rollout_on?: boolean | undefined;
}

async function readMessages(
  client: ApiClient,
  agentId: string,
  topicId: string | null,
  cursor: string | null,
): Promise<MessagesPage> {
  const query = cursor ? { cursor } : {};
  if (topicId === null) {
    return (await unwrap(
      client.GET("/v1/agents/{id}/dm/messages", {
        params: {
          path: { id: agentId },
          query: { limit: MESSAGES_PAGE, ...query },
        },
      }),
    )) as ListDmMessagesResponse;
  }
  const { topic, messages, ...page } = (await unwrap(
    client.GET("/v1/agents/{id}/dm/topics/{topic_id}", {
      params: { path: { id: agentId, topic_id: topicId }, query },
    }),
  )) as ReadDmTopicResponse;
  // A topic's read names the session it went on in, not the message that
  // opened it: the card goes under the newest page's last message. An older
  // server leaves the field out.
  const session = cursor === null ? (topic.task_session_id ?? null) : null;
  return {
    ...page,
    open: topic.open,
    messages: messages.map((message, at) => ({
      ...message,
      topic_id: topic.id,
      session_ids:
        session !== null && at === messages.length - 1 ? [session] : [],
    })),
  };
}

/**
 * The caller's own conversation with one agent: every topic in the order
 * written, or the one topic `topicId` names. Each message, then its answer or
 * why there is none. Read again while a turn of it waits or runs, or a Slack
 * mirror of it is on its way.
 */
export function DmConversation({
  agent,
  topicId,
  fresh,
  head = null,
  onUnder,
}: {
  readonly agent: AgentListItem;
  readonly topicId: string | null;
  /** The next message starts a topic of its own. */
  readonly fresh: boolean;
  /** Scrolls away with the messages, first above them. */
  readonly head?: ReactNode;
  /** Whether messages have gone up out of the list. */
  readonly onUnder?: (under: boolean) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const agentId = agent.id;
  const read = useInfiniteQuery({
    queryKey:
      topicId === null
        ? scopedKey(client, "dm-messages", agentId)
        : scopedKey(client, "dm-topic", agentId, topicId),
    queryFn: ({ pageParam }) =>
      readMessages(client, agentId, topicId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: (query) => {
      const pages = query.state.data?.pages ?? [];
      return refetchWhileOpen(
        (pages[0]?.open ?? false) ||
          pages.some((page) => mirrorPending(page.messages)),
        query.state.error,
      );
    },
  });
  // Pages come newest first; each page is oldest first.
  const messages = [...(read.data?.pages ?? [])]
    .reverse()
    .flatMap((page) => page.messages);
  const last = messages.at(-1);
  // One from before the messages read so far waits for its own page.
  const hiddenTopics = (read.data?.pages[0]?.hidden_topics ?? []).filter(
    ({ started_at }) =>
      !read.hasNextPage ||
      Date.parse(started_at) >= Date.parse(messages[0]?.sent_at ?? started_at),
  );
  const lastHidden = hiddenTopics.at(-1);
  const newestHidden =
    lastHidden !== undefined &&
    (last === undefined ||
      Date.parse(lastHidden.started_at) > Date.parse(last.sent_at));
  const follow = useFollowEnd(
    `${agentId}/${topicId ?? ""}`,
    `${last?.id ?? last?.sent_at ?? ""}/${last?.turns.length ?? 0}/${last?.turns.at(-1)?.state ?? ""}`,
  );
  const list = follow.element;
  // Earlier messages go in above: what was being read stays where it was.
  const heightBefore = useRef<number | null>(null);
  const pages = read.data?.pages.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a page arrives
  useLayoutEffect(() => {
    if (list === null || heightBefore.current === null) return;
    list.scrollTop += list.scrollHeight - heightBefore.current;
    heightBefore.current = null;
  }, [pages]);
  const readEarlier = async () => {
    heightBefore.current = list?.scrollHeight ?? null;
    const next = await read.fetchNextPage();
    if (next.isError) heightBefore.current = null;
    // The button goes away with the last page; the list keeps focus.
    if (!next.hasNextPage) list?.focus({ preventScroll: true });
  };

  // Another person's topic, another agent's, or none: the API says 404 alike.
  // One gone while open reads the same: what was drawn is not kept.
  if (topicId !== null && isApiError(read.error, "NOT_FOUND")) {
    return (
      <div
        data-status="not-found"
        className="flex flex-col items-start gap-1 md:pt-6"
      >
        {head}
        <MissingTopic
          topicId={topicId}
          notFound={
            <>
              <Text weight="medium">{t("dm.notFound.topicTitle")}</Text>
              <Text variant="sub">{t("dm.notFound.topicBody")}</Text>
            </>
          }
        />
        <WholeConversation agentId={agentId} />
      </div>
    );
  }
  const newest = read.data?.pages[0];
  if (newest === undefined) {
    return (
      <div className="flex min-w-0 flex-col md:pt-6">
        {head}
        {read.isPending ? (
          <Skeleton lines={4} label={t("status.loading.title")} />
        ) : (
          <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
        )}
      </div>
    );
  }
  return (
    <div
      data-slot="dm-conversation"
      className="flex h-full min-h-0 min-w-0 flex-col gap-4"
      // Whoever sends wants to see the reply, wherever they had scrolled.
      onSubmit={follow.toEnd}
    >
      {read.isError ? (
        <LoadFailure
          error={read.error}
          kept
          stale={t("dm.messages.stale")}
          onRetry={() => void read.refetch()}
        />
      ) : null}
      <section
        ref={follow.ref}
        onScroll={(event) => onUnder?.(event.currentTarget.scrollTop > 0)}
        aria-label={t("dm.messages.title")}
        // A keyboard needs a stop to scroll it once it overflows.
        tabIndex={follow.scrollable ? 0 : -1}
        // `relative` keeps its hidden words (`sr-only`, placed absolutely) in
        // this scroll: out of it they stretch the page past the window. On a
        // phone it scrolls to the screen's edge, past what ends at the margin.
        className="relative flex min-h-64 min-w-0 grow basis-0 flex-col gap-4 overflow-y-auto pb-2 [overflow-anchor:none] max-md:-mx-4 max-md:px-4 md:pt-6"
      >
        {head}
        {topicId === null ? null : <WholeConversation agentId={agentId} />}
        {read.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="flex-none self-center"
            disabled={read.isFetchingNextPage}
            onClick={() => void readEarlier()}
          >
            {t("dm.messages.earlier")}
          </Button>
        ) : null}
        {messages.length === 0 && hiddenTopics.length === 0 ? (
          <EmptyState size="sm" title={t("dm.messages.none")} />
        ) : (
          <Messages
            agent={agent}
            messages={messages}
            hiddenTopics={hiddenTopics}
          />
        )}
      </section>
      <div className="sticky bottom-0 bg-background pb-4">
        <DmComposer
          agentId={agentId}
          place={topicId ?? (fresh ? "new" : "stream")}
          // The conversation goes on in its newest topic; the first message
          // of all, or after a newest one that is hidden, opens one.
          topicId={
            topicId ?? (fresh || newestHidden ? null : (last?.topic_id ?? null))
          }
          off={!dmOn(newest)}
          notOn={!rolloutOn(newest)}
          budgetZero={Boolean(agent.awaiting_budget)}
          stopped={Boolean(agent.emergency_stop)}
        />
      </div>
    </div>
  );
}

function WholeConversation({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  return (
    <Text variant="meta">
      <Link asChild underline="always">
        <RouterLink
          to="/dm/$agentId"
          params={{ agentId }}
          activeOptions={{ includeSearch: true, exact: true }}
        >
          {t("dm.topic.whole")}
        </RouterLink>
      </Link>
    </Text>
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

/** When a message was written; the day is a line of its own. */
function Time({ at }: { readonly at: string }) {
  const { locale } = useI18n();
  return <time dateTime={at}>{formatClockTime(at, locale)}</time>;
}

/**
 * Where a run of one topic's messages begins: the way to it in Slack, and to
 * have it hidden. With nothing to say it is empty, which the list leaves out.
 */
function TopicStart({
  topicId,
  other,
  messages,
}: {
  readonly topicId: string;
  /** The messages above are of another topic. */
  readonly other: boolean;
  readonly messages: readonly DmConversationMessage[];
}) {
  const { t } = useI18n();
  const url = messages.find((message) => message.slack !== null)?.slack?.url;
  return (
    <li
      data-slot="dm-topic-start"
      className="flex flex-wrap justify-center gap-x-1.5 text-caption text-muted-foreground leading-4 [&>*+*]:before:mr-1.5 [&>*+*]:before:content-['·']"
    >
      {other ? <span>{t("dm.topic.other")}</span> : null}
      {url ? (
        <span>
          <Link
            href={url}
            target="_blank"
            newTabLabel={t("dm.newTab")}
            underline="always"
          >
            {t("dm.slackLink")}
          </Link>
        </span>
      ) : null}
      <TopicHideRequest topicId={topicId} />
    </li>
  );
}

function Messages({
  agent,
  messages,
  hiddenTopics,
}: {
  readonly agent: AgentListItem;
  readonly messages: readonly DmConversationMessage[];
  /** Oldest first, each drawn where it began. */
  readonly hiddenTopics: readonly DmHiddenTopic[];
}) {
  const { t, locale } = useI18n();
  const me = useMe()?.user?.display_name ?? t("members.you");
  const outcomes = messages.map(outcomeOf);
  const now = useNowFor(outcomes);
  const looks = chatLooks(
    messages.flatMap((message, index): SpokenLine[] => {
      const key = message.id ?? `${message.sent_at}-${index}`;
      const at = message.sent_at;
      const answer = message.turns.at(-1);
      return [
        ...(messages[index - 1]?.topic_id === message.topic_id
          ? []
          : [{ id: `t-${key}`, speaker: null, at }]),
        { id: `m-${key}`, speaker: "self", words: true, own: true, at },
        outcomes[index]?.kind === "reply"
          ? {
              id: `a-${key}`,
              speaker: "agent",
              words: true,
              at: answer?.ended_at ?? at,
            }
          : { id: `n-${key}`, speaker: null, at },
        ...message.session_ids.map((id) => ({
          id: `s-${id}`,
          speaker: null,
          at,
        })),
      ];
    }),
  );
  const dayOver = (id: string) => {
    const day = looks.get(id)?.day;
    return day ? (
      <li>
        <ChatDay>
          <time dateTime={day}>{formatDay(day, locale, now)}</time>
        </ChatDay>
      </li>
    ) : null;
  };
  /** One line of the chat, the day over it where that turned. */
  const line = (id: string, children: ReactNode, beside = false) => (
    <Fragment key={id}>
      {dayOver(id)}
      <li
        data-gap={looks.get(id)?.gap}
        className={beside ? CHAT_INDENT : undefined}
      >
        {children}
      </li>
    </Fragment>
  );
  // Each answer's tables get their own name: one name for all fails landmark-unique.
  let replies = 0;
  /** The hidden topics that began after one message and before another. */
  const hiddenIn = (after: string | undefined, before: string | undefined) =>
    hiddenTopics
      .filter(
        ({ started_at }) =>
          (after === undefined || Date.parse(started_at) > Date.parse(after)) &&
          (before === undefined ||
            Date.parse(started_at) <= Date.parse(before)),
      )
      .map((topic) => (
        <li key={`h-${topic.topic_id}`} className="text-center">
          <HiddenTopicText {...topic} />
        </li>
      ));
  return (
    <ChatList aria-label={t("dm.messages.title")}>
      {messages.flatMap((message, index) => {
        const outcome = outcomes[index] as Outcome;
        const key = message.id ?? `${message.sent_at}-${index}`;
        const answer = message.turns.at(-1);
        const items = [
          line(
            `m-${key}`,
            <ChatMessage
              side="self"
              author={me}
              time={<Time at={message.sent_at} />}
              footer={<MirrorLine agentId={agent.id} message={message} />}
              files={
                message.files ? (
                  <MessageFileCards files={message.files} own />
                ) : null
              }
            >
              {message.body === null ? (
                <span className="italic">{t(missingBody(message))}</span>
              ) : message.files === undefined ? (
                <div dir="auto">{message.body}</div>
              ) : withoutFileNames(message.body) === "" ? null : (
                <div dir="auto">{withoutFileNames(message.body)}</div>
              )}
            </ChatMessage>,
          ),
        ];
        if (messages[index - 1]?.topic_id !== message.topic_id) {
          const end = messages.findIndex(
            (each, at) => at > index && each.topic_id !== message.topic_id,
          );
          items.unshift(
            <Fragment key={`t-${key}`}>
              {dayOver(`t-${key}`)}
              <TopicStart
                topicId={message.topic_id}
                other={index > 0}
                messages={messages.slice(index, end === -1 ? undefined : end)}
              />
            </Fragment>,
          );
        }
        if (outcome.kind === "reply") {
          replies += 1;
          items.push(
            line(
              `a-${key}`,
              <ChatMessage
                side="other"
                author={agent.name}
                named={looks.get(`a-${key}`)?.named === true}
                face={<AgentFace agent={agent} size="lg" />}
                time={
                  answer?.ended_at ? <Time at={answer.ended_at} /> : undefined
                }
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
              </ChatMessage>,
            ),
          );
        } else if (outcome.kind !== "none") {
          items.push(
            line(
              `n-${key}`,
              outcome.kind === "draft" ? (
                <TaskDraft agentId={agent.id} outcome={outcome} />
              ) : (
                <OutcomeNote agentId={agent.id} outcome={outcome} now={now} />
              ),
              true,
            ),
          );
        }
        for (const id of message.session_ids) {
          items.push(
            line(
              `s-${id}`,
              <StartedSession id={id} agentName={agent.name} />,
              true,
            ),
          );
        }
        return [
          ...hiddenIn(messages[index - 1]?.sent_at, message.sent_at),
          ...items,
        ];
      })}
      {hiddenIn(messages.at(-1)?.sent_at, undefined)}
    </ChatList>
  );
}

/**
 * The other channels the answer was made from, as the server kept them:
 * Slack shows the same line under the same answer.
 */
function ChannelsReadLine({ read }: { readonly read: AnswerChannelsRead }) {
  const { t } = useI18n();
  const { list, found: foundIn } = useFoundChannels();
  const found = foundIn(read);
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
                  { channel: channelText(t, channel), days: channel.days },
                ),
              ),
            ),
          }),
        found &&
          t(
            read.in_conversation ? "dm.answer.foundEarlier" : "dm.answer.found",
            found,
          ),
      ]
        .filter(Boolean)
        .join(" · ")}
    </Text>
  );
}

/** Nothing of the session runs, waits its turn or waits for a person. */
const atRest = ({ status }: Pick<SessionDetail, "status">) =>
  status === "idle" || status === "failed" || status === "stopped";

/** A session the conversation opened. The API names only those the reader may open. */
function StartedSession({
  id,
  agentName,
}: {
  readonly id: string;
  readonly agentName: string;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const session = useQuery({
    ...sessionQuery(client, id),
    // Until its work is over; from then on the card is only a way in.
    refetchInterval: ({ state }) =>
      state.data !== undefined && !atRest(state.data) ? DM_REFETCH_MS : false,
  }).data;
  const turns = useSessionTurns(id, session !== undefined && atRest(session));
  const made = (turns.data?.items ?? []).flatMap(({ sent_files = [] }) =>
    sent_files.filter(
      ({ state }) => state === "ready" || state === "preparing",
    ),
  ).length;
  return (
    <Card
      variant="inset"
      data-slot="dm-session"
      className="w-full max-w-170 bg-surface p-4"
    >
      <Text>{t("dm.session.started", { agent: agentName })}</Text>
      <Text weight="medium" className="[overflow-wrap:anywhere]">
        {session?.title ??
          (session?.title_deleted_at
            ? t("session.sourceDeleted")
            : shortSessionId(id))}
      </Text>
      {session ? (
        <Text as="span" variant="meta">
          <SessionStateText session={session} />
          {made === 0
            ? null
            : ` · ${t(made === 1 ? "dm.session.files.one" : "dm.session.files", { count: made })}`}
        </Text>
      ) : null}
      <Button asChild variant="outline" size="sm" className="self-start">
        <RouterLink to="/sessions/$id" params={{ id }}>
          {t("dm.session.open")}
        </RouterLink>
      </Button>
    </Card>
  );
}

function OutcomeNote({
  agentId,
  outcome,
  now,
}: {
  readonly agentId: string;
  readonly outcome: Exclude<Outcome, { kind: "reply" | "draft" }>;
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
        <StatusText status="run">{t("dm.status.answering")}</StatusText>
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
        : outcome.kind === "taskRefused"
          ? // One sentence more starts it: nothing went wrong.
            [taskRefusedKey(outcome.reason), outcome.reason !== "unclear"]
          : outcome.kind === "notStarted"
            ? [notStartedKey(outcome.reason), outcome.reason !== "can_start"]
            : [
                outcome.held ? "dm.ended.budgetHeld" : endedKey(outcome.reason),
                outcome.reason !== "dm_turned_off",
              ];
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

function MirrorLine({
  agentId,
  message,
}: {
  readonly agentId: string;
  readonly message: DmMessage;
}) {
  const { t } = useI18n();
  const mirror = mirrorLine(message);
  if (mirror === null) return null;
  return (
    <Text as="span" variant="meta" data-mirror={message.mirror}>
      {t(mirror)}
      {message.mirror === "unconfirmed" && message.id !== null ? (
        <MirrorResend agentId={agentId} messageId={message.id} />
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
  const sent = useSentPress();
  const resend = async () => {
    const refused = sent();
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
        const why = isApiError(error) ? errorKey(error.code) : "error.UNKNOWN";
        if (refused(t(why))) setFailed(why);
      }
    } finally {
      setBusy(false);
    }
    await Promise.all(
      ["dm-topic", "dm-messages"].map((read) =>
        queryClient.invalidateQueries({
          queryKey: scopedKey(client, read, agentId),
        }),
      ),
    );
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
      <RefusalNote>{failed ? t(failed) : null}</RefusalNote>
    </>
  );
}
