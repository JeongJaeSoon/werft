// The menus' names before the renames. A path, link or button that still says
// one sends people to a row that is no longer there. "연동 계정" and
// "連携アカウント" are the account page's own section, so they stay. "허용 주소"
// is still the tab inside Website access, so only the sentences that sent
// people to it as a row are old. The path shapes (`> 모델 연결`, 설정의 모델
// 연결에서, and the ja pair) hold for every key, allowed or not: the keys
// i18n.test.ts allows to say the old words use the bare noun, never a path.
// 설정의 연동 and 「連携」 are the shapes without an arrow.
// The settings' groups are now 기본, 연결, 실행 환경 and 관리, under "워크스페이스
// 설정": the groups before (조직 설정, 연결·도구, 시스템 설정) are old wherever a
// path goes through them, as is a path that starts at a bare "설정". Bare
// "시스템 설정" is still the theme that follows the computer's, and "실행 설정"
// a card on an agent's settings tab. The former names a menu search still
// accepts are in menu/screens.ts.
// "Security level" read as what an agent is allowed to do; the setting is the
// isolation level. tests/old-menu-names.test.ts also reads these in
// the docs site and the session messages. "Pod Security level" is Kubernetes'.
// i18n.test.ts holds the catalogs to these; tests/old-menu-names.test.ts holds
// every other tracked source.
export const OLD_ISOLATION_NAMES = {
  ko: /보안 수준/,
  en: /(?<!Pod )\bsecurity levels?\b/i,
  ja: /セキュリティレベル/,
} as const;

export const OLD_MENU_NAMES = {
  ko: [
    OLD_ISOLATION_NAMES.ko,
    /에이전트 연결/,
    /연동 [>›→]|[>›→] 앱 연동/,
    /[>›→] 연동(?! 계정)/,
    /^(앱 )?연동$/,
    /> 모델 연결/,
    /설정의 모델 연결에서/,
    /설정의 연동/,
    /설정의 허용 주소/,
    /실행 환경 > 패키지(?! 보안)/,
    /모델 연결 화면/,
    /워크스페이스 [>›→] /,
    /연결·도구/,
    /조직 설정/,
    /시스템 설정 [>›→]|[>›→] 시스템 설정/,
    /(?<!워크스페이스 )설정 [>›→] 실행 환경/,
    /조직 관리 키/,
    /개인 설정/,
    /실효 권한/,
    /(?<!배경 )작업 중(?! 답글)/,
  ],
  en: [
    OLD_ISOLATION_NAMES.en,
    /Agent connections/,
    /\bIntegrations\b/,
    /App integrations/,
    /\bModel connections\b/,
    /\bAgents without admins\b/,
    /under Allowed addresses in settings/,
    /Runtime > Packages/,
    /Workspace [>›→] (?!Packages lists every bun)/,
    /Connections & tools/,
    /Settings [>›→] (Organization|System|Runtime)\b/,
    /Organization admin keys/,
    /Personal settings/,
    /\bWorking\b(?! (through earlier|tree|on it|in the background))/,
  ],
  ja: [
    OLD_ISOLATION_NAMES.ja,
    /エージェント接続/,
    /連携 [>›→]|[>›→] アプリ連携/,
    /[>›→] 連携(?!アカウント|・ツール)/,
    /> モデル接続/,
    /設定のモデル接続で/,
    /「連携」/,
    /設定の「許可するアドレス」/,
    /実行環境 > パッケージ(?!セキュリティ)/,
    /モデル接続(の)?画面/,
    /ワークスペース [>›→] /,
    /[接連][続携]・ツール/,
    /組織設定/,
    /システム設定 [>›→]|[>›→] システム設定/,
    /(?<!ワークスペース)設定 [>›→] 実行環境/,
    /組織管理キー/,
    /個人設定/,
    /(?<!バックグラウンド)作業中(?!の(ターン|返信|スレッド))/,
  ],
} as const;
