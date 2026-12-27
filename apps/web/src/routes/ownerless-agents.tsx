import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  AgentAdminKind,
  AssignOwnerlessAgentAdminResponse,
  ListOwnerlessAgentsResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  Alert,
  AlertDescription,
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
  RowList,
  SettingRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { type FormEvent, useId, useState } from "react";
import {
  memberPagesQuery,
  queryKeysOf,
  scopedKey,
  teamPagesQuery,
} from "../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { SEARCH_MAX, SEARCH_SETTLE_MS } from "../components/search-term.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { AgentTabs } from "./agents.tsx";

type Agent = ListOwnerlessAgentsResponse["items"][number]["agent"];

const ownerlessKey = (client: Parameters<typeof scopedKey>[0]) =>
  scopedKey(client, "ownerless-agents");

/** The agents page's second tab: the agents no one administers, and naming an admin. */
export function OwnerlessAgentsScreen() {
  const { t } = useI18n();
  if (!useHasPermission("agent.ownerless.manage")) {
    return <StatusScreen kind="not-found" />;
  }
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Page
        title={t("agents.title")}
        description={t("ownerlessAgents.description")}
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
  const listed = useQuery({
    queryKey: ownerlessKey(client),
    queryFn: () =>
      unwrap(
        client.GET("/v1/ownerless-agents"),
      ) as Promise<ListOwnerlessAgentsResponse>,
    retry: false,
  });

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
        title={t("ownerlessAgents.empty")}
        description={t("ownerlessAgents.emptyHint")}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <RowList
        variant="joined"
        aria-label={t("ownerlessAgents.title")}
        // The settings layout zeroes the row inset; a framed list needs it.
        className="[--werft-row-padding-x:var(--werft-space-4)]"
      >
        {items.map(({ agent, reason }) => (
          <SettingRow
            key={agent.id}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <AgentFace agent={agent} />
                <TextLink asChild className="[overflow-wrap:anywhere]">
                  <Link to="/agents/$id" params={{ id: agent.id }}>
                    {agent.name}
                  </Link>
                </TextLink>
              </span>
            }
            badge={
              <Badge variant="amber">
                {t(
                  reason === "no_admin"
                    ? "ownerlessAgents.reason.no_admin"
                    : "ownerlessAgents.reason.admins_inactive",
                )}
              </Badge>
            }
            description={
              <>
                <Code>{agent.slug}</Code>
                {" · "}
                {/* A later reconciler pass marks it; until then there is no date. */}
                {agent.ownerless_since
                  ? t("ownerlessAgents.since", {
                      at: formatTableDateTime(agent.ownerless_since, locale),
                    })
                  : t("ownerlessAgents.sinceUnknown")}
              </>
            }
            actions={
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={t("ownerlessAgents.assignFor", {
                  name: agent.name,
                })}
                onClick={() => setAssigning(agent)}
              >
                {t("ownerlessAgents.assign")}
              </Button>
            }
          />
        ))}
      </RowList>
      {count > items.length ? (
        <Text variant="meta">
          {t("ownerlessAgents.truncated", { shown: items.length, count })}
        </Text>
      ) : null}
      <AssignDialog agent={assigning} onClose={() => setAssigning(null)} />
    </div>
  );
}

type Pick = { kind: AgentAdminKind; id: string; name: string };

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
  // The member and team lists the admins already read elsewhere.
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
      queryClient.invalidateQueries({ queryKey: ownerlessKey(client) }),
      queryClient.invalidateQueries({ queryKey: queryKeysOf(client).agents }),
    ]);

  const assign = useMutation<AssignOwnerlessAgentAdminResponse, ApiError, Pick>(
    {
      mutationFn: ({ kind, id }) =>
        unwrap(
          client.POST("/v1/ownerless-agents/{id}/admins", {
            params: { path: { id: agent?.id ?? "" } },
            body: kind === "users" ? { user_id: id } : { team_id: id },
          }),
        ),
      onMutate: () => setError(null),
      onSuccess: async (_result, { name }) => {
        notify(
          t("ownerlessAgents.assigned", { agent: agent?.name ?? "", name }),
        );
        reset();
        onClose();
        await refresh();
      },
      onError: (failure) => {
        const text = refusalText(t, failure, "agent.ownerless.manage", role);
        if (isApiError(failure, "AGENT_NOT_OWNERLESS")) {
          // Someone else named an admin meanwhile. The fresh list drops the
          // row and the dialog with it, so the notice goes where it stays.
          notify(text, { tone: "error" });
          reset();
          onClose();
          void refresh();
          return;
        }
        setError(text);
      },
    },
  );

  const people =
    members.data?.pages
      .flatMap((page) => page.items)
      .filter((member) => member.disabled_at === null) ?? [];
  // A team with no members would leave the agent with no live admin; the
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
              {t("ownerlessAgents.assignFor", { name: agent?.name ?? "" })}
            </DialogTitle>
            <DialogDescription>
              {t("ownerlessAgents.assignDescription")}
            </DialogDescription>
          </DialogHeader>
          {error === null ? null : (
            <Alert variant="red" role="alert">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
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
                const [kind, id] = value.split(":") as [AgentAdminKind, string];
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
            >
              {assign.isPending
                ? t("ownerlessAgents.assigning")
                : t("ownerlessAgents.assign")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
