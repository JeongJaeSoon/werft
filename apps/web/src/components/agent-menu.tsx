import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import type { Agent } from "@werft-ai/contracts";
import { AGENT_MENU, CONSOLE_GROUPS, useWerft } from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  AppNavGroup,
  AppNavItem,
  AppNavList,
  PhoneMenu,
  PhoneMenuRow,
  PhoneMenuTile,
} from "@werft-ai/ui";
import { useEffect, useRef } from "react";
import { agentQuery } from "../api/queries.ts";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { SCREENS, type ScreenIcon } from "../menu/screens.ts";
import {
  AGENT_TAB_LABEL,
  type AgentTab,
  agentSearch,
} from "../routes/agent-detail/navigation.ts";
import { useAgentAccess } from "./agent-access.tsx";
import { AgentStateText } from "./agent-state.tsx";

interface Entry {
  readonly tab: AgentTab;
  readonly icon: ScreenIcon;
  readonly note: MessageKey | undefined;
  /** Only who manages the agent may read it; the server refuses anyone else. */
  readonly managers: boolean;
}

const MENU = (["top", ...CONSOLE_GROUPS] as const).map((group) => ({
  id: group,
  label: group === "top" ? undefined : (`menu.group.${group}` as const),
  items: AGENT_MENU[group].map((row): Entry => {
    const { icon, agentNote } = SCREENS[row.id];
    return {
      tab: row.to,
      icon,
      note: agentNote,
      managers: "see" in row,
    };
  }),
}));

/** The icon of a page's row, for its title. */
export const agentTabIcon = (tab: AgentTab): ScreenIcon | undefined =>
  MENU.flatMap(({ items }) => items).find((item) => item.tab === tab)?.icon;

const AGENT_PAGE = /^\/agents\/([^/]+)(?:\/routines\/[^/]+)?\/?$/;

/** The agent an address is of, and its page there; null for any other address. */
export function agentPageOf(location: {
  readonly pathname: string;
  readonly search: unknown;
}): { readonly id: string; readonly tab: AgentTab } | null {
  const id = AGENT_PAGE.exec(location.pathname)?.[1];
  if (id === undefined || id === "new") return null;
  return {
    id,
    // One routine's screen is under the routines.
    tab: location.pathname.includes("/routines/")
      ? "routines"
      : (agentSearch(location.search as Record<string, unknown>).tab ??
        "overview"),
  };
}

/** The agent on show, as its page reads it; nothing once it may not be seen. */
export function useMenuAgent(): Agent | undefined {
  const id = useRouterState({
    select: (state) => agentPageOf(state.location)?.id,
  });
  const { client } = useWerft();
  const read = useQuery({
    ...agentQuery(client, id ?? ""),
    enabled: id !== undefined,
  });
  return id === undefined || read.isError ? undefined : read.data?.agent;
}

/** The menu's groups, less the pages this reader may not open. */
function useMenu(agent: Agent) {
  const manages = useAgentAccess(agent) === "manage";
  return MENU.map((group) => ({
    ...group,
    items: group.items.filter((item) => manages || !item.managers),
  }));
}

const pageLink = (agent: Agent, tab: AgentTab) => ({
  to: "/agents/$id" as const,
  params: { id: agent.id },
  search: tab === "overview" ? {} : { tab },
});

/** The sidebar's list on an agent's pages, in place of the owner side's rows. */
export function AgentNavList({
  agent,
  onNavigate,
}: {
  readonly agent: Agent;
  readonly onNavigate: () => void;
}) {
  const { t } = useI18n();
  const here = useRouterState({
    select: (state) => agentPageOf(state.location)?.tab,
  });
  const menu = useMenu(agent);
  const list = useRef<HTMLElement>(null);
  // In a short window the list scrolls: keep the page on show in sight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the page changes
  useEffect(() => {
    list.current
      ?.querySelector("[aria-current=page]")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [here]);
  const row = (item: Entry) => (
    <AppNavItem
      key={item.tab}
      icon={<item.icon aria-hidden="true" />}
      asChild={true}
    >
      <Link
        {...pageLink(agent, item.tab)}
        // Every page shares the pathname, so the search has to be the same; an
        // address that says more than the page is told by the line under it.
        activeOptions={{ exact: true }}
        aria-current={here === item.tab ? "page" : undefined}
        onClick={onNavigate}
      >
        {t(AGENT_TAB_LABEL[item.tab])}
      </Link>
    </AppNavItem>
  );
  return (
    <AppNavList
      ref={list}
      aria-label={t("agent.menu.label", { agent: agent.name })}
    >
      <div className="flex min-h-8 flex-none items-center gap-2 px-2 group-data-[collapsed=true]/app-nav:hidden">
        <AgentFace agent={agent} />
        <span className="min-w-0 flex-1 truncate font-medium leading-5">
          {agent.name}
        </span>
        <span className="flex-none text-caption">
          <AgentStateText agent={agent} />
        </span>
      </div>
      {menu.map((group) =>
        group.label ? (
          <AppNavGroup
            key={group.id}
            label={t(group.label)}
            // Tighter than the settings' groups: five of them and sixteen
            // rows fit a laptop's window without scrolling.
            className="h-7 pt-2 group-data-[collapsed=true]/app-nav:h-1 group-data-[collapsed=true]/app-nav:p-0"
          >
            {group.items.map(row)}
          </AppNavGroup>
        ) : (
          <div
            key={group.id}
            className="not-first:mt-2 flex flex-none flex-col gap-0.5"
          >
            {group.items.map(row)}
          </div>
        ),
      )}
    </AppNavList>
  );
}

/** On a phone the overview holds the menu: each page is one press from it. */
export function AgentPhoneMenu({ agent }: { readonly agent: Agent }) {
  const { t } = useI18n();
  const menu = useMenu(agent);
  return (
    <nav
      aria-label={t("agent.menu.label", { agent: agent.name })}
      className="flex flex-col gap-5 md:hidden"
    >
      {menu.map((group) => (
        <div key={group.id}>
          {group.label ? (
            <h2 className="m-0 mb-1.5 font-medium text-caption text-muted-foreground leading-4">
              {t(group.label)}
            </h2>
          ) : null}
          <PhoneMenu>
            {group.items
              .filter((item) => item.tab !== "overview")
              .map((item) => (
                <li key={item.tab}>
                  <PhoneMenuRow
                    asChild={true}
                    lead={
                      <PhoneMenuTile icon={<item.icon aria-hidden="true" />} />
                    }
                    title={t(AGENT_TAB_LABEL[item.tab])}
                    description={item.note ? t(item.note) : undefined}
                    chevron={true}
                  >
                    <Link {...pageLink(agent, item.tab)} />
                  </PhoneMenuRow>
                </li>
              ))}
          </PhoneMenu>
        </div>
      ))}
    </nav>
  );
}
