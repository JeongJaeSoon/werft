import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { isApiError, unwrap } from "@werft-ai/client";
import type {
  DmMessage,
  DmTurn,
  ReadDmTopicResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  AgentFace,
  Markdown,
  MessageFileCards,
  OPERATIONS_MESSAGES,
  withoutFileNames,
} from "@werft-ai/react/components";
import {
  Button,
  CHAT_INDENT,
  ChatDay,
  ChatList,
  ChatMessage,
  ChatNotice,
  chatLooks,
  EmptyState,
  formatClockTime,
  formatDay,
  RefusalNote,
  Skeleton,
  type SpokenLine,
  StatusDot,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { AgentBudgetLink } from "../components/budget-zero.tsx";
import { channelText } from "../components/channel-text.ts";
import { useFoundChannels } from "../components/found-channels.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  MissingTopic,
  TopicActs,
} from "../components/own-conversation-hiding.tsx";
import { useSentPress } from "../components/sent-press.ts";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { DmComposer } from "./dm-composer.tsx";
import { DmScroll } from "./dm-scroll.tsx";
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
  rolloutOn,
  taskRefusedKey,
  waitLine,
} from "./dm-state.ts";
import { openPace, type TalkAgent } from "./dm-talk-data.ts";
import { TaskDraft } from "./dm-task-draft.tsx";
import { TurnRoutineCards } from "./routine-cards.tsx";

/** A thread's own messages, the newest page first; each page is oldest first. */
function useTopic(agentId: string, topicId: string) {
  const { client } = useWerft();
  return useInfiniteQuery({
    queryKey: scopedKey(client, "dm-topic", agentId, topicId),
    queryFn: async ({ pageParam }) =>
      (await unwrap(
        client.GET("/v1/agents/{id}/dm/topics/{topic_id}", {
          params: {
            path: { id: agentId, topic_id: topicId },
            query: pageParam === null ? {} : { cursor: pageParam },
          },
        }),
      )) as ReadDmTopicResponse,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: (query) => {
      const pages = query.state.data?.pages ?? [];
      return openPace(
        (pages[0]?.topic.open ?? false) ||
          pages.some((page) => mirrorPending(page.messages)),
        query.state.error,
      );
    },
  });
}

const inOrder = (read: ReturnType<typeof useTopic>) =>
  [...(read.data?.pages ?? [])].reverse().flatMap((page) => page.messages);

/** In place of a thread that is not the reader's, was never one, or is hidden. */
export function MissingThread({
  agentId,
  topicId,
}: {
  readonly agentId: string;
  readonly topicId: string;
}) {
  const { t } = useI18n();
  return (
    <MissingTopic
      agentId={agentId}
      topicId={topicId}
      notFound={
        <div data-status="not-found" className="flex flex-col gap-1">
          <Text weight="medium">{t("dm.talk.notFound.title")}</Text>
          <Text variant="sub">{t("dm.talk.notFound.body")}</Text>
        </div>
      }
    />
  );
}

/** The thread's link, and hiding or deleting it, first in its scroll. */
function HideLine({
  agentId,
  topicId,
}: {
  readonly agentId: string;
  readonly topicId: string;
}) {
  return (
    <div className="flex flex-none justify-center text-caption text-muted-foreground">
      <TopicActs agentId={agentId} topicId={topicId} />
    </div>
  );
}

/** A thread that has no work: what was asked in it and answered there. */
export function DmConversation({
  agent,
  topicId,
}: {
  readonly agent: TalkAgent;
  readonly topicId: string;
}) {
  const { t } = useI18n();
  const read = useTopic(agent.id, topicId);
  const messages = inOrder(read);
  const last = messages.at(-1);
  const newest = read.data?.pages[0];
  if (isApiError(read.error, "NOT_FOUND"))
    return <MissingThread agentId={agent.id} topicId={topicId} />;
  if (newest === undefined)
    return read.isPending ? (
      <Skeleton lines={4} label={t("status.loading.title")} />
    ) : (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  return (
    <DmScroll
      scope={topicId}
      latest={`${last?.id ?? last?.sent_at ?? ""}/${last?.turns.length ?? 0}/${last?.turns.at(-1)?.state ?? ""}`}
      read={read}
      head={<HideLine agentId={agent.id} topicId={topicId} />}
      foot={
        <ThreadComposer
          agent={agent}
          topicId={topicId}
          off={!dmOn(newest)}
          notOn={!rolloutOn(newest)}
        />
      }
    >
      {messages.length === 0 ? (
        <EmptyState size="sm" title={t("dm.messages.none")} />
      ) : (
        <TopicMessages agent={agent} topicId={topicId} messages={messages} />
      )}
    </DmScroll>
  );
}

/** Writes in the thread by the conversation, not by its session. */
export function ThreadComposer({
  agent,
  topicId,
  off,
  notOn,
}: {
  readonly agent: TalkAgent;
  readonly topicId: string;
  readonly off: boolean;
  readonly notOn: boolean;
}) {
  return (
    <DmComposer
      agent={agent}
      topicId={topicId}
      off={off}
      notOn={notOn}
      budgetZero={Boolean(agent.awaiting_budget)}
      stopped={Boolean(agent.emergency_stop)}
    />
  );
}

/** What the agent answered itself: the rest is among the session's messages. */
const answeredHere = (message: DmMessage) =>
  !["none", "handedToTask"].includes(outcomeOf(message).kind);

/** Over a thread's work: what was asked in it and answered without the work. */
export function TopicLead({
  agent,
  topicId,
}: {
  readonly agent: TalkAgent;
  readonly topicId: string;
}): ReactNode {
  const { t } = useI18n();
  const read = useTopic(agent.id, topicId);
  const messages = inOrder(read).filter(answeredHere);
  return (
    <div className="flex flex-col gap-4 pb-6">
      <HideLine agentId={agent.id} topicId={topicId} />
      {read.isError ? (
        <LoadFailure
          error={read.error}
          onRetry={() => void read.refetch()}
          {...(read.data ? { kept: true, stale: t("dm.messages.stale") } : {})}
        />
      ) : null}
      {read.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="flex-none self-center"
          disabled={read.isFetchingNextPage}
          onClick={() => void read.fetchNextPage()}
        >
          {t("dm.messages.earlier")}
        </Button>
      ) : null}
      {messages.length === 0 ? null : (
        <TopicMessages agent={agent} topicId={topicId} messages={messages} />
      )}
    </div>
  );
}

/**
 * Now, taken at each render: a message that arrives later is measured from
 * this moment, not from when the topic opened. Renders again when the
 * queued line falls due so it shows without a new answer.
 */
export function useNowFor(outcomes: readonly Outcome[]): number {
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
export function Time({ at }: { readonly at: string }) {
  const { locale } = useI18n();
  return <time dateTime={at}>{formatClockTime(at, locale)}</time>;
}

function TopicMessages({
  agent,
  topicId,
  messages,
}: {
  readonly agent: TalkAgent;
  readonly topicId: string;
  readonly messages: readonly DmMessage[];
}) {
  const { t, locale } = useI18n();
  const me = useMe()?.user?.display_name ?? t("members.you");
  const said = messages.map((message, index) => ({
    message,
    key: message.id ?? `${message.sent_at}-${index}`,
    outcome: outcomeOf(message),
    answer: message.turns.at(-1),
  }));
  const now = useNowFor(said.map(({ outcome }) => outcome));
  const looks = chatLooks(
    said.flatMap(({ message, key, outcome, answer }): SpokenLine[] => [
      {
        id: `m-${key}`,
        speaker: "self",
        words: true,
        own: true,
        at: message.sent_at,
      },
      outcome.kind === "reply"
        ? {
            id: `a-${key}`,
            speaker: "agent",
            words: true,
            at: answer?.ended_at ?? message.sent_at,
          }
        : { id: `n-${key}`, speaker: null, at: message.sent_at },
    ]),
  );
  /** One line of the chat, the day over it where that turned. */
  const line = (id: string, children: ReactNode, beside = false) => {
    const look = looks.get(id);
    return (
      <Fragment key={id}>
        {look?.day ? (
          <li>
            <ChatDay>
              <time dateTime={look.day}>
                {formatDay(look.day, locale, now)}
              </time>
            </ChatDay>
          </li>
        ) : null}
        <li data-gap={look?.gap} className={beside ? CHAT_INDENT : undefined}>
          {children}
        </li>
      </Fragment>
    );
  };
  // Each answer's tables get their own name: one name for all fails landmark-unique.
  let replies = 0;
  return (
    <ChatList aria-label={t("dm.talk.thread.messages")}>
      {said.flatMap(({ message, key, outcome, answer }) => {
        const mine = line(
          `m-${key}`,
          <ChatMessage
            side="self"
            author={me}
            time={<Time at={message.sent_at} />}
            footer={<MirrorLine agentId={agent.id} message={message} />}
            {...messageWords(message, t)}
          />,
        );
        if (outcome.kind === "none") return [mine];
        if (outcome.kind !== "reply")
          return [
            mine,
            line(
              `n-${key}`,
              outcome.kind === "draft" ? (
                <TaskDraft agentId={agent.id} outcome={outcome} />
              ) : (
                <OutcomeNote agentId={agent.id} outcome={outcome} now={now} />
              ),
              outcome.kind === "answering" || outcome.kind === "draft",
            ),
          ];
        replies += 1;
        return [
          mine,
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
              footer={<AnswerNotes turn={answer} />}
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
          line(
            `c-${key}`,
            <TurnRoutineCards
              agentId={agent.id}
              topicId={topicId}
              turnId={answer?.id}
            />,
            true,
          ),
        ];
      })}
    </ChatList>
  );
}

/** Under the agent's own answer: where it read, and that Slack has it not. */
export function AnswerNotes({ turn }: { readonly turn: DmTurn | undefined }) {
  return (
    <>
      {turn?.channels_read ? (
        <ChannelsReadLine read={turn.channels_read} />
      ) : null}
      {turn?.slack_late ? <SlackLateLine /> : null}
    </>
  );
}

/** The answer came too late to be posted to Slack: it is here alone. */
export function SlackLateLine() {
  const { t } = useI18n();
  return (
    <Text variant="meta" className="px-1">
      {t("dm.talk.slackLate")}
    </Text>
  );
}

/**
 * The other channels the answer was made from, as the server kept them:
 * Slack shows the same line under the same answer.
 */
function ChannelsReadLine({
  read,
}: {
  readonly read: NonNullable<DmTurn["channels_read"]>;
}) {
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

/** A message of the person's own: its words, or why they are not here, and its files. */
export const messageWords = (
  message: Pick<DmMessage, "body" | "body_state" | "files" | "source">,
  t: Translate,
) => {
  const { body, files } = message;
  const said =
    body !== null && files !== undefined ? withoutFileNames(body) : body;
  return {
    files: files ? <MessageFileCards files={files} own /> : null,
    children:
      said === null ? (
        <span className="italic">{t(missingBody(message))}</span>
      ) : said === "" ? null : (
        <div dir="auto">{said}</div>
      ),
  };
};

export function OutcomeNote({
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
    <ChatNotice
      data-outcome={outcome.kind}
      data-failed={failed || undefined}
      mark={failed ? <StatusDot status="failed" /> : null}
    >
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
    </ChatNotice>
  );
}

export function MirrorLine({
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
