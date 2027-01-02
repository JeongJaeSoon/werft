import { Link as RouterLink } from "@tanstack/react-router";
import { ApiError } from "@werft-ai/client";
import type {
  ConversationTurnDecision,
  DmHiddenTopic,
  DmTalkItem,
  DmThread,
  TeamTalkItem,
} from "@werft-ai/contracts";
import { ENDED_ADMISSION_STATES } from "@werft-ai/core";
import {
  MoveMenu,
  ThreadLine,
  ThreadLines,
  ThreadList,
  WithheldFiles,
} from "@werft-ai/react/blocks";
import {
  AgentFace,
  HandedFileCards,
  Markdown,
  sessionStateName,
  statusDot,
} from "@werft-ai/react/components";
import {
  Button,
  CHAT_INDENT,
  ChatDay,
  ChatList,
  ChatMessage,
  chatLooks,
  formatDay,
  RefusalNote,
  Skeleton,
  type SpokenLine,
  StatusDot,
  Text,
} from "@werft-ai/ui";
import { Fragment, type MouseEvent, type ReactNode } from "react";
import { useMe } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  HiddenTopicText,
  topicLink,
} from "../components/own-conversation-hiding.tsx";
import { reasonKey } from "../components/refusal.ts";
import { SessionStateText } from "../components/session-state.tsx";
import { useNotify } from "../components/toast.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { talkLineId } from "./dm-scroll.tsx";
import { outcomeOf, threadTitle } from "./dm-state.ts";
import {
  type TalkAgent,
  useDmThread,
  useDmThreads,
  useMoveDmMessage,
} from "./dm-talk-data.ts";
import { TaskDraft } from "./dm-task-draft.tsx";
import {
  AnswerNotes,
  MirrorLine,
  messageWords,
  OutcomeNote,
  SlackLateLine,
  Time,
  useNowFor,
} from "./dm-topic.tsx";
import { TurnRoutineCards } from "./routine-cards.tsx";

type TalkMessage = Extract<DmTalkItem, { kind: "message" }>;
type TalkAnswer = Extract<DmTalkItem, { kind: "answer" }>;
type TalkRoutine = Extract<DmTalkItem, { kind: "routine" }>;

const latestFirst = (a: DmThread, b: DmThread) =>
  Date.parse(b.last_activity_at) - Date.parse(a.last_activity_at);

const MOVE_REFUSED: Readonly<Record<string, MessageKey>> = {
  message_moved: "dm.talk.move.moved",
  message_not_settled: "dm.talk.move.notSettled",
  message_unreadable: "dm.talk.move.unreadable",
  dm_off: "dm.talk.move.off",
  agent_budget_zero: "dm.talk.move.budgetZero",
  no_active_settings: "dm.talk.move.noSettings",
};

/**
 * How a thread stands, as its line in the talk says it: nothing of one at rest
 * or over, which the threads' list tells.
 */
export const threadStanding = (
  session: Parameters<typeof sessionStateName>[0] &
    Pick<NonNullable<DmThread["session"]>, "admission_state">,
): ReactNode =>
  sessionStateName(session) === "idle" ||
  ENDED_ADMISSION_STATES.includes(session.admission_state) ? null : (
    <SessionStateText session={session} />
  );

/** What of a talk's lines one thread says, `of` naming the threads of each. */
export function threadRuns<Item extends { readonly sent_at: string }>(
  items: readonly Item[],
  of: (item: Item) => readonly string[],
  dayOf: (at: string) => string,
): {
  /** It is the last of its thread's lines in a row: the thread's own stands under it. */
  readonly tied: ReadonlySet<Item>;
  /** It goes on with the thread of the line before. */
  readonly joined: ReadonlySet<Item>;
} {
  const only = (item: Item) => {
    const ids = of(item);
    return ids.length === 1 ? ids[0] : undefined;
  };
  const tied = new Set<Item>();
  const joined = new Set<Item>();
  items.forEach((item, at) => {
    const next = items[at + 1];
    if (
      next !== undefined &&
      only(item) !== undefined &&
      only(item) === only(next) &&
      dayOf(item.sent_at) === dayOf(next.sent_at)
    )
      joined.add(next);
    else tied.add(item);
  });
  return { tied, joined };
}

/** The threads of the reader's own talk with the agent, as its column lists them. */
export function DmThreadList({
  agentId,
}: {
  readonly agentId: string;
}): ReactNode {
  const { t } = useI18n();
  const read = useDmThreads(agentId);
  const threads = read.data?.pages.flatMap((page) => page.items);
  if (threads === undefined)
    return read.isPending ? (
      <Skeleton lines={4} label={t("status.loading.title")} />
    ) : (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  return (
    <>
      {read.isError ? (
        <LoadFailure
          error={read.error}
          kept
          stale={t("dm.talk.threads.stale")}
          onRetry={() => void read.refetch()}
        />
      ) : null}
      <ThreadList
        threads={threads.map((thread) => ({
          id: thread.id,
          group: thread.group,
          title: threadTitle(t, thread),
          at: thread.last_activity_at,
          about: thread.session ? (
            <SessionStateText session={thread.session} />
          ) : null,
        }))}
        renderLink={(topic, link) => (
          <RouterLink
            to="/dm/$agentId"
            params={{ agentId }}
            search={{ topic, threads: true }}
            {...link}
          />
        )}
        more={
          read.hasNextPage ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={read.isFetchingNextPage}
              onClick={() => void read.fetchNextPage()}
            >
              {t("dm.talk.threads.more")}
            </Button>
          ) : null
        }
      />
    </>
  );
}

/** One thread's line; one that is not among those listed is read by itself. */
function TalkThreadLine({
  agentId,
  topicId,
  side,
  listed,
  open,
  newest,
}: {
  readonly agentId: string;
  readonly topicId: string;
  readonly side: "self" | "other";
  readonly listed: DmThread | undefined;
  readonly open: boolean;
  readonly newest: boolean;
}): ReactNode {
  const { t } = useI18n();
  const alone = useDmThread(agentId, listed ? null : { topicId }).data;
  const thread = listed ?? alone;
  if (!thread) return null;
  return (
    <ThreadLine
      title={threadTitle(t, thread)}
      side={side}
      open={open}
      state={newest && thread.session ? threadStanding(thread.session) : null}
      renderLink={(link) => (
        <RouterLink
          to="/dm/$agentId"
          params={{ agentId }}
          search={{ topic: topicId }}
          {...link}
        />
      )}
    />
  );
}

/** No pointer rests on a message where a finger reads: the words are pressed. */
function pressMove({ target, currentTarget }: MouseEvent<HTMLElement>) {
  const on = target as Element;
  if (
    window.matchMedia("(pointer: coarse)").matches &&
    on.closest("[data-slot=chat-bubble]") &&
    !on.closest("a, button") &&
    (document.getSelection()?.isCollapsed ?? true)
  )
    currentTarget
      .querySelector<HTMLElement>(
        "[data-slot=chat-when] [data-slot=move-button]",
      )
      ?.click();
}

/** These stand in the thread the message went to: its line says so. */
const TO_THREAD: ReadonlySet<ConversationTurnDecision> = new Set([
  "spawn_task",
  "route_to_task",
]);

const threadsIn = (item: DmTalkItem) =>
  item.kind === "message"
    ? item.threads.map(({ topic_id }) => topic_id)
    : item.kind === "request"
      ? []
      : [item.topic_id];

/** The work a line answers for did not come to its end: how it was left. */
export function UnfinishedLine({
  answer: { status, denied },
}: {
  readonly answer: Pick<TalkAnswer, "status" | "denied">;
}) {
  const { t } = useI18n();
  if (status === "completed") return null;
  return (
    <Text
      as="p"
      variant="meta"
      data-unfinished={status}
      className="flex items-baseline gap-2"
    >
      <StatusDot status={statusDot("turn", status)} className="shrink-0" />
      <span>{t(`dm.talk.ended.${denied ? "denied" : status}`)}</span>
    </Text>
  );
}

/** Said nothing, and nothing went wrong: the thread's own line has it all. */
export const silent = (item: DmTalkItem | TeamTalkItem) =>
  item.kind === "request" ||
  (item.kind === "answer" &&
    item.text === null &&
    item.sent_files === undefined &&
    item.files_withheld === undefined &&
    item.status === "completed");

/**
 * The talk itself, oldest first: what the reader and the agent said to each
 * other, and what the work of its threads answered, each with the thread it is
 * in. What a thread asks for stands over the composer, not here.
 */
export function TalkFeed({
  agent,
  items: all,
  hiddenTopics,
  openThread,
}: {
  readonly agent: TalkAgent;
  readonly items: readonly DmTalkItem[];
  /** Oldest first, each drawn where it began. */
  readonly hiddenTopics: readonly DmHiddenTopic[];
  /** The thread open beside the talk. */
  readonly openThread: string | null;
}): ReactNode {
  const { t, locale } = useI18n();
  const me = useMe()?.user?.display_name ?? t("members.you");
  const notify = useNotify();
  const move = useMoveDmMessage(agent.id);
  const threads =
    useDmThreads(agent.id).data?.pages.flatMap((page) => page.items) ?? [];
  const byId = new Map(threads.map((thread) => [thread.id as string, thread]));
  const items = all.filter((item) => !silent(item));
  const messages = items.filter(
    (item): item is TalkMessage => item.kind === "message",
  );
  const now = useNowFor(messages.map(outcomeOf));

  const newest = new Map<string, DmTalkItem>();
  for (const item of items)
    for (const id of threadsIn(item)) newest.set(id, item);
  const { tied, joined } = threadRuns(items, threadsIn, (at) =>
    formatDay(at, locale, now),
  );

  const keyOf = (item: DmTalkItem) => item.id ?? item.sent_at;
  const follows = new Set([...joined].map(keyOf));
  const looks = chatLooks(
    items.flatMap((item): SpokenLine[] => {
      const key = keyOf(item);
      if (item.kind === "routine")
        return [{ id: key, speaker: null, at: item.sent_at }];
      if (item.kind !== "message")
        return [
          {
            id: key,
            speaker: `thread-${item.topic_id}`,
            words: true,
            at: item.sent_at,
          },
        ];
      return [
        { id: key, speaker: "self", words: true, own: true, at: item.sent_at },
        outcomeOf(item).kind === "reply"
          ? {
              id: `a-${key}`,
              speaker: "agent",
              words: true,
              at: item.turns.at(-1)?.ended_at ?? item.sent_at,
            }
          : { id: `n-${key}`, speaker: null, at: item.sent_at },
      ];
    }),
  );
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
        <li
          id={talkLineId(id)}
          // Takes the focus when a thread leads back to it.
          tabIndex={-1}
          data-gap={look?.gap ?? (follows.has(id) ? "thread" : undefined)}
          className={beside ? CHAT_INDENT : undefined}
        >
          {children}
        </li>
      </Fragment>
    );
  };
  const threadLine = (
    topicId: string,
    item: DmTalkItem,
    side: "self" | "other" = "other",
  ) => (
    <TalkThreadLine
      key={topicId}
      agentId={agent.id}
      topicId={topicId}
      side={side}
      listed={byId.get(topicId)}
      open={topicId === openThread}
      newest={newest.get(topicId) === item}
    />
  );
  // Each answer's tables get their own name: one name for all fails landmark-unique.
  let replies = 0;
  const words = (text: string) => {
    replies += 1;
    return (
      <div dir="auto">
        <Markdown
          text={text}
          tableLabel={t("dm.answer.table", { n: replies })}
          newTabLabel={t("dm.newTab")}
        />
      </div>
    );
  };

  const destinations = threads
    .filter(({ session }) => session !== null)
    .sort(latestFirst)
    .map((thread) => ({ id: thread.id, title: threadTitle(t, thread) }));
  const moveMenu = (message: TalkMessage, from: string | null) => {
    const { id } = message;
    const settled = outcomeOf(message).kind !== "answering";
    if (id === null || !settled) return null;
    const placed = message.threads.find(({ topic_id }) => topic_id === from);
    const began =
      placed?.placed_by === null ||
      (from !== null &&
        byId
          .get(from)
          ?.from_talk.some(
            ({ turn_id, message_id }) => turn_id === "1" && message_id === id,
          ) === true);
    return (
      <MoveMenu
        key={`move-${from ?? ""}`}
        threads={destinations}
        current={from}
        opener={began}
        // With more threads than one, or no words, there is no one place to
        // press for it.
        inSight={message.threads.length > 1 || !message.body}
        disabled={move.isPending}
        focusMoved={() =>
          document
            .getElementById(talkLineId(id))
            ?.focus({ preventScroll: true })
        }
        onMove={(to) =>
          move.mutate(
            { messageId: id, from, to },
            {
              onSuccess: ({ undo_not_asked }) => {
                if (undo_not_asked)
                  notify(t("dm.talk.move.undoNotAsked"), { tone: "error" });
              },
            },
          )
        }
      />
    );
  };

  const drawMessage = (message: TalkMessage) => {
    const key = keyOf(message);
    const outcome = outcomeOf(message);
    const turn = message.turns.at(-1);
    const drawn = [
      line(
        key,
        <ChatMessage
          side="self"
          author={me}
          time={<Time at={message.sent_at} />}
          source={
            message.threads.length > 1
              ? null
              : moveMenu(message, message.threads[0]?.topic_id ?? null)
          }
          onClick={pressMove}
          footer={
            <>
              <MirrorLine agentId={agent.id} message={message} />
              {message.threads.length === 0 || !tied.has(message) ? null : (
                <ThreadLines side="self">
                  {message.threads.map(({ topic_id }) => (
                    <span
                      key={topic_id}
                      className="flex min-w-0 max-w-full items-center gap-x-3"
                    >
                      {message.threads.length > 1
                        ? moveMenu(message, topic_id)
                        : null}
                      {threadLine(topic_id, message, "self")}
                    </span>
                  ))}
                </ThreadLines>
              )}
            </>
          }
          {...messageWords(message, t)}
        />,
      ),
    ];
    if (outcome.kind === "reply")
      drawn.push(
        line(
          `a-${key}`,
          <ChatMessage
            side="other"
            author={agent.name}
            named={looks.get(`a-${key}`)?.named === true}
            face={<AgentFace agent={agent} size="lg" />}
            time={turn?.ended_at ? <Time at={turn.ended_at} /> : undefined}
            footer={<AnswerNotes turn={turn} />}
          >
            {outcome.answer === null ? (
              <span className="italic">{t("dm.answer.unavailable")}</span>
            ) : (
              words(outcome.answer)
            )}
          </ChatMessage>,
        ),
        line(
          `c-${key}`,
          <TurnRoutineCards
            agentId={agent.id}
            topicId={message.topic_id}
            turnId={turn?.id}
          />,
          true,
        ),
      );
    else if (
      outcome.kind !== "none" &&
      !(
        outcome.kind === "handedToTask" &&
        turn?.decision &&
        TO_THREAD.has(turn.decision)
      )
    )
      drawn.push(
        line(
          `n-${key}`,
          outcome.kind === "draft" ? (
            <TaskDraft agentId={agent.id} outcome={outcome} />
          ) : (
            <OutcomeNote agentId={agent.id} outcome={outcome} now={now} />
          ),
          outcome.kind === "answering" || outcome.kind === "draft",
        ),
      );
    return drawn;
  };

  const drawAnswer = (answer: TalkAnswer) => {
    const notes = (
      <>
        <UnfinishedLine answer={answer} />
        {answer.files_withheld ? (
          <WithheldFiles why={answer.files_withheld} />
        ) : null}
        {answer.slack_late ? <SlackLateLine /> : null}
      </>
    );
    const wordless = answer.text === null && answer.sent_files === undefined;
    return line(
      answer.id,
      wordless ? (
        <div className="flex flex-col items-start gap-1">
          {notes}
          {tied.has(answer) ? threadLine(answer.topic_id, answer) : null}
        </div>
      ) : (
        <ChatMessage
          side="other"
          author={agent.name}
          named={looks.get(answer.id)?.named === true}
          face={<AgentFace agent={agent} size="lg" />}
          time={<Time at={answer.sent_at} />}
          made={
            answer.sent_files ? (
              <HandedFileCards
                files={answer.sent_files}
                sessionId={answer.session_id}
              />
            ) : null
          }
          footer={
            <>
              {notes}
              {tied.has(answer) ? (
                <ThreadLines side="other">
                  {threadLine(answer.topic_id, answer)}
                </ThreadLines>
              ) : null}
            </>
          }
        >
          {answer.text === null ? null : words(answer.text)}
        </ChatMessage>
      ),
      wordless,
    );
  };

  const drawRoutine = (run: TalkRoutine) =>
    line(
      run.id,
      <div className="flex min-w-0 flex-col items-center gap-1 text-center">
        <Text as="span" variant="meta" dir="auto" className="wrap-anywhere">
          {run.name === null
            ? t("assistant.routine.lineDeleted")
            : t("assistant.routine.line", { name: run.name })}
          {" · "}
          <Time at={run.sent_at} />
        </Text>
        {/* Until it has answered, only its thread says how it goes. */}
        {newest.get(run.topic_id) === run && tied.has(run)
          ? threadLine(run.topic_id, run)
          : null}
      </div>,
    );

  /** The hidden threads that began after one line and before another. */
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
          <HiddenTopicText
            link={topicLink(agent.id, topic.topic_id)}
            deletion={topic.deletion}
            in_slack={topic.in_slack}
          />
        </li>
      ));
  return (
    <>
      <ChatList aria-label={t("dm.messages.title")}>
        {items.flatMap((item, index) => [
          ...hiddenIn(items[index - 1]?.sent_at, item.sent_at),
          ...(item.kind === "message"
            ? drawMessage(item)
            : item.kind === "answer"
              ? [drawAnswer(item)]
              : item.kind === "routine"
                ? [drawRoutine(item)]
                : []),
        ])}
        {hiddenIn(items.at(-1)?.sent_at, undefined)}
      </ChatList>
      {move.error ? (
        <RefusalNote>
          {t(
            move.error instanceof ApiError
              ? (reasonKey(move.error, MOVE_REFUSED) ??
                  errorKey(move.error.code))
              : "error.UNKNOWN",
          )}
        </RefusalNote>
      ) : null}
    </>
  );
}
