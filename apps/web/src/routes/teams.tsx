import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, Navigate, useNavigate, useParams } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  AuthorizationAction,
  ListTeamsResponse,
  TeamChangeResponse,
  TeamDetail,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Button,
  ConfirmDialog,
  DangerZone,
  DangerZoneRow,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  EmptyState,
  Field,
  FieldError,
  FieldLabel,
  Heading,
  Input,
  ItemCount,
  linkVariants,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RowAction,
  SearchInput,
  SettingRow,
  SettingsSection,
  Skeleton,
  TableCell,
  TableFacts,
  TableHead,
  TableRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { type FormEvent, useRef, useState } from "react";
import {
  agentSummariesQuery,
  agentsQuery,
  queryKeysOf,
  teamPagesQuery,
  teamQuery,
} from "../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../auth/guard.tsx";
import { AgentStateText } from "../components/agent-state.tsx";
import {
  CursorListFailure,
  ListFrame,
  ListPagination,
  useCursorPage,
  useListFrom,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { MemberTableFrame } from "../components/member-table.tsx";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { managerNames, TeamManagers } from "../components/team-managers.tsx";
import { useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { TeamChannel } from "./team-channel.tsx";
import { TeamMembers } from "./team-members.tsx";

function ListError({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  return isApiError(error, "FORBIDDEN") ? (
    <StatusScreen kind="forbidden" />
  ) : (
    <LoadFailure error={error} onRetry={onRetry} />
  );
}

/** Teams: groups of people an admin manages. */
export function TeamsScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const manages = useHasPermission("team.manage");
  const [query, setQuery] = useState("");
  const q = useSearchTerm(query);
  const teams = useInfiniteQuery({
    ...teamPagesQuery(client, q),
    enabled: manages,
  });
  const [from, goTo] = useListFrom();
  const listed = useCursorPage({ list: teams, from, goTo });
  const { items } = listed;
  const search = useRef<HTMLInputElement>(null);
  const find = (next: string) => {
    setQuery(next);
    if (from > 1) goTo(1, { replace: true });
  };
  const clear = () => {
    find("");
    search.current?.focus();
  };

  // Whoever cannot manage teams reads them on the work side.
  if (!manages) return <Navigate to="/teams" replace />;

  // Creating a team is the page head's button (TeamCreateButton).
  const listEmpty =
    !teams.isPending && !teams.error && items.length === 0 && query === "";
  return (
    <div
      className={
        listEmpty
          ? "flex min-w-0 flex-col gap-4 rounded-card border bg-card p-4"
          : "flex min-w-0 flex-col gap-4"
      }
    >
      <Text variant="sub">{t("teams.membersHint")}</Text>
      {isApiError(teams.error, "FORBIDDEN") || listEmpty ? null : (
        <div className="flex">
          <SearchInput
            ref={search}
            type="search"
            wrapperClassName="max-sm:max-w-none"
            aria-label={t("teams.listSearch")}
            placeholder={t("teams.listSearch")}
            maxLength={SEARCH_MAX}
            value={query}
            onChange={(event) => find(event.target.value)}
          />
        </div>
      )}
      {teams.isPending ? (
        <StatusScreen kind="loading" />
      ) : teams.error && items.length === 0 ? (
        <ListError error={teams.error} onRetry={() => void teams.refetch()} />
      ) : items.length === 0 && q !== undefined ? (
        <EmptyState
          className="w-full"
          title={t("teams.listNoMatch")}
          description={t("teams.listNoMatchHint")}
          action={
            <Button type="button" variant="outline" size="sm" onClick={clear}>
              {t("members.clearSearch")}
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <EmptyState title={t("teams.empty")} />
      ) : (
        <ListFrame list={listed}>
          <TeamTable items={items} />
          <CursorListFailure list={teams} />
          <ListPagination list={listed} />
        </ListFrame>
      )}
    </div>
  );
}

/**
 * The agents each team manages, archived ones left out as the server does when
 * it decides whether a team may be deleted. Undefined until they are read.
 */
function useManagedAgents() {
  const { client } = useWerft();
  const agents = useQuery(agentsQuery(client));
  return {
    agents,
    managedBy: (teamId: string) =>
      agents.data?.items.filter(
        (agent) =>
          agent.managing_team_id === teamId && agent.status !== "archived",
      ),
  };
}

function TeamTable({
  items,
}: {
  readonly items: readonly ListTeamsResponse["items"][number][];
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { managedBy } = useManagedAgents();
  return (
    <MemberTableFrame
      label={t("teams.listLabel")}
      headers={
        <>
          <TableHead scope="col">{t("teams.column.team")}</TableHead>
          <TableHead scope="col">{t("teams.directory.column.lead")}</TableHead>
          <TableHead scope="col" variant="numeric">
            {t("teams.column.members")}
          </TableHead>
          <TableHead scope="col" variant="numeric">
            {t("teams.directory.column.agents")}
          </TableHead>
        </>
      }
    >
      {items.map((team) => {
        const agents = managedBy(team.id)?.length;
        return (
          <TableRow
            key={team.id}
            className="cursor-pointer"
            onClick={(event) => {
              // The link goes there itself. A modified click asks for a new
              // tab, which only the link can give.
              if ((event.target as HTMLElement).closest("a")) return;
              if (event.metaKey || event.ctrlKey || event.shiftKey) return;
              void navigate({
                to: "/members/teams/$teamId",
                params: { teamId: team.id },
              });
            }}
          >
            <TableCell
              summary={
                <TableFacts
                  facts={[
                    team.managers?.length ? (
                      <>
                        {t("teams.directory.column.lead")}{" "}
                        <TeamManagers managers={team.managers} />
                      </>
                    ) : null,
                    t("teams.memberCount", { count: team.member_count }),
                    agents === undefined
                      ? null
                      : t("teams.directory.agentCount", { count: agents }),
                  ]}
                />
              }
            >
              <Link
                to="/members/teams/$teamId"
                params={{ teamId: team.id }}
                aria-label={t("teams.open", { name: team.name })}
                className={linkVariants()}
              >
                {team.name}
              </Link>
            </TableCell>
            {/* An older server names no managers: that is not "none". */}
            <TableCell title={managerNames(t, team.managers)}>
              <TeamManagers managers={team.managers} />
            </TableCell>
            <TableCell variant="numeric">{team.member_count}</TableCell>
            <TableCell variant="numeric">{agents}</TableCell>
          </TableRow>
        );
      })}
    </MemberTableFrame>
  );
}

export function TeamDetailScreen() {
  const { teamId } = useParams({ from: "/authed/members/teams/$teamId" });
  return <TeamPage key={teamId} id={teamId} />;
}

function TeamPage({ id }: { readonly id: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const team = useQuery(teamQuery(client, id));
  const everyTeam = useHasPermission("team.manage");
  if (team.isPending) return <StatusScreen kind="loading" />;
  // The page offers what the server says the viewer may do, and no more.
  const may = (action: AuthorizationAction) =>
    team.data?.actions?.includes(action) ?? false;
  // Inside the 팀 tab: the page head stays 구성원 and the team's name heads the
  // tab.
  return (
    <div>
      <PageBreadcrumb label={t("shell.breadcrumb")}>
        <PageBreadcrumbLink asChild={true}>
          <Link to="/members/teams" activeOptions={{ exact: true }}>
            {t("members.tab.teams")}
          </Link>
        </PageBreadcrumbLink>
      </PageBreadcrumb>
      {team.error ? (
        <div className="flex flex-col gap-4">
          <Heading>{t("teams.title")}</Heading>
          <ListError error={team.error} onRetry={() => void team.refetch()} />
        </div>
      ) : (
        <div className="flex flex-col gap-[var(--werft-space-section)] [--werft-stack-gap:var(--werft-space-section)]">
          <SettingsSection
            title={team.data.name}
            rows={
              <>
                <SettingRow
                  title={t("teams.name")}
                  description={
                    <span className="wrap-anywhere">{team.data.name}</span>
                  }
                  actions={
                    may("team.members.manage") ? (
                      <TeamRenameDialog team={team.data} />
                    ) : undefined
                  }
                />
                <TeamChannel
                  team={team.data}
                  canSet={may("team.channel.manage")}
                />
              </>
            }
          />
          <TeamMembers team={team.data} />
          {/* The owners and the team's own people set its channel; no one else
              is told which agents it has. */}
          {may("team.channel.manage") ? <TeamAgents teamId={id} /> : null}
          {everyTeam ? <TeamDangerZone team={team.data} /> : null}
        </div>
      )}
    </div>
  );
}

/** The agents the team is in charge of: its team managers manage them. */
function TeamAgents({ teamId }: { readonly teamId: string }) {
  const { t } = useI18n();
  const { agents, managedBy } = useManagedAgents();
  const managed = managedBy(teamId);
  return (
    <SettingsSection
      title={t("teams.directory.column.agents")}
      titleAs="h3"
      badge={<ItemCount count={managed?.length} countLabel={undefined} />}
      box={managed?.length === 0}
    >
      {managed === undefined ? (
        agents.error ? (
          <LoadFailure
            error={agents.error}
            onRetry={() => void agents.refetch()}
          />
        ) : (
          <Skeleton label={t("status.loading.title")} />
        )
      ) : managed.length === 0 ? (
        <EmptyState title={t("teams.directory.agentsNone")} />
      ) : (
        <MemberTableFrame
          framed
          label={t("teams.directory.column.agents")}
          headers={
            <>
              <TableHead scope="col">{t("agents.column.name")}</TableHead>
              <TableHead scope="col">{t("members.column.status")}</TableHead>
            </>
          }
        >
          {managed.map((agent) => (
            <TableRow key={agent.id}>
              <TableCell>
                <TextLink asChild>
                  <Link to="/agents/$id" params={{ id: agent.id }}>
                    {agent.name}
                  </Link>
                </TextLink>
              </TableCell>
              <TableCell keepOnPhone={true}>
                <AgentStateText agent={agent} />
              </TableCell>
            </TableRow>
          ))}
        </MemberTableFrame>
      )}
    </SettingsSection>
  );
}

/** The name row's [변경], and the dialog that holds the name while it changes. */
function TeamRenameDialog({ team }: { readonly team: TeamDetail }) {
  const { t } = useI18n();
  const notify = useNotify();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(team.name);
  const [blank, setBlank] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The name that was refused, not a flag: a reply that comes after the box
  // was edited must not mark the new name.
  const [taken, setTaken] = useState<string | null>(null);

  const rename = useMutation<TeamChangeResponse, ApiError, string>({
    mutationFn: (submitted) =>
      unwrap(
        client.PATCH("/v1/teams/{team_id}", {
          params: { path: { team_id: team.id } },
          body: { name: submitted },
        }),
      ),
    onMutate: () => {
      setError(null);
      setTaken(null);
    },
    onSuccess: async ({ team: renamed }) => {
      setOpen(false);
      notify(t("teams.renamed", { name: renamed.name }));
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).teams,
      });
    },
    onError: (failure, submitted) => {
      if (failure.code === "ALREADY_EXISTS") setTaken(submitted);
      else setError(refusalText(t, failure, "team.members.manage", role));
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (rename.isPending) return;
    const next = name.trim();
    if (next === "") {
      setBlank(true);
      return;
    }
    if (next === team.name) {
      setOpen(false);
      return;
    }
    rename.mutate(next);
  };

  const fieldError = blank
    ? t("teams.nameRequired")
    : name.trim() === taken
      ? t("teams.nameTaken")
      : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Open until the request answers, so its answer lands in this opening.
        if (rename.isPending) return;
        setName(team.name);
        setBlank(false);
        setError(null);
        setTaken(null);
        setOpen(next);
      }}
    >
      {/* As the trigger, the button gets the focus back when the dialog closes. */}
      <DialogTrigger asChild>
        <RowAction aria-label={t("teams.rename")}>
          {t("teams.change")}
        </RowAction>
      </DialogTrigger>
      <DialogContent>
        {/* noValidate: an empty name says so under its box, and the server
            owns the other limits. */}
        <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{t("teams.rename")}</DialogTitle>
            <DialogDescription>
              {t("teams.renameDescription")}
            </DialogDescription>
          </DialogHeader>
          {error === null ? null : (
            <Alert variant="red" role="alert">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Field>
            <FieldLabel>{t("teams.name")}</FieldLabel>
            <Input
              name="team-name"
              required
              maxLength={100}
              autoComplete="off"
              value={name}
              readOnly={rename.isPending}
              onChange={(event) => {
                setBlank(false);
                setName(event.target.value);
              }}
            />
            <FieldError>{fieldError}</FieldError>
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button
                type="button"
                variant="outline"
                aria-disabled={rename.isPending || undefined}
              >
                {t("common.cancel")}
              </Button>
            </DialogClose>
            {/* aria-disabled, not disabled: Enter on it keeps the focus there. */}
            <Button type="submit" aria-disabled={rename.isPending || undefined}>
              {rename.isPending ? t("settings.saving") : t("settings.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Deleting the team, last on the page, in the settings' danger zone. */
function TeamDangerZone({ team }: { readonly team: TeamDetail }) {
  const { t } = useI18n();
  const notify = useNotify();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const role = useRole();
  const [confirming, setConfirming] = useState(false);
  // The agents the server named when it refused: this team manages them.
  const [managed, setManaged] = useState<readonly string[] | null>(null);
  // What the list above already shows; an agent given meanwhile, the server
  // refuses.
  const hasAgents = !!useManagedAgents().managedBy(team.id)?.length;

  const remove = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.DELETE("/v1/teams/{team_id}", {
          params: { path: { team_id: team.id } },
        }),
      ),
    onMutate: () => setManaged(null),
    onSuccess: async () => {
      setConfirming(false);
      queryClient.removeQueries({
        queryKey: queryKeysOf(client).team(team.id),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).teams,
      });
      await navigate({ to: "/members/teams" });
      // This page is gone; the toast belongs to the tabs above it.
      notify(t("teams.deleted", { name: team.name }));
    },
    onError: (error) => {
      setConfirming(false);
      const ids = managedAgentIds(error);
      if (ids) {
        setManaged(ids);
        return;
      }
      // The confirmation has closed: the person reads why it did not happen.
      notify(refusalText(t, error, "team.manage", role), {
        tone: "error",
        persistent: true,
      });
    },
  });

  return (
    <>
      {managed && <ManagedAgents ids={managed} />}
      <DangerZone title={t("workspace.danger")} titleAs="h3">
        <DangerZoneRow
          title={t("teams.delete")}
          description={t(
            hasAgents ? "teams.deleteHasAgents" : "teams.deleteHint",
          )}
          actionLabel={t("workspace.delete")}
          disabled={remove.isPending || hasAgents}
          onAction={() => setConfirming(true)}
        />
      </DangerZone>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("teams.deleteTitle", { name: team.name })}
        consequence={t("teams.deleteConsequence")}
        confirmLabel={t("teams.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </>
  );
}

function managedAgentIds(error: ApiError): readonly string[] | null {
  if (error.code !== "TEAM_MANAGES_AGENTS") return null;
  const ids = (error.details as { agent_ids?: unknown } | null)?.agent_ids;
  return Array.isArray(ids)
    ? ids.filter((id): id is string => typeof id === "string")
    : [];
}

/** Why the team stayed: the agents it manages, each a way to move it. */
function ManagedAgents({ ids }: { readonly ids: readonly string[] }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const agents = useQuery({
    ...agentSummariesQuery(client, ids),
    enabled: ids.length > 0,
  });
  // Only the ones this caller still reads come back; the rest are counted.
  const found = agents.data?.items ?? [];
  const named = found.length > 0;
  return (
    <Alert variant="red" role="alert">
      <AlertDescription>
        {named
          ? t("teams.deleteManages")
          : t("teams.deleteManagesCount", { count: ids.length })}
      </AlertDescription>
      {named && (
        <ul
          aria-label={t("teams.deleteManagesList")}
          className="m-0 mt-2 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-control"
        >
          {found.map((agent) => (
            <li key={agent.id}>
              <TextLink asChild>
                <Link to="/agents/$id" params={{ id: agent.id }}>
                  {agent.name}
                </Link>
              </TextLink>
            </li>
          ))}
          {ids.length > found.length && (
            <li>
              {t("teams.deleteManagesMore", {
                count: ids.length - found.length,
              })}
            </li>
          )}
        </ul>
      )}
    </Alert>
  );
}
