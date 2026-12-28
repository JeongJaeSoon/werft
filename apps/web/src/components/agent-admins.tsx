import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Combobox,
  ConfirmDialog,
  EmptyState,
  RowAction,
  RowList,
  RowListItem,
  Section,
  SettingsSection,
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
import { Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  agentAdditionalTeamsQuery,
  agentListsFilter,
  agentManagersQuery,
  assignedAgentsQuery,
  memberPagesQuery,
  myTeamsQuery,
  queryKeysOf,
  teamPagesQuery,
  teamQuery,
} from "../api/queries.ts";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useMe,
  usePermissionReason,
  useRole,
} from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { useManagesAgent } from "./agent-access.tsx";
import { MemberPhoto } from "./agent-avatar.tsx";
import { LoadFailure } from "./load-failure.tsx";
import type { Outcome } from "./outcome.tsx";
import { OPENS_ROW, ROW_LINK } from "./row-link.ts";
import { SEARCH_MAX, SEARCH_SETTLE_MS } from "./search-term.ts";
import { SECTION_BODY } from "./section-body.ts";
import { StatusScreen } from "./status-screen.tsx";
import type { Notify } from "./toast.tsx";

// Lines that wrap on a narrow screen sit a line gap apart, not RowListItem's 8px.
const ADMIN_ROW = "gap-y-[var(--werft-row-line-gap)]";

/** contracts TEAM_LIST_LIMIT: a list this long may have left agents out. */
export const ADMINISTERED_LIST_LIMIT = 200;

type AdminKind = "users" | "teams";

interface AdminListProps {
  readonly agentId: string;
  /** Marks the admin team that is also the managing team. */
  readonly managingTeamId: string;
  /** Said as a toast; only a refusal is placed on the page. */
  readonly notify: Notify;
  readonly onOutcome: (outcome: Outcome | null) => void;
}

export function AgentAdmins(props: AdminListProps) {
  const { t } = useI18n();
  const { client } = useWerft();
  const manages = useManagesAgent();
  const read = useQuery(agentManagersQuery(client, props.agentId)).isSuccess;
  const [picking, setPicking] = useState(false);
  return (
    <SettingsSection
      title={t("agentAdmins.title")}
      description={t("agentAdmins.intro")}
      actions={
        manages && read ? (
          <Button
            type="button"
            variant="outline"
            aria-expanded={picking}
            onClick={() => setPicking(!picking)}
          >
            <Plus aria-hidden="true" />
            {t("agentAdmins.add")}
          </Button>
        ) : undefined
      }
    >
      <AdminList {...props} picking={picking} />
    </SettingsSection>
  );
}

function AdminList({
  agentId,
  managingTeamId,
  notify,
  onOutcome,
  picking,
}: AdminListProps & {
  /** The picker is open. It asks the server only then. */
  readonly picking: boolean;
}) {
  const manages = useManagesAgent();
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const managers = useQuery(agentManagersQuery(client, agentId));
  const agentTeams = useQuery(agentAdditionalTeamsQuery(client, agentId));
  // Both halves are one list: what fails or loads in either is said once.
  const unread = [managers, agentTeams].find((read) => !read.data);
  const reason = usePermissionReason(
    "agent.managers.manage",
    unread ?? managers,
  );
  // Asked only of roles that can list them, so an agent's own admin does
  // not leave a refused decision on every visit.
  const listsMembers = useHasPermission("member.manage");
  const listsTeams = useHasPermission("team.manage");
  // A page of people and a page of teams at a time, as typing pauses.
  const [term, setTerm] = useState("");
  const q = term.trim() || undefined;
  const members = useInfiniteQuery({
    ...memberPagesQuery(client, q),
    enabled: listsMembers && picking,
  });
  const teams = useInfiniteQuery({
    ...teamPagesQuery(client, q),
    enabled: listsTeams && picking,
  });
  // An agent admin who cannot list the workspace still names a person, as
  // the API lets them: from the teams they belong to, whose members they may
  // read.
  const readsMates = !listsMembers && picking;
  const myTeams = useQuery({ ...myTeamsQuery(client), enabled: readsMates });
  const mateTeams = useQueries({
    queries: (readsMates ? (myTeams.data?.items ?? []) : []).map((team) =>
      teamQuery(client, team.id),
    ),
  });
  const mateError = [myTeams, ...mateTeams].find((read) => read.error)?.error;
  const [removing, setRemoving] = useState<{
    kind: AdminKind;
    id: string;
    name: string;
  } | null>(null);
  const me = useMe();
  // Admins manage every agent whatever this list says.
  const everywhere = useHasPermission("agent.managers.manage");
  const losesAccess =
    !everywhere && removing?.kind === "users" && removing.id === me?.user?.id;
  const pickerId = useId();
  const hintId = useId();

  const change = useMutation<
    unknown,
    ApiError,
    { add: boolean; kind: AdminKind; id: string; name: string }
  >({
    mutationFn: async ({ add, kind, id }) => {
      const keys = queryKeysOf(client);
      if (kind === "users") {
        const { receipt_id: _, ...view } = await unwrap(
          add
            ? client.POST("/v1/agents/{id}/managers", {
                params: { path: { id: agentId } },
                body: { user_id: id },
              })
            : client.DELETE("/v1/agents/{id}/managers/{user_id}", {
                params: { path: { id: agentId, user_id: id } },
              }),
        );
        queryClient.setQueryData(keys.agentManagers(agentId), view);
      } else {
        const { receipt_id: _, ...view } = await unwrap(
          add
            ? client.POST("/v1/agents/{id}/additional-teams", {
                params: { path: { id: agentId } },
                body: { team_id: id },
              })
            : client.DELETE("/v1/agents/{id}/additional-teams/{team_id}", {
                params: { path: { id: agentId, team_id: id } },
              }),
        );
        queryClient.setQueryData(keys.agentAdditionalTeams(agentId), view);
      }
    },
    onMutate: () => onOutcome(null),
    onSettled: () => setRemoving(null),
    onSuccess: async (_, { add, name }) => {
      notify(t(add ? "agentAdmins.added" : "agentAdmins.removed", { name }));
      // Naming or dropping the caller (or their team) changes what they
      // administer; the list's summaries name the admins, and the agent's
      // own row says whether anyone administers it.
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).agent(agentId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).assignedAgents,
        }),
        queryClient.invalidateQueries(agentListsFilter(client)),
      ]);
    },
    onError: (error) => {
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "agent.managers.manage", role),
      });
      // Another admin left meanwhile: show the list as it stands now.
      if (isApiError(error, "LAST_AGENT_MANAGER")) {
        void queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).agent(agentId),
        });
      }
    },
  });

  // The picker is locked while a change runs, and a disabled input drops focus
  // to the page. Give it back when the lock lifts, but only if the page still
  // holds it: someone who moved on keeps their place.
  const pickerHadFocus = useRef(false);
  useEffect(() => {
    if (change.isPending || !pickerHadFocus.current) return;
    pickerHadFocus.current = false;
    const picker = document.getElementById(pickerId);
    if (picker && (document.activeElement ?? document.body) === document.body) {
      picker.focus();
    }
  }, [change.isPending, pickerId]);

  useEffect(() => {
    if (picking) document.getElementById(pickerId)?.focus();
  }, [picking, pickerId]);

  if (!managers.data || !agentTeams.data) {
    if (!unread?.error) return <StatusScreen kind="loading" />;
    return isApiError(unread.error, "FORBIDDEN") ? (
      <Text variant="meta">{reason}</Text>
    ) : (
      <LoadFailure error={unread.error} onRetry={() => void unread.refetch()} />
    );
  }
  const named = managers.data.managers;
  const { managing_team: managingTeam, additional_teams: added } =
    agentTeams.data;

  const userIds = new Set(named.map((user) => user.user_id));
  const teamIds = new Set(added.map((row) => row.team_id));
  // The managing team's members already administer the agent.
  const managing = new Set(
    mateTeams
      .find((read) => read.data?.id === managingTeamId)
      ?.data?.members.map((member) => member.user_id),
  );
  const mates = new Map(
    mateTeams
      .flatMap((read) => read.data?.members ?? [])
      .filter(
        (member) =>
          member.disabled_at === null &&
          !userIds.has(member.user_id) &&
          !managing.has(member.user_id),
      )
      .map((member) => [member.user_id, member] as const),
  );
  const people = listsMembers
    ? (members.data?.pages
        .flatMap((page) => page.items)
        .filter(
          (member) =>
            member.disabled_at === null && !userIds.has(member.user_id),
        ) ?? [])
    : [...mates.values()].filter((member) =>
        `${member.display_name ?? ""} ${member.email ?? ""}`
          .toLowerCase()
          .includes(q?.toLowerCase() ?? ""),
      );
  const groups =
    teams.data?.pages
      .flatMap((page) => page.items)
      .filter((row) => !teamIds.has(row.id)) ?? [];
  // "<kind>:<id>", so one picker holds people and teams.
  const options = [
    ...people.map((member) => ({
      value: `users:${member.user_id}`,
      label: member.display_name ?? member.email ?? t("agentAdmins.unnamed"),
      ...(member.email && { description: member.email }),
    })),
    ...groups.map((row) => ({
      value: `teams:${row.id}`,
      label: row.name,
      description: t("agentAdmins.team"),
    })),
  ];
  // Listing the workspace's people is for admins; an agent's own admin picks
  // from their teams' members and is told so.
  const personReason = !listsMembers
    ? mateError
      ? refusalText(t, mateError as ApiError, "agent.managers.manage", role)
      : undefined
    : members.error
      ? refusalText(t, members.error as ApiError, "member.manage", role)
      : undefined;
  const teamReason = !listsTeams
    ? permissionReason(t, "team.manage", role)
    : teams.error
      ? refusalText(t, teams.error as ApiError, "team.manage", role)
      : undefined;
  // Only when neither half can be picked is the button withheld, saying why
  // for both; a list that failed beside one that loaded is said under the
  // picker.
  const addReason =
    personReason && teamReason
      ? personReason === teamReason
        ? personReason
        : `${personReason} ${teamReason}`
      : undefined;
  // Said, not shown by disabling the picker: a picker disabled under the
  // pointer or focus greys out and drops focus to the page.
  // Only unsearched, fully read lists prove nobody is left to add.
  const nothingLeft =
    picking &&
    q === undefined &&
    members.isSuccess &&
    !members.isFetching &&
    !members.hasNextPage &&
    teams.isSuccess &&
    !teams.isFetching &&
    !teams.hasNextPage &&
    people.length === 0 &&
    groups.length === 0;
  // Every teammate an agent's own admin may name is read at once and searched
  // here, so a search term does not change whether any are left.
  const noMatesLeft =
    readsMates &&
    myTeams.isSuccess &&
    !myTeams.isFetching &&
    mateTeams.every((read) => read.isSuccess && !read.isFetching) &&
    mates.size === 0;
  const partial =
    addReason === undefined
      ? members.error
        ? personReason
        : teams.error
          ? teamReason
          : nothingLeft
            ? t("agentAdmins.nothingLeft")
            : undefined
      : undefined;
  // Said under the picker: the whole reason when neither half can be read,
  // else the part that failed or ran out, else what an agent admin who cannot
  // list the workspace may pick.
  const hint =
    addReason ??
    partial ??
    (listsMembers ? undefined : t("agentAdmins.pickMyTeams"));
  // A quiet action like the repository and channel lists use; the confirm
  // dialog still stands between it and the change.
  const removeButton = (kind: AdminKind, id: string, name: string) =>
    manages ? (
      <RowAction
        disabled={change.isPending}
        aria-label={t("agentAdmins.removeFor", { name })}
        onClick={() => setRemoving({ kind, id, name })}
      >
        {t("agentAdmins.remove")}
      </RowAction>
    ) : undefined;

  // Everyone who manages the agent, one a row, and how each came to.
  const rows = [
    ...managingTeam.manager_names.map((name, at) => ({
      key: `m:${at}`,
      name: name ?? t("agentAdmins.unnamed"),
      photo: undefined,
      badges: null,
      email: null,
      how: t("agentAdmins.viaTeam"),
      remove: undefined,
    })),
    ...named.map((user) => {
      const name = user.display_name ?? user.email ?? t("agentAdmins.unnamed");
      return {
        key: `u:${user.user_id}`,
        name,
        photo: user.photo_url ?? undefined,
        badges:
          user.user_id === me?.user?.id ? (
            <Badge>{t("members.you")}</Badge>
          ) : null,
        email: user.display_name === null ? null : (user.email ?? null),
        how: t("agentAdmins.direct"),
        remove: removeButton("users", user.user_id, name),
      };
    }),
    ...added.map((row) => ({
      key: `t:${row.team_id}`,
      name: row.name,
      photo: undefined,
      email: null,
      badges: (
        <>
          <Badge>{t("agentAdmins.team")}</Badge>
          {row.team_id === managingTeamId ? (
            <Badge variant="blue">{t("agentAdmins.alsoManaging")}</Badge>
          ) : null}
        </>
      ),
      how: t("agentAdmins.directTeam", { count: row.manager_names.length }),
      remove: removeButton("teams", row.team_id, row.name),
    })),
  ];

  const list = (
    <>
      {added
        .filter((row) => row.manager_names.length === 0)
        .map((row) => (
          <Alert key={row.team_id} variant="amber">
            <AlertDescription>
              {t("agentAdmins.noActive", { team: row.name })}
            </AlertDescription>
          </Alert>
        ))}
      {rows.length === 0 ? (
        <EmptyState framed size="sm" title={t("agentAdmins.empty")} />
      ) : (
        <TableContainer label={t("agentAdmins.title")} framed>
          <Table stackOnPhone={true} aria-label={t("agentAdmins.title")}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t("agentAdmins.name")}</TableHead>
                <TableHead scope="col" ratio={2}>
                  {t("agentAdmins.how")}
                </TableHead>
                {manages ? (
                  <TableHead scope="col" variant="actions">
                    <span className="sr-only">{t("agentAdmins.remove")}</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ key, name, photo, badges, email, how, remove }) => (
                <TableRow key={key}>
                  <TableCell
                    lead={<MemberPhoto name={name} photo={photo} />}
                    summary={<TableFacts facts={[how, email]} />}
                  >
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Text as="span" weight="medium">
                        {name}
                      </Text>
                      {badges}
                      {email ? (
                        <Text
                          as="span"
                          variant="meta"
                          className="max-md:hidden"
                        >
                          {email}
                        </Text>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell>{how}</TableCell>
                  {manages ? (
                    <TableCell variant="actions" keepOnPhone={true}>
                      {remove}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </>
  );

  return (
    <>
      {manages && picking ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={pickerId}>
            {t("agentAdmins.pick")}
          </label>
          <div className="w-72 max-w-full min-w-0 flex-1 sm:flex-none">
            <Combobox
              id={pickerId}
              aria-describedby={hint ? hintId : undefined}
              options={options}
              value={null}
              clearOnSelect
              maxLength={SEARCH_MAX}
              // Locked while a change is in flight: the picker clears its query on
              // select, so a choice made now would be dropped with nothing to retry.
              disabled={change.isPending}
              filter="none"
              onQueryChange={setTerm}
              debounceMs={SEARCH_SETTLE_MS}
              hasMore={members.hasNextPage || teams.hasNextPage}
              onLoadMore={() => {
                if (members.hasNextPage) void members.fetchNextPage();
                if (teams.hasNextPage) void teams.fetchNextPage();
              }}
              // Choosing from the results adds at once; there is no second
              // button to leave disabled.
              onValueChange={(value, option) => {
                const [kind, id] = value.split(":") as [AdminKind, string];
                pickerHadFocus.current =
                  document.activeElement === document.getElementById(pickerId);
                change.mutate({ add: true, kind, id, name: option.label });
              }}
              placeholder={t(
                listsTeams
                  ? "agentAdmins.pickPlaceholder"
                  : "agentAdmins.pickPeoplePlaceholder",
              )}
              loading={
                members.isFetching ||
                teams.isFetching ||
                myTeams.isFetching ||
                mateTeams.some((read) => read.isFetching)
              }
              loadingMessage={t("agentAdmins.pickLoading")}
              emptyMessage={t(
                nothingLeft
                  ? "agentAdmins.nothingLeft"
                  : noMatesLeft
                    ? "agentAdmins.nothingLeftMyTeams"
                    : "agentAdmins.pickEmpty",
              )}
              resultCountMessage={(count) =>
                t("agentAdmins.pickCount", { count })
              }
            />
          </div>
          {hint ? (
            <Text id={hintId} variant="meta" className="basis-full">
              {hint}
            </Text>
          ) : null}
        </div>
      ) : null}
      {list}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t("agentAdmins.removeTitle", { name: removing?.name ?? "" })}
        consequence={
          losesAccess
            ? t("agentAdmins.removeSelfConsequence")
            : t("agentAdmins.removeConsequence")
        }
        confirmLabel={t("agentAdmins.remove")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={change.isPending}
        onConfirm={() => {
          if (removing) change.mutate({ add: false, ...removing });
        }}
      />
    </>
  );
}

/**
 * The agents the viewer was named admin of. Admins hold the right
 * on every agent, so a list of some would mislead them and they get nothing.
 */
export function AdministeredAgents() {
  const { t } = useI18n();
  const { client } = useWerft();
  const everywhere = useHasPermission("agent.managers.manage");
  const administered = useQuery({
    ...assignedAgentsQuery(client),
    enabled: !everywhere,
  });
  if (everywhere || administered.isPending) return null;
  const items = administered.data?.items ?? [];

  return (
    <Section title={t("agentAdmins.mine.title")}>
      <div className={SECTION_BODY}>
        {administered.error ? (
          <LoadFailure
            error={administered.error}
            onRetry={() => void administered.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState title={t("agentAdmins.mine.empty")} />
        ) : (
          <>
            <Text variant="meta">{t("agentAdmins.mine.intro")}</Text>
            <RowList>
              {items.map((agent) => (
                <RowListItem
                  key={agent.id}
                  className={`${ADMIN_ROW} ${OPENS_ROW}`}
                >
                  <TextLink
                    asChild
                    className={`${ROW_LINK} [overflow-wrap:anywhere]`}
                  >
                    <Link to="/agents/$id" params={{ id: agent.id }}>
                      {agent.name}
                    </Link>
                  </TextLink>
                  <Text
                    as="span"
                    variant="meta"
                    className="ml-auto [overflow-wrap:anywhere]"
                  >
                    {agent.slug}
                  </Text>
                </RowListItem>
              ))}
            </RowList>
            {items.length >= ADMINISTERED_LIST_LIMIT ? (
              <Text variant="meta">
                {t("agentAdmins.mine.truncated", {
                  count: ADMINISTERED_LIST_LIMIT,
                })}
              </Text>
            ) : null}
          </>
        )}
      </div>
    </Section>
  );
}
