import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { isApiError } from "@werft-ai/client";
import type {
  Agent,
  AgentActivation,
  AgentListItem,
  CountAgentsResponse,
} from "@werft-ai/contracts";
import { privateChannelsPending, usageAgentCostsQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { ListToolbar, OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  buttonVariants,
  cn,
  EmptyState,
  NativeSelect,
  NativeSelectOption,
  Page,
  SegmentedControl,
  SegmentedControlItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  TableSum,
  Text,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import {
  administeredAgentsQuery,
  agentCountsQuery,
  agentPagesQuery,
  agentSummariesQuery,
  teamsQuery,
} from "../api/queries.ts";
import {
  permissionReason,
  useHasPermission,
  useRestricted,
  useRole,
} from "../auth/guard.tsx";
import { ReasonButton } from "../auth/reason-button.tsx";
import {
  ADMINISTERED_LIST_LIMIT,
  AdministeredAgents,
} from "../components/agent-admins.tsx";
import { AgentTile } from "../components/agent-avatar.tsx";
import {
  AgentLastChange,
  AgentModel,
  AgentNow,
  agentNowText,
  Dash,
  SlackActionMark,
} from "../components/agent-columns.tsx";
import { OwnerlessBadge } from "../components/agent-ownerless.tsx";
import { agentRefusal } from "../components/agent-refusal.ts";
import {
  AgentStateText,
  listedAgentState,
} from "../components/agent-state.tsx";
import {
  CursorListFailure,
  type GoToPage,
  ListPagination,
  pageParam,
  useClientPage,
  useCursorPage,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { NewAgentFlow } from "../components/new-agent-flow.tsx";
import { PrivateChannelsPending } from "../components/private-channels-pending.tsx";
import { TABLE_ROW_LINK } from "../components/row-link.ts";
import { ScreenTabs } from "../components/screen-tabs.tsx";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import {
  SLACK_APPROVALS_PATH,
  useSlackApprovals,
} from "../components/slack-approvals.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";

export interface AgentsSearch {
  /** Absent on the first page. */
  readonly page?: number;
}

/** Rows on one page of the agents list. */
export const AGENTS_PAGE_SIZE = 15;

export function agentsSearch(search: Record<string, unknown>): AgentsSearch {
  const page = pageParam(search.page);
  return page ? { page } : {};
}

/**
 * Every agent, the ones waiting for an admin, for those who name one, and the
 * Slack apps to approve, for those who manage an agent.
 */
export function AgentTabs({
  current,
}: {
  readonly current:
    | "/agents"
    | "/agents/ownerless"
    | typeof SLACK_APPROVALS_PATH;
}) {
  const { client } = useWerft();
  const counts = useQuery(agentCountsQuery(client)).data?.counts;
  const namesAdmins = useHasPermission("agent.ownerless.manage");
  const approvals = useSlackApprovals();
  if (!namesAdmins && approvals.access !== "some") return null;
  return (
    <ScreenTabs
      label="agents.title"
      current={current}
      tabs={[
        { to: "/agents", label: "agents.tabs.all", count: counts?.all },
        ...(namesAdmins
          ? [
              {
                to: "/agents/ownerless",
                label: "ownerlessAgents.nav",
                count: counts?.ownerless,
              } as const,
            ]
          : []),
        ...(approvals.access === "some"
          ? [
              {
                to: SLACK_APPROVALS_PATH,
                label: "slackApprovals.nav",
                count: approvals.left || undefined,
              } as const,
            ]
          : []),
      ]}
    />
  );
}

export function AgentsScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const page = agentsSearch(useSearch({ from: "/authed/agents" })).page ?? 1;
  // Each page is its own entry, so the back button returns to the last one.
  const goToPage = useCallback<GoToPage>(
    (next, options) =>
      void navigate({
        to: "/agents",
        search: next > 1 ? { page: next } : {},
        replace: options?.replace ?? false,
      }),
    [navigate],
  );
  const role = useRole();
  // The counts answer the same callers as the list, so they also say
  // whether the caller may list agents at all.
  const counts = useQuery(agentCountsQuery(client));
  // Making an agent needs less than listing them all: a member makes one and
  // becomes its admin.
  const restricted = useRestricted("agent.create");
  const reason = useHasPermission("agent.create")
    ? undefined
    : restricted
      ? t("guard.restricted")
      : permissionReason(t, "agent.create", role);
  const failed = counts.isError && !isApiError(counts.error, "FORBIDDEN");

  return (
    <Page
      title={t("agents.title")}
      description={t("agents.intro")}
      actions={
        failed ? undefined : (
          <ReasonButton
            className={cn(buttonVariants(), "gap-1.5")}
            reason={reason}
            onClick={() => void navigate({ to: "/agents/new" })}
          >
            <Plus aria-hidden="true" className="size-4" />
            {t("agents.new")}
          </ReasonButton>
        )
      }
    >
      <AgentTabs current="/agents" />
      {counts.isPending ? (
        <StatusScreen kind="loading" />
      ) : counts.error ? (
        isApiError(counts.error, "FORBIDDEN") ? (
          <>
            <Text variant="sub">{t("agents.listWithheld")}</Text>
            <AdministeredAgents showEmpty />
          </>
        ) : (
          <LoadFailure
            error={counts.error}
            onRetry={() => void counts.refetch()}
          />
        )
      ) : (
        <AgentList
          counts={counts.data.counts}
          page={page}
          onPageChange={goToPage}
        />
      )}
    </Page>
  );
}

function AgentList({
  counts,
  page,
  onPageChange,
}: {
  readonly counts: CountAgentsResponse["counts"];
  readonly page: number;
  readonly onPageChange: GoToPage;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const [scope, setScope] = useState<"all" | "administered" | "ownerless">(
    "all",
  );
  const [query, setQuery] = useState("");
  const q = useSearchTerm(query);
  // "" for every team.
  const [teamId, setTeamId] = useState("");
  const [noBudget, setNoBudget] = useState(false);
  const teams = useQuery(teamsQuery(client));
  const paged = scope !== "administered";
  const pages = useInfiniteQuery({
    ...agentPagesQuery(
      client,
      q,
      AGENTS_PAGE_SIZE,
      scope === "ownerless",
      teamId || undefined,
      noBudget,
    ),
    enabled: paged,
  });
  // A new tab or search opens on the first page.
  const toFirstPage = () => {
    if (page > 1) onPageChange(1, { replace: true });
  };
  const administered = useQuery(administeredAgentsQuery(client));
  // The administered list carries no summaries; the sessions, model and
  // release come from the list API by id, as the "all" tab reads them.
  const ids = administered.data?.items.map((agent) => agent.id) ?? [];
  const summaries = useQuery({
    ...agentSummariesQuery(client, ids),
    enabled: !paged && ids.length > 0,
  });
  const mine = administeredWithSummaries(
    administered.data?.items,
    summaries.data?.items,
  );
  // The server stops at this many, so a full page may have left some out.
  const truncated =
    (administered.data?.items.length ?? 0) >= ADMINISTERED_LIST_LIMIT;
  const search = useRef<HTMLInputElement>(null);
  // The clear button goes away with the empty result, so focus returns to
  // the field it emptied.
  const clear = () => {
    setQuery("");
    setTeamId("");
    setNoBudget(false);
    toFirstPage();
    search.current?.focus();
  };
  const listedPage = useCursorPage({
    list: pages,
    page,
    pageSize: AGENTS_PAGE_SIZE,
    // The counts know no search, no team and no budget.
    total:
      q || teamId || noBudget
        ? undefined
        : scope === "ownerless"
          ? counts.ownerless
          : counts.all,
    stale: !paged,
    onPageChange,
  });
  const minePage = useClientPage({
    items: paged
      ? undefined
      : mine?.filter(
          (agent) =>
            matchesAgentQuery(agent, query) &&
            (teamId === "" || agent.managing_team_id === teamId) &&
            (!noBudget || Boolean(agent.awaiting_budget)),
        ),
    page,
    pageSize: AGENTS_PAGE_SIZE,
    onPageChange,
  });
  const listed = paged ? listedPage : minePage;
  const read = paged ? pages.data !== undefined : mine !== undefined;
  const shown = read ? (listed.total ?? listed.items.length) : undefined;
  // No search was typed, so an empty list is in the words of what was picked.
  const picked =
    query.trim() !== "" ? null : noBudget ? "budget" : teamId ? "team" : null;
  const pickScope = (next: typeof scope) => {
    setScope(next);
    toFirstPage();
  };
  // Workspace managers are the ones who name a successor.
  const manager = role === "admin";
  const canAssign = useHasPermission("agent.ownerless.manage");
  return (
    <div className="flex flex-col gap-4">
      {manager && counts.ownerless > 0 && scope !== "ownerless" ? (
        <Alert variant="amber" className="border-0">
          <AlertTitle>
            {t("agents.ownerless.alert", { count: counts.ownerless })}
          </AlertTitle>
          <AlertDescription>
            {t("agents.ownerless.alertText")}
            <span className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => pickScope("ownerless")}
              >
                {t("agents.ownerless.show")}
              </Button>
              {canAssign ? (
                <Button asChild size="sm" variant="outline">
                  <Link to="/agents/ownerless">
                    {t("agents.ownerless.assign")}
                  </Link>
                </Button>
              ) : null}
            </span>
          </AlertDescription>
        </Alert>
      ) : null}
      <ListToolbar
        filter={
          <SegmentedControl
            aria-label={t("agents.tabs.label")}
            value={scope}
            onValueChange={(next) => pickScope(next as typeof scope)}
          >
            <SegmentedControlItem value="all" count={counts.all}>
              {t("agents.tabs.all")}
            </SegmentedControlItem>
            <SegmentedControlItem
              value="administered"
              count={counts.administered}
            >
              {t("agents.tabs.administered")}
            </SegmentedControlItem>
            {counts.ownerless > 0 || scope === "ownerless" ? (
              <SegmentedControlItem value="ownerless" count={counts.ownerless}>
                {t("agents.tabs.ownerless")}
              </SegmentedControlItem>
            ) : null}
          </SegmentedControl>
        }
        filters={
          <>
            {teams.data && teams.data.items.length > 0 ? (
              <NativeSelect
                aria-label={t("agents.team.label")}
                className="px-2.5 pr-7"
                value={teamId}
                onChange={(event) => {
                  setTeamId(event.target.value);
                  toFirstPage();
                }}
              >
                <NativeSelectOption value="">
                  {t("agents.team.all")}
                </NativeSelectOption>
                {teams.data.items.map((team) => (
                  <NativeSelectOption key={team.id} value={team.id}>
                    {team.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            ) : null}
            {/* An older api neither counts nor filters them. */}
            {counts.awaiting_budget === undefined ? null : (
              <NativeSelect
                aria-label={t("budgetZero.filter")}
                className="px-2.5 pr-7"
                value={noBudget ? "0" : ""}
                onChange={(event) => {
                  setNoBudget(event.target.value === "0");
                  toFirstPage();
                }}
              >
                <NativeSelectOption value="">
                  {t("budgetZero.filterAll")}
                </NativeSelectOption>
                <NativeSelectOption value="0">
                  {t("budgetZero.filterZero", {
                    count: counts.awaiting_budget,
                  })}
                </NativeSelectOption>
              </NativeSelect>
            )}
          </>
        }
        searchFirst={true}
        endClassName="max-sm:flex-col max-sm:items-start"
        search={{
          wrapperClassName: "max-sm:w-full sm:w-60",
          ref: search,
          type: "search",
          "aria-label": t("agents.search"),
          placeholder: t("agents.search"),
          maxLength: SEARCH_MAX,
          value: query,
          onChange: (event) => {
            setQuery(event.target.value);
            toFirstPage();
          },
        }}
      />
      {/* Outside the lists, so switching category or state keeps the same
          live region and a screen reader hears each new count. */}
      <output className="sr-only">
        {(query.trim() === "" && picked === null) || shown === undefined
          ? ""
          : t("agents.shown", { count: shown })}
      </output>
      <PrivateChannelsPending
        pending={privateChannelsPending(paged ? pages.data : summaries.data)}
      />
      {paged ? (
        counts.all === 0 ? (
          <EmptyState title={t("agents.empty")} />
        ) : pages.isPending ? (
          <StatusScreen kind="loading" />
        ) : pages.error &&
          !pages.data?.pages.some((one) => one.items.length > 0) ? (
          <LoadFailure
            error={pages.error}
            onRetry={() => void pages.refetch()}
          />
        ) : (
          <div
            aria-busy={listed.busy}
            data-busy={listed.busy}
            className="flex flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
          >
            <AgentsIn agents={listed.items} picked={picked} onClear={clear} />
            <CursorListFailure list={pages} page={listed} />
            <ListPagination list={listed} />
          </div>
        )
      ) : administered.isPending || (ids.length > 0 && summaries.isPending) ? (
        <StatusScreen kind="loading" />
      ) : administered.error ? (
        <LoadFailure
          error={administered.error}
          onRetry={() => void administered.refetch()}
        />
      ) : summaries.error ? (
        // A dash would claim no model or release; say the read failed.
        <LoadFailure
          error={summaries.error}
          onRetry={() => void summaries.refetch()}
        />
      ) : administered.data.items.length === 0 ? (
        <EmptyState title={t("agentAdmins.mine.empty")} />
      ) : (
        <div>
          {truncated ? (
            <Text variant="meta" className="mb-3">
              {t("agentAdmins.mine.truncated", {
                count: ADMINISTERED_LIST_LIMIT,
              })}
            </Text>
          ) : null}
          <div className="flex flex-col gap-4">
            <AgentsIn agents={listed.items} picked={picked} onClear={clear} />
            <ListPagination list={listed} />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The administered agents in their order, each with its list item (and so its
 * summary) when the list API returned it; one it left out keeps its row.
 */
function administeredWithSummaries(
  agents: readonly Agent[] | undefined,
  listed: readonly AgentListItem[] | undefined,
): readonly AgentListItem[] | undefined {
  if (agents === undefined) return undefined;
  const byId = new Map(listed?.map((item) => [item.id, item]));
  return agents.map(
    (agent) =>
      byId.get(agent.id) ?? { ...agent, activation: activationOf(agent) },
  );
}

/**
 * For a row the list left out: contracts' agentActivationOf, which the web
 * may not import as a value. Typed by AgentActivation, so a renamed value
 * fails the type check here.
 */
function activationOf(agent: Agent): AgentActivation {
  if (agent.status === "active" && agent.active_release_id !== null)
    return "active";
  if (agent.status !== "archived" && agent.active_release_id === null)
    return "draft";
  return "inactive";
}

/**
 * Name or slug, ignoring case, as the list API's `q` matches; for the
 * administered list, which takes no query.
 */
function matchesAgentQuery(agent: Agent, query: string) {
  const needle = query.trim().toLowerCase();
  return (
    needle === "" ||
    agent.name.toLowerCase().includes(needle) ||
    agent.slug.toLowerCase().includes(needle)
  );
}

function AgentsIn({
  agents,
  picked,
  onClear,
}: {
  /** The list after the search. */
  readonly agents: readonly AgentListItem[];
  /** What narrowed the list with no search term. */
  readonly picked: "budget" | "team" | null;
  readonly onClear: () => void;
}) {
  const { t } = useI18n();
  if (agents.length === 0) {
    if (picked === "budget")
      return <EmptyState title={t("budgetZero.filterEmpty")} />;
    return picked === "team" ? (
      <EmptyState
        title={t("agents.team.empty")}
        action={
          <Button type="button" variant="outline" size="sm" onClick={onClear}>
            {t("agents.team.showAll")}
          </Button>
        }
      />
    ) : (
      <EmptyState
        title={t("agents.noMatch")}
        description={t("agents.noMatchHint")}
        action={
          <Button type="button" variant="outline" size="sm" onClick={onClear}>
            {t("agents.clearSearch")}
          </Button>
        }
      />
    );
  }
  return <AgentTable agents={agents} />;
}

/** The phone line's separator: a 6px gap on each side, as the design draws it. */
function SummaryDot() {
  return <span className="mx-1.5">·</span>;
}

/**
 * The page's agents, their 30-day cost last and its sum under it. A cost the
 * caller may not read is a dash, and the sum adds only the costs shown.
 */
function AgentTable({ agents }: { readonly agents: readonly AgentListItem[] }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const costs = useQuery(
    usageAgentCostsQuery(
      client,
      agents.map((agent) => agent.id),
    ),
  );
  const micros = new Map(
    costs.data?.items.map((item) => [item.agent_id, item.cost_micros]),
  );
  // Whole micros are added, and turned into dollars only to be shown.
  const usd = (amount: number) =>
    OPERATIONS_MESSAGES[locale].format.usd(amount / 1_000_000);
  // A failed read is not a refusal: an older api has no such route.
  const withheld = (
    <Dash
      label={t(
        costs.isError ? "agents.cards.unavailable" : "agents.costWithheld",
      )}
    />
  );
  const costOf = (id: string) => {
    if (costs.isPending) return null;
    const amount = micros.get(id);
    if (amount === undefined) return withheld;
    // The design shows a dash for no spend; a screen reader hears the amount.
    return amount === 0 ? <Dash label={usd(0)} /> : usd(amount);
  };
  const shown = agents.flatMap((agent) => micros.get(agent.id) ?? []);
  return (
    <TableContainer label={t("agents.title")}>
      <Table stackOnPhone={true}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={2}>
              {t("agents.column.name")}
            </TableHead>
            <TableHead scope="col" ratio={3}>
              {t("agents.column.description")}
            </TableHead>
            <TableHead scope="col" variant="nowrap" ratio={0.6}>
              {t("agents.column.state")}
            </TableHead>
            <TableHead scope="col" variant="nowrap">
              {t("agents.column.now")}
            </TableHead>
            <TableHead scope="col" ratio={0.8}>
              {t("agents.column.team")}
            </TableHead>
            <TableHead scope="col" variant="nowrap" ratio={0.8}>
              {t("agents.column.model")}
            </TableHead>
            <TableHead scope="col" variant="nowrap" ratio={0.8}>
              {t("agents.column.release")}
            </TableHead>
            <TableHead scope="col" variant="numeric">
              {t("agents.column.cost")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {agents.map((agent) => {
            const description =
              agent.description ?? agent.summary?.version.role;
            const now = agentNowText(t, agent);
            return (
              <TableRow
                key={agent.id}
                inactive={listedAgentState(agent) === "archived"}
                className="relative cursor-pointer"
              >
                <TableCell
                  summary={
                    <>
                      <AgentStateText agent={agent} />
                      <SummaryDot />
                      <span>{agent.managing_team_name}</span>
                      {now === null ? null : (
                        <>
                          <SummaryDot />
                          <span>{now}</span>
                        </>
                      )}
                    </>
                  }
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <AgentTile name={agent.name} />
                    <Link
                      to="/agents/$id"
                      params={{ id: agent.id }}
                      title={agent.name}
                      className={cn(
                        "min-w-0 truncate font-medium text-foreground underline-offset-2 hover:underline",
                        TABLE_ROW_LINK,
                      )}
                    >
                      {agent.name}
                    </Link>
                    <SlackActionMark agent={agent} />
                  </span>
                </TableCell>
                <TableCell className="text-subtle-foreground">
                  {description || <Dash />}
                </TableCell>
                <TableCell variant="nowrap">
                  <span className="inline-flex items-center gap-2">
                    <AgentStateText agent={agent} />
                    <OwnerlessBadge agent={agent} />
                  </span>
                </TableCell>
                <TableCell variant="nowrap" className="tabular-nums">
                  <AgentNow agent={agent} />
                </TableCell>
                <TableCell>{agent.managing_team_name}</TableCell>
                <TableCell variant="nowrap">
                  <AgentModel agent={agent} />
                </TableCell>
                <TableCell variant="nowrap" className="text-subtle-foreground">
                  <AgentLastChange agent={agent} />
                </TableCell>
                <TableCell variant="numeric">{costOf(agent.id)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
        <TableFooter className="max-md:group-data-[stack]/table:[&>tr>td]:min-h-(--werft-row-head-min-height)">
          <TableRow>
            <TableCell>{t("agents.count", { count: agents.length })}</TableCell>
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell variant="numeric">{t("agents.costSum")}</TableCell>
            <TableCell variant="numeric" keepOnPhone={true}>
              {costs.isPending ? null : (
                <TableSum label={t("agents.costSum")}>
                  {shown.length === 0
                    ? withheld
                    : usd(shown.reduce((sum, amount) => sum + amount, 0))}
                </TableSum>
              )}
            </TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </TableContainer>
  );
}

/**
 * A blank card, made in steps.
 */
export function NewAgentScreen() {
  const { t } = useI18n();
  const role = useRole();
  const refuse = (error: unknown) =>
    isApiError(error) ? agentRefusal(t, error, role) : t(errorKey("UNKNOWN"));
  return (
    <Page title={t("agents.newTitle")} description={t("agents.newIntro")}>
      <NewAgentFlow refuse={refuse} />
    </Page>
  );
}
