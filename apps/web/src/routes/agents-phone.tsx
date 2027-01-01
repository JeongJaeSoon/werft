import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { AgentListItem } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  EmptyState,
  ItemCount,
  LinkTab,
  LinkTabs,
  RowMenu,
  RowMenuItem,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableRow,
} from "@werft-ai/ui";
import { agentsQuery } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { AgentListLink } from "../components/agent-list-link.tsx";
import {
  AgentStateText,
  ROSTER_TEXT,
  type RosterState,
  RosterStateText,
  rosterState,
  type UsedAgent,
} from "../components/agent-state.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  type ListedAgent,
  readsAgent,
  useOutsideAgents,
} from "../components/outside-agents.ts";
import {
  SLACK_APPROVALS_PATH,
  useSlackApprovals,
} from "../components/slack-approvals.tsx";
import { workAgents } from "../components/work-nav.tsx";
import { useI18n } from "../i18n/i18n.tsx";

const STATES = [
  "wait",
  "run",
  "idle",
  "budget",
  "stop",
] as const satisfies RosterState[];
type AgentsTab = (typeof STATES)[number];

export interface AgentsSearch {
  /** The phone's tab; absent for every agent. */
  readonly tab?: AgentsTab;
}

export function agentsSearch(search: Record<string, unknown>): AgentsSearch {
  const tab = STATES.find((state) => state === search.tab);
  return tab ? { tab } : {};
}

/** The tab an agent is under: one with work in the background is at work. */
function tabOf(agent: AgentListItem): AgentsTab {
  const state = rosterState(agent);
  return state === "background" ? "run" : state;
}

/** What an agent is for: its card's role, else its description. */
export const aboutOf = (agent: Pick<UsedAgent, "summary" | "description">) =>
  agent.summary?.version.role ?? agent.description ?? null;

/** The phone's list: whom to talk to and how each stands, waiting ones first. */
export function PhoneAgents() {
  const { t } = useI18n();
  const { client } = useWerft();
  const asked = agentsSearch(useSearch({ from: "/authed/agents" })).tab;
  const agents = useQuery(agentsQuery(client));
  const outside = useOutsideAgents();
  if (agents.isPending)
    return <Skeleton lines={3} label={t("status.loading.title")} />;
  if (agents.isError)
    return (
      <LoadFailure error={agents.error} onRetry={() => void agents.refetch()} />
    );
  const all = agents.data.items;
  const working = workAgents(all).sort(
    (a, b) => STATES.indexOf(tabOf(a)) - STATES.indexOf(tabOf(b)),
  );
  const inTab = (tab: AgentsTab) =>
    working.filter((agent) => tabOf(agent) === tab);
  const tabs = STATES.filter((tab) => tab === asked || inTab(tab).length > 0);
  const total = all.length + outside.length;
  // Another team's are talked to, and how they stand is not told. Those
  // nobody can talk to yet, or any more, come last and under no state.
  const rows: readonly ListedAgent[] = asked
    ? inTab(asked)
    : [
        ...working,
        ...outside,
        ...all.filter((agent) => !working.includes(agent)),
      ];
  return (
    <>
      <LinkTabs aria-label={t("roster.tabs")}>
        <LinkTab asChild current={!asked} count={total}>
          <Link
            to="/agents"
            activeOptions={{ exact: true, includeSearch: true }}
          >
            {t("roster.tab.all")}
          </Link>
        </LinkTab>
        {tabs.map((tab) => (
          <LinkTab
            key={tab}
            asChild
            current={asked === tab}
            count={inTab(tab).length}
          >
            <Link
              to="/agents"
              search={{ tab }}
              activeOptions={{ exact: true, includeSearch: true }}
            >
              {t(ROSTER_TEXT[tab])}
            </Link>
          </LinkTab>
        ))}
      </LinkTabs>
      {rows.length === 0 ? (
        <EmptyState
          size="sm"
          title={t(total === 0 ? "agents.empty" : "roster.emptyTab")}
        />
      ) : (
        <TableContainer label={t("roster.table")}>
          <Table stackOnPhone={true}>
            <TableBody>
              {rows.map((agent) => (
                <TableRow key={agent.id} className="relative cursor-pointer">
                  <TableCell
                    lead={<AgentFace agent={agent} />}
                    summary={
                      <TableFacts
                        facts={
                          readsAgent(agent)
                            ? [
                                working.includes(agent) ? (
                                  <RosterStateText
                                    key="state"
                                    state={rosterState(agent)}
                                  />
                                ) : (
                                  <AgentStateText key="state" agent={agent} />
                                ),
                                aboutOf(agent),
                              ]
                            : [agent.managing_team_name, agent.description]
                        }
                      />
                    }
                  >
                    <AgentListLink agent={agent} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </>
  );
}

/** The two lists only those who run the agents need, behind the line's ⋯. */
export function PhoneAgentsMenu() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const namesAdmins = useHasPermission("agent.without_manager.assign");
  const approvals = useSlackApprovals();
  const approves = approvals.access === "some";
  if (!namesAdmins && !approves) return null;
  const waiting = approves && approvals.left > 0 ? approvals.left : undefined;
  const more = t("agentSkills.actions");
  return (
    <span className="relative flex">
      <RowMenu
        label={
          waiting
            ? `${more}, ${t("slackApprovals.todo", { count: waiting })}`
            : more
        }
      >
        {(close) => (
          <>
            {approves ? (
              <RowMenuItem
                onSelect={() => {
                  close();
                  void navigate({ to: SLACK_APPROVALS_PATH });
                }}
              >
                <span className="flex items-center gap-2">
                  {t("menu.slackApprovals")}
                  <ItemCount
                    count={waiting}
                    countLabel={undefined}
                    tone="attention"
                  />
                </span>
              </RowMenuItem>
            ) : null}
            {namesAdmins ? (
              <RowMenuItem
                onSelect={() => {
                  close();
                  void navigate({ to: "/agents/ownerless" });
                }}
              >
                {t("menu.agentsWithoutManager")}
              </RowMenuItem>
            ) : null}
          </>
        )}
      </RowMenu>
      {waiting ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-0.5 left-5 flex"
        >
          <ItemCount
            count={waiting}
            countLabel={undefined}
            tone="attention"
            compact="tab"
          />
        </span>
      ) : null}
    </span>
  );
}
