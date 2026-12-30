import { useEffect, useState } from "react";
import type { MessageKey } from "../../i18n/i18n.tsx";
import type { Place } from "./placement.tsx";
import {
  type JudgmentAnswer,
  type JudgmentReason,
  judgmentAnswerOf,
  judgmentReasonOf,
} from "./slack/judgment-reasons.ts";

/** An agent's pages: `tab` in the address, the overview without one. */
export const AGENT_TABS = [
  "overview",
  "conversations",
  "general",
  "instructions",
  "memory",
  "skills",
  "routines",
  "slack",
  "github",
  "mcp",
  "secrets",
  "network",
  "runtime",
  "permissions",
  "budget",
  "history",
] as const;
export type AgentTab = (typeof AGENT_TABS)[number];

/** What each page is called, in the menu and as its title. */
export const AGENT_TAB_LABEL = {
  overview: "agent.tabs.overview",
  conversations: "agent.tabs.conversations",
  general: "workspace.general",
  instructions: "agent.tabs.instructions",
  memory: "agent.tabs.memory",
  skills: "agentSkills.title",
  routines: "agent.tabs.routines",
  slack: "agent.tabs.slack",
  github: "agent.tabs.github",
  mcp: "agentWorkspaceMcp.title",
  secrets: "secrets.title",
  network: "networkAccess.title",
  runtime: "agent.tabs.runtime",
  permissions: "agent.tabs.permissions",
  budget: "agent.tabs.budget",
  history: "agent.settingsHistory.title",
} as const satisfies Record<AgentTab, MessageKey>;

interface Moved {
  readonly tab: Exclude<AgentTab, "overview">;
  readonly section?: string;
}

/**
 * Addresses from before the pages, `tab#section` for one section, and where
 * each now opens. Links in Slack messages and bookmarks still hold them.
 */
const MOVED = {
  settings: { tab: "general" },
  "settings#set-isolation": { tab: "runtime", section: "set-isolation" },
  "settings#set-docker": { tab: "runtime", section: "set-docker" },
  "settings#set-instr": { tab: "instructions", section: "set-instr" },
  "settings#set-skills": { tab: "skills" },
  "settings#set-mcp": { tab: "mcp" },
  "settings#set-packages": { tab: "network", section: "set-packages" },
  "settings#set-release": { tab: "history" },
  "settings#set-budget": { tab: "budget" },
  "settings#set-danger": { tab: "general", section: "set-danger" },
  card: { tab: "general" },
  release: { tab: "history" },
  connect: { tab: "mcp" },
  "connect#con-account": { tab: "mcp", section: "con-account" },
  "connect#con-addr": { tab: "network", section: "con-log" },
  "connect#con-secret": { tab: "secrets" },
  "connect#con-web": { tab: "network", section: "con-web" },
  access: { tab: "mcp" },
  "permissions#acc-addr": { tab: "network" },
  "permissions#acc-secret": { tab: "secrets" },
  "permissions#acc-web": { tab: "network", section: "con-web" },
  admins: { tab: "permissions", section: "acc-admins" },
  "conversations#watch": { tab: "routines", section: "watching" },
} as const satisfies Record<string, Moved>;

export function movedTab(tab: unknown, section: string): Moved | undefined {
  return [`${tab}#${section}`, String(tab)]
    .filter((address): address is keyof typeof MOVED =>
      Object.hasOwn(MOVED, address),
    )
    .map((address) => MOVED[address])[0];
}

export interface AgentSearch {
  readonly notice?: "created";
  /** Absent for the overview, so a plain agent link opens it. */
  readonly tab?: Exclude<AgentTab, "overview">;
  /** Every judgment, in place of the Slack page. */
  readonly judge?: "all";
  /** That list, narrowed to this reason. */
  readonly judgment_reason?: JudgmentReason;
  /** The same list, narrowed to what became of the judgments. */
  readonly judgment_answer?: JudgmentAnswer;
  /** The MCP server the MCP page opens at. */
  readonly server?: string;
}

/** The MCP server a link opens a page at, by its name. */
export const mcpServerSearch = ({
  server,
}: Record<string, unknown>): Pick<AgentSearch, "server"> =>
  server === undefined ? {} : { server: String(server) };

export function agentSearch(search: Record<string, unknown>): AgentSearch {
  const tab = AGENT_TABS.find(
    (name) => name !== "overview" && name === search.tab,
  ) as AgentSearch["tab"];
  const judgment_reason = judgmentReasonOf(search.judgment_reason);
  const judgment_answer = judgmentAnswerOf(search.judgment_answer);
  return {
    ...(search.notice === "created" ? { notice: "created" as const } : {}),
    ...(tab ? { tab } : {}),
    ...(search.judge === "all" ? { judge: "all" as const } : {}),
    ...(judgment_reason ? { judgment_reason } : {}),
    ...(judgment_answer ? { judgment_answer } : {}),
    ...(tab === "mcp" ? mcpServerSearch(search) : {}),
  };
}

/** The page holding each section a result is placed in. */
export const PLACE_TAB = {
  page: undefined,
  history: "history",
  admins: "permissions",
} as const satisfies Record<Place, AgentTab | undefined>;

/**
 * The page on show, and the one way the screen opens another by itself: a
 * result placed in a section and a refused activation go through `open`.
 *
 * The page is held here as well as in the URL, because the URL settles a
 * render later and a result opening its page must be visible in the same
 * render that focuses it.
 */
export function useAgentTabs(
  urlTab: AgentTab,
  setUrl: (tab: AgentTab) => void,
) {
  const [tab, setTab] = useState(urlTab);
  const [seenUrlTab, setSeenUrlTab] = useState(urlTab);
  if (urlTab !== seenUrlTab) {
    setSeenUrlTab(urlTab);
    setTab(urlTab);
  }
  // A page shown once stays mounted, so leaving it never drops an unsaved
  // draft; one not opened yet reads nothing.
  const [shown, setShown] = useState<readonly AgentTab[]>([urlTab]);
  useEffect(() => {
    setShown((seen) => (seen.includes(tab) ? seen : [...seen, tab]));
  }, [tab]);

  const open = (next: AgentTab) => {
    setTab(next);
    if (next !== urlTab) setUrl(next);
  };
  /** A result placed in a section opens that section's page. */
  const openPlace = (at: Place) => {
    const home = PLACE_TAB[at];
    if (home) open(home);
  };
  const hasShown = (name: AgentTab) => tab === name || shown.includes(name);
  return { tab, open, openPlace, hasShown };
}
