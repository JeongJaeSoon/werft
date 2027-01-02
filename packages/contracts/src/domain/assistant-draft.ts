import { z } from "zod";
import type { UserLocale } from "../access-control/auth.ts";
import { SESSION_SHARE_WORDS } from "./session-share-words.ts";

/*
 * A text the assistant would send in its person's name where others read it,
 * as the card that asks them says it: one wording for Slack and the web.
 */

const countedShareSchema = z.object({
  scope: z.enum(["people", "team"]),
  count: z.number().int().nonnegative(),
  /** Null where the person's own share screen names nobody either. */
  names: z.array(z.string()).nullable(),
});

/**
 * Who reads where it goes, by the names the person is shown there. `others`:
 * somebody does, and who could not be told.
 */
export const draftReadersSchema = z.union([
  z.literal("others"),
  z.object({
    channel: z.string().nullable(),
    share: z
      .union([
        countedShareSchema,
        z.object({
          scope: z.enum(["workspace", "workspaceLimited", "publicChannel"]),
        }),
      ])
      .nullable(),
  }),
]);
export type DraftReaders = z.infer<typeof draftReadersSchema>;

export const assistantDraftSchema = z.object({
  /** A session there is, or a new one the team sees, of an agent. */
  to: z.enum(["session", "agent"]),
  /**
   * The session's title or the agent's name. Null for an untitled session;
   * absent where the person may not see it, or that was not confirmed.
   */
  name: z.string().nullable().optional(),
  /** Whose name it goes out under; null where that is not known. */
  sender: z.string().nullable(),
  readers: draftReadersSchema,
  /**
   * `changed`: the text, the place or who reads it is not what was shown, so
   * it was not sent. `refused`: it could not be sent there.
   */
  state: z.enum(["open", "sent", "changed", "refused"]),
});
export type AssistantDraft = z.infer<typeof assistantDraftSchema>;

type Words = {
  title: Record<AssistantDraft["to"], string>;
  untitled: string;
  send: string;
  drop: string;
  sent: string;
  notSent: string;
  changed: string;
  refused: Record<AssistantDraft["to"], string>;
  /** Whose name it goes under, alone and before who reads it. */
  goes: string;
  goesAnd: string;
  mine: string;
  others: string;
  all: string;
  few: string;
  many: string;
  stop: string;
  comma: string;
};

const WORDS: Record<UserLocale, Words> = {
  ko: {
    title: {
      session: "이 글을 ‘{name}’에 보낼까요?",
      agent: "이 글로 {name}에게 새 세션을 부탁할까요?",
    },
    untitled: "제목 없는 세션",
    send: "보내기",
    drop: "보내지 않기",
    sent: "✅ 보냈습니다 · {name}",
    notSent: "🚫 보내지 않았습니다",
    changed: "그사이 내용이나 볼 사람이 바뀌었습니다.",
    refused: {
      session: "지금은 이 세션에 보낼 수 없습니다.",
      agent: "지금은 이 에이전트에게 부탁할 수 없습니다.",
    },
    goes: "{sender} 님 이름으로 올라갑니다",
    goesAnd: "{sender} 님 이름으로 올라가고, {readers}",
    mine: "내 이름으로 올라갑니다",
    others: "다른 사람도 봅니다",
    all: "{names} 사람이 모두 봅니다",
    few: "{names} 님이 봅니다",
    many: "{names} 님 등 {count}명이 봅니다",
    stop: ".",
    comma: ", ",
  },
  en: {
    title: {
      session: "Send this message to “{name}”?",
      agent: "Ask {name} for a new session with this message?",
    },
    untitled: "Untitled session",
    send: "Send",
    drop: "Don't send",
    sent: "✅ Sent · {name}",
    notSent: "🚫 Not sent",
    changed: "The message or who can see it has changed since.",
    refused: {
      session: "It can't be sent to this session right now.",
      agent: "This agent can't be asked right now.",
    },
    goes: "It goes out under {sender}'s name",
    goesAnd: "It goes out under {sender}'s name, and {readers}",
    mine: "It goes out under your name",
    others: "other people can see it too",
    all: "everyone in {names} can see it",
    few: "{names} can see it",
    many: "{names} and others can see it, {count} people in all",
    stop: ".",
    comma: ", ",
  },
  ja: {
    title: {
      session: "このメッセージを「{name}」に送りますか？",
      agent: "このメッセージで{name}に新しいセッションを依頼しますか？",
    },
    untitled: "無題のセッション",
    send: "送る",
    drop: "送らない",
    sent: "✅ 送りました · {name}",
    notSent: "🚫 送りませんでした",
    changed: "その間に、内容か見る人が変わりました。",
    refused: {
      session: "今はこのセッションに送れません。",
      agent: "今はこのエージェントに依頼できません。",
    },
    goes: "{sender}さんの名前で投稿されます",
    goesAnd: "{sender}さんの名前で投稿され、{readers}",
    mine: "あなたの名前で投稿されます",
    others: "ほかの人も見ます",
    all: "{names}の全員が見ます",
    few: "{names}さんが見ます",
    many: "{names}さんほか、全部で{count}人が見ます",
    stop: "。",
    comma: "、",
  },
};

const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);

/** From this many on, people are counted after the first. */
const NAMED_MAX = 3;

/** Under the text: whose name it goes out under, and who reads it there. */
export function draftReadersLine(
  { sender, readers }: Pick<AssistantDraft, "sender" | "readers">,
  locale: UserLocale,
): string {
  const words = WORDS[locale];
  const shares = SESSION_SHARE_WORDS[locale];
  const clauses: string[] = [];
  let scope: string | null = null;
  if (readers === "others") {
    clauses.push(words.others);
  } else {
    const { channel, share } = readers;
    const places = channel === null ? [] : [`#${channel}`];
    if (share !== null && "names" in share && share.scope === "team") {
      places.unshift(...(share.names ?? []));
    }
    if (places.length > 0) {
      clauses.push(fill(words.all, { names: places.join(words.comma) }));
    }
    if (share !== null && "names" in share) {
      const { names, count } = share;
      if (names === null) {
        scope = fill(shares[share.scope], { count: String(count) });
      } else if (share.scope === "people") {
        clauses.push(
          count > NAMED_MAX
            ? fill(words.many, { names: names[0] ?? "", count: String(count) })
            : fill(words.few, { names: names.join(words.comma) }),
        );
      }
    } else if (share !== null) {
      scope = shares[share.scope];
    }
  }
  const [first, ...rest] = clauses;
  const goes =
    sender === null
      ? [words.mine, ...clauses]
      : first === undefined
        ? [fill(words.goes, { sender })]
        : [fill(words.goesAnd, { sender, readers: first }), ...rest];
  return [
    ...goes.map(
      (text) => `${text.charAt(0).toUpperCase()}${text.slice(1)}${words.stop}`,
    ),
    ...(scope === null ? [] : [`${shares.title}: ${scope}`]),
  ].join(locale === "ja" ? "" : " ");
}

/** The words of the draft's card; `name` null where it may not be told. */
export function draftCardWords(draft: AssistantDraft, locale: UserLocale) {
  const words = WORDS[locale];
  const name = draft.name === null ? words.untitled : draft.name;
  const why =
    draft.state === "changed"
      ? words.changed
      : draft.state === "refused"
        ? words.refused[draft.to]
        : null;
  return {
    title: name === undefined ? null : fill(words.title[draft.to], { name }),
    send: words.send,
    drop: words.drop,
    readers: draftReadersLine(draft, locale),
    /** How it ended; `denied` is said of one the person did not send. */
    ended:
      draft.state === "sent"
        ? fill(words.sent, { name: name ?? "" }).replace(/ · $/, "")
        : why === null
          ? null
          : `${words.notSent}${words.stop} ${why}`,
    denied: words.notSent,
  };
}
