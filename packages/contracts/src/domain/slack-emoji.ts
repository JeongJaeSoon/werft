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

// Slack's names for the emoji; one with two names is sent by either.
const MEANINGS: ReadonlyMap<string, SlackEmojiAsk | "stop"> = new Map([
  ["robot_face", "take"],
  ["mag", "look"],
  ["memo", "tidy"],
  ["pencil", "tidy"],
  ["octagonal_sign", "stop"],
]);

/**
 * What an emoji Slack names means to an agent, whatever skin tone it has;
 * null for one with no meaning.
 */
export function slackEmojiMeaning(
  name: unknown,
): SlackEmojiAsk | "stop" | null {
  if (typeof name !== "string") return null;
  return MEANINGS.get(name.replace(/::skin-tone-[2-6]$/, "")) ?? null;
}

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
  ko: `글에 이모지를 붙여도 돼요.\n🤖 이 글을 맡아 줘요\n🔍 이 글의 내용을 찾아봐요(고치지는 않아요)\n📝 이 글을 정리해요\n${SLACK_STOP_SIGN} 하던 일을 멈춰요(진행 글이나 부탁한 글에)\n\n부탁한 글에는 지금 상태가 붙어요: 👀 하는 중, 🙋 답을 기다리는 중, ✅ 마침, ⚠️ 끝내지 못함`,
  ja: `投稿に絵文字を付けても呼べます。\n🤖 この投稿の件を引き受けます\n🔍 この投稿の件を調べます（修正はしません）\n📝 この投稿の内容を整理します\n${SLACK_STOP_SIGN} 進めている作業を止めます（進行メッセージか依頼した投稿に）\n\n依頼した投稿には今の状態が付きます: 👀 作業中、🙋 回答待ち、✅ 完了、⚠️ 完了できず`,
  en: `You can also put an emoji on a message.\n🤖 take it on\n🔍 look into it, changing nothing\n📝 sum it up\n${SLACK_STOP_SIGN} stop the work (on the progress message or the message that asked)\n\nThe message that asked shows where the work stands: 👀 working, 🙋 waiting for an answer, ✅ done, ⚠️ not finished`,
};
