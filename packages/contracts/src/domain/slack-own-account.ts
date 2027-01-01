import type { UserLocale } from "../access-control/auth.ts";

/**
 * What Slack says where a person asks in a channel's thread and the work needs
 * an account of their own. `{name}` is their mention and `{server}` the MCP
 * server's name, and `{asked}` what was asked, all as Slack text already;
 * `{web}` and `{docs}` are links.
 */
const KO = {
  // Under the answer everyone in the thread reads.
  waiting: "{name} 님의 확인을 기다립니다",
  stopped: "이 일은 여기서 멈췄습니다.",
  used: "{name} 님의 {server} 계정을 씀",
  usedUnnamed: "{name} 님의 계정을 씀",
  // The question, to its person alone.
  head: "이 스레드에서 내 {server} 계정을 쓸까요?",
  // What [Use it] starts: work from before, where the talk went on since.
  asked: "부탁한 일: {asked}",
  earlier: "앞에 부탁한 일을 이어서 합니다.",
  how: "답은 올리기 전에 먼저 보여 드립니다. <{docs}|자세히>",
  use: "쓰기",
  decline: "하지 않기",
  // The same place, for a person who has not connected the server.
  needs: "이 일에는 {name} 님의 {server} 계정이 필요해요.",
  needsHow: "웹에서 계정을 연결하면, 이 스레드에서 쓸지 여쭤볼게요.",
  connect: "{server} 연결하기",
  // What takes the question's place once it is answered.
  taken:
    "이 스레드에서 내 {server} 계정을 씁니다. 답은 올리기 전에 먼저 보여 드립니다.",
  declined:
    "이 스레드에서는 내 {server} 계정을 쓰지 않습니다. 쓰려면 채널에 새 글로 부탁해 주세요.",
  still:
    "이 스레드에서는 {name} 님의 {server} 계정을 쓰지 않기로 했어요. 채널에 새 글로 부탁하면 다시 물을게요.",
  // The same two in a code channel, where a new message is the same work.
  declinedInChannel:
    "이 채널에서는 내 {server} 계정을 쓰지 않습니다. 쓰려면 다른 채널에 새 글로 부탁해 주세요.",
  stillInChannel:
    "이 채널에서는 {name} 님의 {server} 계정을 쓰지 않기로 했어요. 다른 채널에 새 글로 부탁하면 다시 물을게요.",
  // An answer shown to its person before the thread sees it.
  holdQ: "이 답을 스레드에 올릴까요?",
  holdLong: "답이 길어 여기에 다 보이지 않습니다. 웹에서 읽고 정해 주세요.",
  seen: "올리면 채널 사람과, 웹에서 이 에이전트를 쓸 수 있는 사람이 모두 봅니다.",
  post: "스레드에 올리기",
  drop: "올리지 않기",
  reopen: "웹에서 열기",
  dropped: "스레드에 올리지 않았습니다. 답은 <{web}|웹에서 볼 수 있습니다>.",
  changed:
    "올리는 방식이 바뀌어서 이번 답은 올리지 않았어요. 다시 부탁하면 먼저 보여 드릴게요.",
  silent:
    "일은 끝났지만 스레드에 올린 글은 없어요. 무엇을 했는지는 <{web}|웹에서 볼 수 있어요>.",
  // A post to a private channel, by direct message.
  checking:
    "답을 올리기 전에 그 비공개 채널에 계신지 Slack에서 확인하고 있어요. 확인되면 올릴게요.",
  notInChannel:
    "비공개 채널에는 지금 그 채널에 있는 사람이 허락한 글만 올라가요. 채널에 계시지 않아 답을 올리지 않았어요. 답은 <{web}|웹에서 볼 수 있어요>.",
  notChecked:
    "그 비공개 채널에 계신지 Slack에서 확인하지 못해 답을 올리지 않았어요. 답은 <{web}|웹에서 볼 수 있어요>.",
  // Those that name the place, in a code channel, which has no thread.
  headInChannel: "이 채널에서 내 {server} 계정을 쓸까요?",
  needsHowInChannel: "웹에서 계정을 연결하면, 이 채널에서 쓸지 여쭤볼게요.",
  takenInChannel:
    "이 채널에서 내 {server} 계정을 씁니다. 답은 올리기 전에 먼저 보여 드립니다.",
  holdQInChannel: "이 답을 채널에 올릴까요?",
  postInChannel: "채널에 올리기",
  droppedInChannel:
    "채널에 올리지 않았습니다. 답은 <{web}|웹에서 볼 수 있습니다>.",
  silentInChannel:
    "일은 끝났지만 채널에 올린 글은 없어요. 무엇을 했는지는 <{web}|웹에서 볼 수 있어요>.",
} as const;

export type SlackOwnAccountWord = keyof typeof KO;

export const SLACK_OWN_ACCOUNT_MESSAGES: Readonly<
  Record<UserLocale, Readonly<Record<SlackOwnAccountWord, string>>>
> = {
  ko: KO,
  en: {
    waiting: "Waiting for {name} to decide",
    stopped: "This task stopped here.",
    used: "Used {name}'s {server} account",
    usedUnnamed: "Used {name}'s account",
    head: "Use your {server} account in this thread?",
    asked: "Task: {asked}",
    earlier: "This goes on with what was asked earlier.",
    how: "You see each answer before it is posted. <{docs}|Learn more>",
    use: "Use it",
    decline: "Don't use it",
    needs: "This needs your {server} account.",
    needsHow:
      "Connect it on the web, and you'll be asked whether to use it in this thread.",
    connect: "Connect {server}",
    taken:
      "Your {server} account is used in this thread. You see each answer before it is posted.",
    declined:
      "Your {server} account is not used in this thread. To use it, ask in a new message in the channel.",
    still:
      "You chose not to use your {server} account in this thread. Ask in a new message in the channel and I'll ask you again.",
    declinedInChannel:
      "Your {server} account is not used in this channel. To use it, ask in a new message in another channel.",
    stillInChannel:
      "You chose not to use your {server} account in this channel. Ask in a new message in another channel and I'll ask you again.",
    holdQ: "Post this answer to the thread?",
    holdLong:
      "This answer is too long to show here. Read it on the web, then decide.",
    seen: "Once posted, everyone in the channel can see it, and so can people who can use this agent on the web.",
    post: "Post to thread",
    drop: "Don't post",
    reopen: "Open on the web",
    dropped: "Not posted. You can see the answer <{web}|on the web>.",
    changed:
      "How answers are posted has changed, so I didn't post this one. Ask again and I'll show it to you first.",
    silent:
      "The work has ended, but nothing was posted to the thread. You can <{web}|see what was done on the web>.",
    checking:
      "Before I post the answer, I'm checking with Slack that you are in that private channel. I'll post it once Slack confirms.",
    notInChannel:
      "Only people who are in a private channel now can approve posts to it. You are not in the channel, so I didn't post the answer. You can see it <{web}|on the web>.",
    notChecked:
      "Slack couldn't confirm that you are in that private channel, so I didn't post the answer. You can see it <{web}|on the web>.",
    headInChannel: "Use your {server} account in this channel?",
    needsHowInChannel:
      "Connect it on the web, and you'll be asked whether to use it in this channel.",
    takenInChannel:
      "Your {server} account is used in this channel. You see each answer before it is posted.",
    holdQInChannel: "Post this answer to the channel?",
    postInChannel: "Post to channel",
    droppedInChannel: "Not posted. You can see the answer <{web}|on the web>.",
    silentInChannel:
      "The work has ended, but nothing was posted to the channel. You can <{web}|see what was done on the web>.",
  },
  ja: {
    waiting: "{name}さんの確認を待っています",
    stopped: "この作業はここで止まりました。",
    used: "{name}さんの{server}アカウントを使用",
    usedUnnamed: "{name}さんのアカウントを使用",
    head: "このスレッドで自分の{server}アカウントを使いますか？",
    asked: "依頼した作業: {asked}",
    earlier: "前に依頼した作業の続きをします。",
    how: "回答は投稿する前にお見せします。<{docs}|詳しく>",
    use: "使う",
    decline: "使わない",
    needs: "この作業には{name}さんの{server}アカウントが必要です。",
    needsHow:
      "ウェブでアカウントを連携すると、このスレッドで使うかどうかをお聞きします。",
    connect: "{server}を連携する",
    taken:
      "このスレッドで自分の{server}アカウントを使います。回答は投稿する前にお見せします。",
    declined:
      "このスレッドでは自分の{server}アカウントを使いません。使う場合は、チャンネルに新しいメッセージで依頼してください。",
    still:
      "このスレッドでは{name}さんの{server}アカウントを使わないことになっています。チャンネルに新しいメッセージで依頼していただければ、もう一度お尋ねします。",
    declinedInChannel:
      "このチャンネルでは自分の{server}アカウントを使いません。使う場合は、別のチャンネルに新しいメッセージで依頼してください。",
    stillInChannel:
      "このチャンネルでは{name}さんの{server}アカウントを使わないことになっています。別のチャンネルに新しいメッセージで依頼していただければ、もう一度お尋ねします。",
    holdQ: "この回答をスレッドに投稿しますか？",
    holdLong:
      "回答が長く、ここにはすべて表示できません。ウェブで読んでから決めてください。",
    seen: "投稿すると、チャンネルの全員と、ウェブでこのエージェントを使える人が見られます。",
    post: "スレッドに投稿",
    drop: "投稿しない",
    reopen: "ウェブで開く",
    dropped:
      "スレッドには投稿しませんでした。回答は<{web}|ウェブで見られます>。",
    changed:
      "投稿の方法が変わったため、今回の回答は投稿しませんでした。もう一度依頼していただければ、先にお見せします。",
    silent:
      "作業は終わりましたが、スレッドには何も投稿していません。何をしたかは<{web}|ウェブで見られます>。",
    checking:
      "回答を投稿する前に、その非公開チャンネルに参加しているかをSlackで確認しています。確認できたら投稿します。",
    notInChannel:
      "非公開チャンネルには、今そのチャンネルにいる人が許可した投稿だけが載ります。チャンネルに参加していないため、回答は投稿しませんでした。回答は<{web}|ウェブで見られます>。",
    notChecked:
      "その非公開チャンネルに参加しているかをSlackで確認できなかったため、回答は投稿しませんでした。回答は<{web}|ウェブで見られます>。",
    headInChannel: "このチャンネルで自分の{server}アカウントを使いますか？",
    needsHowInChannel:
      "ウェブでアカウントを連携すると、このチャンネルで使うかどうかをお聞きします。",
    takenInChannel:
      "このチャンネルで自分の{server}アカウントを使います。回答は投稿する前にお見せします。",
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
  `https://jeongjaesoon.github.io/werft/${locale}/agents/mcp-servers/#slack-account-card`;

/**
 * One of those lines with its blanks filled; the values are read once, as
 * they are. With no `web` address its link is left as its words.
 */
export function slackOwnAccountText(
  locale: UserLocale,
  word: SlackOwnAccountWord,
  values: Partial<
    Record<"name" | "server" | "web" | "docs" | "asked", string>
  > = {},
): string {
  const said = SLACK_OWN_ACCOUNT_MESSAGES[locale][word];
  return (
    values.web === undefined ? said.replace(/<\{web\}\|([^>]*)>/g, "$1") : said
  ).replace(
    /\{(name|server|web|docs|asked)\}/g,
    (whole, key: keyof typeof values) => values[key] ?? whole,
  );
}

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * Under a result posted to the thread: whose account of which servers it was
 * made with. Names in the order given, each once; with none given, no service
 * is named, as where someone from outside reads it.
 */
export const slackAccountUsedLine = (
  locale: UserLocale,
  used: { slackUserId: string; servers?: readonly string[] },
): string =>
  slackOwnAccountText(locale, used.servers ? "used" : "usedUnnamed", {
    name: `<@${used.slackUserId}>`,
    server: [...new Set(used.servers)].map(escaped).join(", "),
  });
