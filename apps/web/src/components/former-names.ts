import type { MessageKey } from "../i18n/i18n.tsx";

/**
 * The names a renamed screen had before, in every language: the menu search
 * still finds it by them. Keyed by the name it has now.
 */
export const FORMER_NAMES: Partial<Record<MessageKey, string>> = {
  "apiKeys.orgTitle": "조직 관리 키 / Organization admin keys / 組織管理キー",
  "settings.connections.nav":
    "모델 프로바이더 / Model providers / モデルプロバイダー",
  "limits.nav": "실행 설정 / Execution settings / 実行の設定",
  "runtimePackages.title": "패키지 / Packages / パッケージ",
  "nav.responseServers":
    "대화 런타임 / 대화 서버 / Conversation runtime / Conversation servers / 会話ランタイム / 会話サーバー",
  "networkAccess.nav": "외부 접속 주소 / External addresses / 外部接続先",
  "nav.account": "개인 설정 / Personal settings / 個人設定",
  "nav.linkedAccounts": "내 계정 연결",
  "nav.loginSessions": "로그인 세션 / Sign-in sessions / ログインセッション",
  "hiddenConversations.nav":
    "삭제 예정·삭제됨 / 오래된 세션 정리 / Expiring & deleted / Inactive session cleanup / 削除予定・削除済み / 古いセッションの整理",
};
