/**
 * The console's screens an agent sends people to. Imports no package at run
 * time: the egress proxy's image copies this file beside `agent-error.ts`.
 */

/** In the order an agent is given them. */
const LANGUAGES = { en: "English", ko: "Korean", ja: "Japanese" } as const;
type Language = keyof typeof LANGUAGES;
type Names = Readonly<Record<Language, string>>;

/** `names`: the page's own, as the console's menu has it. */
const agentPage = <const Tab extends string>(tab: Tab, names: Names) => ({
  path: `/agents/{agent}?tab=${tab}` as const,
  menu: {
    en: ["Manage agents", "this agent", names.en],
    ko: ["에이전트 관리", "이 에이전트", names.ko],
    ja: ["エージェント管理", "このエージェント", names.ja],
  },
});

const settingsPage = (path: string, group: Names, ...names: Names[]) => {
  const way = (language: Language) => [
    group[language],
    ...names.map((name) => name[language]),
  ];
  return {
    path: `/settings/workspace/${path}`,
    menu: {
      en: ["Workspace settings", ...way("en")],
      ko: ["워크스페이스 설정", ...way("ko")],
      ja: ["ワークスペース設定", ...way("ja")],
    },
  };
};

const same = (name: string): Names => ({ en: name, ko: name, ja: name });
const MCP_SERVERS = {
  en: "MCP servers",
  ko: "MCP 서버",
  ja: "MCP サーバー",
} as const;
const WEBSITE_ACCESS = {
  en: "Website access",
  ko: "외부 사이트 접속",
  ja: "外部サイトへのアクセス",
} as const;
const CONNECTIONS = {
  en: "Connections & tools",
  ko: "연결·도구",
  ja: "連携・ツール",
} as const;
const SYSTEM = {
  en: "System",
  ko: "시스템 설정",
  ja: "システム設定",
} as const;

/**
 * Each screen's address below the console's own, `{agent}` being the agent's
 * id, and the names on the way there, in every language the console has.
 */
export const AGENT_WHERE = {
  agent_budget: agentPage("budget", { en: "Budget", ko: "예산", ja: "予算" }),
  agent_github: agentPage("github", same("GitHub")),
  agent_history: agentPage("history", {
    en: "Change history",
    ko: "변경 이력",
    ja: "変更履歴",
  }),
  agent_mcp: agentPage("mcp", MCP_SERVERS),
  agent_network: agentPage("network", WEBSITE_ACCESS),
  agent_secrets: agentPage("secrets", {
    en: "Secrets",
    ko: "비밀 값",
    ja: "シークレット",
  }),
  agent_skills: agentPage("skills", { en: "Skills", ko: "스킬", ja: "スキル" }),
  agent_slack: agentPage("slack", same("Slack")),
  workspace_github: settingsPage(
    "integrations/github",
    CONNECTIONS,
    { en: "App integrations", ko: "앱 연동", ja: "アプリ連携" },
    same("GitHub"),
  ),
  workspace_limits: settingsPage("limits", SYSTEM, {
    en: "Session rules",
    ko: "세션 규칙",
    ja: "セッションルール",
  }),
  workspace_mcp: settingsPage("mcp-servers", CONNECTIONS, MCP_SERVERS),
  workspace_models: settingsPage("model-connections", SYSTEM, {
    en: "AI models",
    ko: "AI 모델",
    ja: "AI モデル",
  }),
  workspace_network: settingsPage("network-access", SYSTEM, WEBSITE_ACCESS),
  workspace_skills: settingsPage("skills", CONNECTIONS, {
    en: "Skill library",
    ko: "스킬 라이브러리",
    ja: "スキルライブラリ",
  }),
} as const;
export type AgentWhere = keyof typeof AGENT_WHERE;

/** The way to a screen by each language's names. */
export const agentMenuOf = (where: AgentWhere): Record<Language, string> => {
  const { en, ko, ja } = AGENT_WHERE[where].menu;
  return { en: en.join(" > "), ko: ko.join(" > "), ja: ja.join(" > ") };
};

/** What an error's `where` is told with; absent, by the names alone. */
export type AgentPlace = { consoleOrigin: string | null; agentId?: string };

/**
 * Where a console screen is: its address where that is known, and its names.
 * Who reads the agent's answer is not known here, so it is given every
 * language's and says the one it writes in.
 */
export function agentWhereOf(
  where: AgentWhere,
  { consoleOrigin, agentId }: AgentPlace = { consoleOrigin: null },
): string {
  const { path } = AGENT_WHERE[where];
  const menu = agentMenuOf(where);
  const names = Object.entries(LANGUAGES)
    .map(([key, language]) => `in ${language}: ${menu[key as Language]}`)
    .join("; ");
  if (
    consoleOrigin === null ||
    (path.includes("{agent}") && agentId === undefined)
  ) {
    return `Werft console (${names})`;
  }
  return `${consoleOrigin.replace(/\/+$/, "")}${path.replace("{agent}", encodeURIComponent(agentId ?? ""))} (${names})`;
}
