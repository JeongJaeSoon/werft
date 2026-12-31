import { useQueries, useQuery } from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import type {
  ListSlackAppApprovalsResponse,
  SlackAppApproval,
  SlackAppApprovalState,
  SlackMissingFeature,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  Button,
  Code,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  FilterBar,
  formatTableDateTime,
  Meter,
  MoreLink,
  NativeSelect,
  NativeSelectOption,
  Page,
  RefusalNote,
  RowAction,
  RowList,
  SearchInput,
  Section,
  SettingRow,
  StatusDot,
  type StatusDotStatus,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { ExternalLink } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { agentQuery } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { Dash } from "../components/agent-columns.tsx";
import {
  ListPagination,
  rowOrLastPage,
  useListFrom,
  usePerPage,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import {
  SLACK_APPROVALS_PATH,
  SlackApprovalBanner,
  slackApprovalsLeft,
  slackApprovalsQuery,
  slackFeatureName,
  slackFeatureNames,
  useSlackApprovalStart,
  useSlackApprovals,
} from "../components/slack-approvals.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { dialogOf, useOpened } from "../components/window-steps.tsx";
import { knownCodeLabel, useI18n } from "../i18n/i18n.tsx";
import { slackFailure } from "./agent-detail/slack/shared.ts";
import { AgentTabs } from "./agents.tsx";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The agent whose app was approved just before this screen opened. */
    readonly slackApproved?: string;
  }
}

const STATES = [
  "left",
  "needs_approval",
  "unfinished",
  "approved",
  "all",
] as const;
type StateFilter = (typeof STATES)[number];

export interface SlackAppApprovalsSearch {
  /** Absent for the apps left. */
  readonly state?: StateFilter;
  readonly feature?: string;
}

export function slackAppApprovalsSearch(
  search: Record<string, unknown>,
): SlackAppApprovalsSearch {
  const state = STATES.find((one) => one === search.state);
  return {
    ...(state ? { state } : {}),
    // Held against the features some app waits for once those are read.
    ...(search.feature ? { feature: String(search.feature) } : {}),
  };
}

/** The API's page. As many apps or fewer are all shown, with nothing to narrow them. */
const PAGE_SIZE = 12;

const STATE_DOT = {
  needs_approval: "wait",
  unfinished: "wait",
  approved: "done",
} as const satisfies Record<SlackAppApprovalState, StatusDotStatus>;

/**
 * The agents page's tab for approving agents' Slack apps one after another:
 * each button leads to Slack, and Slack leads back here to the next app.
 */
export function SlackAppApprovalsScreen() {
  const { t } = useI18n();
  const { access, everywhere, read } = useSlackApprovals();
  if (access === "pending") return <StatusScreen kind="loading" />;
  if (access === "none") return <StatusScreen kind="not-found" />;
  return (
    <Page
      title={t("menu.agents")}
      description={t(
        everywhere
          ? "slackApprovals.description"
          : "slackApprovals.descriptionOwn",
      )}
    >
      <AgentTabs current={SLACK_APPROVALS_PATH} />
      {read.isError ? (
        <LoadFailure
          error={read.error}
          kept={read.data !== undefined}
          onRetry={() => void read.refetch()}
        />
      ) : null}
      {read.data ? (
        <Approvals all={read.data} />
      ) : read.isPending ? (
        <StatusScreen kind="loading" />
      ) : null}
    </Page>
  );
}

function Approvals({ all }: { readonly all: ListSlackAppApprovalsResponse }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const { start, held } = useSlackApprovalStart("approvals");
  const justApproved = useLocation({
    select: (location) => location.state.slackApproved,
  });
  const finished = useQuery({
    ...agentQuery(client, justApproved ?? ""),
    enabled: justApproved !== undefined,
  }).data?.agent.name;

  const left = slackApprovalsLeft(all);
  if (left === 0 && justApproved === undefined)
    return <EmptyState title={t("slackApprovals.none")} />;

  const total = left + all.counts.approved;
  const long = total > PAGE_SIZE;
  const blocked = left > 0 && all.config_token !== "active";
  // One main button on the screen: the bar's, else the next app's own.
  const bar =
    left > 0 && !blocked && (long || justApproved !== undefined)
      ? all.next
      : null;
  const next = t("slackApprovals.next", { agent: bar?.agent.name ?? "" });
  const progress = t("slackApprovals.progress", {
    total,
    done: all.counts.approved,
  });
  const resume = all.last_approved
    ? t(
        all.last_approved.by
          ? "slackApprovals.resumeBy"
          : "slackApprovals.resume",
        {
          when: formatTableDateTime(all.last_approved.at, locale, {
            now: Date.now(),
            inSentence: true,
          }),
          person: all.last_approved.by?.display_name ?? "",
          count: left,
        },
      )
    : t("slackApprovals.start", { count: left });

  const rows = {
    held: held || blocked,
    primary: bar || blocked ? undefined : all.next?.agent.id,
    onApprove: (agentId: string) => start.mutate(agentId),
  };
  const apps = (
    <Section
      title={t("slackApprovals.apps")}
      // With none left, the line above and each app's own state say it.
      actions={
        bar || left === 0 ? undefined : <Text variant="sub">{progress}</Text>
      }
    >
      {long ? (
        <FilteredApps all={all} rows={rows} />
      ) : (
        <AppTable items={all.items} {...rows} />
      )}
    </Section>
  );
  const why =
    left > 0 ? (
      <Section
        title={t("slackApprovals.why")}
        description={t("slackApprovals.whyHint")}
      >
        <FeatureRows features={all.missing_features} />
      </Section>
    ) : null;

  return (
    <>
      {blocked ? (
        <TokenBanner unset={all.config_token === "unset"} />
      ) : left === 0 ? (
        <SlackApprovalBanner status="done">
          {t("slackApprovals.allDone")}
        </SlackApprovalBanner>
      ) : null}
      {bar ? (
        <section
          aria-label={progress}
          className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-card border bg-card p-4"
        >
          <div className="flex min-w-0 flex-1 basis-105 flex-col">
            <Text weight="medium">{progress}</Text>
            <Meter
              className="my-2 w-full max-w-105"
              label={progress}
              value={all.counts.approved}
              max={total}
            />
            {finished === undefined ? (
              <Text variant="sub">{resume}</Text>
            ) : (
              <span className="flex items-center gap-1.5">
                <StatusDot status="done" />
                <Text as="span" variant="sub" className="min-w-0 wrap-anywhere">
                  {t("slackApprovals.back", { agent: finished, count: left })}
                </Text>
              </span>
            )}
            {long ? (
              <Text variant="meta" className="mt-1">
                {t("slackApprovals.pause")}
              </Text>
            ) : null}
          </div>
          <Button
            type="button"
            once={true}
            disabled={held}
            className="max-w-full md:max-w-90"
            title={next}
            onClick={() => start.mutate(bar.agent.id)}
          >
            <span className="min-w-0 truncate">{next}</span>
            <ExternalLink aria-hidden="true" />
          </Button>
        </section>
      ) : null}
      {start.error ? (
        <RefusalNote>{slackFailure(start.error, t)}</RefusalNote>
      ) : null}
      {long ? apps : why}
      {long ? why : apps}
      {left > 0 ? (
        <div>
          <Text weight="medium">{t("slackApprovals.adminOnly")}</Text>
          <Text variant="sub">{t("slackApprovals.adminOnlyHint")}</Text>
        </div>
      ) : null}
    </>
  );
}

/** No approval can start without the token that makes Slack apps. */
function TokenBanner({ unset }: { readonly unset: boolean }) {
  const { t } = useI18n();
  const manageWorkspace = useHasPermission("workspace.manage");
  return (
    <SlackApprovalBanner
      status="failed"
      label={t(unset ? "workspace.tokenUnset" : "workspace.tokenNeedsReentry")}
      actions={
        manageWorkspace ? (
          <Button asChild size="sm">
            <Link to="/settings/workspace/integrations/slack">
              {t("slackApprovals.token.fix")}
            </Link>
          </Button>
        ) : null
      }
    >
      {t(
        unset
          ? "slackApprovals.token.unset"
          : "slackApprovals.token.needs_reentry",
      )}
      {manageWorkspace ? null : ` ${t("slackApprovals.token.askAdmin")}`}
    </SlackApprovalBanner>
  );
}

/** Each feature that is off, what happens until it is approved, and its scopes. */
function FeatureRows({
  features,
}: {
  readonly features: readonly (SlackMissingFeature & {
    readonly apps?: number;
  })[];
}) {
  const { t } = useI18n();
  return (
    <RowList variant="joined">
      {features.map(({ feature, scopes, apps }) => (
        <SettingRow
          key={feature}
          // Scope names are long: on a phone they go under the text.
          className="max-md:*:last:[grid-area:3/1] max-md:*:last:justify-start"
          title={slackFeatureName(t, feature)}
          description={knownCodeLabel(t, "slackApprovals.featureHint", feature)}
          actions={
            <>
              {apps === undefined ? null : (
                <Text as="span" variant="sub">
                  {t("slackApprovals.usedBy", { count: apps })}
                </Text>
              )}
              <Code>{scopes.join(", ")}</Code>
            </>
          }
        />
      ))}
    </RowList>
  );
}

interface RowProps {
  /** No approval can start now. */
  readonly held: boolean;
  /** The agent whose button is the screen's main one. */
  readonly primary: string | undefined;
  readonly onApprove: (agentId: string) => void;
}

/** More apps than one page: found by name, state or feature, a page at a time. */
function FilteredApps({
  all,
  rows,
}: {
  readonly all: ListSlackAppApprovalsResponse;
  readonly rows: RowProps;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const navigate = useNavigate();
  const search = useSearch({ from: "/authed/agents/slack-approvals" });
  const [query, setQuery] = useState("");
  const q = useSearchTerm(query);
  const left = slackApprovalsLeft(all);
  const counts: Record<StateFilter, number> = {
    left,
    ...all.counts,
    all: left + all.counts.approved,
  };
  const state = search.state ?? (left > 0 ? "left" : "all");
  // A feature no app waits for any more narrows nothing.
  const feature = all.missing_features.find(
    (one) => one.feature === search.feature,
  )?.feature;
  const [from, goTo] = useListFrom();
  const perPage = usePerPage();
  // The API's pages that hold the rows asked for.
  const firstRead = Math.floor((from - 1) / PAGE_SIZE) + 1;
  const lastRead = Math.floor((from + perPage - 2) / PAGE_SIZE) + 1;
  const reads = useQueries({
    queries: Array.from({ length: lastRead - firstRead + 1 }, (_, index) =>
      slackApprovalsQuery(client, workspaceId, {
        ...(q ? { q } : {}),
        ...(state === "all" ? {} : { state }),
        ...(feature ? { feature } : {}),
        page: firstRead + index,
      }),
    ),
  });
  const narrow = (next: SlackAppApprovalsSearch) =>
    void navigate({ to: SLACK_APPROVALS_PATH, search: next, replace: true });
  const read = reads.every((one) => one.data);
  const failure = reads.find((one) => one.isError)?.error;
  const total = reads[0]?.data?.total ?? 0;
  const start = rowOrLastPage(from, total, perPage);
  const past = read && start < from;
  useEffect(() => {
    if (past) goTo(start, { replace: true });
  }, [past, start, goTo]);
  const skipped = from - 1 - (firstRead - 1) * PAGE_SIZE;
  const items = reads
    .flatMap((one) => one.data?.items ?? [])
    .slice(skipped, skipped + perPage);
  // useQueries gives a new key a new observer, which has no previous data for
  // placeholderData to keep, so the last list read is held here. A failed read
  // drops it: its rows would pass for the answer to the new filter.
  const last = useRef<{ items: typeof items; total: number; start: number }>(
    undefined,
  );
  const fresh = read ? { items, total, start: from } : undefined;
  useEffect(() => {
    // An empty one is not held: it would say no app was found while one is
    // looked for.
    if (fresh) last.current = fresh.items.length > 0 ? fresh : undefined;
    else if (failure) last.current = undefined;
  });
  const shown = fresh ?? (failure ? undefined : last.current);
  const busy = !read && shown !== undefined;
  const other =
    state === "left" && all.counts.approved > 0
      ? ("approved" as const)
      : state === "approved" && left > 0
        ? ("left" as const)
        : null;
  const filters: SlackAppApprovalsSearch = {
    ...(search.state ? { state: search.state } : {}),
    ...(search.feature ? { feature: search.feature } : {}),
  };
  return (
    <div className="flex flex-col gap-4">
      <FilterBar>
        <SearchInput
          type="search"
          aria-label={t("slackApprovals.search")}
          placeholder={t("slackApprovals.search")}
          maxLength={SEARCH_MAX}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (from > 1) narrow(filters);
          }}
        />
        <NativeSelect
          aria-label={t("slackApprovals.filterState")}
          value={state}
          onChange={(event) =>
            narrow({ ...filters, state: event.target.value as StateFilter })
          }
        >
          {STATES.filter((one) => counts[one] > 0 || one === state).map(
            (one) => (
              <NativeSelectOption key={one} value={one}>
                {`${t(`slackApprovals.state.${one}`)} ${counts[one]}`}
              </NativeSelectOption>
            ),
          )}
        </NativeSelect>
        <NativeSelect
          aria-label={t("slackApprovals.filterFeature")}
          value={feature ?? ""}
          onChange={(event) => {
            const { feature: _, ...rest } = filters;
            narrow(
              event.target.value
                ? { ...rest, feature: event.target.value }
                : rest,
            );
          }}
        >
          <NativeSelectOption value="">
            {t("slackApprovals.allFeatures")}
          </NativeSelectOption>
          {all.missing_features.map((one) => (
            <NativeSelectOption key={one.feature} value={one.feature}>
              {slackFeatureName(t, one.feature)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </FilterBar>
      {failure ? (
        <LoadFailure
          error={failure}
          kept={read}
          onRetry={() => {
            for (const one of reads) if (one.isError) void one.refetch();
          }}
        />
      ) : null}
      {shown ? (
        <div
          aria-busy={busy}
          className="flex flex-col gap-4 transition-opacity aria-busy:opacity-60 aria-busy:delay-150"
        >
          {shown.items.length > 0 ? (
            <AppTable items={shown.items} {...rows} />
          ) : (
            <EmptyState size="sm" title={t("slackApprovals.noMatch")} />
          )}
          <ListPagination
            list={{
              ...shown,
              hasNext: shown.total >= shown.start + perPage,
              perPage,
              busy,
              // Held rows may offer the page already asked for.
              goTo: (next) => {
                if (next !== from) goTo(next);
              },
            }}
          />
        </div>
      ) : failure ? null : (
        <StatusScreen kind="loading" />
      )}
      {other ? (
        <MoreLink asChild size="control" arrow className="self-start">
          <Link to={SLACK_APPROVALS_PATH} search={{ state: other }}>
            {other === "approved"
              ? t("slackApprovals.showApproved", {
                  count: all.counts.approved,
                })
              : t("slackApprovals.showLeft", { count: left })}
          </Link>
        </MoreLink>
      ) : null}
    </div>
  );
}

function AppTable({
  items,
  held,
  primary,
  onApprove,
}: RowProps & { readonly items: readonly SlackAppApproval[] }) {
  const { t, locale } = useI18n();
  const opened = useOpened("off");
  const detail = items.find((app) => app.slack_app_id === opened.id);
  const now = Date.now();
  const last = (app: SlackAppApproval) => {
    const started = app.state === "unfinished";
    const step = started ? app.last_started : app.last_approved;
    if (!step) return null;
    const when = formatTableDateTime(step.at, locale, { now });
    const person = step.by?.display_name;
    if (person === undefined)
      return started ? t("slackApprovals.started", { when }) : when;
    return t(
      started ? "slackApprovals.startedBy" : "slackApprovals.approvedBy",
      { when, person },
    );
  };
  const off = (app: SlackAppApproval) => {
    if (app.missing_features.length === 0) return null;
    const features = slackFeatureNames(t, app.missing_features);
    return (
      <TextLink asChild variant="table" className="font-normal text-foreground">
        <button
          type="button"
          className="max-w-full cursor-pointer truncate text-left align-middle"
          aria-label={t("slackApprovals.showOff", {
            agent: app.agent.name,
            features,
          })}
          onClick={() => opened.show(app.slack_app_id)}
        >
          {features}
        </button>
      </TextLink>
    );
  };
  const status = (app: SlackAppApproval) => (
    <StatusText status={STATE_DOT[app.state]}>
      {t(`slackApprovals.state.${app.state}`)}
    </StatusText>
  );
  // With nothing off in any row the column would be all dashes.
  const anyOff = items.some((app) => app.missing_features.length > 0);
  return (
    <TableContainer label={t("slackApprovals.apps")} framed>
      <Table stackOnPhone={true}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={1}>
              {t("slackApprovals.column.app")}
            </TableHead>
            {/* Never gives way: a cut status does not say what to do. */}
            <TableHead scope="col" variant="nowrap" ratio={0}>
              {t("slackApprovals.column.status")}
            </TableHead>
            {anyOff ? (
              <TableHead scope="col" ratio={3}>
                {t("slackApprovals.column.off")}
              </TableHead>
            ) : null}
            <TableHead scope="col" ratio={1}>
              {t("slackApprovals.column.team")}
            </TableHead>
            <TableHead scope="col" variant="nowrap" ratio={1}>
              {t("slackApprovals.column.last")}
            </TableHead>
            <TableHead scope="col" variant="actions">
              <span className="sr-only">{t("slackApprovals.approve")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((app) => {
            const action = t(
              app.state === "unfinished"
                ? "slackApprovals.approveAgain"
                : "slackApprovals.approve",
            );
            return (
              <TableRow key={app.slack_app_id}>
                <TableCell
                  lead={<AgentFace agent={app.agent} />}
                  summary={
                    <TableFacts
                      facts={[
                        <Fragment key="state">{status(app)}</Fragment>,
                        app.state === "needs_approval"
                          ? slackFeatureNames(t, app.missing_features)
                          : last(app),
                        app.team_name,
                      ]}
                    />
                  }
                >
                  <TextLink asChild variant="table" className="text-foreground">
                    <Link
                      to="/agents/$id"
                      params={{ id: app.agent.id }}
                      search={{ tab: "slack" }}
                      title={app.agent.name}
                    >
                      {app.agent.name}
                    </Link>
                  </TextLink>
                </TableCell>
                <TableCell variant="nowrap">{status(app)}</TableCell>
                {anyOff ? <TableCell>{off(app) ?? <Dash />}</TableCell> : null}
                <TableCell>{app.team_name ?? <Dash />}</TableCell>
                <TableCell variant="nowrap" className="text-subtle-foreground">
                  {last(app) ?? <Dash />}
                </TableCell>
                <TableCell variant="actions" keepOnPhone={true}>
                  {app.state === "approved" ? null : (
                    <RowAction
                      variant={app.agent.id === primary ? "default" : "outline"}
                      disabled={held}
                      aria-label={`${action}: ${app.agent.name}`}
                      onClick={() => onApprove(app.agent.id)}
                    >
                      {/* A phone's page name says where, so its button is short. */}
                      <span className="max-md:hidden">{action}</span>
                      <span className="md:hidden">
                        {t("slackApprovals.approveShort")}
                      </span>
                      <ExternalLink aria-hidden="true" />
                    </RowAction>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {detail ? (
        <Dialog {...dialogOf(opened, detail.slack_app_id)}>
          <DialogContent
            phone="page"
            backLabel={t("common.close")}
            aria-describedby={undefined}
            className="sm:max-w-160"
          >
            <DialogHeader>
              <DialogTitle>
                {t("slackApprovals.offTitle", { agent: detail.agent.name })}
              </DialogTitle>
            </DialogHeader>
            <FeatureRows features={detail.missing_features} />
            <DialogFooter closeOnly>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {t("common.close")}
                </Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </TableContainer>
  );
}
