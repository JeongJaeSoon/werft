import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link as RouterLink, useSearch } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type {
  AgentListItem,
  ListAchievementCategoriesResponse,
  UsageAchievementsResponse,
} from "@werft-ai/contracts";
import { readOnceMore } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  costWithUnknownPrice,
  OPERATIONS_MESSAGES,
  shortSessionId,
} from "@werft-ai/react/components";
import {
  Badge,
  Card,
  EmptyState,
  FilterBar,
  Link,
  Page,
  Section,
  Skeleton,
  StatCard,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { Fragment, type ReactNode, useState } from "react";
import { agentsQuery, scopedKey } from "../api/queries.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { SummaryDot } from "../components/member-table.tsx";
import { ScreenTabs } from "../components/screen-tabs.tsx";
import { SelectFilter } from "../components/select-filter.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { OutcomeCosts } from "./achievement-outcomes.tsx";
import {
  ACHIEVEMENT_PERIODS,
  type AchievementPeriod,
  achievementPeriod,
  achievementsSearch,
  usageAchievementsQuery,
  useAchievementScope,
} from "./achievements-data.ts";
import {
  ACHIEVEMENT_STATE_STATUS,
  EstimatedCalls,
} from "./session-achievements.tsx";

type Recent = UsageAchievementsResponse["recent"][number];

// The design's section head is 28px, 36px from its title's top to the table;
// Section's is 32px.
const SECTION_HEAD_HEIGHT = "[&>div:first-child]:min-h-7";
// With a description line the head is taller than 28px, so the title would sit
// at the section's top; the design puts it 4px down, like the other two.
const SECTION_TITLE_INSET = "pt-1";

const STATE_LABEL = {
  auto: "achievements.state.counted",
  confirmed: "achievements.state.counted",
  needs_review: "achievements.state.needsReview",
  rejected: "achievements.state.rejected",
} as const;

// A stacked phone row's line under its first cell: the hidden cells it
// stands for, each after its column's name; an empty one ("—") is left out.
function phoneLine(cells: ReadonlyArray<readonly [string, string]>): ReactNode {
  return cells
    .filter(([, value]) => value !== "—")
    .map(([column, value], index) => (
      <Fragment key={column}>
        {index === 0 ? null : <SummaryDot />}
        {`${column} ${value}`}
      </Fragment>
    ));
}

/** The API's order, with the agents not published yet after the rest. */
function draftsLast(agents: readonly AgentListItem[]): AgentListItem[] {
  const draft = (agent: AgentListItem) => agent.activation === "draft";
  return [...agents.filter((agent) => !draft(agent)), ...agents.filter(draft)];
}

/** The figures and the rules they are counted by, which every member reads. */
export function AchievementTabs({
  current,
}: {
  readonly current: "/achievements" | "/achievements/rules";
}) {
  return (
    <ScreenTabs
      label="menu.achievements"
      current={current}
      tabs={[
        { to: "/achievements", label: "menu.achievements" },
        { to: "/achievements/rules", label: "menu.achievementRules" },
      ]}
    />
  );
}

export function AchievementsScreen() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const messages = OPERATIONS_MESSAGES[locale];
  const { format } = messages;
  // Validated again: the root route passes the raw query through.
  const address = achievementsSearch(useSearch({ strict: false }));
  const [period, setPeriod] = useState<AchievementPeriod>(
    address.period ?? "30",
  );
  const [agentId, setAgentId] = useState(address.agent_id ?? "");
  const [categoryId, setCategoryId] = useState("");
  const { since, until } = achievementPeriod(period);
  const scope = useAchievementScope()(agentId);
  const figures = useQuery({
    ...usageAchievementsQuery(client, {
      scope: scope ?? "me",
      since,
      until,
      ...(agentId ? { agent_id: agentId } : {}),
      ...(categoryId ? { category_id: categoryId } : {}),
    }),
    enabled: scope !== undefined,
    placeholderData: keepPreviousData,
    refetchInterval: readOnceMore(),
  });
  const agents = useQuery(agentsQuery(client));
  const categories = useQuery({
    queryKey: scopedKey(client, "achievement-categories"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/achievement-categories"),
      ) as Promise<ListAchievementCategoriesResponse>,
    retry: false,
  });
  const data = figures.data;
  // An older server also lists rows for the sessions the reader cannot see.
  const recent = data?.recent.filter((row) => !row.hidden) ?? [];
  const none =
    data !== undefined &&
    data.achievement_count + data.needs_review_count + data.rejected_count ===
      0;
  const value = (text: (data: UsageAchievementsResponse) => ReactNode) =>
    data ? (
      text(data)
    ) : (
      <Skeleton inline decorative width="4rem" height="1lh" />
    );
  // Nothing waits: no figure to act on.
  const countOrDash = (count: number) =>
    count === 0 ? "—" : format.count(count);
  // With no counted session the figure is all preview spend over preview
  // achievements: nothing the session count beside it could stand for.
  const perAchievement = (
    sessions: number,
    amount: string | null,
    text: (amount: string) => string,
  ) => (sessions === 0 || amount === null ? "—" : text(amount));
  const unpriced = data?.unknown_price?.call_count ?? 0;
  // A card has no room beside its amount: its note tells of the calls.
  const cardCost = (amount: string | number) =>
    unpriced > 0 && Number(amount) === 0
      ? messages.unknownPrice.noAmount
      : format.usd(amount);
  // The usage screen's cost card warns the same way: a partial sum must not
  // pass for the whole spend.
  const costNote = (note: ReactNode) => (
    <>
      {note}
      {unpriced > 0 ? (
        <span className="block">
          {messages.unknownPrice.calls(format.count(unpriced))}
        </span>
      ) : null}
      {data?.cost_complete === false ? (
        <span className="block">{messages.usageKpis.costIncomplete}</span>
      ) : null}
    </>
  );

  return (
    <Page
      title={t("menu.achievements")}
      description={t("achievements.description")}
    >
      <AchievementTabs current="/achievements" />

      <div data-slot="achievements-top" className="flex min-w-0 flex-col gap-4">
        <FilterBar>
          <SelectFilter
            label={t("achievements.filter.period")}
            value={period}
            onChange={(next) => setPeriod(next as AchievementPeriod)}
            options={ACHIEVEMENT_PERIODS.map((choice) => [
              choice,
              choice === "month"
                ? t("achievements.filter.month")
                : t("achievements.filter.days", { days: choice }),
            ])}
          />
          <SelectFilter
            label={t("achievements.filter.agent")}
            value={agentId}
            onChange={setAgentId}
            options={[
              ["", t("achievements.filter.allAgents")],
              ...draftsLast(agents.data?.items ?? []).map(
                (agent) => [agent.id, agent.name] as const,
              ),
            ]}
          />
          <SelectFilter
            label={t("achievements.filter.category")}
            value={categoryId}
            onChange={setCategoryId}
            options={[
              ["", t("achievements.filter.allCategories")],
              ...(categories.data?.items ?? []).map(
                (category) => [category.id, category.name] as const,
              ),
            ]}
          />
        </FilterBar>
        {figures.isError && !data ? (
          <Card className="py-0">
            <LoadFailure
              error={figures.error}
              onRetry={() => void figures.refetch()}
            />
          </Card>
        ) : none ? (
          <EmptyState title={t("achievements.empty")} />
        ) : (
          <div
            aria-busy={figures.isFetching || undefined}
            className="flex min-w-0 flex-col gap-[var(--werft-space-section)]"
          >
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4 md:gap-3">
              <StatCard
                label={t("achievements.counted")}
                value={value((d) => format.count(d.achievement_count))}
                description={
                  data &&
                  t("achievements.countedNote", {
                    waiting: format.count(data.needs_review_count),
                    rejected: format.count(data.rejected_count),
                  })
                }
              />
              <StatCard
                label={t("achievements.sessionCost")}
                value={value((d) => cardCost(d.cost_usd))}
                description={
                  data &&
                  costNote(
                    t("achievements.sessionCostNote", {
                      sessions: format.count(data.session_count),
                      earned: format.count(
                        data.sessions_with_achievement_count,
                      ),
                    }),
                  )
                }
              />
              <StatCard
                label={t("achievements.judgeCost")}
                value={value((d) => format.usd(d.judge_cost_usd))}
                description={
                  data && (
                    <>
                      {t("achievements.judgeCostNote", {
                        judgments: format.count(data.judgment_count),
                      })}
                      <EstimatedCalls count={data.judge_estimated_call_count} />
                    </>
                  )
                }
              />
              <StatCard
                label={t("achievements.perAchievement")}
                value={value((d) =>
                  perAchievement(
                    d.session_count,
                    d.cost_per_achievement_usd,
                    cardCost,
                  ),
                )}
                description={
                  data && data.session_count > 0 && data.achievement_count > 0
                    ? costNote(
                        t("achievements.perAchievementNote", {
                          usd: cardCost(
                            (Number(data.cost_usd) +
                              Number(data.judge_cost_usd)) /
                              data.achievement_count,
                          ),
                        }),
                      )
                    : undefined
                }
              />
            </div>
            {data ? (
              <>
                <div className="grid grid-cols-1 gap-[var(--werft-space-section)] lg:grid-cols-2">
                  <Section
                    title={t("achievements.byRule")}
                    className={SECTION_HEAD_HEIGHT}
                  >
                    {data.by_rule.length === 0 ? (
                      <EmptyState title={t("achievements.empty")} />
                    ) : (
                      <TableContainer label={t("achievements.byRule")} framed>
                        <Table stackOnPhone>
                          <TableHeader>
                            <TableRow>
                              <TableHead scope="col">
                                {t("achievements.column.rule")}
                              </TableHead>
                              <TableHead scope="col">
                                {t("achievements.column.category")}
                              </TableHead>
                              <TableHead scope="col" variant="numeric">
                                {t("achievements.column.achievements")}
                              </TableHead>
                              <TableHead scope="col" variant="numeric">
                                {t("achievements.column.waiting")}
                              </TableHead>
                              <TableHead scope="col" aria-hidden="true" />
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {data.by_rule.map((rule) => (
                              <TableRow key={rule.id}>
                                <TableCell
                                  summary={phoneLine([
                                    [
                                      t("achievements.column.category"),
                                      rule.category_name,
                                    ],
                                    [
                                      t("achievements.column.achievements"),
                                      format.count(rule.achievement_count),
                                    ],
                                    [
                                      t("achievements.column.waiting"),
                                      countOrDash(rule.needs_review_count),
                                    ],
                                  ])}
                                >
                                  {rule.title}{" "}
                                  <Text as="span" variant="meta">
                                    {t("achievements.version", {
                                      version: rule.version,
                                    })}
                                  </Text>
                                </TableCell>
                                <TableCell>{rule.category_name}</TableCell>
                                <TableCell variant="numeric">
                                  {format.count(rule.achievement_count)}
                                </TableCell>
                                <TableCell variant="numeric">
                                  {countOrDash(rule.needs_review_count)}
                                </TableCell>
                                <TableCell aria-hidden="true" />
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </TableContainer>
                    )}
                  </Section>
                  <Section
                    title={t("achievements.byAgent")}
                    className={SECTION_HEAD_HEIGHT}
                  >
                    {data.by_agent.length === 0 ? (
                      <EmptyState title={t("achievements.empty")} />
                    ) : (
                      <TableContainer label={t("achievements.byAgent")} framed>
                        <Table stackOnPhone>
                          <TableHeader>
                            <TableRow>
                              <TableHead scope="col">
                                {t("achievements.column.agent")}
                              </TableHead>
                              <TableHead scope="col" variant="numeric">
                                {t("achievements.column.achievements")}
                              </TableHead>
                              <TableHead scope="col" variant="numeric">
                                {t("achievements.column.sessions")}
                              </TableHead>
                              <TableHead scope="col" variant="numeric">
                                {t("achievements.column.sessionCost")}
                              </TableHead>
                              <TableHead scope="col" variant="numeric">
                                {t("achievements.column.perAchievement")}
                              </TableHead>
                              <TableHead scope="col" aria-hidden="true" />
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {data.by_agent.map((agent) => {
                              const cost = (amount: string) =>
                                costWithUnknownPrice(
                                  messages,
                                  amount,
                                  agent.unknown_price?.call_count ?? 0,
                                );
                              const each = perAchievement(
                                agent.session_count,
                                agent.cost_per_achievement_usd,
                                cost,
                              );
                              return (
                                <TableRow
                                  key={
                                    agent.id ??
                                    (agent.agent_hidden ? "hidden" : "")
                                  }
                                >
                                  <TableCell
                                    summary={phoneLine([
                                      [
                                        t("achievements.column.achievements"),
                                        format.count(agent.achievement_count),
                                      ],
                                      [
                                        t("achievements.column.perAchievement"),
                                        each,
                                      ],
                                    ])}
                                  >
                                    {agent.name ??
                                      messages.usageCostTable[
                                        agent.agent_hidden
                                          ? "hiddenAgent"
                                          : "noAgent"
                                      ]}
                                  </TableCell>
                                  <TableCell variant="numeric">
                                    {format.count(agent.achievement_count)}
                                  </TableCell>
                                  <TableCell variant="numeric">
                                    {format.count(agent.session_count)}
                                  </TableCell>
                                  <TableCell variant="numeric">
                                    {cost(agent.cost_usd)}
                                  </TableCell>
                                  <TableCell variant="numeric">
                                    {each}
                                  </TableCell>
                                  <TableCell aria-hidden="true" />
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                      </TableContainer>
                    )}
                  </Section>
                </div>
                <Section
                  title={t("achievements.recent")}
                  className={SECTION_TITLE_INSET}
                  description={
                    <span className="mt-1 block leading-5">
                      {t("achievements.recentNote")}
                    </span>
                  }
                >
                  {recent.length === 0 ? (
                    <EmptyState title={t("achievements.empty")} />
                  ) : (
                    <TableContainer label={t("achievements.recent")} framed>
                      <Table stackOnPhone>
                        <TableHeader>
                          <TableRow>
                            <TableHead scope="col" variant="nowrap">
                              {t("achievements.column.at")}
                            </TableHead>
                            <TableHead scope="col">
                              {t("achievements.column.agent")}
                            </TableHead>
                            <TableHead scope="col">
                              {t("achievements.column.session")}
                            </TableHead>
                            <TableHead scope="col">
                              {t("achievements.column.rule")}
                            </TableHead>
                            <TableHead scope="col" variant="nowrap">
                              {t("achievements.column.judge")}
                            </TableHead>
                            <TableHead scope="col" variant="nowrap">
                              {t("achievements.column.state")}
                            </TableHead>
                            <TableHead scope="col">
                              {t("achievements.column.evidence")}
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {recent.map((row) => (
                            <RecentRow key={row.id} row={row} />
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  )}
                </Section>
              </>
            ) : null}
          </div>
        )}
      </div>
      {/* Its API takes no category, so a chosen one would not narrow it. */}
      {categoryId === "" ? (
        <OutcomeCosts
          scope={scope === "installation" ? scope : "me"}
          since={since}
          until={until}
          agentId={agentId || undefined}
          hideWhenNone={none}
        />
      ) : null}
    </Page>
  );
}

function RecentRow({ row }: { readonly row: Recent }) {
  const { t, locale } = useI18n();
  const status = (
    <StatusText status={ACHIEVEMENT_STATE_STATUS[row.review_state]}>
      {t(STATE_LABEL[row.review_state])}
    </StatusText>
  );
  const github =
    row.evidence_kind === "github_pull_request" ||
    row.evidence_kind === "github_review";
  const agent =
    row.agent_name ??
    OPERATIONS_MESSAGES[locale].usageCostTable[
      row.agent_hidden ? "hiddenAgent" : "noAgent"
    ];
  const evidence = (
    <>
      {github ? (
        <Link href={row.link} target="_blank" rel="noreferrer" variant="table">
          {row.title}
        </Link>
      ) : (
        (row.title ?? t("session.outputs.withheld.name"))
      )}
      <FileChanges changes={row.file_changes} />
    </>
  );
  return (
    <TableRow>
      <TableCell
        variant="nowrap"
        summary={
          <TableFacts
            facts={[
              <Fragment key="state">{status}</Fragment>,
              agent,
              <SessionName key="session" row={row} />,
              row.rule_title,
              <Fragment key="evidence">{evidence}</Fragment>,
            ]}
          />
        }
      >
        <TableTime value={row.created_at} locale={locale} dateAlone />
      </TableCell>
      <TableCell>{agent}</TableCell>
      <TableCell>
        <SessionName row={row} />
      </TableCell>
      <TableCell>{row.rule_title}</TableCell>
      <TableCell variant="nowrap">
        <Badge>
          {row.judge === "luna"
            ? t("achievements.judge.luna")
            : t("achievements.judge.always")}
        </Badge>
      </TableCell>
      <TableCell variant="nowrap">{status}</TableCell>
      <TableCell className="text-subtle-foreground">{evidence}</TableCell>
    </TableRow>
  );
}

function SessionName({ row }: { readonly row: Recent }) {
  return (
    <Link asChild variant="table">
      <RouterLink
        to="/sessions/$id"
        params={{ id: row.session_id }}
        search={{ tab: "outputs" }}
      >
        {row.session_title || shortSessionId(row.session_id)}
      </RouterLink>
    </Link>
  );
}

// Null for a pull request not merged or not recorded, absent from an older
// api: nothing either way. Three zeros are a merge of no files, shown.
function FileChanges({
  changes,
}: {
  readonly changes: Recent["file_changes"];
}) {
  const { locale } = useI18n();
  if (changes === null || changes === undefined) return null;
  const { usageOutcomes, format } = OPERATIONS_MESSAGES[locale];
  return (
    <Text as="span" className="text-subtle-foreground">
      {" · "}
      {usageOutcomes.fileChanges(
        format.count(changes.added),
        format.count(changes.modified),
        format.count(changes.removed),
        null,
      )}
    </Text>
  );
}
