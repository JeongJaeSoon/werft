import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // Where a person's own MCP account would have come first
  // (ownAccountsUnusedLines).
  ownAccountSignInAgent:
    "{servers}: 개인 계정에 다시 로그인해야 해서 에이전트 계정으로 했어요. 웹 콘솔의 내 계정에서 다시 로그인할 수 있어요",
  ownAccountSignInWorkspace:
    "{servers}: 개인 계정에 다시 로그인해야 해서 워크스페이스 계정으로 했어요. 웹 콘솔의 내 계정에서 다시 로그인할 수 있어요",
  ownAccountNone: "{servers}: 에이전트 계정으로 했어요",
  // With no other account; {account} is ownAccountPage, linked where it can be.
  ownAccountSignIn:
    "{servers}에 다시 로그인해야 해요. 웹 콘솔의 {account}에서 로그인하면 다음 메시지부터 쓸 수 있어요",
  ownAccountPage: "내 계정",
  // Under a turn's answer, once: the addresses the egress refused in it
  // (egressDeniedText).
  egressDenied:
    "막힌 주소: {hosts}. 워크스페이스 오너만 열 수 있어요. 일을 시킨 멤버와 에이전트 관리자는 웹에서 허용을 요청할 수 있어요",
  egressDeniedMore: "{hosts} 외 {count}곳",
  egressDeniedPage: "웹에서 열기",
  // Instead of egressDenied where someone outside the company may read it.
  egressDeniedWithheld:
    "막힌 바깥 주소가 있어요. 에이전트 관리자가 콘솔의 접속 기록에서 볼 수 있어요.",
} as const;

export const SLACK_TOOL_ACCESS_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    ownAccountSignInAgent:
      "{servers}: 個人のアカウントに再ログインが必要なため、エージェントのアカウントで行いました。Webコンソールの「アカウント」から再ログインできます",
    ownAccountSignInWorkspace:
      "{servers}: 個人のアカウントに再ログインが必要なため、ワークスペースのアカウントで行いました。Webコンソールの「アカウント」から再ログインできます",
    ownAccountNone: "{servers}: エージェントのアカウントで行いました",
    ownAccountSignIn:
      "{servers}に再ログインが必要です。Webコンソールの{account}からログインすると、次のメッセージから使えます",
    ownAccountPage: "「アカウント」",
    egressDenied:
      "ブロックされた宛先: {hosts}。開けるのはワークスペースオーナーだけです。作業を頼んだメンバーとエージェントの管理者は、ウェブで許可を依頼できます",
    egressDeniedMore: "{hosts} ほか{count}件",
    egressDeniedPage: "ウェブで開く",
    egressDeniedWithheld:
      "ブロックされた外部の宛先があります。エージェント管理者がコンソールの「アクセス記録」で確認できます。",
  },
  en: {
    ownAccountSignInAgent:
      "{servers}: your own account needs signing in to again, so this was done on the agent's account. Sign in again under My account in the web console",
    ownAccountSignInWorkspace:
      "{servers}: your own account needs signing in to again, so this was done on the workspace's account. Sign in again under My account in the web console",
    ownAccountNone: "{servers}: done on the agent's account",
    ownAccountSignIn:
      "You need to sign in again to {servers}. Do so under {account} in the web console, and it works from your next message",
    ownAccountPage: "My account",
    egressDenied:
      "Blocked addresses: {hosts}. Only a workspace owner can open them. The member who asked for the work and an agent manager can ask for that on the web",
    egressDeniedMore: "{hosts} and {count} more",
    egressDeniedPage: "Open on the web",
    egressDeniedWithheld:
      "Some outside addresses were blocked. An agent manager can see them in the console under Access log.",
  },
};
