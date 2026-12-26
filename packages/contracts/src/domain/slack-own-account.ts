import type { UserLocale } from "../access-control/auth.ts";

/**
 * What Slack says where a person asks in a channel's thread and the work needs
 * an account of their own. `{name}` is their mention and `{server}` the MCP
 * server's name, both as Slack text already; `{web}` and `{docs}` are links.
 */
const KO = {
  // Under the answer everyone in the thread reads.
  asked: "{name} 님에게 따로 물었어요.",
  stopped: "{name} 님의 {server} 계정이 필요한 일이라 여기서 멈췄어요.",
  used: "{name} 님의 {server} 계정을 씀",
  // The question, to its person alone. `how` is what [Allow] does; the
  // others say why it is not offered.
  head: "이 스레드에서 {name} 님의 {server} 계정을 쓸까요?",
  how: "답은 여기에 올라가 채널 사람이 모두 보고, Werft 웹에서도 이 에이전트를 쓸 수 있는 사람이 봅니다. 민감해 보이면 먼저 보여 드려요. <{docs}|자세히>",
  guest:
    "게스트가 있는 채널이라 답을 먼저 보여 드려요. 여기에 올리면 채널 사람이 모두 보고, Werft 웹에서도 이 에이전트를 쓸 수 있는 사람이 봅니다.",
  unknown:
    "게스트가 있는지 확인하지 못해서 답을 먼저 보여 드려요. 여기에 올리면 채널 사람이 모두 보고, Werft 웹에서도 이 에이전트를 쓸 수 있는 사람이 봅니다.",
  admin:
    "워크스페이스 설정에 따라 답을 먼저 보여 드려요. 여기에 올리면 채널 사람이 모두 보고, Werft 웹에서도 이 에이전트를 쓸 수 있는 사람이 봅니다.",
  allow: "허락",
  review: "검토 뒤 올리기",
  decline: "하지 않기",
  // The same place, for a person who has not connected the server.
  needs: "이 일에는 {name} 님의 {server} 계정이 필요해요.",
  needsHow: "웹에서 계정을 연결한 뒤, 이 스레드에서 다시 부탁해 주세요.",
  connect: "{server} 연결하기",
  // What takes the question's place once it is answered.
  allowed:
    "{name} 님의 {server} 계정으로 할게요. 이 스레드에서는 {server} 계정을 다시 묻지 않아요.",
  reviewed:
    "{name} 님의 {server} 계정으로 하고, 답은 올리기 전에 먼저 보여 드릴게요. 이 스레드에서는 {server} 계정을 다시 묻지 않아요.",
  declined:
    "이 스레드에서는 {name} 님의 {server} 계정을 쓰지 않을게요. 마음이 바뀌면 채널에 새 글로 부탁해 주세요.",
  still:
    "이 스레드에서는 {name} 님의 {server} 계정을 쓰지 않기로 했어요. 채널에 새 글로 부탁하면 다시 물을게요.",
  // The same two in a code channel, where a new message is the same work.
  declinedInChannel:
    "이 채널에서는 {name} 님의 {server} 계정을 쓰지 않을게요. 마음이 바뀌면 다른 채널에 새 글로 부탁해 주세요.",
  stillInChannel:
    "이 채널에서는 {name} 님의 {server} 계정을 쓰지 않기로 했어요. 다른 채널에 새 글로 부탁하면 다시 물을게요.",
  // An answer shown to its person before the thread sees it.
  holdQ: "이 답을 스레드에 올릴까요?",
  holdWhy: "민감해 보여서 먼저 보여 드려요.",
  holdGuest: "게스트가 있는 채널이라 먼저 보여 드려요.",
  holdAdmin: "워크스페이스 설정에 따라 먼저 보여 드려요.",
  holdAll: "올리기 전에 먼저 보여 드려요.",
  holdLong:
    "답이 길어서 여기에 담지 못했어요. 웹에서 모두 읽고 올릴지 정해 주세요.",
  seen: "올리면 채널 사람이 모두 보고, Werft 웹에서도 이 에이전트를 쓸 수 있는 사람이 봅니다.",
  post: "스레드에 올리기",
  drop: "올리지 않기",
  reopen: "웹에서 열기",
  dropped: "스레드에 올리지 않았어요. 답은 <{web}|웹에서 볼 수 있어요>.",
  changed:
    "올리는 방식이 바뀌어서 이번 답은 올리지 않았어요. 다시 부탁하면 먼저 보여 드릴게요.",
  silent:
    "일은 끝났지만 스레드에 올린 글은 없어요. 무엇을 했는지는 <{web}|웹에서 볼 수 있어요>.",
  // Those that name the place, in a code channel, which has no thread.
  headInChannel: "이 채널에서 {name} 님의 {server} 계정을 쓸까요?",
  needsHowInChannel: "웹에서 계정을 연결한 뒤, 이 채널에서 다시 부탁해 주세요.",
  allowedInChannel:
    "{name} 님의 {server} 계정으로 할게요. 이 채널에서는 {server} 계정을 다시 묻지 않아요.",
  reviewedInChannel:
    "{name} 님의 {server} 계정으로 하고, 답은 올리기 전에 먼저 보여 드릴게요. 이 채널에서는 {server} 계정을 다시 묻지 않아요.",
  holdQInChannel: "이 답을 채널에 올릴까요?",
  postInChannel: "채널에 올리기",
  droppedInChannel: "채널에 올리지 않았어요. 답은 <{web}|웹에서 볼 수 있어요>.",
  silentInChannel:
    "일은 끝났지만 채널에 올린 글은 없어요. 무엇을 했는지는 <{web}|웹에서 볼 수 있어요>.",
} as const;

export type SlackOwnAccountWord = keyof typeof KO;

export const SLACK_OWN_ACCOUNT_MESSAGES: Readonly<
  Record<UserLocale, Readonly<Record<SlackOwnAccountWord, string>>>
> = {
  ko: KO,
  en: {
    asked: "I asked {name} privately.",
    stopped: "This needed {name}'s {server} account, so I stopped here.",
    used: "Used {name}'s {server} account",
    head: "Use your {server} account in this thread?",
    how: "The answer is posted here, where everyone in the channel can see it, and so can people who can use this agent in Werft on the web. If it looks sensitive, you see it first. <{docs}|Learn more>",
    guest:
      "This channel has guests, so you see the answer first. Once it's posted here, everyone in the channel can see it, and so can people who can use this agent in Werft on the web.",
    unknown:
      "I couldn't check whether this channel has guests, so you see the answer first. Once it's posted here, everyone in the channel can see it, and so can people who can use this agent in Werft on the web.",
    admin:
      "Because of a workspace setting, you see the answer first. Once it's posted here, everyone in the channel can see it, and so can people who can use this agent in Werft on the web.",
    allow: "Allow",
    review: "Review before posting",
    decline: "Don't",
    needs: "This needs your {server} account.",
    needsHow: "Connect it on the web, then ask again in this thread.",
    connect: "Connect {server}",
    allowed:
      "I'll use your {server} account. I won't ask about it again in this thread.",
    reviewed:
      "I'll use your {server} account and show you each answer before posting it. I won't ask about the account again in this thread.",
    declined:
      "I won't use your {server} account in this thread. If you change your mind, ask in a new message in the channel.",
    still:
      "You chose not to use your {server} account in this thread. Ask in a new message in the channel and I'll ask you again.",
    declinedInChannel:
      "I won't use your {server} account in this channel. If you change your mind, ask in a new message in another channel.",
    stillInChannel:
      "You chose not to use your {server} account in this channel. Ask in a new message in another channel and I'll ask you again.",
    holdQ: "Post this answer to the thread?",
    holdWhy: "It looks sensitive, so you see it first.",
    holdGuest: "This channel has guests, so you see it first.",
    holdAdmin: "Because of a workspace setting, you see it first.",
    holdAll: "You see it before it's posted.",
    holdLong:
      "This answer is too long to show here. Read it all on the web, then choose whether to post it.",
    seen: "Once it's posted, everyone in the channel can see it, and so can people who can use this agent in Werft on the web.",
    post: "Post to thread",
    drop: "Don't post",
    reopen: "Open on the web",
    dropped:
      "I didn't post it. You can still <{web}|see the answer on the web>.",
    changed:
      "How answers are posted has changed, so I didn't post this one. Ask again and I'll show it to you first.",
    silent:
      "The work has ended, but nothing was posted to the thread. You can <{web}|see what was done on the web>.",
    headInChannel: "Use your {server} account in this channel?",
    needsHowInChannel: "Connect it on the web, then ask again in this channel.",
    allowedInChannel:
      "I'll use your {server} account. I won't ask about it again in this channel.",
    reviewedInChannel:
      "I'll use your {server} account and show you each answer before posting it. I won't ask about the account again in this channel.",
    holdQInChannel: "Post this answer to the channel?",
    postInChannel: "Post to channel",
    droppedInChannel:
      "I didn't post it. You can still <{web}|see the answer on the web>.",
    silentInChannel:
      "The work has ended, but nothing was posted to the channel. You can <{web}|see what was done on the web>.",
  },
  ja: {
    asked: "{name}さんに個別にお尋ねしました。",
    stopped:
      "{name}さんの{server}アカウントが必要な作業のため、ここで止めました。",
    used: "{name}さんの{server}アカウントを使用",
    head: "このスレッドで{name}さんの{server}アカウントを使いますか？",
    how: "回答はここに投稿され、チャンネルの全員が見られ、Werftのウェブでも、このエージェントを使える人が見られます。機密に見える場合は、先にお見せします。<{docs}|詳しく>",
    guest:
      "ゲストがいるチャンネルなので、回答を先にお見せします。ここに投稿すると、チャンネルの全員が見られ、Werftのウェブでも、このエージェントを使える人が見られます。",
    unknown:
      "ゲストがいるか確認できなかったため、回答を先にお見せします。ここに投稿すると、チャンネルの全員が見られ、Werftのウェブでも、このエージェントを使える人が見られます。",
    admin:
      "ワークスペースの設定により、回答を先にお見せします。ここに投稿すると、チャンネルの全員が見られ、Werftのウェブでも、このエージェントを使える人が見られます。",
    allow: "許可",
    review: "確認してから投稿",
    decline: "行わない",
    needs: "この作業には{name}さんの{server}アカウントが必要です。",
    needsHow:
      "ウェブでアカウントを連携してから、このスレッドでもう一度依頼してください。",
    connect: "{server}を連携する",
    allowed:
      "{name}さんの{server}アカウントで行います。このスレッドでは、{server}アカウントについてもうお尋ねしません。",
    reviewed:
      "{name}さんの{server}アカウントで行い、回答は投稿する前にお見せします。このスレッドでは、{server}アカウントについてもうお尋ねしません。",
    declined:
      "このスレッドでは{name}さんの{server}アカウントを使いません。気が変わったら、チャンネルに新しいメッセージで依頼してください。",
    still:
      "このスレッドでは{name}さんの{server}アカウントを使わないことになっています。チャンネルに新しいメッセージで依頼していただければ、もう一度お尋ねします。",
    declinedInChannel:
      "このチャンネルでは{name}さんの{server}アカウントを使いません。気が変わったら、別のチャンネルに新しいメッセージで依頼してください。",
    stillInChannel:
      "このチャンネルでは{name}さんの{server}アカウントを使わないことになっています。別のチャンネルに新しいメッセージで依頼していただければ、もう一度お尋ねします。",
    holdQ: "この回答をスレッドに投稿しますか？",
    holdWhy: "機密に見えるため、先にお見せします。",
    holdGuest: "ゲストがいるチャンネルなので、先にお見せします。",
    holdAdmin: "ワークスペースの設定により、先にお見せします。",
    holdAll: "投稿する前に、先にお見せします。",
    holdLong:
      "回答が長く、ここに表示できませんでした。ウェブで全文を読んでから、投稿するかどうかを決めてください。",
    seen: "投稿すると、チャンネルの全員が見られ、Werftのウェブでも、このエージェントを使える人が見られます。",
    post: "スレッドに投稿",
    drop: "投稿しない",
    reopen: "ウェブで開く",
    dropped:
      "スレッドには投稿しませんでした。回答は<{web}|ウェブで見られます>。",
    changed:
      "投稿の方法が変わったため、今回の回答は投稿しませんでした。もう一度依頼していただければ、先にお見せします。",
    silent:
      "作業は終わりましたが、スレッドには何も投稿していません。何をしたかは<{web}|ウェブで見られます>。",
    headInChannel:
      "このチャンネルで{name}さんの{server}アカウントを使いますか？",
    needsHowInChannel:
      "ウェブでアカウントを連携してから、このチャンネルでもう一度依頼してください。",
    allowedInChannel:
      "{name}さんの{server}アカウントで行います。このチャンネルでは、{server}アカウントについてもうお尋ねしません。",
    reviewedInChannel:
      "{name}さんの{server}アカウントで行い、回答は投稿する前にお見せします。このチャンネルでは、{server}アカウントについてもうお尋ねしません。",
    holdQInChannel: "この回答をチャンネルに投稿しますか？",
    postInChannel: "チャンネルに投稿",
    droppedInChannel:
      "チャンネルには投稿しませんでした。回答は<{web}|ウェブで見られます>。",
    silentInChannel:
      "作業は終わりましたが、チャンネルには何も投稿していません。何をしたかは<{web}|ウェブで見られます>。",
  },
};

/** The docs' section on that question and what each of its buttons means. */
export const slackAccountDocsUrl = (locale: UserLocale): string =>
  `https://jeongjaesoon.github.io/werft/${locale}/agents/permissions/#slack-account-card`;

/**
 * One of those lines with its blanks filled; the values are read once, as
 * they are. With no `web` address its link is left as its words.
 */
export function slackOwnAccountText(
  locale: UserLocale,
  word: SlackOwnAccountWord,
  values: Partial<Record<"name" | "server" | "web" | "docs", string>> = {},
): string {
  const said = SLACK_OWN_ACCOUNT_MESSAGES[locale][word];
  return (
    values.web === undefined ? said.replace(/<\{web\}\|([^>]*)>/g, "$1") : said
  ).replace(
    /\{(name|server|web|docs)\}/g,
    (whole, key: keyof typeof values) => values[key] ?? whole,
  );
}

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * Under a result posted to the thread: whose account of which servers it was
 * made with. Names in the order given, each once.
 */
export const slackAccountUsedLine = (
  locale: UserLocale,
  used: { slackUserId: string; servers: readonly string[] },
): string =>
  slackOwnAccountText(locale, "used", {
    name: `<@${used.slackUserId}>`,
    server: [...new Set(used.servers)].map(escaped).join(", "),
  });
