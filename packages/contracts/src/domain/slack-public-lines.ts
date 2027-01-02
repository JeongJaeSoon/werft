import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  toolsUnused: "연결된 도구는 쓰지 않았어요",
  githubUnused: "GitHub 도구는 쓰지 않았어요",
  addressesUnopened: "허용되지 않은 주소가 있어 열지 못했어요",
  requestUnanswered: "이 부탁에는 답하지 못했어요",
  taskNotStarted: "작업을 시작하지 못했어요",
  // Of an account of one person's own. Neither names the service nor says
  // whether it is connected: that is for the person alone.
  confirmationAwaited: "{name} 님의 확인을 기다려요.",
  confirmationStopped: "{name} 님의 확인이 필요한 일이라 여기서 멈췄어요.",
  confirmationSkipped: "{name} 님의 확인이 필요한 부분은 하지 못했어요.",
  finishedUnposted: "일을 마쳤어요. 스레드에 올린 글은 없어요",
  // Of the agent's or the workspace's account only.
  serverReconnect: "{server} 연결이 풀려 있었어요",
  serverUnconnected: "{server} 연결이 없어요",
  serverRefused: "{server}에서 이 일을 거절했어요",
  // The same three where another organization reads the channel.
  serverUnnamed: "연결된 도구 하나를 쓰지 못했어요",
  // Who made the key is not inside the agent: neither the service nor whose
  // account it is goes with it.
  keyNotInside:
    "이 API 키로는 에이전트에 연결된 서비스를 쓸 수 없어요. 에이전트의 팀 사람이나 에이전트 관리자가 새 키를 만들어 다시 시켜 주세요",
  // Of the account it was done on, never of the one it was not.
  agentAccountUsed: "{server}: 에이전트 계정으로 했어요",
  workspaceAccountUsed: "{server}: 워크스페이스 계정으로 했어요",
} as const;

export type SlackPublicLine = keyof typeof ko;

/**
 * What everyone in the thread is told where one person alone is told the rest:
 * that something was not done, never what only that person can do about it.
 */
export const SLACK_PUBLIC_LINES: Readonly<
  Record<UserLocale, Readonly<Record<SlackPublicLine, string>>>
> = {
  ko,
  ja: {
    toolsUnused: "接続されたツールは使いませんでした",
    githubUnused: "GitHubのツールは使いませんでした",
    addressesUnopened: "許可されていないアドレスがあり、開けませんでした",
    requestUnanswered: "この依頼には答えられませんでした",
    taskNotStarted: "作業を始められませんでした",
    confirmationAwaited: "{name}さんの確認を待っています。",
    confirmationStopped:
      "{name}さんの確認が必要な作業のため、ここで止めました。",
    confirmationSkipped: "{name}さんの確認が必要な部分はできませんでした。",
    finishedUnposted:
      "作業が終わりました。スレッドに投稿したメッセージはありません",
    serverReconnect: "{server}の接続が切れていました",
    serverUnconnected: "{server}の接続がありません",
    serverRefused: "{server}がこの作業を拒否しました",
    serverUnnamed: "接続されたツールを1つ使えませんでした",
    keyNotInside:
      "このAPIキーでは、エージェントに接続されたサービスを使えません。エージェントのチームの人かエージェント管理者が新しいキーを作り、もう一度依頼してください",
    agentAccountUsed: "{server}: エージェントのアカウントで行いました",
    workspaceAccountUsed: "{server}: ワークスペースのアカウントで行いました",
  },
  en: {
    toolsUnused: "The connected tools were not used",
    githubUnused: "The GitHub tools were not used",
    addressesUnopened: "An address that is not allowed could not be opened",
    requestUnanswered: "This request could not be answered",
    taskNotStarted: "The task could not be started",
    confirmationAwaited: "Waiting for {name} to confirm.",
    confirmationStopped: "This needs {name} to confirm, so it stopped here.",
    confirmationSkipped: "The part that needs {name} to confirm was not done.",
    finishedUnposted: "The work is done. Nothing was posted in the thread",
    serverReconnect: "The {server} connection had ended",
    serverUnconnected: "{server} is not connected",
    serverRefused: "{server} refused this",
    serverUnnamed: "One connected tool could not be used",
    keyNotInside:
      "The services connected to the agent can't be used with this API key. Have someone on the agent's team or an agent manager make a new key and ask again",
    agentAccountUsed: "{server}: done on the agent's account",
    workspaceAccountUsed: "{server}: done on the workspace's account",
  },
};

export function slackPublicLineText(
  locale: UserLocale,
  line: SlackPublicLine,
  values: { name?: string; server?: string } = {},
): string {
  return SLACK_PUBLIC_LINES[locale][line].replace(
    /\{(name|server)\}/g,
    (whole, value: "name" | "server") => values[value] ?? whole,
  );
}
