import type { AuthorizationAction } from "../access-control/authorization.ts";

/**
 * The console's menus: what each screen is called, where it is and who sees
 * its row. The console draws its menus, titles and search from it, and an
 * agent names screens and roles by it, so a screen is named in one place.
 * Imports no package at run time: the egress proxy's image copies this file.
 */

const names = (ko: string, en: string, ja: string) => ({ en, ko, ja });
export type ConsoleNames = Readonly<ReturnType<typeof names>>;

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
  "group.basics": names("기본", "Basics", "基本"),
  "group.connections": names("연결", "Connections", "接続"),
  "group.runtime": names("실행 환경", "Runtime", "実行環境"),
  "group.admin": names("관리", "Manage", "管理"),

  inbox: names("수신함", "Inbox", "受信トレイ"),
  mySessions: names("내 세션", "My sessions", "自分のセッション"),
  teams: names("팀", "Teams", "チーム"),

  home: names("현황", "Overview", "概要"),
  agents: names("에이전트 관리", "Manage agents", "エージェント管理"),
  sessions: names("세션 관리", "Sessions", "セッション管理"),
  usage: names("사용량", "Usage", "利用状況"),
  achievements: names("성과", "Achievements", "成果"),
  members: names("멤버", "Members", "メンバー"),
  packageSecurity: names(
    "패키지 보안",
    "Package security",
    "パッケージセキュリティ",
  ),
  workspaceSettings: names(
    "워크스페이스 설정",
    "Workspace settings",
    "ワークスペース設定",
  ),

  agentsWithoutManager: names(
    "관리자 없는 에이전트",
    "Agents without a manager",
    "管理者がいないエージェント",
  ),
  slackApprovals: names(
    "Slack 앱 승인",
    "Slack app approvals",
    "Slack アプリの承認",
  ),
  sessionCleanups: names(
    "삭제 예정·삭제됨",
    "Expiring & deleted",
    "削除予定・削除済み",
  ),
  hiddenConversations: names(
    "숨긴 대화",
    "Hidden conversations",
    "非表示の会話",
  ),
  achievementRules: names("성과 규칙", "Achievement rules", "成果ルール"),

  general: names("일반", "General", "一般"),
  settingsTransfer: names(
    "설정 내보내기·가져오기",
    "Export & import",
    "設定の書き出し・取り込み",
  ),
  models: names("AI 모델", "AI models", "AI モデル"),
  skills: names("스킬", "Skills", "スキル"),
  slack: names("Slack", "Slack", "Slack"),
  github: names("GitHub", "GitHub", "GitHub"),
  mcp: names("MCP 서버", "MCP servers", "MCP サーバー"),
  secrets: names("비밀 값", "Secrets", "シークレット"),
  monitoring: names("모니터링", "Monitoring", "モニタリング"),
  network: names(
    "외부 사이트 접속",
    "Website access",
    "外部サイトへのアクセス",
  ),
  limits: names("세션 규칙", "Session rules", "セッションルール"),
  runtimePackages: names(
    "설치된 프로그램",
    "Installed software",
    "インストール済みソフトウェア",
  ),
  responseServers: names("응답 서버", "Response servers", "応答サーバー"),
  roles: names("역할과 권한", "Roles and permissions", "ロールと権限"),
  login: names("로그인", "Sign-in", "ログイン"),
  apiKeys: names("API 키", "API keys", "API キー"),
  auditLog: names("감사 기록", "Audit log", "監査ログ"),

  overview: names("개요", "Overview", "概要"),
  conversations: names("대화 기록", "Conversation log", "会話ログ"),
  instructions: names("모델과 지침", "Model and instructions", "モデルと指示"),
  memory: names("기억", "Memory", "メモリ"),
  routines: names("루틴", "Routines", "ルーティン"),
  isolation: names("격리와 Docker", "Isolation and Docker", "分離と Docker"),
  people: names("사람과 권한", "People and access", "人と権限"),
  budget: names("예산", "Budget", "予算"),
  history: names("변경 이력", "Change history", "変更履歴"),

  account: names("내 계정", "My account", "アカウント"),
  preferences: names("언어·테마", "Language & theme", "言語・テーマ"),
  linkedAccounts: names("연동 계정", "Linked accounts", "連携アカウント"),
  loginMethods: names("로그인 방법", "Sign-in methods", "ログイン方法"),
  loginSessions: names(
    "로그인한 기기",
    "Signed-in devices",
    "ログイン中の端末",
  ),
  personalKeys: names("개인 API 키", "Personal API keys", "個人 API キー"),
} as const satisfies Record<string, ConsoleNames>;
export type ConsoleName = keyof typeof CONSOLE_NAMES;
export type ConsoleScreen = Exclude<ConsoleName, `group.${string}`>;

/** The roles as the console names them. */
export const CONSOLE_ROLES = {
  primaryOwner: names(
    "프라이머리 오너",
    "Primary owner",
    "プライマリーオーナー",
  ),
  owner: names("오너", "Owner", "オーナー"),
  member: names("멤버", "Member", "メンバー"),
  teamManager: names("팀 관리자", "Team manager", "チーム管理者"),
  teamMember: names("팀 멤버", "Team member", "チームメンバー"),
  agentManager: names("에이전트 관리자", "Agent manager", "エージェント管理者"),
  agentMember: names("에이전트 멤버", "Agent member", "エージェントメンバー"),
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
  return names(said("ko"), said("en"), said("ja"));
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
