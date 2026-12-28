import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type { ListConversationRepliesResponse } from "@werft-ai/contracts";
import { readOnceMore } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { AgentFace, useMinute } from "@werft-ai/react/components";
import {
  Alert,
  AlertActions,
  AlertDescription,
  Button,
  EmptyState,
  Page,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Link as TextLink,
} from "@werft-ai/ui";
import { agentsQuery, scopedKey } from "../api/queries.ts";
import {
  CursorListFailure,
  LIST_READ,
  ListFrame,
  ListPagination,
  useCursorPage,
  useListFrom,
} from "../components/list-pages.tsx";
import { usePeopleNames } from "../components/people-names.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { placeText, Requester } from "./agent-detail/conversations.tsx";
import { dayStart } from "./home-overview.ts";
import {
  loadError,
  type SessionsPick,
  SessionsScreen,
  type SessionsSearch,
  SessionsView,
  sessionsSearch,
} from "./sessions.tsx";

const PICK_SAID = {
  finished: "sessionList.pick.finished",
  failed: "sessionList.pick.failed",
  waiting: "sessionList.pick.waiting",
  replies: "sessionList.pick.replies",
} as const satisfies Record<SessionsPick, MessageKey>;

/** The sessions page, or what one figure of the overview counts. */
export function SessionListScreen() {
  // Validated again: the root route passes the raw query through.
  const address = sessionsSearch(useSearch({ from: "/authed/sessions" }));
  return address.pick ? (
    <Picked pick={address.pick} address={address} />
  ) : (
    <SessionsScreen />
  );
}

function Picked({
  pick,
  address: { agent_id: agentId, relation },
}: {
  readonly pick: SessionsPick;
  readonly address: SessionsSearch;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate({ from: "/sessions" });
  const [from, goTo] = useListFrom();
  const since = dayStart(useMinute(true));
  const agents = useQuery({
    ...agentsQuery(client),
    enabled: agentId !== undefined,
  });
  const agent = agents.data?.items.find(({ id }) => id === agentId);
  const showAll = () => void navigate({ search: {} });
  return (
    <Page title={t("sessionList.adminTitle")}>
      <div className="flex min-w-0 flex-col gap-4">
        <Alert>
          <AlertDescription>
            {agent ? `${agent.name} · ` : null}
            {t(PICK_SAID[pick])}
          </AlertDescription>
          <AlertActions>
            <Button size="sm" variant="outline" onClick={showAll}>
              {t("sessionList.pick.clear")}
            </Button>
          </AlertActions>
        </Alert>
        {pick === "replies" ? (
          <Replies since={since} agentId={agentId} />
        ) : (
          <SessionsView
            filter={{
              ...{
                finished: { finished_since: since },
                failed: { failed_since: since },
                waiting: { long_wait: "true" as const },
              }[pick],
              ...(relation ? { relation } : {}),
              ...(agentId ? { agent_id: agentId } : {}),
            }}
            from={from}
            goTo={goTo}
            onClear={showAll}
          />
        )}
      </div>
    </Page>
  );
}

/** The messages answered in the conversation itself: they have no session. */
function Replies({
  since,
  agentId,
}: {
  readonly since: string;
  readonly agentId: string | undefined;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [from, goTo] = useListFrom();
  const list = useInfiniteQuery({
    queryKey: scopedKey(client, "conversation-replies", since, agentId),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/conversation-replies", {
          params: {
            query: {
              since,
              ...(agentId ? { agent_id: agentId } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
              limit: LIST_READ,
            },
          },
        }),
      ) as Promise<ListConversationRepliesResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: readOnceMore(),
    retry: false,
  });
  const listed = useCursorPage({ list, from, goTo });
  const people = list.data?.pages.flatMap((page) => page.people ?? []) ?? [];
  const nameOf = usePeopleNames(people);
  if (list.isPending) return <StatusScreen kind="loading" />;
  if (list.isError && !list.data)
    return loadError(list.error, () => void list.refetch());
  if (listed.items.length === 0 && !listed.busy)
    return <EmptyState title={t("sessionList.pick.noReplies")} />;
  const label = t("sessionList.pick.repliesTable");
  return (
    <ListFrame list={listed}>
      <TableContainer label={label}>
        <Table stackOnPhone aria-label={label}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" ratio={3}>
                {t("agent.conversations.column.place")}
              </TableHead>
              <TableHead scope="col" ratio={2}>
                {t("sessionList.column.agent")}
              </TableHead>
              <TableHead scope="col" ratio={2}>
                {t("sessionList.admin.requester")}
              </TableHead>
              <TableHead scope="col" ratio={1}>
                {t("agent.conversations.column.started")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {listed.items.map((reply) => {
              const requester = (
                <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle">
                  <Requester row={reply} people={people} nameOf={nameOf} />
                </span>
              );
              return (
                <TableRow key={reply.id}>
                  <TableCell
                    summary={
                      <TableFacts facts={[reply.agent.name, requester]} />
                    }
                  >
                    <TextLink asChild>
                      <Link
                        to="/agents/$id"
                        params={{ id: reply.agent.id }}
                        search={{ tab: "conversations" }}
                      >
                        {placeText(t, reply)}
                      </Link>
                    </TextLink>
                  </TableCell>
                  <TableCell lead={<AgentFace agent={reply.agent} />}>
                    {reply.agent.name}
                  </TableCell>
                  <TableCell>{requester}</TableCell>
                  <TableCell keepOnPhone className="text-subtle-foreground">
                    <TableTime value={reply.at} locale={locale} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
      <CursorListFailure list={list} />
      <ListPagination list={listed} />
    </ListFrame>
  );
}
