/**
 * The console's screens an agent sends people to. Imports no package at run
 * time: the egress proxy's image copies this file beside `agent-error.ts`.
 */
import {
  ACCOUNT_ROW,
  AGENT_MENU,
  CONSOLE_NAMES,
  type ConsoleNames,
  type ConsoleRow,
  UNDER_MENU,
  WORKSPACE_MENU,
  type WorkspaceScreen,
  workspaceGroupOf,
} from "./console-menu.ts";

/** In the order an agent is given them. */
const LANGUAGES = { en: "English", ko: "Korean", ja: "Japanese" } as const;
type Language = keyof typeof LANGUAGES;

type RowIn<Menu extends Record<string, readonly ConsoleRow[]>> =
  Menu[keyof Menu][number]["id"];

/** The names on the way to a screen, in every language the console has. */
const wayOf = (...names: readonly ConsoleNames[]) => ({
  en: names.map(({ en }) => en),
  ko: names.map(({ ko }) => ko),
  ja: names.map(({ ja }) => ja),
});

const rowOf = (rows: readonly ConsoleRow[], id: string): ConsoleRow => {
  const row = rows.find((one) => one.id === id);
  if (row === undefined) throw new Error(`No menu row "${id}"`);
  return row;
};

const THIS_AGENT = {
  en: "this agent",
  ko: "이 에이전트",
  ja: "このエージェント",
} as const;

const agentPage = (id: RowIn<typeof AGENT_MENU>) => ({
  path: `/agents/{agent}?tab=${rowOf(Object.values(AGENT_MENU).flat(), id).to}`,
  menu: wayOf(CONSOLE_NAMES.agents, THIS_AGENT, CONSOLE_NAMES[id]),
});

const settingsPage = (id: WorkspaceScreen) => {
  const group = workspaceGroupOf(id);
  return {
    path: rowOf(WORKSPACE_MENU[group], id).to,
    menu: wayOf(
      CONSOLE_NAMES.workspaceSettings,
      CONSOLE_NAMES[`group.${group}`],
      CONSOLE_NAMES[id],
    ),
  };
};

/**
 * Each screen's address below the console's own, `{agent}` being the agent's
 * id, and the names on the way there.
 */
export const AGENT_WHERE = {
  agent_budget: agentPage("budget"),
  agent_github: agentPage("github"),
  agent_history: agentPage("history"),
  agent_mcp: agentPage("mcp"),
  agent_network: agentPage("network"),
  agent_secrets: agentPage("secrets"),
  agent_skills: agentPage("skills"),
  agent_slack: agentPage("slack"),
  own_accounts: {
    path: rowOf(UNDER_MENU, "linkedAccounts").to,
    menu: wayOf(CONSOLE_NAMES[ACCOUNT_ROW.id], CONSOLE_NAMES.linkedAccounts),
  },
  workspace_github: settingsPage("github"),
  workspace_limits: settingsPage("limits"),
  workspace_mcp: settingsPage("mcp"),
  workspace_models: settingsPage("models"),
  workspace_network: settingsPage("network"),
  workspace_skills: settingsPage("skills"),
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
