// The settings menu's names before the rename. A path, link or button that
// still says one sends people to a row that is no longer there. "내 계정 연결"
// and "連携アカウント" are the personal list's own row, and the en row is
// lowercase "App integrations", so they stay. "허용 주소" is still the tab
// inside Website access, so only the sentences that sent people to it as
// a row are old. The path shapes (`> 모델 연결`, 설정의 모델 연결에서, and the
// ja pair) hold for every key, allowed or not: the keys i18n.test.ts allows to
// say the old words use the bare noun, never a path. 설정의 연동 and 「連携」
// are the shapes without an arrow; the new rows are "앱 연동" and 「アプリ連携」,
// which they skip.
// The Runtime and Workspace groups are gone, so any path through one is old,
// and a "모델 연결 화면" is the old page however it is reached. Of the rows
// that left Connections & tools only the path is old: "model providers" is
// also a plain noun, and "실행 설정" still names a card on an agent's settings
// tab. The former names a menu search still accepts are in
// components/former-names.ts.
// "Security level" read as what an agent is allowed to do; the setting is the
// execution isolation level. tests/old-menu-names.test.ts also reads these in
// the docs site and the session messages. "Pod Security level" is Kubernetes'.
// i18n.test.ts holds the catalogs to these; tests/old-menu-names.test.ts holds
// every other tracked source.
export const OLD_ISOLATION_NAMES = {
  ko: /보안 수준/,
  en: /(?<!Pod )\bsecurity levels?\b/i,
  ja: /セキュリティレベル/,
} as const;

// Werft's people are "구성원". "멤버" is Slack's word for who is in a channel, so
// it stays in a sentence that has already said 채널. "멤버십" is the membership
// record, and the hyphen is the anchor older links to the docs still use.
export const OLD_MEMBER_NAME_KO = /(?<!-|채널[^.]{0,50})멤버(?!십)/;

export const OLD_MENU_NAMES = {
  ko: [
    OLD_ISOLATION_NAMES.ko,
    OLD_MEMBER_NAME_KO,
    /에이전트 연결/,
    /(?<!앱 )연동 >/,
    /> 연동(?! 계정)/,
    /^연동$/,
    /> 모델 연결/,
    /설정의 모델 연결에서/,
    /설정의 연동/,
    /설정의 허용 주소/,
    /실행 환경 >|> 실행 환경/,
    /모델 연결 화면/,
    /워크스페이스 [>›→] /,
    /연결·도구 [>›→] (모델 프로바이더|외부 접속 주소|패키지)/,
    /조직 관리 키/,
    /개인 설정/,
    /실효 권한/,
    /작업 중(?! 답글)/,
  ],
  en: [
    OLD_ISOLATION_NAMES.en,
    /Agent connections/,
    /\bIntegrations\b/,
    /\bModel connections\b/,
    /\bAgents without admins\b/,
    /under Allowed addresses in settings/,
    /> Runtime >|Settings > Runtime\b/,
    /Workspace [>›→] (?!Packages lists every bun)/,
    /Connections & tools [>›→] (Model providers|External addresses|Packages)/,
    /Organization admin keys/,
    /Personal settings/,
    /\bWorking\b(?! (through earlier|tree|on it))/,
  ],
  ja: [
    OLD_ISOLATION_NAMES.ja,
    /エージェント接続/,
    /(?<!アプリ)連携 >/,
    /> 連携(?!アカウント|・ツール)/,
    /> モデル接続/,
    /設定のモデル接続で/,
    /「連携」/,
    /設定の「許可するアドレス」/,
    /実行環境 >|> 実行環境/,
    /モデル接続(の)?画面/,
    /ワークスペース [>›→] /,
    /接続・ツール/,
    /組織管理キー/,
    /個人設定/,
    /作業中(?!の(ターン|返信|スレッド))/,
  ],
} as const;
