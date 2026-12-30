import type { AuthorizationAction } from "../access-control/authorization.ts";

/**
 * The console's menus: what each screen is called, where it is and who sees
 * its row. The console draws its menus, titles and search from it, and an
 * agent names screens and roles by it, so a screen is named in one place.
 * Imports no package at run time: the egress proxy's image copies this file.
 */

export type ConsoleNames = Readonly<Record<"ko" | "en" | "ja", string>>;

/** The groups of a settings menu, in the order both menus show them. */
export const CONSOLE_GROUPS = [
  "basics",
  "connections",
  "runtime",
  "admin",
] as const;
export type ConsoleGroup = (typeof CONSOLE_GROUPS)[number];

/** A screen with the same id in two menus has one name and one icon. */
export const CONSOLE_NAMES = {
  "group.basics": { ko: "기본", en: "Basics", ja: "基本" },
  "group.connections": { ko: "연결", en: "Connections", ja: "接続" },
  "group.runtime": { ko: "실행 환경", en: "Runtime", ja: "実行環境" },
  "group.admin": { ko: "관리", en: "Manage", ja: "管理" },

  inbox: { ko: "수신함", en: "Inbox", ja: "受信トレイ" },
  mySessions: { ko: "내 세션", en: "My sessions", ja: "自分のセッション" },
  teams: { ko: "팀", en: "Teams", ja: "チーム" },

  home: { ko: "현황", en: "Overview", ja: "概要" },
  agents: { ko: "에이전트 관리", en: "Manage agents", ja: "エージェント管理" },
  sessions: { ko: "세션 관리", en: "Sessions", ja: "セッション管理" },
  usage: { ko: "사용량", en: "Usage", ja: "利用状況" },
  achievements: { ko: "성과", en: "Achievements", ja: "成果" },
  members: { ko: "멤버", en: "Members", ja: "メンバー" },
  packageSecurity: {
    ko: "패키지 보안",
    en: "Package security",
    ja: "パッケージセキュリティ",
  },
  workspaceSettings: {
    ko: "워크스페이스 설정",
    en: "Workspace settings",
    ja: "ワークスペース設定",
  },

  agentsWithoutManager: {
    ko: "관리자 없는 에이전트",
    en: "Agents without a manager",
    ja: "管理者がいないエージェント",
  },
  slackApprovals: {
    ko: "Slack 앱 승인",
    en: "Slack app approvals",
    ja: "Slack アプリの承認",
  },
  sessionCleanups: {
    ko: "삭제 예정·삭제됨",
    en: "Expiring & deleted",
    ja: "削除予定・削除済み",
  },
  hiddenConversations: {
    ko: "숨긴 대화",
    en: "Hidden conversations",
    ja: "非表示の会話",
  },
  achievementRules: {
    ko: "성과 규칙",
    en: "Achievement rules",
    ja: "成果ルール",
  },

  general: { ko: "일반", en: "General", ja: "一般" },
  settingsTransfer: {
    ko: "설정 내보내기·가져오기",
    en: "Export & import",
    ja: "設定の書き出し・取り込み",
  },
  models: { ko: "AI 모델", en: "AI models", ja: "AI モデル" },
  skills: { ko: "스킬", en: "Skills", ja: "スキル" },
  slack: { ko: "Slack", en: "Slack", ja: "Slack" },
  github: { ko: "GitHub", en: "GitHub", ja: "GitHub" },
  mcp: { ko: "MCP 서버", en: "MCP servers", ja: "MCP サーバー" },
  secrets: { ko: "비밀 값", en: "Secrets", ja: "シークレット" },
  monitoring: { ko: "모니터링", en: "Monitoring", ja: "モニタリング" },
  network: {
    ko: "외부 사이트 접속",
    en: "Website access",
    ja: "外部サイトへのアクセス",
  },
  limits: { ko: "세션 규칙", en: "Session rules", ja: "セッションルール" },
  runtimePackages: {
    ko: "설치된 프로그램",
    en: "Installed software",
    ja: "インストール済みソフトウェア",
  },
  responseServers: {
    ko: "응답 서버",
    en: "Response servers",
    ja: "応答サーバー",
  },
  roles: { ko: "역할과 권한", en: "Roles and permissions", ja: "ロールと権限" },
  login: { ko: "로그인", en: "Sign-in", ja: "ログイン" },
  apiKeys: { ko: "API 키", en: "API keys", ja: "API キー" },
  auditLog: { ko: "감사 기록", en: "Audit log", ja: "監査ログ" },

  overview: { ko: "개요", en: "Overview", ja: "概要" },
  conversations: { ko: "대화 기록", en: "Conversation log", ja: "会話ログ" },
  instructions: {
    ko: "모델과 지침",
    en: "Model and instructions",
    ja: "モデルと指示",
  },
  memory: { ko: "기억", en: "Memory", ja: "メモリ" },
  routines: { ko: "루틴", en: "Routines", ja: "ルーティン" },
  isolation: {
    ko: "격리와 Docker",
    en: "Isolation and Docker",
    ja: "分離と Docker",
  },
  people: { ko: "사람과 권한", en: "People and access", ja: "人と権限" },
  budget: { ko: "예산", en: "Budget", ja: "予算" },
  history: { ko: "변경 이력", en: "Change history", ja: "変更履歴" },

  account: { ko: "내 계정", en: "My account", ja: "アカウント" },
  preferences: { ko: "언어·테마", en: "Language & theme", ja: "言語・テーマ" },
  linkedAccounts: {
    ko: "연동 계정",
    en: "Linked accounts",
    ja: "連携アカウント",
  },
  loginMethods: {
    ko: "로그인 방법",
    en: "Sign-in methods",
    ja: "ログイン方法",
  },
  loginSessions: {
    ko: "로그인한 기기",
    en: "Signed-in devices",
    ja: "ログイン中の端末",
  },
  personalKeys: {
    ko: "개인 API 키",
    en: "Personal API keys",
    ja: "個人 API キー",
  },
} as const satisfies Record<string, ConsoleNames>;
export type ConsoleName = keyof typeof CONSOLE_NAMES;
export type ConsoleScreen = Exclude<ConsoleName, `group.${string}`>;

/** The roles as the console names them. */
export const CONSOLE_ROLES = {
  primaryOwner: {
    ko: "프라이머리 오너",
    en: "Primary owner",
    ja: "プライマリーオーナー",
  },
  owner: { ko: "오너", en: "Owner", ja: "オーナー" },
  member: { ko: "멤버", en: "Member", ja: "メンバー" },
  teamManager: { ko: "팀 관리자", en: "Team manager", ja: "チーム管理者" },
  teamMember: { ko: "팀 멤버", en: "Team member", ja: "チームメンバー" },
  agentManager: {
    ko: "에이전트 관리자",
    en: "Agent manager",
    ja: "エージェント管理者",
  },
  agentMember: {
    ko: "에이전트 멤버",
    en: "Agent member",
    ja: "エージェントメンバー",
  },
} as const satisfies Record<string, ConsoleNames>;

/**
 * Who sees a row: whoever holds one of these permissions, or what the console
 * works out itself. Only for the menu; the server decides what a screen may do.
 */
export type ConsoleSee =
  | readonly AuthorizationAction[]
  /** Who may read an agent's usage. */
  | "overview"
  /** Who may read a Slack app that waits for approval. */
  | "slackApprovals"
  /** Who sees any screen of the workspace's settings. */
  | "settings"
  /** Who manages the agent. */
  | "agentManagers";

export interface ConsoleRow {
  readonly id: ConsoleScreen;
  readonly to: string;
  /** Absent: everyone. */
  readonly see?: ConsoleSee;
  /** Another address the row stands for, with what is under it. */
  readonly match?: string;
  /** The row stands for its own address, not for what is under it. */
  readonly exact?: true;
  /** The part of the screen at `to` it is. */
  readonly hash?: string;
}

/** The screens beside the owner side's rows. */
export const WORK_MENU = [
  { id: "inbox", to: "/inbox" },
  { id: "mySessions", to: "/my-sessions" },
  { id: "teams", to: "/teams" },
] as const satisfies readonly ConsoleRow[];

export const ADMIN_MENU = [
  { id: "home", to: "/", see: "overview" },
  { id: "agents", to: "/agents" },
  { id: "sessions", to: "/sessions" },
  { id: "usage", to: "/operations/usage", match: "/operations" },
  { id: "achievements", to: "/achievements" },
  { id: "members", to: "/members", see: ["member.manage"] },
  { id: "teams", to: "/teams", see: ["team.manage"] },
  {
    id: "packageSecurity",
    to: "/package-security",
    see: ["workspace.manage"],
  },
  { id: "workspaceSettings", to: "/settings/workspace", see: "settings" },
] as const satisfies readonly ConsoleRow[];

export const WORKSPACE_MENU = {
  basics: [
    {
      id: "general",
      to: "/settings/workspace",
      see: ["workspace.manage"],
      match: "/settings/workspace/transfer",
      exact: true,
    },
    {
      id: "models",
      to: "/settings/workspace/model-connections",
      see: ["installation.settings.manage"],
    },
    {
      id: "skills",
      to: "/settings/workspace/skills",
      see: ["workspace.manage"],
    },
  ],
  connections: [
    {
      id: "slack",
      to: "/settings/workspace/integrations/slack",
      see: ["workspace.manage"],
    },
    {
      id: "github",
      to: "/settings/workspace/integrations/github",
      see: ["workspace.manage"],
    },
    {
      id: "mcp",
      to: "/settings/workspace/mcp-servers",
      see: ["workspace.manage"],
    },
    {
      id: "secrets",
      to: "/settings/workspace/secrets",
      see: ["workspace.manage"],
    },
    {
      id: "monitoring",
      to: "/settings/workspace/monitoring",
      see: ["installation.settings.manage"],
    },
  ],
  runtime: [
    {
      id: "network",
      to: "/settings/workspace/network-access",
      see: ["workspace.manage"],
    },
    {
      id: "limits",
      to: "/settings/workspace/limits",
      see: ["installation.settings.manage"],
      match: "/settings/workspace/runtime/packages",
    },
    {
      id: "responseServers",
      to: "/settings/workspace/conversation-runtimes",
      see: ["installation.settings.manage"],
    },
  ],
  admin: [
    {
      id: "roles",
      to: "/settings/workspace/permissions",
      see: ["member.manage"],
    },
    {
      id: "login",
      to: "/settings/workspace/login",
      see: ["installation.settings.manage"],
    },
    {
      id: "apiKeys",
      to: "/settings/workspace/api-keys",
      see: ["api_key.manage"],
    },
    {
      // Reading the log can be given to a member, or denied to an owner, who
      // still sets how long it shows.
      id: "auditLog",
      to: "/audit-log",
      see: ["audit_log.read", "workspace.manage"],
    },
  ],
} as const satisfies Record<ConsoleGroup, readonly ConsoleRow[]>;

export type WorkspaceScreen =
  (typeof WORKSPACE_MENU)[ConsoleGroup][number]["id"];

export const workspaceGroupOf = (id: WorkspaceScreen): ConsoleGroup => {
  const holds = (group: ConsoleGroup) =>
    WORKSPACE_MENU[group].some((row) => row.id === id);
  return CONSOLE_GROUPS.find(holds) ?? CONSOLE_GROUPS[0];
};

/** The way to a screen of the workspace's settings, for a sentence. */
export const workspacePathOf = (id: WorkspaceScreen): ConsoleNames => {
  const way = [
    CONSOLE_NAMES.workspaceSettings,
    CONSOLE_NAMES[`group.${workspaceGroupOf(id)}`],
    CONSOLE_NAMES[id],
  ];
  const said = (locale: keyof ConsoleNames) =>
    way.map((step) => step[locale]).join(" > ");
  return { ko: said("ko"), en: said("en"), ja: said("ja") };
};

/** An agent's pages: `to` is the page's `tab` in the agent's address. */
export const AGENT_MENU = {
  /** Above the groups, under no name. */
  top: [
    { id: "overview", to: "overview" },
    { id: "conversations", to: "conversations" },
  ],
  basics: [
    { id: "general", to: "general" },
    { id: "instructions", to: "instructions" },
    { id: "memory", to: "memory", see: "agentManagers" },
    { id: "skills", to: "skills" },
    { id: "routines", to: "routines" },
  ],
  connections: [
    { id: "slack", to: "slack" },
    { id: "github", to: "github" },
    { id: "mcp", to: "mcp" },
    { id: "secrets", to: "secrets", see: "agentManagers" },
  ],
  runtime: [
    { id: "network", to: "network" },
    { id: "isolation", to: "runtime" },
  ],
  admin: [
    { id: "people", to: "permissions" },
    { id: "budget", to: "budget" },
    { id: "history", to: "history" },
  ],
} as const satisfies Record<ConsoleGroup | "top", readonly ConsoleRow[]>;

/** The screens that open from another one; the search lists them. */
export const UNDER_MENU = [
  {
    id: "agentsWithoutManager",
    to: "/agents/ownerless",
    see: ["agent.without_manager.assign"],
    under: "agents",
  },
  {
    id: "slackApprovals",
    to: "/agents/slack-approvals",
    see: "slackApprovals",
    under: "agents",
  },
  {
    id: "sessionCleanups",
    to: "/sessions/cleanups",
    see: ["session.workspace_list"],
    under: "sessions",
  },
  {
    id: "hiddenConversations",
    to: "/sessions/hidden",
    see: ["conversation.hide"],
    under: "sessions",
  },
  // Every member reads the rules; only owners change them.
  { id: "achievementRules", to: "/achievements/rules", under: "achievements" },
  {
    id: "settingsTransfer",
    to: "/settings/workspace/transfer",
    see: ["installation.settings.manage"],
    under: "general",
  },
  {
    id: "runtimePackages",
    to: "/settings/workspace/runtime/packages",
    see: ["workspace.manage"],
    under: "limits",
  },
  { id: "preferences", to: "/account", under: "account" },
  {
    id: "linkedAccounts",
    to: "/account",
    hash: "linked-accounts",
    under: "account",
  },
  {
    id: "loginMethods",
    to: "/account",
    hash: "login-methods",
    under: "account",
  },
  {
    id: "loginSessions",
    to: "/account",
    hash: "login-sessions",
    under: "account",
  },
  { id: "personalKeys", to: "/account", hash: "api-keys", under: "account" },
] as const satisfies readonly (ConsoleRow & {
  readonly under: ConsoleScreen;
})[];

/** The signed-in person's own settings, the same for every role. */
export const ACCOUNT_ROW = {
  id: "account",
  to: "/account",
} as const satisfies ConsoleRow;
