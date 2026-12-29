import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { isApiError } from "@werft-ai/client";
import type {
  Agent,
  AgentActivation,
  AgentListItem,
  Assistant,
  CountAgentsResponse,
} from "@werft-ai/contracts";
import { usageAgentCostsQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { AgentFace, OPERATIONS_MESSAGES } from "@werft-ai/react/components";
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
  SearchInput,
  SegmentedControl,
  SegmentedControlItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  TableSum,
  Text,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import {
  agentCountsQuery,
  agentPagesQuery,
  agentSummariesQuery,
  assignedAgentsQuery,
  teamsQuery,
} from "../api/queries.ts";
import {
  permissionReason,
  useHasPermission,
  useRestricted,
  useRole,
} from "../auth/guard.tsx";
import { ReasonButton } from "../auth/reason-button.tsx";
import { AdministeredAgents } from "../components/agent-admins.tsx";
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
  published,
} from "../components/agent-state.tsx";
import { ADMINISTERED_LIST_LIMIT } from "../components/assigned-agents.ts";
import {
  AssistantTableRow,
  useListedAssistant,
} from "../components/assistant.tsx";
import {
  CursorListFailure,
  isPaged,
  LIST_READ,
  ListPagination,
  useClientPage,
  useCursorPage,
  useListFrom,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { NewAgentFlow } from "../components/new-agent-flow.tsx";
import { TABLE_ROW_LINK } from "../components/row-link.ts";
import { ScreenTabs } from "../components/screen-tabs.tsx";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import {
  SLACK_APPROVALS_PATH,
  useSlackApprovals,
} from "../components/slack-approvals.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";

/**
 * How many rows the whole list shows: the server's count leaves the assistant
 * out. One not turned on has its row only over agents; with none, the list is
 * the empty state.
 */
const listedCount = (
  counts: CountAgentsResponse["counts"],
  assistant: ReturnType<typeof useListedAssistant>,
) => counts.all + (assistant || (assistant === null && counts.all > 0) ? 1 : 0);

/**
 * Every agent, the ones waiting for a manager, for those who name one, and the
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
  const assistant = useListedAssistant();
  const namesAdmins = useHasPermission("agent.without_manager.assign");
  const approvals = useSlackApprovals();
  if (!namesAdmins && approvals.access !== "some") return null;
  return (
    <ScreenTabs
      label="agents.title"
      current={current}
      tabs={[
        {
          to: "/agents",
          label: "agents.tabs.all",
          count: counts && listedCount(counts, assistant),
        },
        ...(namesAdmins
          ? [
              {
                to: "/agents/ownerless",
                label: "agentsWithoutManager.nav",
                count: counts?.without_manager,
              } as const,
            ]
          : []),
        ...(approvals.access === "some"
          ? [
              {
                to: SLACK_APPROVALS_PATH,
                label: "slackApprovals.nav",
                count: approvals.left || undefined,
                waits: true,
              } as const,
            ]
          : []),
      ]}
    />
  );
}

export function AgentsScreen() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { client } = useWerft();
  const role = useRole();
  // The counts answer the same callers as the list, so they also say
  // whether the caller may list agents at all.
  const counts = useQuery(agentCountsQuery(client));
  // Making an agent needs less than listing them all: a member makes one and
  // becomes its manager.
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
            <AdministeredAgents />
          </>
        ) : (
          <LoadFailure
            error={counts.error}
            onRetry={() => void counts.refetch()}
          />
        )
      ) : (
        <AgentList counts={counts.data.counts} />
      )}
    </Page>
  );
}

/**
 * Whether the caller manages every agent there is: the two lists then hold the
 * same agents, and choosing between them chooses nothing. Told by the agents
 * in them before any search or filter; undefined until both are read.
 */
function useManagesAll(counts: CountAgentsResponse["counts"]) {
  const { client } = useWerft();
  const sameSize = counts.assigned === counts.all;
  const all = useInfiniteQuery({
    ...agentPagesQuery(client, "", LIST_READ, false, undefined, false),
    enabled: sameSize,
  });
  const assigned = useQuery(assignedAgentsQuery(client));
  if (!sameSize) return false;
  if (all.isPending || assigned.isPending) return undefined;
  if (all.data === undefined || assigned.data === undefined) return false;
  const ids = new Set(assigned.data.items.map((agent) => agent.id));
  // The list may have pages not read yet, so its length is the server's count.
  return (
    ids.size === counts.all &&
    all.data.pages.every((page) => page.items.every(({ id }) => ids.has(id)))
  );
}

function AgentList({
  counts,
}: {
  readonly counts: CountAgentsResponse["counts"];
}) {
  const [from, goTo] = useListFrom();
  const { t } = useI18n();
  const { client } = useWerft();
  const [chosen, setScope] = useState<"all" | "assigned" | "without_manager">(
    "all",
  );
  const managesAll = useManagesAll(counts);
  const scope = managesAll === true && chosen === "assigned" ? "all" : chosen;
  const [query, setQuery] = useState("");
  const q = useSearchTerm(query);
  // "" for every team.
  const [teamId, setTeamId] = useState("");
  const [noBudget, setNoBudget] = useState(false);
  const teams = useQuery(teamsQuery(client));
  const paged = scope !== "assigned";
  const pages = useInfiniteQuery({
    ...agentPagesQuery(
      client,
      q,
      LIST_READ,
      scope === "without_manager",
      teamId || undefined,
      noBudget,
    ),
    enabled: paged,
  });
  // A new tab or search opens on the first page.
  const toFirstPage = () => {
    if (from > 1) goTo(1, { replace: true });
  };
  const assigned = useQuery(assignedAgentsQuery(client));
  // The assigned list carries no summaries; the sessions, model and
  // settings come from the list API by id, as the "all" tab reads them.
  const ids = assigned.data?.items.map((agent) => agent.id) ?? [];
  const summaries = useQuery({
    ...agentSummariesQuery(client, ids),
    enabled: !paged && ids.length > 0,
  });
  const mine = administeredWithSummaries(
    assigned.data?.items,
    summaries.data?.items,
  );
  // The server stops at this many, so a full page may have left some out.
  const truncated =
    (assigned.data?.items.length ?? 0) >= ADMINISTERED_LIST_LIMIT;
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
    from,
    // The counts know no search, no team and no budget.
    total:
      q || teamId || noBudget
        ? undefined
        : scope === "without_manager"
          ? counts.without_manager
          : counts.all,
    stale: !paged,
    goTo,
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
    from,
    goTo,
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
  const canAssign = useHasPermission("agent.without_manager.assign");
  const setsAssistant = useHasPermission("workspace.manage");
  const assistant = useListedAssistant();
  const wholeList = scope === "all" && picked === null && query.trim() === "";
  // It stands before the first agent, on no page of the API's list.
  const heading = wholeList ? assistant : undefined;
  return (
    <div className="flex flex-col gap-4">
      {canAssign &&
      counts.without_manager > 0 &&
      scope !== "without_manager" ? (
        <Alert variant="amber" className="border-0">
          <AlertTitle>
            {t("agents.ownerless.alert", { count: counts.without_manager })}
          </AlertTitle>
          <AlertDescription>
            {t("agents.ownerless.alertText")}
            <span className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => pickScope("without_manager")}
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
      {/* The search and the pickers lead from the left; on a phone the search
          takes the first row and the tabs come last. */}
      <div
        data-slot="agents-toolbar"
        className="flex flex-wrap gap-2 max-sm:*:data-[slot=native-select-wrapper]:min-w-32 max-sm:*:data-[slot=native-select-wrapper]:flex-1"
      >
        <SearchInput
          wrapperClassName="max-w-none flex-none max-sm:w-full sm:w-60"
          ref={search}
          type="search"
          aria-label={t("agents.search")}
          placeholder={t("agents.search")}
          maxLength={SEARCH_MAX}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            toFirstPage();
          }}
        />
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
        {managesAll === false || scope !== "all" ? (
          <SegmentedControl
            aria-label={t("agents.tabs.label")}
            value={scope}
            onValueChange={(next) => pickScope(next as typeof scope)}
          >
            <SegmentedControlItem
              value="all"
              count={listedCount(counts, assistant)}
            >
              {t("agents.tabs.all")}
            </SegmentedControlItem>
            <SegmentedControlItem value="assigned" count={counts.assigned}>
              {t("agents.tabs.assigned")}
            </SegmentedControlItem>
            {counts.without_manager > 0 || scope === "without_manager" ? (
              <SegmentedControlItem
                value="without_manager"
                count={counts.without_manager}
              >
                {t("agents.tabs.ownerless")}
              </SegmentedControlItem>
            ) : null}
          </SegmentedControl>
        ) : null}
      </div>
      {/* Outside the lists, so switching category or state keeps the same
          live region and a screen reader hears each new count. */}
      <output className="sr-only">
        {(query.trim() === "" && picked === null) || shown === undefined
          ? ""
          : t("agents.shown", { count: shown })}
      </output>
      {paged ? (
        listedCount(counts, assistant) === 0 ? (
          <EmptyState
            title={t("agents.empty")}
            action={
              setsAssistant ? (
                <Button asChild variant="outline" size="sm">
                  <Link to="/agents/assistant">{t("assistant.settings")}</Link>
                </Button>
              ) : undefined
            }
          />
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
            <AgentsIn
              agents={listed.items}
              paged={isPaged(listed)}
              picked={picked}
              onClear={clear}
              assistant={listed.start === 1 ? heading : undefined}
            />
            <CursorListFailure list={pages} />
            <ListPagination
              list={listed}
              lead={heading === undefined ? 0 : 1}
            />
          </div>
        )
      ) : assigned.isPending || (ids.length > 0 && summaries.isPending) ? (
        <StatusScreen kind="loading" />
      ) : assigned.error ? (
        <LoadFailure
          error={assigned.error}
          onRetry={() => void assigned.refetch()}
        />
      ) : summaries.error ? (
        // A dash would claim no model or settings; say the read failed.
        <LoadFailure
          error={summaries.error}
          onRetry={() => void summaries.refetch()}
        />
      ) : assigned.data.items.length === 0 ? (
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
            <AgentsIn
              agents={listed.items}
              paged={isPaged(listed)}
              picked={picked}
              onClear={clear}
            />
            <ListPagination list={listed} />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The assigned agents in their order, each with its list item (and so its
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
  if (agent.status === "active" && published(agent)) return "active";
  if (agent.status !== "archived" && !published(agent)) return "draft";
  return "inactive";
}

/**
 * Name or slug, ignoring case, as the list API's `q` matches; for the
 * assigned list, which takes no query.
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
  paged,
  picked,
  onClear,
  assistant,
}: {
  /** Given at the start of the whole list, where the assistant stands first. */
  readonly assistant?: Assistant | null | undefined;
  /** The list after the search. */
  readonly agents: readonly AgentListItem[];
  readonly paged: boolean;
  /** What narrowed the list with no search term. */
  readonly picked: "budget" | "team" | null;
  readonly onClear: () => void;
}) {
  const { t } = useI18n();
  if (agents.length === 0 && !assistant) {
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
  return <AgentTable agents={agents} paged={paged} assistant={assistant} />;
}

/**
 * The page's agents, their 30-day cost last and its sum under it. A cost the
 * caller may not read is a dash, and the sum adds only the costs shown.
 */
function AgentTable({
  agents,
  paged,
  assistant,
}: {
  readonly assistant: Assistant | null | undefined;
  readonly agents: readonly AgentListItem[];
  readonly paged: boolean;
}) {
  const { t, locale } = useI18n();
  const costSum = t(paged ? "pagination.costSum" : "agents.costSum");
  const { client } = useWerft();
  const ids = [...(assistant ? [assistant] : []), ...agents].map(
    ({ id }) => id,
  );
  const costs = useQuery(usageAgentCostsQuery(client, ids));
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
  const shown = ids.flatMap((id) => micros.get(id) ?? []);
  const table = (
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
              {t("agents.column.settings")}
            </TableHead>
            <TableHead scope="col" variant="numeric">
              {t("agents.column.cost")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {assistant === undefined ? null : (
            <AssistantTableRow
              assistant={assistant}
              cost={assistant ? costOf(assistant.id) : <Dash />}
            />
          )}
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
                  lead={<AgentFace agent={agent} />}
                  summary={
                    <TableFacts
                      facts={[
                        <span
                          key="state"
                          className="inline-flex items-center gap-1.5 align-middle"
                        >
                          <AgentStateText agent={agent} />
                          <SlackActionMark agent={agent} />
                        </span>,
                        agent.managing_team_name,
                        now,
                      ]}
                    />
                  }
                >
                  <Link
                    to="/agents/$id"
                    params={{ id: agent.id }}
                    title={agent.name}
                    className={cn(
                      "font-medium text-foreground underline-offset-2 hover:underline",
                      TABLE_ROW_LINK,
                    )}
                  >
                    {agent.name}
                  </Link>
                </TableCell>
                <TableCell className="text-subtle-foreground">
                  {description || <Dash />}
                </TableCell>
                <TableCell variant="nowrap">
                  <span className="inline-flex items-center gap-2">
                    <AgentStateText agent={agent} />
                    <SlackActionMark agent={agent} />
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
        {/* A phone's rows have no cost, so it has no sum either. */}
        <TableFooter className="max-md:hidden!">
          <TableRow>
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell />
            <TableCell variant="numeric">{costSum}</TableCell>
            <TableCell variant="numeric">
              {costs.isPending ? null : (
                <TableSum>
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
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {table}
      <Text variant="meta" className="max-md:hidden">
        {t("agents.costOf")}
      </Text>
    </div>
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
