import { Link as RouterLink } from "@tanstack/react-router";
import type { TeamTalkItem } from "@werft-ai/contracts";
import { useSession } from "@werft-ai/react";
import { ThreadLine, ThreadLines, WithheldFiles } from "@werft-ai/react/blocks";
import {
  AgentFace,
  HandedFileCards,
  Markdown,
} from "@werft-ai/react/components";
import {
  Avatar,
  CHAT_INDENT,
  ChatDay,
  ChatList,
  ChatMessage,
  chatLooks,
  formatDay,
  personInitials,
  type SpokenLine,
} from "@werft-ai/ui";
import { Fragment, type ReactNode } from "react";
import { useMe } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { talkLineId } from "./dm-scroll.tsx";
import { type Outcome, outcomeOf } from "./dm-state.ts";
import {
  silent,
  threadRuns,
  threadStanding,
  UnfinishedLine,
} from "./dm-talk.tsx";
import type { TalkAgent } from "./dm-talk-data.ts";
import { TaskDraft } from "./dm-task-draft.tsx";
import {
  AnswerNotes,
  messageWords,
  OutcomeNote,
  Time,
  useNowFor,
} from "./dm-topic.tsx";
import { useTeamThreadRows } from "./team-talk-data.ts";

type TalkMessage = Extract<TeamTalkItem, { kind: "message" }>;
type TalkAnswer = Extract<TeamTalkItem, { kind: "answer" }>;

const keyOf = (item: TeamTalkItem) => item.id ?? item.sent_at;

/**
 * What a message came to that the talk says under it. People talk with each
 * other here too: nothing is said of one the agent had no part in, and work it
 * became has its thread's line, for whoever sees that.
 */
const shownOutcome = (message: TalkMessage): Outcome => {
  const outcome = outcomeOf(message);
  return outcome.kind === "noReply" || outcome.kind === "handedToTask"
    ? { kind: "none" }
    : outcome;
};

const sessionsIn = (item: TeamTalkItem): readonly string[] =>
  item.kind === "message"
    ? item.threads.map(({ session_id }) => session_id)
    : item.kind === "answer"
      ? [item.session_id]
      : [];

/** One thread's line in the talk; one the list has not come to is read by itself. */
function TeamThreadLine({
  agentId,
  sessionId,
  side,
  open,
  newest,
}: {
  readonly agentId: string;
  readonly sessionId: string;
  readonly side: "self" | "other";
  readonly open: boolean;
  /** The newest line of the thread, which alone says how it stands. */
  readonly newest: boolean;
}): ReactNode {
  const { t } = useI18n();
  const listed = useTeamThreadRows(agentId).find(
    ({ session }) => session.id === sessionId,
  )?.session;
  const line = (title: string | null, state: ReactNode) => (
    <ThreadLine
      title={title ?? t("dm.talk.thread.noMessage")}
      side={side}
      open={open}
      state={newest ? state : null}
      renderLink={(link) => (
        <RouterLink
          to="/dm/$agentId"
          params={{ agentId }}
          search={{ tab: "team", session: sessionId }}
          {...link}
        />
      )}
    />
  );
  return listed ? (
    line(listed.title, threadStanding(listed))
  ) : (
    <Unlisted sessionId={sessionId} line={line} />
  );
}

function Unlisted({
  sessionId,
  line,
}: {
  readonly sessionId: string;
  readonly line: (title: string | null, state: ReactNode) => ReactNode;
}): ReactNode {
  const session = useSession(sessionId).data;
  return session ? line(session.title, threadStanding(session)) : null;
}

/**
 * The agent's talk with its team, oldest first: what its people and the agent
 * said, each with the thread it went to or came from. The reader's own words
 * stand at the right, everyone else's under their name and face.
 */
export function TeamTalkFeed({
  agent,
  items: all,
  openThread,
}: {
  readonly agent: TalkAgent;
  readonly items: readonly TeamTalkItem[];
  /** The session of the thread open beside the talk. */
  readonly openThread: string | null;
}): ReactNode {
  const { t, locale } = useI18n();
  const me = useMe()?.user;
  const items = all.filter((item) => !silent(item));
  const now = useNowFor(
    items.flatMap((item) =>
      item.kind === "message" ? [shownOutcome(item)] : [],
    ),
  );
  const own = (message: TalkMessage) => message.author.id === me?.id;

  const newest = new Map<string, TeamTalkItem>();
  for (const item of items)
    for (const id of sessionsIn(item)) newest.set(id, item);
  const { tied, joined } = threadRuns(items, sessionsIn, (at) =>
    formatDay(at, locale, now),
  );
  const follows = new Set([...joined].map(keyOf));

  const looks = chatLooks(
    items.flatMap((item): SpokenLine[] => {
      const key = keyOf(item);
      if (item.kind !== "message")
        return [
          {
            id: key,
            speaker: `thread-${item.topic_id}`,
            words: true,
            at: item.sent_at,
          },
        ];
      const outcome = shownOutcome(item);
      const said: SpokenLine = own(item)
        ? { id: key, speaker: "self", words: true, own: true, at: item.sent_at }
        : {
            id: key,
            speaker: `person-${item.author.id}`,
            words: true,
            at: item.sent_at,
          };
      return outcome.kind === "none"
        ? [said]
        : [
            said,
            outcome.kind === "reply"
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
    sessionId: string,
    item: TeamTalkItem,
    side: "self" | "other" = "other",
  ) => (
    <TeamThreadLine
      key={sessionId}
      agentId={agent.id}
      sessionId={sessionId}
      side={side}
      open={sessionId === openThread}
      newest={newest.get(sessionId) === item}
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

  const drawMessage = (message: TalkMessage) => {
    const key = keyOf(message);
    const outcome = shownOutcome(message);
    const turn = message.turns.at(-1);
    const mine = own(message);
    const side = mine ? "self" : "other";
    const name =
      message.author.name ??
      (mine ? t("members.you") : t("session.shareChange.peopleUnknown"));
    const drawn = [
      line(
        key,
        <ChatMessage
          side={side}
          author={name}
          named={!mine && looks.get(key)?.named === true}
          face={
            mine ? undefined : (
              <Avatar
                size="lg"
                initials={personInitials(name)}
                photo={message.author.photo_url ?? undefined}
              />
            )
          }
          time={<Time at={message.sent_at} />}
          footer={
            message.threads.length === 0 || !tied.has(message) ? null : (
              <ThreadLines side={side}>
                {message.threads.map(({ session_id }) =>
                  threadLine(session_id, message, side),
                )}
              </ThreadLines>
            )
          }
          {...messageWords({ ...message, source: "web" }, t, mine)}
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
      );
    else if (outcome.kind !== "none")
      drawn.push(
        line(
          `n-${key}`,
          outcome.kind === "draft" ? (
            <TaskDraft
              agentId={agent.id}
              outcome={outcome}
              team={true}
              mine={mine}
            />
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
      </>
    );
    const wordless = answer.text === null && answer.sent_files === undefined;
    return line(
      answer.id,
      wordless ? (
        <div className="flex flex-col items-start gap-1">
          {notes}
          {tied.has(answer) ? threadLine(answer.session_id, answer) : null}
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
                  {threadLine(answer.session_id, answer)}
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

  return (
    <ChatList aria-label={t("dm.messages.title")}>
      {items.flatMap((item) =>
        item.kind === "message"
          ? drawMessage(item)
          : item.kind === "answer"
            ? [drawAnswer(item)]
            : [],
      )}
    </ChatList>
  );
}
