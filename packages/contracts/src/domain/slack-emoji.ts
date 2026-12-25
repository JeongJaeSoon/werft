import type { UserLocale } from "../access-control/auth.ts";

/** The bot scope Slack tells an app of the emoji people put on with. */
export const SLACK_EMOJI_SCOPE = "reactions:read";

/** What a person asks of an agent by an emoji on someone's message. */
export const SLACK_EMOJI_ASK_VALUES = ["take", "look", "tidy"] as const;
export type SlackEmojiAsk = (typeof SLACK_EMOJI_ASK_VALUES)[number];

/** Each ask as it is shown to people. */
export const SLACK_EMOJI_ASK_SIGNS: Readonly<Record<SlackEmojiAsk, string>> = {
  take: "🤖",
  look: "🔍",
  tidy: "📝",
};

/** Slack's name of each. */
export const SLACK_EMOJI_ASK_NAMES: Readonly<Record<SlackEmojiAsk, string>> = {
  take: "robot_face",
  look: "mag",
  tidy: "memo",
};

export const SLACK_STOP_SIGN = "🛑";

/** Asks to be told, in a direct message, once the message's work is done. */
export const SLACK_TELL_SIGN = "🔔";

/** What the ask says, as the person would have written it to the agent. */
export const SLACK_EMOJI_ASK_WORDS: Readonly<
  Record<UserLocale, Readonly<Record<SlackEmojiAsk, string>>>
> = {
  ko: {
    take: "이 글을 맡아 주세요.",
    look: "이 글의 내용을 찾아봐 주세요. 고치지는 마세요.",
    tidy: "이 글을 정리해 주세요.",
  },
  ja: {
    take: "この投稿の件をお願いします。",
    look: "この投稿の件を調べてください。修正はしないでください。",
    tidy: "この投稿の内容を整理してください。",
  },
  en: {
    take: "Please take this on.",
    look: "Please look into this. Don't change anything.",
    tidy: "Please sum this up.",
  },
};

/** An ask of the agent, a stop of its work, or a wish to be told of its end. */
export type SlackEmojiMeaning = SlackEmojiAsk | "stop" | "tell";

// Slack's names for the emoji; one with two names is sent by either.
const MEANINGS: ReadonlyMap<string, SlackEmojiMeaning> = new Map([
  ["robot_face", "take"],
  ["mag", "look"],
  ["memo", "tidy"],
  ["pencil", "tidy"],
  ["octagonal_sign", "stop"],
  ["bell", "tell"],
]);

/**
 * What an emoji Slack names means to an agent, whatever skin tone it has;
 * null for one with no meaning.
 */
export function slackEmojiMeaning(name: unknown): SlackEmojiMeaning | null {
  if (typeof name !== "string") return null;
  return MEANINGS.get(name.replace(/::skin-tone-[2-6]$/, "")) ?? null;
}

/** The bot scope an app has its items in a message's ⋯ menu with. */
export const SLACK_MENU_SCOPE = "commands";

/** What the app's item for each ask is called in a message's ⋯ menu. */
export const SLACK_ASK_MENU: Readonly<
  Record<
    UserLocale,
    Readonly<Record<SlackEmojiAsk, { name: string; description: string }>>
  >
> = {
  ko: {
    take: { name: "맡기기", description: "이 글의 일을 에이전트에게 맡깁니다" },
    look: {
      name: "조사만",
      description: "이 글의 내용을 찾아보게 하고 고치지는 않게 합니다",
    },
    tidy: { name: "요약", description: "이 글을 정리하게 합니다" },
  },
  ja: {
    take: {
      name: "任せる",
      description: "この投稿の件をエージェントに任せます",
    },
    look: {
      name: "調べるだけ",
      description: "この投稿の件を調べてもらい、修正はさせません",
    },
    tidy: { name: "要約", description: "この投稿の内容を整理してもらいます" },
  },
  en: {
    take: {
      name: "Take this on",
      description: "Hand what this message is about to the agent",
    },
    look: {
      name: "Just look into this",
      description: "Have the agent look into it and change nothing",
    },
    tidy: { name: "Sum this up", description: "Have the agent sum it up" },
  },
};

/** Told to whoever put the bell on, with a link and nothing of the work. */
export const SLACK_FINISHED_WORDS: Readonly<
  Record<UserLocale, { finished: string; link: string }>
> = {
  ko: { finished: "부탁한 일이 끝났어요.", link: "결과 보기" },
  ja: { finished: "依頼した件が終わりました。", link: "結果を見る" },
  en: { finished: "The work asked for is done.", link: "See the result" },
};

/** Where the work asked for stands, as the one emoji on the asking message. */
export const SLACK_STATUS_EMOJI_VALUES = [
  "eyes",
  "raising_hand",
  "white_check_mark",
  "warning",
] as const;
export type SlackStatusEmoji = (typeof SLACK_STATUS_EMOJI_VALUES)[number];

/** The question to someone whose emoji more than one agent could answer. */
export const SLACK_EMOJI_PICK_QUESTION: Readonly<Record<UserLocale, string>> = {
  ko: "어느 에이전트에게 부탁할까요?",
  ja: "どのエージェントに依頼しますか？",
  en: "Which agent should take this?",
};

/** Every emoji a person can call an agent by, and what each does. */
export const SLACK_EMOJI_GUIDE: Readonly<Record<UserLocale, string>> = {
  ko: `글에 이모지를 붙여도 돼요.\n🤖 이 글을 맡아 줘요\n🔍 이 글의 내용을 찾아봐요(고치지는 않아요)\n📝 이 글을 정리해요\n${SLACK_STOP_SIGN} 하던 일을 멈춰요(진행 글이나 부탁한 글에)\n${SLACK_TELL_SIGN} 부탁한 일이 끝나면 나에게 DM으로 알려 줘요(부탁한 글에)\n\n글의 ⋯ 메뉴에서 맡기기, 조사만, 요약을 골라도 🤖 🔍 📝와 똑같아요.\n\n부탁한 글에는 지금 상태가 붙어요: 👀 하는 중, 🙋 답을 기다리는 중, ✅ 마침, ⚠️ 끝내지 못함`,
  ja: `投稿に絵文字を付けても呼べます。\n🤖 この投稿の件を引き受けます\n🔍 この投稿の件を調べます（修正はしません）\n📝 この投稿の内容を整理します\n${SLACK_STOP_SIGN} 進めている作業を止めます（進行メッセージか依頼した投稿に）\n${SLACK_TELL_SIGN} 依頼した件が終わったら自分に DM で知らせます（依頼した投稿に）\n\n投稿の ⋯ メニューで「任せる」「調べるだけ」「要約」を選んでも、🤖 🔍 📝 と同じです。\n\n依頼した投稿には今の状態が付きます: 👀 進行中、🙋 回答待ち、✅ 完了、⚠️ 完了できず`,
  en: `You can also put an emoji on a message.\n🤖 take it on\n🔍 look into it, changing nothing\n📝 sum it up\n${SLACK_STOP_SIGN} stop the work (on the progress message or the message that asked)\n${SLACK_TELL_SIGN} tell me in a direct message when it is done (on the message that asked)\n\nTake this on, Just look into this and Sum this up in a message's ⋯ menu do the same as 🤖 🔍 📝.\n\nThe message that asked shows where the work stands: 👀 working, 🙋 waiting for an answer, ✅ done, ⚠️ not finished`,
};
