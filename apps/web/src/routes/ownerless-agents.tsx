import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  AssignAgentManagerResponse,
  ListAgentsWithoutManagerResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  APP_NAV_BESIDE,
  Badge,
  Button,
  Code,
  Combobox,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  formatTableDateTime,
  Page,
  RefusalNote,
  RowList,
  SettingRow,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableRow,
  Text,
  Link as TextLink,
  useMediaQuery,
} from "@werft-ai/ui";
import { type FormEvent, useId, useState } from "react";
import {
  memberPagesQuery,
  queryKeysOf,
  teamPagesQuery,
} from "../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../auth/guard.tsx";
import { ownerlessAgentsQuery } from "../components/agent-ownerless.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { SEARCH_MAX, SEARCH_SETTLE_MS } from "../components/search-term.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { AgentTabs } from "./agents.tsx";

type Agent = ListAgentsWithoutManagerResponse["items"][number]["agent"];

/** The agents page's second tab: the agents no one administers, and naming a manager. */
export function OwnerlessAgentsScreen() {
  const { t } = useI18n();
  if (!useHasPermission("agent.without_manager.assign")) {
    return <StatusScreen kind="not-found" />;
  }
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Page
        title={t("menu.agents")}
        description={t("agentsWithoutManager.description")}
      >
        <AgentTabs current="/agents/ownerless" />
        <OwnerlessAgents />
      </Page>
    </ToastProvider>
  );
}

function OwnerlessAgents() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [assigning, setAssigning] = useState<Agent | null>(null);
  const onPhone = !useMediaQuery(APP_NAV_BESIDE, true);
  const listed = useQuery(ownerlessAgentsQuery(client));

  if (listed.isPending) return <StatusScreen kind="loading" />;
  if (listed.error) {
    return (
      <LoadFailure error={listed.error} onRetry={() => void listed.refetch()} />
    );
  }
  const { items, count } = listed.data;
  if (items.length === 0) {
    return (
      <EmptyState
        title={t("agentsWithoutManager.empty")}
        description={t("agentsWithoutManager.emptyHint")}
      />
    );
  }
  const reasonOf = (reason: (typeof items)[number]["reason"]) =>
    t(
      reason === "no_manager"
        ? "agentsWithoutManager.reason.no_manager"
        : "agentsWithoutManager.reason.managers_inactive",
    );
  // A later reconciler pass marks it; until then there is no date.
  const sinceOf = (agent: Agent) =>
    agent.without_manager_since
      ? t("agentsWithoutManager.since", {
          at: formatTableDateTime(agent.without_manager_since, locale),
        })
      : t("agentsWithoutManager.sinceUnknown");
  const nameOf = (agent: Agent) => (
    <TextLink asChild className="text-foreground [overflow-wrap:anywhere]">
      <Link to="/agents/$id" params={{ id: agent.id }}>
        {agent.name}
      </Link>
    </TextLink>
  );
  const assign = (agent: Agent) => (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-label={t("agentsWithoutManager.assignFor", { name: agent.name })}
      onClick={() => setAssigning(agent)}
    >
      {t("agentsWithoutManager.assign")}
    </Button>
  );
  return (
    <div className="flex flex-col gap-4">
      {onPhone ? (
        <TableContainer label={t("menu.agentsWithoutManager")}>
          <Table stackOnPhone aria-label={t("menu.agentsWithoutManager")}>
            <TableBody>
              {items.map(({ agent, reason }) => (
                <TableRow key={agent.id}>
                  <TableCell
                    lead={<AgentFace agent={agent} />}
                    summary={
                      <TableFacts facts={[reasonOf(reason), sinceOf(agent)]} />
                    }
                  >
                    {nameOf(agent)}
                  </TableCell>
                  <TableCell variant="actions" keepOnPhone>
                    {assign(agent)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      ) : (
        <RowList
          variant="joined"
          aria-label={t("menu.agentsWithoutManager")}
          // The settings layout zeroes the row inset; a framed list needs it.
          className="[--werft-row-padding-x:var(--werft-space-4)]"
        >
          {items.map(({ agent, reason }) => (
            <SettingRow
              key={agent.id}
              title={
                <span className="flex min-w-0 items-center gap-2">
                  <AgentFace agent={agent} />
                  {nameOf(agent)}
                </span>
              }
              badge={<Badge variant="amber">{reasonOf(reason)}</Badge>}
              description={
                <>
                  <Code>{agent.slug}</Code>
                  {" · "}
                  {sinceOf(agent)}
                </>
              }
              actions={assign(agent)}
            />
          ))}
        </RowList>
      )}
      {count > items.length ? (
        <Text variant="meta">
          {t("agentsWithoutManager.truncated", { shown: items.length, count })}
        </Text>
      ) : null}
      <AssignDialog agent={assigning} onClose={() => setAssigning(null)} />
    </div>
  );
}

type AdminKind = "users" | "teams";
type Pick = { kind: AdminKind; id: string; name: string };

function AssignDialog({
  agent,
  onClose,
}: {
  readonly agent: Agent | null;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const role = useRole();
  const [picked, setPicked] = useState<Pick | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [term, setTerm] = useState("");
  const pickerId = useId();
  const q = term.trim() || undefined;
  const open = agent !== null;
  // The member and team lists the owners already read elsewhere.
  const members = useInfiniteQuery({
    ...memberPagesQuery(client, q),
    enabled: open,
  });
  const teams = useInfiniteQuery({
    ...teamPagesQuery(client, q),
    enabled: open,
  });

  const reset = () => {
    setPicked(null);
    setError(null);
    setTerm("");
  };
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: ownerlessAgentsQuery(client).queryKey,
      }),
      queryClient.invalidateQueries({ queryKey: queryKeysOf(client).agents }),
    ]);

  const assign = useMutation<AssignAgentManagerResponse, ApiError, Pick>({
    mutationFn: ({ kind, id }) =>
      unwrap(
        client.POST("/v1/agents-without-manager/{id}/assignment", {
          params: { path: { id: agent?.id ?? "" } },
          body: kind === "users" ? { user_id: id } : { team_id: id },
        }),
      ),
    onMutate: () => setError(null),
    onSuccess: async (_result, { name }) => {
      notify(
        t("agentsWithoutManager.assigned", { agent: agent?.name ?? "", name }),
      );
      reset();
      onClose();
      await refresh();
    },
    onError: (failure) => {
      const text = refusalText(
        t,
        failure,
        "agent.without_manager.assign",
        role,
      );
      if (isApiError(failure, "AGENT_HAS_MANAGER")) {
        // Someone else named an owner meanwhile. The fresh list drops the
        // row and the dialog with it, so the notice goes where it stays.
        notify(text, { tone: "error" });
        reset();
        onClose();
        void refresh();
        return;
      }
      setError(text);
    },
  });

  const people =
    members.data?.pages
      .flatMap((page) => page.items)
      .filter((member) => member.disabled_at === null) ?? [];
  // A team with no members would leave the agent with no live manager; the
  // server refuses it too.
  const groups =
    teams.data?.pages
      .flatMap((page) => page.items)
      .filter((row) => row.member_count > 0) ?? [];
  const options = [
    ...people.map((member) => ({
      value: `users:${member.user_id}`,
      label: member.display_name,
      description: member.email,
    })),
    ...groups.map((row) => ({
      value: `teams:${row.id}`,
      label: row.name,
      description: t("agentAdmins.team"),
    })),
  ];
  const listError = members.error ?? teams.error;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (picked && !assign.isPending) assign.mutate(picked);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Open until the request answers, so its answer lands in this opening.
        if (next || assign.isPending) return;
        reset();
        onClose();
      }}
    >
      <DialogContent>
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>
              {t("agentsWithoutManager.assignFor", { name: agent?.name ?? "" })}
            </DialogTitle>
            <DialogDescription>
              {t("agentsWithoutManager.assignDescription")}
            </DialogDescription>
          </DialogHeader>
          <RefusalNote>{error}</RefusalNote>
          <div className="flex flex-col gap-2">
            <label className="text-control font-medium" htmlFor={pickerId}>
              {t("agentAdmins.pick")}
            </label>
            <Combobox
              id={pickerId}
              options={options}
              value={picked ? `${picked.kind}:${picked.id}` : null}
              maxLength={SEARCH_MAX}
              disabled={assign.isPending}
              filter="none"
              onQueryChange={setTerm}
              debounceMs={SEARCH_SETTLE_MS}
              hasMore={members.hasNextPage || teams.hasNextPage}
              onLoadMore={() => {
                if (members.hasNextPage) void members.fetchNextPage();
                if (teams.hasNextPage) void teams.fetchNextPage();
              }}
              onValueChange={(value, option) => {
                const [kind, id] = value.split(":") as [AdminKind, string];
                setPicked({ kind, id, name: option.label });
              }}
              placeholder={t("agentAdmins.pickPlaceholder")}
              loading={members.isFetching || teams.isFetching}
              loadingMessage={t("agentAdmins.pickLoading")}
              emptyMessage={t("agentAdmins.pickEmpty")}
              resultCountMessage={(count) =>
                t("agentAdmins.pickCount", { count })
              }
            />
            {listError ? (
              <Text variant="meta">
                {refusalText(t, listError as ApiError, "member.manage", role)}
              </Text>
            ) : null}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button
                type="button"
                variant="outline"
                aria-disabled={assign.isPending || undefined}
              >
                {t("common.cancel")}
              </Button>
            </DialogClose>
            {/* aria-disabled, not disabled: Enter on it keeps the focus there. */}
            <Button
              type="submit"
              aria-disabled={picked === null || assign.isPending || undefined}
              busy={assign.isPending && t("agentsWithoutManager.assigning")}
            >
              {t("agentsWithoutManager.assign")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
