import {
  CONVERSATION_TURN_TEXT_MAX,
  messageTextSchema,
  slackTsSchema,
} from "@werft-ai/contracts";
import {
  type AnswerParts,
  type AskedTurn,
  askedWordsOf,
  asksAnything,
  type BoundReplyStore,
  type ConversationTurnSurfaceSubject,
  type NoOpenQuestion,
  type SurfaceInboundEventStore,
} from "@werft-ai/platform";
import { z } from "zod";
import type { SlackThreadApi, SlackThreadMessage } from "./slack-config-api.ts";
import { type SlackReacted, slackReactedMessage } from "./slack-emoji-ask.ts";
import { unescapeSlackText } from "./slack-entities.ts";
import { withoutBotMention } from "./slack-mention.ts";
import {
  agentWords,
  type SlackThreadAgent,
  slackThreadUpTo,
} from "./slack-post-facts.ts";
import { type SlackPostFile, withoutFileNames } from "./slack-post-files.ts";
import { slackTsBefore } from "./slack-stopped-work.ts";

/**
 * What a reply answers, as its synthetic mention carries it: the writer's
 * request and what the agent asked back about it, oldest first, the last of
 * them the question answered. A post deleted before it was handed over is not
 * among them.
 */
export const slackAnsweredSchema = z.object({
  posts: z
    .array(
      z.object({
        ts: slackTsSchema,
        /** The agent's own; the rest are the reply's writer's. */
        own: z.boolean(),
        text: z.string(),
        files: z
          .array(z.object({ id: z.string(), name: z.string().nullable() }))
          .optional(),
      }),
    )
    .min(1),
});
type AnsweredPost = {
  ts: string;
  own: boolean;
  text: string;
  files?: SlackPostFile[] | undefined;
};
export type SlackAnswered = { posts: AnsweredPost[] };

/** The exchange a reply goes on, and the reply itself as Slack has it now. */
export type SlackExchange = SlackAnswered & {
  question: string;
  reply: SlackThreadMessage;
};

/** Questions and answers followed back from a reply to the request. */
const EXCHANGE_TURNS = 5;

/**
 * What the reply `ts` would answer: the agent's last post before it in the
 * thread, whoever wrote in between, when it asks something of a turn that the
 * same person asked for (`turns`, theirs in this thread). Followed back to
 * their request, over the questions the agent asked about it before. Else why
 * not: that post asks nothing or was for someone else, or any of it cannot be
 * told. A post among `passed` is as gone: one deleted here, which Slack may
 * still give, or one that only says the agent waits for this answer. A
 * question about a deleted request stands without it.
 */
export async function slackQuestionTo(
  slack: Pick<SlackThreadApi, "threadReplies">,
  botToken: string,
  place: Record<"channelId" | "threadTs" | "ts", string>,
  who: SlackThreadAgent & { slackUserId: string },
  turns: readonly AskedTurn[],
  passed: readonly string[],
): Promise<SlackExchange | NoOpenQuestion> {
  const thread = await slackThreadUpTo(slack, botToken, place, who);
  if (thread === null) return "thread_not_read_whole";
  const there = thread.posts.filter(({ ts }) => !passed.includes(ts));
  const postAt = (ts: string) => there.find((post) => post.ts === ts);
  const reply = postAt(place.ts);
  if (reply?.user !== who.slackUserId || reply.botId !== undefined) {
    return "reply_not_in_thread";
  }
  const posts: AnsweredPost[] = [];
  let question: string | null = null;
  let none: NoOpenQuestion = "no_post_of_the_agent";
  for (let before = place.ts, i = 0; i < EXCHANGE_TURNS; i += 1) {
    const last = there
      .filter(
        (post) =>
          post.user === who.botUserId &&
          slackTsBefore(post.ts, before) &&
          !slackTsBefore(post.ts, thread.oldest),
      )
      .at(-1);
    if (last === undefined) break;
    none = "last_post_not_to_them";
    const turn = turns.find(({ answeredTs }) => answeredTs === last.ts);
    if (turn === undefined) break;
    none = "request_not_in_thread";
    const asked = postAt(turn.askedTs);
    if (asked?.user !== who.slackUserId && !passed.includes(turn.askedTs)) {
      break;
    }
    none = "last_post_asks_nothing";
    const text = agentWords(last.text);
    if (!asksAnything(text)) break;
    question ??= text;
    posts.unshift({ ts: last.ts, own: true, text: last.text });
    if (asked !== undefined) {
      posts.unshift({
        ts: asked.ts,
        own: false,
        text: withoutBotMention(asked.text, who.botUserId),
        ...(asked.files === undefined ? {} : { files: asked.files }),
      });
    }
    before = turn.askedTs;
  }
  return question === null ? none : { posts, question, reply };
}

/** The inbox's key of a person's one answer to a question of an agent's. */
export const slackAnswerEventId = (answer: {
  agentId: string;
  channelId: string;
  questionTs: string;
  slackUserId: string;
}) =>
  `answer:${answer.agentId}:${answer.channelId}:${answer.questionTs}:${answer.slackUserId}`;

/** When a post was written, as the inbox keeps an event's time. */
export const slackPostedAt = (ts: string) =>
  new Date(Math.round(Number(ts) * 1000));

/**
 * Hands a reply that answers the agent's question to the inbox as its writer's
 * mention of the agent, so that whatever judges a mention judges it.
 */
export function recordQuestionAnswer(
  inbox: Pick<SurfaceInboundEventStore, "record">,
  place: {
    workspaceId: string;
    agentId: string;
    slackAppId: string;
    appId: string;
    teamId: string;
    channelId: string;
    threadTs: string;
    botUserId: string;
  },
  { posts, reply }: SlackExchange,
) {
  const slackUserId = reply.user ?? "";
  return inbox.record({
    workspaceId: place.workspaceId,
    agentId: place.agentId,
    slackAppId: place.slackAppId,
    teamId: place.teamId,
    appId: place.appId,
    eventId: slackAnswerEventId({
      ...place,
      questionTs: posts.at(-1)?.ts ?? "",
      slackUserId,
    }),
    eventType: "app_mention",
    eventSubtype: null,
    eventTime: slackPostedAt(reply.ts),
    status: "received",
    conversationKey: `${place.slackAppId}:${place.channelId}:${place.threadTs}`,
    payload: {
      type: "event_callback",
      team_id: place.teamId,
      api_app_id: place.appId,
      event: {
        type: "app_mention",
        channel: place.channelId,
        user: slackUserId,
        // The text names its files already, as a post read back does.
        text: `<@${place.botUserId}> ${reply.files === undefined ? reply.text : withoutFileNames(reply.text)}`,
        ts: reply.ts,
        thread_ts: place.threadTs,
        ...(reply.files === undefined ? {} : { files: reply.files }),
        answered: { posts },
      },
    },
  });
}

/**
 * What an emoji or an answer asks as it is taken: without the posts it goes on
 * that have a delete mark by now, the same event where none has. Null for an
 * emoji on a deleted message, which leaves nothing to ask about.
 */
export async function slackAskNow<
  E extends Pick<SlackAbout, "reacted" | "answered"> & { channel: string },
>(
  { deletedPosts }: Pick<BoundReplyStore, "deletedPosts">,
  { workspaceId, teamId }: { workspaceId: string; teamId: string },
  event: E,
): Promise<E | null> {
  const { reacted, answered, channel: channelId } = event;
  const posts = reacted === undefined ? (answered?.posts ?? []) : [reacted];
  if (posts.length === 0) return event;
  const place = { workspaceId, teamId, channelId };
  const gone = await deletedPosts(
    place,
    posts.map(({ ts }) => ts),
  );
  if (gone.length === 0) return event;
  if (reacted !== undefined || answered === undefined) return null;
  const left = answered.posts.filter(({ ts }) => !gone.includes(ts));
  return { ...event, answered: { posts: left } };
}

const CUT = "\n> …";
const ANSWERED_LINE =
  "This answers what you asked them back, below, about what they asked you for before. Go on with that request now, with all it says, as if they had called you with it and this answer together.";
const ANSWERED_IN_PART_LINE =
  "This answers what you asked them back about something they asked you for before. Only what is left of that is below; the rest was deleted.";

const quoted = (text: string) =>
  unescapeSlackText(text)
    .split(/\r\n|[\n\r\u2028\u2029]/u)
    .map((line) => `> ${line}`)
    .join("\n");

const fits = (text: string) =>
  text.length <= CONVERSATION_TURN_TEXT_MAX &&
  messageTextSchema.safeParse(text).success;

/**
 * An answer with what it answers under it: the request it goes on, in its
 * writer's words, and what the agent asked back, cut to what one turn takes.
 * `parts`: where each is in it.
 */
function slackAnsweredMessage(
  words: string,
  { posts }: SlackAnswered,
): { text: string; parts?: AnswerParts } {
  if (posts.length === 0) return { text: words };
  const whole = posts.some(({ own }) => own) && posts.some(({ own }) => !own);
  const head = `${words}\n\n${whole ? ANSWERED_LINE : ANSWERED_IN_PART_LINE}\n`;
  let all = head;
  const spans = posts.map(({ own, text }, i) => {
    all += `${i === 0 ? "" : "\n"}\n${own ? "You asked back:" : "They wrote:"}\n`;
    const at = all.length;
    all += quoted(text);
    return { own, at, end: all.length };
  });
  let kept = all.slice(head.length);
  let cutAt = all.length;
  while (kept !== CUT && !fits(head + kept)) {
    // By code points, so no character is cut in two.
    const points = [...kept];
    const room = Math.floor(points.length * 0.9) - CUT.length;
    const left = room <= 0 ? "" : points.slice(0, room).join("");
    cutAt = head.length + left.length;
    kept = left + CUT;
  }
  const text = head + kept;
  if (!fits(text)) return { text: words };
  return {
    text,
    parts: {
      words: words.length,
      posts: spans
        .filter(({ at }) => at < cutAt)
        .map((span) => ({ ...span, end: Math.min(span.end, cutAt) })),
    },
  };
}

type SlackAbout = {
  user: string;
  reacted?: SlackReacted | undefined;
  answered?: SlackAnswered | undefined;
};

/** A message with the posts it is about, as a conversation's turn reads it. */
export const slackMessageAbout = (
  words: string,
  { reacted, answered }: SlackAbout,
): string =>
  reacted !== undefined
    ? slackReactedMessage(words, reacted).text
    : answered !== undefined
      ? slackAnsweredMessage(words, answered).text
      : words;

/**
 * The same as work takes it: of an answer, its writer's own posts alone, as
 * the work reads the whole of its message as a person's.
 */
export function slackMessageToWork(words: string, about: SlackAbout): string {
  if (about.reacted !== undefined || about.answered === undefined) {
    return slackMessageAbout(words, about);
  }
  const { text, parts } = slackAnsweredMessage(words, about.answered);
  return askedWordsOf(text, parts).text;
}

/**
 * What the turn of a message about other posts keeps beside its text
 * (`slackMessageAbout`). An emoji itself says nothing of its person's.
 */
export function slackAboutSubject(
  words: string,
  { ts, reacted, answered }: SlackAbout & { ts: string },
): Pick<ConversationTurnSurfaceSubject, "firstAskedTs" | "parts" | "asks"> {
  if (reacted !== undefined) {
    const { at, end } = slackReactedMessage(words, reacted);
    return { asks: [{ ts: reacted.ts, at, end, quoted: true }] };
  }
  if (answered === undefined) return {};
  const first = answered.posts.find(({ own }) => !own);
  const { parts } = slackAnsweredMessage(words, answered);
  return {
    ...(first === undefined ? {} : { firstAskedTs: first.ts }),
    ...(parts === undefined
      ? {}
      : {
          parts,
          asks: [
            ...parts.posts.flatMap(({ own, at, end }, i) => {
              const post = answered.posts[i];
              return own || post === undefined
                ? []
                : [{ ts: post.ts, at, end, quoted: true as const }];
            }),
            { ts, at: 0, end: parts.words },
          ],
        }),
  };
}

/**
 * The posts of people a message goes with, as read under their writers: what
 * an emoji is on, or the request its answer goes on.
 */
export function slackPostsAbout({ user, reacted, answered }: SlackAbout) {
  const posts =
    reacted !== undefined
      ? [{ ...reacted, slackUserId: reacted.user }]
      : (answered?.posts ?? [])
          .filter(({ own }) => !own)
          .map((post) => ({ ...post, slackUserId: user }));
  return posts.map(({ ts, slackUserId, files }) => ({
    ts,
    slackUserId,
    ...(files === undefined ? {} : { files }),
  }));
}
