import {
  type RoutineSchedule,
  SLACK_EMOJI_GUIDE,
  SLACK_INTERACTION_ACTIONS,
  type SlackInteractionValue,
  type SlackQuestionViewMetadata,
  slackDateTime,
  slackMcpWaitText,
  type UserLocale,
} from "@werft-ai/contracts";
import type { AccountNotice } from "@werft-ai/platform";
import { mcpAskButton } from "./slack-account-ask.ts";
import { isSafeLink } from "./slack-presentation.ts";
import {
  button,
  escapeMrkdwn,
  plain,
  type SlackPrompt,
  type SlackPromptMessageOptions,
  slackPromptMessage,
} from "./slack-prompts.ts";
import {
  routineLocalTime,
  routineScheduleWords,
} from "./slack-routine-proposal.ts";

/** Where a piece of work was asked for, as its row says it. */
export type HomePlace =
  | { kind: "channel"; channelId: string }
  | { kind: "dm" | "web" };

/**
 * An account of an MCP server that work of the person's stopped for: theirs
 * to use or not, or one to connect.
 */
export type HomeAccountNotice = Pick<
  AccountNotice,
  "id" | "need" | "answers" | "serverName" | "sessionId" | "askedAt"
> & {
  kind: "account";
  place: HomePlace;
  /** Where they connect it; null for one that someone else has to. */
  connectUrl: string | null;
};

/** What waits on the person. */
export type HomeWaiting = HomeRequest | HomeAccountNotice;

/** A question or a permission request. */
export type HomeRequest = {
  sessionId: string;
  requestId: string;
  kind: "question" | "permission";
  /** The question asked, or the title of the work that asks permission. */
  text: string | null;
  place: HomePlace;
  askedAt: Date;
  /** Whether its card in Slack takes the answer; else it is given on the web. */
  onCard: boolean;
  webUrl: string | null;
};

/** Work the person asked for that has not ended. */
export type HomeRunning = {
  sessionId: string;
  title: string | null;
  place: HomePlace;
  /** Since when it runs; null while it waits for its turn. */
  since: Date | null;
  /** The Slack post it started from; null when it has none. */
  permalink: string | null;
  webUrl: string | null;
  /** The thread's link; null where it has none, or for one who may not stop it. */
  stopLinkId: string | null;
};

/** A routine of the person's, or one look back at a thread they asked for. */
export type HomeScheduled =
  | {
      kind: "routine";
      id: string;
      name: string;
      channelId: string;
      schedule: RoutineSchedule;
      timeZone: string;
      paused: boolean;
      may: { pause: boolean; resume: boolean };
    }
  | {
      kind: "follow_up";
      id: string;
      note: string | null;
      channelId: string | null;
      dueAt: Date;
    };

type HomeLists = {
  waiting: readonly HomeWaiting[];
  running: readonly HomeRunning[];
  scheduled: readonly HomeScheduled[];
};

export type HomeWork = HomeLists & {
  /**
   * The person has work in a private channel Slack did not say they are in,
   * or not, just now: what is there is left out, and said to be.
   */
  unread: boolean;
};

export type HomeProvider = "slack" | "github";

/** One linked account; `tenant` names the Slack workspace it is of. */
export type HomeAccount = {
  id: string;
  name: string | null;
  tenant: string | null;
};

/** Each is null when it is not linked. */
export type HomeAccounts = Readonly<
  Record<HomeProvider, HomeAccount | null>
> & {
  /** Whether an owner has turned the linking of GitHub accounts on. */
  githubLinkable: boolean;
};

/**
 * Who is looking at the tab. One `unconfirmed` is told of the agent alone:
 * who they are is not known, or they are no member of the workspace.
 */
export type HomeViewer =
  | { kind: "confirmed"; work: HomeWork; accounts: HomeAccounts }
  | { kind: "unlinked" | "stale" | "unconfirmed" };

export type HomeList = keyof HomeLists;

type HomeMessages = Readonly<{
  lists: Readonly<Record<HomeList, string>>;
  showAll: string;
  answer: string;
  stop: string;
  pause: string;
  resume: string;
  paused: string;
  openWeb: string;
  dm: string;
  web: string;
  untitled: string;
  permissionFor: (title: string) => string;
  /** By what the work needs of the person. */
  account: Readonly<
    Record<HomeAccountNotice["need"], (server: string) => string>
  >;
  lookBack: string;
  /** Ends a look back for good, where a routine is only paused. */
  turnOff: string;
  once: (at: string) => string;
  everyHours: (hours: number) => string;
  /** One whose first run is still to come. */
  everyHoursFrom: (day: string, time: string, hours: number) => string;
  queued: string;
  elapsed: Readonly<
    Record<"now" | "minutes" | "hours" | "days", (count: number) => string>
  >;
  moreOnWeb: (count: number) => string;
  /** A window whose last row was just done with. */
  empty: string;
  /** Under the lists while some of the work could not be read. */
  unread: string;
  accounts: string;
  manage: string;
  linked: string;
  notLinked: string;
  link: string;
  names: Readonly<Record<HomeProvider, string>>;
  linkedToWerft: string;
  githubUse: string;
  githubOff: string;
  otherAccounts: string;
  oneLink: string;
  unlink: string;
  cancel: string;
  /** What a person reads before they unlink; the look back while one wakes. */
  unlinking: Readonly<{
    title: string;
    slack: Readonly<
      Record<"ask" | "stops" | "routines" | "looksBack" | "again", string>
    >;
    github: Readonly<Record<"ask" | "stops" | "again", string>>;
  }>;
  linkSlack: string;
  linkSlackAgain: string;
  call: string;
  callHow: (bot: string) => string;
  channels: string;
  noChannels: string;
  more: (count: number) => string;
  add: string;
  /** The title and the way out of a small window that only says something. */
  notice: string;
  close: string;
  loading: string;
  /** The window a permission request is answered in. */
  answerRequest: string;
  /**
   * `link` and `unconfirmed`: to a presser whose account was not confirmed.
   * `move`: what was pressed cannot be done, without saying whether there is
   * such a thing. `unlink`: the account is no longer the one linked.
   */
  refused: Readonly<Record<"link" | "unconfirmed" | "move" | "unlink", string>>;
}>;

export const SLACK_HOME_MESSAGES: Readonly<Record<UserLocale, HomeMessages>> = {
  ko: {
    lists: {
      waiting: "나를 기다리는 것",
      running: "지금 하는 일",
      scheduled: "정해진 시간에 하는 일",
    },
    showAll: "모두 보기",
    answer: "답하기",
    stop: "멈추기",
    pause: "멈추기",
    resume: "다시 켜기",
    paused: "멈춰 있음",
    openWeb: "웹에서 열기",
    dm: "1:1 대화",
    web: "웹",
    untitled: "제목 없는 작업",
    permissionFor: (title) => `‘${title}’ 작업이 허락을 기다려요`,
    account: {
      choose: (server) => `이 일에 내 ${server} 계정을 쓸까요?`,
      connect: (server) => `이 일에는 ${server} 연결이 필요해요`,
      reconnect: (server) => `이 일을 하려면 ${server}에 다시 연결해야 해요`,
    },
    lookBack: "리마인드",
    turnOff: "끄기",
    once: (at) => `${at}, 한 번`,
    everyHours: (hours) => `${hours}시간마다`,
    everyHoursFrom: (day, time, hours) => `${day} ${time}부터 ${hours}시간마다`,
    queued: "차례를 기다리고 있어요",
    elapsed: {
      now: () => "방금 시작했어요",
      minutes: (count) => `${count}분째`,
      hours: (count) => `${count}시간째`,
      days: (count) => `${count}일째`,
    },
    moreOnWeb: (count) => `${count}개가 더 있어요. 웹에서 모두 볼 수 있어요.`,
    empty: "이제 남은 것이 없어요.",
    unread:
      "비공개 채널에서 맡긴 일 가운데 지금 확인하지 못해 보여 주지 못한 것이 있어요. 잠시 뒤 홈 탭을 다시 열어 주세요.",
    accounts: "연동 계정",
    manage: "관리",
    linked: "연결됨",
    notLinked: "연결 안 됨",
    link: "연결",
    names: { slack: "Slack 계정", github: "GitHub 계정" },
    linkedToWerft: "Werft와 연결됨",
    githubUse: "연결하면 커밋에 내 이름도 함께 남아요.",
    githubOff: "오너가 사용자 연결을 켜야 해요.",
    otherAccounts: "MCP 서버 같은 다른 계정은 웹에서 연결하고 해제해요.",
    oneLink:
      "모든 에이전트가 같은 연결을 써요. 여기서 해제하면 다른 에이전트에서도 해제돼요.",
    unlink: "연결 해제",
    cancel: "취소",
    unlinking: {
      title: "연결 해제",
      slack: {
        ask: "Slack 계정과 Werft의 연결을 해제할까요?",
        stops:
          "Slack에서 맡긴 일 가운데 지금 하는 일은 멈추고, 답을 기다리는 요청은 거절돼요.",
        routines: "내가 만든 루틴은 멈추지 않고 계속돼요.",
        looksBack:
          "비공개 채널의 리마인드는 그때까지 다시 연결하지 않으면 취소돼요.",
        again: "모든 에이전트에서 해제돼요. 다시 연결하면 새로 맡길 수 있어요.",
      },
      github: {
        ask: "GitHub 계정과 Werft의 연결을 해제할까요?",
        stops: "내가 부탁한 일의 커밋에 내 이름이 더는 함께 남지 않아요.",
        again: "모든 에이전트에서 해제돼요. 다시 연결하면 새 커밋부터 남아요.",
      },
    },
    linkSlack:
      "아직 Werft와 연결되지 않았어요. 연결하면 일을 맡기고, 맡긴 일을 여기서 볼 수 있어요.",
    linkSlackAgain:
      "Werft와의 연결을 다시 확인해야 해요. 다시 연결해 주세요. 연결하면 맡긴 일을 여기서 볼 수 있어요.",
    call: "부르는 법",
    callHow: (bot) =>
      `채널 글에 ${bot} 멘션을 넣으면 답해요. 위쪽 메시지 탭에서 바로 말을 걸어도 돼요.`,
    channels: "연결된 채널",
    noChannels: "아직 연결된 공개 채널이 없어요.",
    more: (count) => `외 ${count}개`,
    add: "채널에 추가",
    notice: "안내",
    close: "닫기",
    loading: "불러오고 있어요…",
    answerRequest: "요청에 답하기",
    refused: {
      move: "권한이 없거나 이미 끝난 일이라 바꿀 수 없어요.",
      unlink: "이미 해제됐거나 다른 계정으로 바뀐 연결이라 해제하지 않았어요.",
      link: "Slack 계정을 Werft와 연결한 뒤에 할 수 있어요.",
      unconfirmed:
        "워크스페이스 멤버인지 확인하지 못해서 할 수 없어요. 멤버라면 잠시 뒤 다시 시도해 주세요.",
    },
  },
  ja: {
    lists: {
      waiting: "自分の対応待ち",
      running: "実行中の作業",
      scheduled: "予定されている作業",
    },
    showAll: "すべて表示",
    answer: "回答する",
    stop: "停止",
    pause: "一時停止",
    resume: "再開",
    paused: "一時停止中",
    openWeb: "Webで開く",
    dm: "ダイレクトメッセージ",
    web: "Web",
    untitled: "無題の作業",
    permissionFor: (title) => `「${title}」の作業が許可を待っています`,
    account: {
      choose: (server) => `この作業に自分の${server}アカウントを使いますか？`,
      connect: (server) => `この作業には${server}への接続が必要です`,
      reconnect: (server) => `この作業には${server}への再接続が必要です`,
    },
    lookBack: "リマインド",
    turnOff: "オフにする",
    once: (at) => `${at}、一度だけ`,
    everyHours: (hours) => `${hours}時間ごと`,
    everyHoursFrom: (day, time, hours) => `${day} ${time}から${hours}時間ごと`,
    queued: "順番を待っています",
    elapsed: {
      now: () => "開始したばかりです",
      minutes: (count) => `${count}分経過`,
      hours: (count) => `${count}時間経過`,
      days: (count) => `${count}日経過`,
    },
    moreOnWeb: (count) => `ほかに${count}件あります。Webですべて表示できます。`,
    empty: "残っているものはありません。",
    unread:
      "非公開チャンネルで依頼した作業の中に、いま確認できず表示していないものがあります。しばらくしてからホームタブを開き直してください。",
    accounts: "連携アカウント",
    manage: "管理",
    linked: "連携済み",
    notLinked: "未連携",
    link: "連携する",
    names: { slack: "Slackアカウント", github: "GitHubアカウント" },
    linkedToWerft: "Werftと連携済み",
    githubUse: "連携すると、コミットに自分の名前も一緒に残ります。",
    githubOff: "オーナーが有効にすると連携できます。",
    otherAccounts:
      "MCPサーバーなどほかのアカウントは、Webで連携と解除ができます。",
    oneLink:
      "すべてのエージェントが同じ連携を使います。ここで解除すると、ほかのエージェントでも解除されます。",
    unlink: "連携を解除",
    cancel: "キャンセル",
    unlinking: {
      title: "連携を解除",
      slack: {
        ask: "SlackアカウントとWerftの連携を解除しますか？",
        stops:
          "Slackから依頼した作業のうち実行中のものは停止し、回答待ちのリクエストは拒否されます。",
        routines: "あなたが作成したルーティンは、引き続き実行されます。",
        looksBack:
          "非公開チャンネルのリマインドは、その時刻までに連携し直さないと取り消されます。",
        again:
          "すべてのエージェントで解除されます。連携し直すと、新しく依頼できます。",
      },
      github: {
        ask: "GitHubアカウントとWerftの連携を解除しますか？",
        stops:
          "あなたが依頼した作業のコミットに、あなたの名前が残らなくなります。",
        again:
          "すべてのエージェントで解除されます。連携し直すと、新しいコミットから残ります。",
      },
    },
    linkSlack:
      "まだWerftと連携していません。連携すると、作業を依頼し、依頼した作業をここで確認できます。",
    linkSlackAgain:
      "Werftとの連携をもう一度確認する必要があります。連携し直してください。連携すると、依頼した作業をここで確認できます。",
    call: "呼び方",
    callHow: (bot) =>
      `チャンネルの投稿で${bot}をメンションすると答えます。上のメッセージタブから直接話しかけることもできます。`,
    channels: "接続済みのチャンネル",
    noChannels: "接続済みの公開チャンネルはまだありません。",
    more: (count) => `ほか${count}件`,
    add: "チャンネルに追加",
    notice: "お知らせ",
    close: "閉じる",
    loading: "読み込んでいます…",
    answerRequest: "リクエストに回答",
    refused: {
      move: "権限がないか、すでに終了しているため、変更できません。",
      unlink:
        "すでに解除されたか、別のアカウントに変わった連携のため、解除しませんでした。",
      link: "SlackアカウントをWerftと連携すると操作できます。",
      unconfirmed:
        "ワークスペースのメンバーであることを確認できなかったため、操作できません。メンバーの場合は、しばらくしてからもう一度お試しください。",
    },
  },
  en: {
    lists: {
      waiting: "Waiting for you",
      running: "In progress",
      scheduled: "Scheduled work",
    },
    showAll: "Show all",
    answer: "Answer",
    stop: "Stop",
    pause: "Pause",
    resume: "Turn back on",
    paused: "Paused",
    openWeb: "Open on the web",
    dm: "Direct message",
    web: "Web",
    untitled: "Untitled work",
    permissionFor: (title) => `“${title}” is waiting for permission`,
    account: {
      choose: (server) => `Use your ${server} account for this work?`,
      connect: (server) => `This work needs a connection to ${server}`,
      reconnect: (server) => `This work needs ${server} connected again`,
    },
    lookBack: "Reminder",
    turnOff: "Turn off",
    once: (at) => `${at}, once`,
    everyHours: (hours) =>
      hours === 1 ? "Every hour" : `Every ${hours} hours`,
    everyHoursFrom: (day, time, hours) =>
      `${hours === 1 ? "Every hour" : `Every ${hours} hours`} from ${day} at ${time}`,
    queued: "Waiting for its turn",
    elapsed: {
      now: () => "Just started",
      minutes: (count) => `${count} min so far`,
      hours: (count) => `${count} hr so far`,
      days: (count) => `${count} ${count === 1 ? "day" : "days"} so far`,
    },
    moreOnWeb: (count) => `${count} more. See them all on the web.`,
    empty: "Nothing left here.",
    unread:
      "Some of your work in private channels isn't shown because we couldn't check it just now. Open the Home tab again in a moment.",
    accounts: "Linked accounts",
    manage: "Manage",
    linked: "Linked",
    notLinked: "Not linked",
    link: "Link",
    names: { slack: "Slack account", github: "GitHub account" },
    linkedToWerft: "Linked to Werft",
    githubUse: "Link it and your commits carry your name too.",
    githubOff: "An owner must turn on user linking first.",
    otherAccounts:
      "Link and unlink other accounts, such as MCP servers, on the web.",
    oneLink:
      "Every agent uses the same link. Unlinking here unlinks it for the other agents too.",
    unlink: "Unlink",
    cancel: "Cancel",
    unlinking: {
      title: "Unlink account",
      slack: {
        ask: "Unlink your Slack account from Werft?",
        stops:
          "Work you started from Slack stops, and requests waiting for an answer are declined.",
        routines: "Routines you created keep running.",
        looksBack:
          "Reminders in private channels are cancelled unless you link your account again before they are due.",
        again:
          "It is unlinked for every agent. Link it again to ask for new work.",
      },
      github: {
        ask: "Unlink your GitHub account from Werft?",
        stops: "Commits of the work you ask for no longer carry your name.",
        again:
          "It is unlinked for every agent. Link it again and new commits carry your name.",
      },
    },
    linkSlack:
      "Not linked to Werft yet. Link it to ask for work and see that work here.",
    linkSlackAgain:
      "Your link to Werft needs to be confirmed again. Please link it again to see your work here.",
    call: "How to call it",
    callHow: (bot) =>
      `Mention ${bot} in a channel post and it answers. You can also write to it in the Messages tab above.`,
    channels: "Connected channels",
    noChannels: "No public channels connected yet.",
    more: (count) => `and ${count} more`,
    add: "Add to a channel",
    notice: "Notice",
    close: "Close",
    loading: "Loading…",
    answerRequest: "Answer the request",
    refused: {
      move: "This can't be changed: it is over, or you don't have permission.",
      unlink:
        "Nothing was unlinked: the account was already unlinked, or another one is linked now.",
      link: "Link your Slack account to Werft first.",
      unconfirmed:
        "We couldn't confirm that you are a member of this workspace, so nothing was done. If you are, try again in a moment.",
    },
  },
};

// What a list shows on the tab itself; the rest opens in a window.
const SHOWN_ROWS = 3;
// A view holds 100 blocks: a window's rows leave room for its last line.
const WINDOW_BLOCKS = 95;
// A Home view holds 100 blocks; the channels share one line well below that.
const SHOWN_CHANNELS = 20;
// Slack refuses a section past 3,000 characters.
const SECTION_MAX = 3000;
const ROW_TITLE_MAX = 200;

const SLACK_ID = /^[A-Z0-9]{2,32}$/;

const clip = (value: string, max: number) => {
  const chars = [...value];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value;
};

const section = (text: string, accessory?: unknown) => ({
  type: "section",
  text: { type: "mrkdwn", text },
  ...(accessory === undefined ? {} : { accessory }),
});

const context = (text: string) => ({
  type: "context",
  elements: [{ type: "mrkdwn", text }],
});

/** One line of someone's words: nothing in it mentions anyone or links. */
const words = (text: string) =>
  escapeMrkdwn(clip(text.replace(/\s+/g, " ").trim(), ROW_TITLE_MAX));

/** A button that opens a page: Slack opens it, and nothing acts on its press. */
export const homeLinkButton = (text: string, url: string) => ({
  type: "button",
  action_id: SLACK_INTERACTION_ACTIONS.homeLink,
  text: plain(text, 75),
  url,
});

const linkTo = (text: string, url: string | null) =>
  url !== null && isSafeLink(url) ? homeLinkButton(text, url) : undefined;

const placeText = (place: HomePlace, m: HomeMessages) =>
  place.kind === "channel" && SLACK_ID.test(place.channelId)
    ? `<#${place.channelId}>`
    : place.kind === "dm"
      ? m.dm
      : m.web;

function elapsedText(since: Date | null, now: Date, m: HomeMessages): string {
  if (since === null) return m.queued;
  const minutes = Math.floor((now.getTime() - since.getTime()) / 60_000);
  if (minutes < 1) return m.elapsed.now(0);
  if (minutes < 60) return m.elapsed.minutes(minutes);
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? m.elapsed.hours(hours)
    : m.elapsed.days(Math.floor(hours / 24));
}

const requestValue = (value: SlackInteractionValue) => JSON.stringify(value);

const connectText = (locale: UserLocale, row: HomeAccountNotice) =>
  slackMcpWaitText(locale, "connect", {
    server: row.serverName,
    again: row.need === "reconnect",
  });

/** With its answers below it: the side of a section holds one button. */
function accountRow(
  row: HomeAccountNotice,
  m: HomeMessages,
  locale: UserLocale,
): unknown[] {
  const connect = linkTo(connectText(locale, row), row.connectUrl);
  const said = `${m.account[row.need](words(row.serverName))}\n${placeText(row.place, m)} · ${slackDateTime(row.askedAt)}`;
  if (row.answers.length === 0) return [section(said, connect)];
  return [
    section(said),
    {
      type: "actions",
      elements: [
        ...(connect === undefined ? [] : [connect]),
        ...row.answers.map((answer) =>
          mcpAskButton(locale, row.id, answer === "use" ? "review" : answer),
        ),
      ],
    },
  ];
}

function waitingRow(
  row: HomeWaiting,
  m: HomeMessages,
  locale: UserLocale,
): unknown[] {
  return row.kind === "account"
    ? accountRow(row, m, locale)
    : [requestRow(row, m)];
}

function requestRow(row: HomeRequest, m: HomeMessages) {
  const title = words(row.text ?? m.untitled);
  return section(
    `${row.kind === "permission" ? m.permissionFor(title) : title}\n${placeText(row.place, m)} · ${slackDateTime(row.askedAt)}`,
    row.onCard
      ? button(
          m.answer,
          SLACK_INTERACTION_ACTIONS.homeAnswer,
          requestValue({ s: row.sessionId, r: row.requestId }),
        )
      : linkTo(m.openWeb, row.webUrl),
  );
}

function runningRow(row: HomeRunning, m: HomeMessages, now: Date) {
  const title = words(row.title ?? m.untitled);
  const link = row.permalink ?? row.webUrl;
  const named =
    link !== null && isSafeLink(link)
      ? `<${link}|${title.replaceAll("|", "¦")}>`
      : title;
  return section(
    `${named}\n${placeText(row.place, m)} · ${elapsedText(row.since, now, m)}`,
    row.stopLinkId === null
      ? undefined
      : button(
          m.stop,
          SLACK_INTERACTION_ACTIONS.homeStopWork,
          requestValue({ s: row.sessionId, r: row.stopLinkId }),
        ),
  );
}

/** A day or a clock's time in words, as Slack's own dates beside it read. */
const inWords = (
  local: string,
  locale: UserLocale,
  parts: Intl.DateTimeFormatOptions,
) =>
  new Intl.DateTimeFormat(locale, { ...parts, timeZone: "UTC" })
    .format(Date.parse(`${local}Z`))
    .replaceAll("\u202f", " ");
const clockWords = (time: string, locale: UserLocale) =>
  inWords(`2026-01-01T${time}`, locale, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

function scheduleWords(
  { schedule, timeZone }: Extract<HomeScheduled, { kind: "routine" }>,
  m: HomeMessages,
  locale: UserLocale,
  now: Date,
): string {
  if (schedule.kind !== "once" && schedule.kind !== "every_hours") {
    return routineScheduleWords(schedule, locale, (time) =>
      clockWords(time, locale),
    );
  }
  const { date, time } = schedule;
  const day = inWords(date, locale, { month: "short", day: "numeric" });
  const clock = clockWords(time, locale);
  if (schedule.kind === "once") return m.once(`${day} ${clock}`);
  return `${date} ${time}` > routineLocalTime(now.getTime(), timeZone)
    ? m.everyHoursFrom(day, clock, schedule.hours)
    : m.everyHours(schedule.hours);
}

function scheduledRow(
  row: HomeScheduled,
  m: HomeMessages,
  locale: UserLocale,
  now: Date,
) {
  const place =
    row.channelId !== null && SLACK_ID.test(row.channelId)
      ? ` · <#${row.channelId}>`
      : "";
  if (row.kind === "follow_up") {
    return section(
      `${words(row.note ?? m.lookBack)}\n${m.once(slackDateTime(row.dueAt))}${place}`,
      button(
        m.turnOff,
        SLACK_INTERACTION_ACTIONS.homeFollowUpStop,
        JSON.stringify({ t: row.id }),
      ),
    );
  }
  const value = JSON.stringify({ t: row.id });
  return section(
    `${words(row.name)}\n${row.paused ? m.paused : scheduleWords(row, m, locale, now)}${place}`,
    row.paused
      ? row.may.resume
        ? button(m.resume, SLACK_INTERACTION_ACTIONS.homeRoutineResume, value)
        : undefined
      : row.may.pause
        ? button(m.pause, SLACK_INTERACTION_ACTIONS.homeRoutinePause, value)
        : undefined,
  );
}

/** The blocks of each row. */
function rowsOf(
  work: HomeWork,
  list: HomeList,
  locale: UserLocale,
  now: Date,
): unknown[][] {
  const m = SLACK_HOME_MESSAGES[locale];
  switch (list) {
    case "waiting":
      return work.waiting.map((row) => waitingRow(row, m, locale));
    case "running":
      return work.running.map((row) => [runningRow(row, m, now)]);
    case "scheduled":
      return work.scheduled.map((row) => [scheduledRow(row, m, locale, now)]);
  }
}

/** The windows over the tab that a press may come from. */
export const SLACK_HOME_LIST_CALLBACK = "home.list";
export const SLACK_HOME_ANSWER_CALLBACK = "home.answer";
export const SLACK_HOME_UNLINK_CALLBACK = "home.unlink";

export const HOME_LISTS: readonly HomeList[] = [
  "waiting",
  "running",
  "scheduled",
];

const DIVIDER = { type: "divider" };

/** The lists of the person's work, each left out when it is empty, and what they leave out. */
function workBlocks(work: HomeWork, locale: UserLocale, now: Date): unknown[] {
  const m = SLACK_HOME_MESSAGES[locale];
  const shown = HOME_LISTS.map((list) => ({
    list,
    rows: rowsOf(work, list, locale, now),
  })).filter(({ rows }) => rows.length > 0);
  const lists = shown.flatMap(({ list, rows }, index) => [
    ...(index === 0 ? [] : [DIVIDER]),
    section(
      `*${m.lists[list]}*`,
      rows.length > SHOWN_ROWS
        ? button(m.showAll, SLACK_INTERACTION_ACTIONS.homeShowAll, list)
        : undefined,
    ),
    ...rows.slice(0, SHOWN_ROWS).flat(),
  ]);
  return work.unread ? [...lists, context(m.unread)] : lists;
}

/** A window that only says something, with a page to go to when it has one. */
export function slackHomeNoticeView(
  locale: UserLocale,
  text: string,
  linkUrl?: string,
): Record<string, unknown> {
  const m = SLACK_HOME_MESSAGES[locale];
  return {
    type: "modal",
    title: plain(m.notice, 24),
    close: plain(m.close, 24),
    blocks: [section(escapeMrkdwn(text), linkTo(m.openWeb, linkUrl ?? null))],
  };
}

/**
 * A permission request as its card in the thread asks it, answered in a
 * window: the same words and buttons, the raw input a card folds laid open.
 */
export function slackHomePermissionView(
  asked: Extract<SlackPrompt, { kind: "permission" }>,
  metadata: SlackQuestionViewMetadata,
  options: SlackPromptMessageOptions,
): Record<string, unknown> {
  const m = SLACK_HOME_MESSAGES[options.locale];
  return {
    type: "modal",
    callback_id: SLACK_HOME_ANSWER_CALLBACK,
    private_metadata: JSON.stringify(metadata),
    title: plain(m.answerRequest, 24),
    close: plain(m.close, 24),
    blocks: slackPromptMessage(asked, { ...options, inWindow: true }).blocks,
  };
}

/** Every row of one list, in a window over the tab. */
export function slackHomeListView(input: {
  locale: UserLocale;
  list: HomeList;
  work: HomeWork;
  webUrl: string | null;
  now: Date;
}): Record<string, unknown> {
  const m = SLACK_HOME_MESSAGES[input.locale];
  const rows = rowsOf(input.work, input.list, input.locale, input.now);
  let blocks = 0;
  const past = rows.findIndex((row) => {
    blocks += row.length;
    return blocks > WINDOW_BLOCKS;
  });
  const shown = past === -1 ? rows : rows.slice(0, past);
  const left = rows.length - shown.length;
  return {
    type: "modal",
    callback_id: SLACK_HOME_LIST_CALLBACK,
    private_metadata: input.list,
    title: plain(m.lists[input.list], 24),
    close: plain(m.close, 24),
    blocks: [
      ...shown.flat(),
      ...(left > 0
        ? [section(m.moreOnWeb(left), linkTo(m.openWeb, input.webUrl))]
        : []),
      // Slack takes no window without a block.
      ...(input.work.unread
        ? [context(m.unread)]
        : rows.length === 0
          ? [context(m.empty)]
          : []),
    ],
  };
}

function accountBlocks(
  accounts: HomeAccounts,
  locale: UserLocale,
  connectUrl: string,
): unknown[] {
  const m = SLACK_HOME_MESSAGES[locale];
  const row = (provider: HomeProvider, service: string) => {
    const account = accounts[provider];
    if (account !== null) {
      const name = account.name === null ? "" : ` · ${words(account.name)}`;
      return section(`${service} · ${m.linked}${name}`);
    }
    return provider === "github" && !accounts.githubLinkable
      ? section(`${service} · ${m.notLinked}. ${m.githubOff}`)
      : section(`${service} · ${m.notLinked}`, linkTo(m.link, connectUrl));
  };
  return [
    section(
      `*${m.accounts}*`,
      button(m.manage, SLACK_INTERACTION_ACTIONS.homeAccounts, "open"),
    ),
    row("slack", "Slack"),
    row("github", "GitHub"),
  ];
}

/** The person's accounts in a window, each to link or to unlink. */
export function slackHomeAccountsView(input: {
  locale: UserLocale;
  accounts: HomeAccounts;
  connectUrl: string;
}): Record<string, unknown> {
  const { accounts, connectUrl } = input;
  const m = SLACK_HOME_MESSAGES[input.locale];
  const row = (provider: HomeProvider) => {
    const account = accounts[provider];
    const name = `*${m.names[provider]}*`;
    if (account !== null) {
      const tenant =
        account.tenant === null ? "" : ` · ${words(account.tenant)}`;
      return section(
        [
          name,
          ...(account.name === null ? [] : [words(account.name)]),
          `${m.linkedToWerft}${tenant}`,
        ].join("\n"),
        button(
          m.unlink,
          SLACK_INTERACTION_ACTIONS.homeUnlink,
          JSON.stringify({ p: provider, a: account.id }),
        ),
      );
    }
    if (provider === "slack") {
      return section(`${name}\n${m.notLinked}`, linkTo(m.link, connectUrl));
    }
    return accounts.githubLinkable
      ? section(
          `${name}\n${m.notLinked}. ${m.githubUse}`,
          linkTo(m.link, connectUrl),
        )
      : section(`${name}\n${m.notLinked}. ${m.githubOff}`);
  };
  return {
    type: "modal",
    title: plain(m.accounts, 24),
    close: plain(m.close, 24),
    blocks: [
      row("slack"),
      row("github"),
      section(m.otherAccounts, linkTo(m.openWeb, connectUrl)),
      context(m.oneLink),
    ],
  };
}

/** What stops with the link, read before the person unlinks an account. */
export function slackHomeUnlinkView(input: {
  locale: UserLocale;
  provider: HomeProvider;
  /** Carried to the press that unlinks it. */
  metadata: string;
  /** Whether looks back wake their agent: one that never does is not named. */
  looksBack: boolean;
}): Record<string, unknown> {
  const m = SLACK_HOME_MESSAGES[input.locale];
  const { slack, github, title } = m.unlinking;
  const lines =
    input.provider === "slack"
      ? [
          slack.stops,
          slack.routines,
          ...(input.looksBack ? [slack.looksBack] : []),
          slack.again,
        ]
      : [github.stops, github.again];
  return {
    type: "modal",
    callback_id: SLACK_HOME_UNLINK_CALLBACK,
    private_metadata: input.metadata,
    title: plain(title, 24),
    close: plain(m.cancel, 24),
    submit: plain(m.unlink, 24),
    blocks: [
      section(`*${m.unlinking[input.provider].ask}*`),
      ...lines.map((line) => section(line)),
    ],
  };
}

/**
 * The Home tab as one person sees it. Their own work and accounts are drawn
 * for a confirmed person alone; anyone else reads of the agent, and a member
 * who has not linked their account is asked to. A line parts each titled group
 * from the one above it. Only public channels are named: every member of the
 * workspace can open the tab.
 */
export function slackAppHomeView(input: {
  locale: UserLocale;
  role: string;
  botUserId: string;
  channelIds: readonly string[];
  /** The console's Slack settings of the agent; null with no console. */
  settingsUrl: string | null;
  /** The web page where a person links their accounts; empty with no console. */
  connectUrl: string;
  /** The agent's app hears an emoji put on a message. */
  emoji: boolean;
  viewer: HomeViewer;
  now: Date;
}): Record<string, unknown> {
  const { locale, viewer, connectUrl } = input;
  const m = SLACK_HOME_MESSAGES[locale];
  const channels = input.channelIds.filter((id) => SLACK_ID.test(id));
  const shown = channels.slice(0, SHOWN_CHANNELS).map((id) => `<#${id}>`);
  const rest = channels.length - shown.length;
  const bot = SLACK_ID.test(input.botUserId) ? `<@${input.botUserId}>` : "@";
  const role = input.role.trim();
  const introduction = [
    ...(role === ""
      ? []
      : [{ type: "section", text: plain(role, SECTION_MAX) }]),
    ...(viewer.kind === "unlinked" || viewer.kind === "stale"
      ? [
          section(
            `*${m.names.slack}*\n${viewer.kind === "stale" ? m.linkSlackAgain : m.linkSlack}`,
            linkTo(m.link, connectUrl),
          ),
          DIVIDER,
        ]
      : []),
    section(`*${m.call}*`),
    section(m.callHow(bot)),
    ...(input.emoji ? [section(SLACK_EMOJI_GUIDE[locale])] : []),
  ];
  const add =
    input.settingsUrl === null ? "" : ` · <${input.settingsUrl}|${m.add}>`;
  return {
    type: "home",
    blocks: [
      ...(viewer.kind === "confirmed"
        ? [
            ...workBlocks(viewer.work, locale, input.now),
            ...(HOME_LISTS.some((list) => viewer.work[list].length > 0)
              ? [DIVIDER]
              : []),
            ...accountBlocks(viewer.accounts, locale, connectUrl),
          ]
        : introduction),
      context(
        shown.length === 0
          ? `${m.noChannels}${add}`
          : `${m.channels} ${[...shown, ...(rest > 0 ? [m.more(rest)] : [])].join(" ")}${add}`,
      ),
    ],
  };
}
