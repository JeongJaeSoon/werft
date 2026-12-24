import { type RefObject, useEffect, useState } from "react";
import type { Place } from "./placement.tsx";
import {
  type JudgmentAnswer,
  type JudgmentReason,
  judgmentAnswerOf,
  judgmentReasonOf,
} from "./slack/judgment-reasons.ts";

export const AGENT_TABS = [
  "overview",
  "settings",
  "permissions",
  "memory",
  "routines",
  "connect",
  "slack",
  "github",
  "conversations",
] as const;
export type AgentTab = (typeof AGENT_TABS)[number];

/** Tabs that are gone, `tab#section` for one section, and where each now opens. */
const MOVED = {
  card: { tab: "settings", section: "set-basic" },
  instructions: { tab: "settings", section: "set-instr" },
  release: { tab: "settings", section: "set-release" },
  access: { tab: "connect", section: "con-mcp" },
  "settings#set-mcp": { tab: "connect", section: "con-mcp" },
  "permissions#acc-addr": { tab: "connect", section: "con-addr" },
  // The tab has no secrets section; the addresses they go to are nearest.
  "permissions#acc-secret": { tab: "connect", section: "con-addr" },
  "permissions#acc-web": { tab: "connect", section: "con-web" },
  admins: { tab: "permissions", section: "acc-admins" },
} as const satisfies Record<
  string,
  { readonly tab: AgentTab; readonly section: string }
>;

export function movedTab(tab: unknown, section: string) {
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
  /** Every judgment, in place of the Slack tab. */
  readonly judge?: "all";
  /** That list, narrowed to this reason. */
  readonly judgment_reason?: JudgmentReason;
  /** The same list, narrowed to what became of the judgments. */
  readonly judgment_answer?: JudgmentAnswer;
}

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
  };
}

/** The tab holding each section a result is placed in. */
export const PLACE_TAB = {
  page: undefined,
  releases: "settings",
  admins: "permissions",
} as const satisfies Record<Place, AgentTab | undefined>;

/** Where the keyboard goes once `tab` is showing. */
interface Landing {
  readonly tab: AgentTab;
  readonly target: RefObject<HTMLElement | null>;
}

/**
 * The one way the detail screen opens a tab: its own tab buttons, the buttons
 * that point at another tab, a result placed in a section and a refused
 * activation all go through `open`.
 *
 * The tab is held here as well as in the URL, because the URL settles a
 * render later and a result opening its tab must be visible in the same
 * render that focuses it. `setUrl` writes the URL; it replaces rather than
 * pushes, so arrowing across the tabs does not fill the back button.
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
  // A tab that has been shown once stays mounted for its lazy panel.
  const [shown, setShown] = useState<readonly AgentTab[]>([urlTab]);
  useEffect(() => {
    setShown((seen) => (seen.includes(tab) ? seen : [...seen, tab]));
  }, [tab]);
  const [landing, setLanding] = useState<Landing | null>(null);
  useEffect(() => {
    if (landing && landing.tab === tab) {
      landing.target.current?.focus();
      setLanding(null);
    }
  }, [landing, tab]);

  const open = (next: AgentTab, focus?: RefObject<HTMLElement | null>) => {
    setTab(next);
    setUrl(next);
    if (focus) setLanding({ tab: next, target: focus });
  };
  /** A result placed in a section opens that section's tab. */
  const openPlace = (at: Place) => {
    const home = PLACE_TAB[at];
    if (home) open(home);
  };
  const hasShown = (name: AgentTab) => tab === name || shown.includes(name);
  return { tab, open, openPlace, hasShown };
}
