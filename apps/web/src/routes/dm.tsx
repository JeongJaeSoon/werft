import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  Link as RouterLink,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type { AgentListItem, ListDmTopicsResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  cn,
  EmptyState,
  formatRelativeTime,
  Heading,
  Link,
  Page,
  Skeleton,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { ChevronLeft, Plus } from "lucide-react";
import { type ReactNode, useId } from "react";
import { agentsQuery, scopedKey } from "../api/queries.ts";
import { AgentAvatar } from "../components/agent-avatar.tsx";
import { BudgetZeroBanner } from "../components/budget-zero.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { DmComposer } from "./dm-composer.tsx";
import {
  dmOn,
  refetchWhileOpen,
  rolloutOn,
  TOPIC_STATUS,
  topicStatus,
  topicTitle,
} from "./dm-state.ts";
import { DmTopicPane } from "./dm-topic.tsx";

export interface DmSearch {
  readonly topic?: string;
  /** A new topic, written before it exists. */
  readonly new?: true;
}

export function dmSearch(search: Record<string, unknown>): DmSearch {
  if (typeof search.topic === "string" && search.topic !== "") {
    return { topic: search.topic };
  }
  return search.new === true || search.new === 1 || search.new === "1"
    ? { new: true }
    : {};
}

/** One agent's topics, and the topic the address names. */
export function DmAgentScreen() {
  const { agentId } = useParams({ from: "/authed/dm/$agentId" });
  const search = useSearch({ from: "/authed/dm/$agentId" });
  return (
    <DmLayout
      agentId={agentId}
      topicId={search.topic ?? null}
      fresh={search.new === true}
    />
  );
}

/**
 * Agents, an agent's topics and one topic's messages side by side; below
 * lg one at a time, the deepest one chosen, with a way back up.
 */
function DmLayout({
  agentId,
  topicId,
  fresh,
}: {
  readonly agentId: string | null;
  readonly topicId: string | null;
  readonly fresh: boolean;
}) {
  const { t } = useI18n();
  const agents = useAgents();
  const agent =
    agentId === null
      ? null
      : (agents.data?.items.find((item) => item.id === agentId) ?? null);
  // Not among the agents the caller sees: deleted, or never theirs to see.
  const missing = agentId !== null && agents.isSuccess && agent === null;
  const shown =
    topicId !== null || fresh
      ? "topic"
      : agentId !== null
        ? "topics"
        : "agents";
  return (
    <Page title={t("dm.title")} description={t("dm.description")}>
      <BudgetZeroBanner agent={agent} />
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,15rem)_minmax(0,20rem)_minmax(0,1fr)]">
        <Pane
          title={t("dm.agents.title")}
          className={shown === "agents" ? undefined : "hidden lg:flex"}
        >
          <AgentList agents={agents} current={agentId} />
        </Pane>
        <Pane
          title={t("dm.topics.title")}
          back={
            agentId === null ? null : <BackLink to="agents" agentId={agentId} />
          }
          className={shown === "topics" ? undefined : "hidden lg:flex"}
        >
          {agentId === null ? (
            <EmptyState size="sm" title={t("dm.agents.pick")} />
          ) : missing ? (
            <NotFound
              title={t("dm.notFound.agentTitle")}
              body={t("dm.notFound.agentBody")}
            />
          ) : (
            <TopicList agentId={agentId} current={topicId} />
          )}
        </Pane>
        <Pane
          title={t("dm.messages.title")}
          back={
            agentId === null ? null : <BackLink to="topics" agentId={agentId} />
          }
          className={shown === "topic" ? undefined : "hidden lg:flex"}
        >
          {agentId !== null && topicId === null && fresh && !missing ? (
            <NewTopic
              key={agentId}
              agentId={agentId}
              off={!dmOn(agent ?? undefined)}
              budgetZero={Boolean(agent?.awaiting_budget)}
            />
          ) : agentId === null || topicId === null || missing ? (
            <EmptyState
              size="sm"
              title={t(agentId === null ? "dm.agents.pick" : "dm.topics.pick")}
            />
          ) : (
            // Drafts live in dm-composer's store by agent and topic; the key
            // only lets the pane's own local state start afresh per topic.
            <DmTopicPane
              key={`${agentId}/${topicId}`}
              agentId={agentId}
              topicId={topicId}
              agentName={agent?.name ?? null}
              budgetZero={Boolean(agent?.awaiting_budget)}
            />
          )}
        </Pane>
      </div>
    </Page>
  );
}

function Pane({
  title,
  back = null,
  className,
  children,
}: {
  readonly title: string;
  readonly back?: ReactNode;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-card border bg-card p-3",
        className,
      )}
    >
      {back ? <div className="lg:hidden">{back}</div> : null}
      <Heading id={id} level={2}>
        {title}
      </Heading>
      {children}
    </section>
  );
}

function BackLink({
  to,
  agentId,
}: {
  readonly to: "agents" | "topics";
  readonly agentId: string;
}) {
  const { t } = useI18n();
  const className =
    "inline-flex items-center gap-1 text-control text-muted-foreground hover:text-foreground";
  const content = (
    <>
      <ChevronLeft aria-hidden="true" className="size-4" strokeWidth={1.5} />
      {t(to === "agents" ? "dm.back.agents" : "dm.back.topics")}
    </>
  );
  return to === "agents" ? (
    <RouterLink to="/dm" className={className}>
      {content}
    </RouterLink>
  ) : (
    <RouterLink
      to="/dm/$agentId"
      params={{ agentId }}
      activeOptions={{ includeSearch: true, exact: true }}
      className={className}
    >
      {content}
    </RouterLink>
  );
}

function NotFound({
  title,
  body,
}: {
  readonly title: string;
  readonly body: string;
}) {
  return (
    <div data-status="not-found" className="flex flex-col gap-1">
      <Text weight="medium">{title}</Text>
      <Text variant="sub">{body}</Text>
    </div>
  );
}

function Loading() {
  const { t } = useI18n();
  return <Skeleton lines={3} label={t("status.loading.title")} />;
}

const ROW =
  "flex min-w-0 items-start gap-3 rounded-control px-2 py-2 text-control hover:bg-hover aria-[current=page]:bg-secondary";

function AgentList({
  agents,
  current,
}: {
  readonly agents: ReturnType<typeof useAgents>;
  readonly current: string | null;
}) {
  const { t } = useI18n();
  if (agents.isPending) return <Loading />;
  if (agents.isError) {
    return (
      <LoadFailure error={agents.error} onRetry={() => void agents.refetch()} />
    );
  }
  if (agents.data.items.length === 0) {
    return <EmptyState size="sm" title={t("dm.agents.empty")} />;
  }
  return (
    <ul
      className="m-0 flex list-none flex-col gap-1 p-0"
      aria-label={t("dm.agents.title")}
    >
      {agents.data.items.map((agent) => (
        <li key={agent.id}>
          <AgentRow agent={agent} current={agent.id === current} />
        </li>
      ))}
    </ul>
  );
}

/** The agents the list API shows the caller, in its order. */
function useAgents() {
  const { client } = useWerft();
  return useQuery(agentsQuery(client));
}

function AgentRow({
  agent,
  current,
}: {
  readonly agent: AgentListItem;
  readonly current: boolean;
}) {
  const { t } = useI18n();
  const off = !dmOn(agent);
  return (
    <RouterLink
      to="/dm/$agentId"
      params={{ agentId: agent.id }}
      aria-current={current ? "page" : undefined}
      data-dm={off ? "off" : "on"}
      className={ROW}
    >
      {/* Dimmed by its words and muted name; a faded avatar would drop its
          initials below contrast. */}
      <span className="shrink-0">
        <AgentAvatar name={agent.name} size="two-line" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span
          className={cn(
            "truncate font-medium",
            off ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {agent.name}
        </span>
        {off ? (
          <Text as="span" variant="meta">
            {t("dm.agents.off")}
          </Text>
        ) : agent.awaiting_budget ? (
          <Text as="span" variant="meta">
            {t("budgetZero.state")}
          </Text>
        ) : null}
      </span>
    </RouterLink>
  );
}

/** A new topic, written before it exists. */
function NewTopic({
  agentId,
  off,
  budgetZero,
}: {
  readonly agentId: string;
  readonly off: boolean;
  readonly budgetZero: boolean;
}) {
  const { t } = useI18n();
  const topics = useDmTopics(agentId);
  return (
    <div className="flex min-w-0 flex-col gap-4" data-slot="dm-new">
      <EmptyState
        size="sm"
        title={t("dm.topic.newTitle")}
        description={t("dm.topic.newBody")}
      />
      <DmComposer
        agentId={agentId}
        topicId={null}
        off={off}
        notOn={!rolloutOn(topics.data?.pages[0])}
        budgetZero={budgetZero}
      />
    </div>
  );
}

/** One agent's topics; read again while one of them is open. */
function useDmTopics(agentId: string) {
  const { client } = useWerft();
  return useInfiniteQuery({
    queryKey: scopedKey(client, "dm-topics", agentId),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/agents/{id}/dm/topics", {
          params: {
            path: { id: agentId },
            query: pageParam ? { cursor: pageParam } : {},
          },
        }),
      ) as Promise<ListDmTopicsResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: (query) =>
      refetchWhileOpen(
        query.state.data?.pages.some((page) =>
          page.items.some((item) => item.open),
        ) ?? false,
        query.state.error,
      ),
  });
}

function TopicList({
  agentId,
  current,
}: {
  readonly agentId: string;
  readonly current: string | null;
}) {
  const { t, locale } = useI18n();
  const topics = useDmTopics(agentId);
  if (topics.isPending) return <Loading />;
  const data = topics.data;
  if (data === undefined) {
    return (
      <LoadFailure error={topics.error} onRetry={() => void topics.refetch()} />
    );
  }
  const items = data.pages.flatMap((page) => page.items);
  const on = dmOn(data.pages[0]);
  return (
    <>
      {topics.isError ? (
        <LoadFailure
          error={topics.error}
          kept
          stale={t("dm.topics.stale")}
          onRetry={() => void topics.refetch()}
        />
      ) : null}
      {on ? (
        <Button asChild variant="outline" size="sm" className="self-start">
          <RouterLink
            to="/dm/$agentId"
            params={{ agentId }}
            search={{ new: true }}
            activeOptions={{ includeSearch: true, exact: true }}
          >
            <Plus aria-hidden="true" className="size-4" strokeWidth={1.5} />
            {t("dm.topics.new")}
          </RouterLink>
        </Button>
      ) : (
        <Text variant="sub" data-dm="off">
          {t("dm.topics.off")}
        </Text>
      )}
      {items.length === 0 ? (
        <EmptyState size="sm" title={t("dm.topics.empty")} />
      ) : (
        <ul
          className="m-0 flex list-none flex-col gap-1 p-0"
          aria-label={t("dm.topics.title")}
        >
          {items.map((item) => {
            const title = topicTitle(item.first_message);
            const status = TOPIC_STATUS[topicStatus(item)];
            const titleId = `dm-topic-${item.id}`;
            return (
              <li key={item.id} className="relative flex flex-col">
                <RouterLink
                  to="/dm/$agentId"
                  params={{ agentId }}
                  search={{ topic: item.id }}
                  aria-current={item.id === current ? "page" : undefined}
                  className={cn(ROW, "flex-col gap-1")}
                >
                  <span
                    id={titleId}
                    dir="auto"
                    className={cn(
                      "w-full truncate",
                      "text" in title
                        ? "text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {"text" in title ? title.text : t(title.key)}
                  </span>
                  <span className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <Text as="span" variant="meta">
                      <StatusText status={status.dot}>
                        {t(status.label)}
                      </StatusText>
                    </Text>
                    {/* Plain text: a focusable time inside the link would
                        nest one control in another. */}
                    <Text as="span" variant="meta">
                      <time dateTime={item.last_activity_at}>
                        {formatRelativeTime(item.last_activity_at, locale)}
                      </time>
                    </Text>
                  </span>
                </RouterLink>
                {item.slack_thread || item.task_session_id ? (
                  // Beside the row, not in it: a link inside a link is not
                  // allowed. Described by the row's title to tell them apart.
                  <Text
                    as="span"
                    variant="meta"
                    className="flex flex-wrap justify-end gap-x-3 self-end px-3"
                  >
                    {item.task_session_id ? (
                      <Link asChild underline="always">
                        <RouterLink
                          to="/sessions/$id"
                          params={{ id: item.task_session_id }}
                          aria-describedby={titleId}
                          data-slot="dm-task-session"
                        >
                          {t("dm.topic.taskSession")}
                        </RouterLink>
                      </Link>
                    ) : null}
                    {item.slack_thread ? (
                      <Link
                        href={item.slack_thread.url}
                        target="_blank"
                        newTabLabel={t("dm.newTab")}
                        underline="always"
                        aria-describedby={titleId}
                      >
                        {t("dm.slackLink")}
                      </Link>
                    ) : null}
                  </Text>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {topics.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={topics.isFetchingNextPage}
          onClick={() => void topics.fetchNextPage()}
        >
          {t("dm.topics.more")}
        </Button>
      ) : null}
    </>
  );
}
