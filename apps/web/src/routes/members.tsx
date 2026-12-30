import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  MemberRefusal,
  MemberRow,
  MemberVerdict,
  MemberView,
  WorkspaceRole,
} from "@werft-ai/contracts";
import { useMemberPages, useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  FilterBar,
  LinkTab,
  LinkTabs,
  NativeSelect,
  NativeSelectOption,
  Page,
  RefusalNote,
  RelativeTime,
  RowMenu,
  RowMenuItem,
  SearchInput,
  StatusText,
  TableCell,
  TableFacts,
  TableRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useCallback, useState } from "react";
import {
  firstMembersQuery,
  invitesQuery,
  queryKeysOf,
} from "../api/queries.ts";
import {
  offeredActions,
  offeredInviteRoles,
  permissionReason,
  roleLabel,
  useHasPermission,
  useMe,
  usePermissionReason,
  useRole,
  WORKSPACE_ROLE_VALUES,
} from "../auth/guard.tsx";
import { MemberPhoto } from "../components/agent-avatar.tsx";
import { CompanyAccountApart } from "../components/company-account-apart.tsx";
import {
  CursorListFailure,
  ListPagination,
  useCursorPage,
  useListFrom,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { LONG_CELL, MemberTableFrame } from "../components/member-table.tsx";
import {
  NoPrimaryOwner,
  PrimaryOwnerNotice,
} from "../components/no-primary-owner.tsx";
import { reasonCode } from "../components/refusal.ts";
import { RoleBadge } from "../components/role-badge.tsx";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { InviteDialog } from "./invite-dialog.tsx";
import {
  type AskedOfMember,
  MemberActionDialog,
  UnconfirmedTokensDialog,
} from "./member-dialogs.tsx";
import { TeamCreateButton } from "./team-create-dialog.tsx";

type MemberAction = "role" | "disable" | "enable" | "unblock";

// What each server reason says beside the control it withholds. `unchanged`
// withholds nothing: the write would answer 200 and change nothing.
const REASONS: Record<
  MemberAction,
  Partial<Record<MemberRefusal, MessageKey>>
> = {
  role: {
    primary_owner: "members.primaryOwnerKept",
    self_protected: "members.roleSelf",
    last_owner: "members.roleLastAdmin",
    member_disabled: "members.roleDisabled",
    account_disabled: "members.roleAccountDisabled",
  },
  disable: {
    primary_owner: "members.primaryOwnerKept",
    self_protected: "members.disableSelf",
    last_owner: "members.disableLastAdmin",
  },
  enable: {
    account_disabled: "members.enableAccountDisabled",
  },
  unblock: {},
};

/** Turning them on here cannot work yet, and choosing it says what would. */
const waitsForCompany = (verdict: MemberVerdict | undefined) =>
  verdict?.allowed === false && verdict.reason === "company_account_off";

function reasonOf(
  t: Translate,
  action: MemberAction,
  verdict: MemberVerdict,
): string | undefined {
  if (
    verdict.allowed ||
    verdict.reason === "unchanged" ||
    waitsForCompany(verdict)
  )
    return undefined;
  const key = REASONS[action][verdict.reason];
  return t(key ?? errorKey(verdict.reason.toUpperCase()));
}

/**
 * What a refused member action says. The server's reasons are its error
 * codes lower-cased, so a 403 or 409 reads exactly like the reason on the
 * control the row withholds; the server's own sentence follows it.
 */
export function memberRefusal(
  t: Translate,
  error: ApiError,
  role: string | undefined,
  action?: MemberAction,
) {
  if (error.code === "FORBIDDEN")
    return permissionReason(t, "member.manage", role);
  if (reasonCode(error) === "primary_owner")
    return t("members.primaryOwnerKept");
  if (reasonCode(error) === "company_account_off")
    return t("members.companyAccount.off");
  if (reasonCode(error) === "address_stays")
    return t("members.invite.disabledHint", {
      name: (error.details as { member_name: string }).member_name,
    });
  const reason = error.code.toLowerCase() as MemberRefusal;
  const key = action ? REASONS[action][reason] : undefined;
  return t(key ?? errorKey(error.code));
}

/**
 * The 멤버 page: its head and the 멤버 · 팀 · 초대 tabs, each an address of its
 * own. A tab the viewer may not manage is not offered; 팀 always is, since
 * anyone sees the teams they are in there.
 */
export function MembersLayout() {
  const { t } = useI18n();
  // One toast for the tabs and the team pages under them, so a notice
  // outlives the screen that raised it.
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <MembersPage />
    </ToastProvider>
  );
}

function MembersPage() {
  const { t } = useI18n();
  const { client } = useWerft();
  const { pathname } = useLocation();
  const manages = useHasPermission("member.manage");
  const invites = useQuery({ ...invitesQuery(client), enabled: manages });
  const waiting = invites.data?.items.filter(
    (invite) => invite.status === "pending",
  ).length;
  // The router also serves a tab with a slash at its end.
  const path = pathname.replace(/\/$/, "");
  const onTeamList = path === "/members/teams";
  const onTeams = onTeamList || path.startsWith("/members/teams/");
  const onInvites = path === "/members/invites";

  // The open tab's one primary action sits at the head's end, as on the
  // agents page.
  return (
    <Page
      title={t("nav.members")}
      description={onTeams || manages ? undefined : t("members.withheld")}
      actions={
        path === "/members" || onInvites ? (
          <InviteButton />
        ) : onTeamList ? (
          <TeamCreateButton />
        ) : undefined
      }
    >
      <div className="flex flex-col gap-[var(--werft-space-block)]">
        <LinkTabs aria-label={t("members.tabs")}>
          {manages ? (
            <LinkTab asChild current={!onTeams && !onInvites}>
              <Link to="/members" activeOptions={{ exact: true }}>
                {t("members.tab.members")}
              </Link>
            </LinkTab>
          ) : null}
          <LinkTab asChild current={onTeams}>
            <Link to="/members/teams" activeOptions={{ exact: true }}>
              {t("members.tab.teams")}
            </Link>
          </LinkTab>
          {manages ? (
            <LinkTab
              asChild
              current={onInvites}
              count={waiting}
              countLabel={
                waiting === undefined
                  ? undefined
                  : t("members.invites.waiting", { count: waiting })
              }
            >
              <Link to="/members/invites" activeOptions={{ exact: true }}>
                {t("members.tab.invites")}
              </Link>
            </LinkTab>
          ) : null}
        </LinkTabs>
        <Outlet />
      </div>
    </Page>
  );
}

export type RoleFilter = "all" | WorkspaceRole;

/** The search box and the role choice over the 멤버 and 초대 lists. */
export function PeopleToolbar({
  searchLabel,
  query,
  onQuery,
  role,
  onRole,
}: {
  readonly searchLabel: string;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly role: RoleFilter;
  readonly onRole: (role: RoleFilter) => void;
}) {
  const { t } = useI18n();
  return (
    <FilterBar>
      <SearchInput
        type="search"
        data-people-search=""
        aria-label={searchLabel}
        placeholder={searchLabel}
        maxLength={SEARCH_MAX}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
      />
      <NativeSelect
        aria-label={t("members.column.role")}
        value={role}
        onChange={(event) => onRole(event.target.value as RoleFilter)}
      >
        <NativeSelectOption value="all">
          {t("members.allRoles")}
        </NativeSelectOption>
        {WORKSPACE_ROLE_VALUES.map((value) => (
          <NativeSelectOption key={value} value={value}>
            {roleLabel(t, value)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </FilterBar>
  );
}

/** Takes the keyboard when what held it has left the list. */
export const peopleSearch = () =>
  document.querySelector<HTMLElement>("[data-people-search]");

/** The empty list a search or a role choice leaves. */
export function NoPeople({
  title,
  searched,
  role,
  onClear,
}: {
  readonly title: string;
  readonly searched: boolean;
  readonly role: RoleFilter;
  readonly onClear: () => void;
}) {
  const { t } = useI18n();
  return searched ? (
    <EmptyState
      framed
      title={title}
      description={t("members.noMatchHint")}
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            onClear();
            // The button leaves with the empty state.
            peopleSearch()?.focus();
          }}
        >
          {t("members.clearSearch")}
        </Button>
      }
    />
  ) : (
    <EmptyState
      framed
      title={
        role === "all"
          ? title
          : t("members.filter.empty", { role: roleLabel(t, role) })
      }
    />
  );
}

/**
 * The 멤버 tab: the first page, more on request, searched on the server.
 * Without member.manage the page head already says why.
 */
export function MembersScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const manages = useHasPermission("member.manage");
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const q = useSearchTerm(query);
  const members = useMemberPages(q, { enabled: manages });
  // The head's invite button reads this too (same cache entry); when only it
  // fails, the button is gone and this screen says why.
  const probe = useQuery({ ...firstMembersQuery(client), enabled: manages });
  const [from, goTo] = useListFrom();
  const keep = useCallback(
    (member: { role: string }) =>
      roleFilter === "all" || member.role === roleFilter,
    [roleFilter],
  );
  const listed = useCursorPage({ list: members, from, keep, goTo });

  if (!manages) return null;

  const toFirstPage = () => {
    if (from > 1) goTo(1, { replace: true });
  };
  const find = (next: string) => {
    setQuery(next);
    toFirstPage();
  };
  const items = members.data?.pages.flatMap((page) => page.items) ?? [];
  const kept = items.find(
    (member) =>
      member.primary_owner &&
      member.blocked_at &&
      member.company_account?.ended_by,
  );
  const shown = listed.items.map((member) => ({
    ...member,
    actions: offeredActions(member),
  }));
  const retry = () => {
    if (members.error) void members.refetch();
    if (probe.error) void probe.refetch();
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <NoPrimaryOwner />
      {kept ? (
        <PrimaryOwnerNotice
          text={t("members.companyAccount.kept", { name: kept.display_name })}
          link={t("members.companyAccount.keptHow")}
        />
      ) : null}
      <PeopleToolbar
        searchLabel={t("members.search")}
        query={query}
        onQuery={find}
        role={roleFilter}
        onRole={(role) => {
          setRoleFilter(role);
          toFirstPage();
        }}
      />
      {members.isPending ? (
        <StatusScreen kind="loading" />
      ) : members.error && items.length === 0 ? (
        isApiError(members.error, "FORBIDDEN") ? (
          <StatusScreen kind="forbidden" />
        ) : (
          <LoadFailure error={members.error} onRetry={retry} />
        )
      ) : (
        <>
          <MemberTable
            items={shown}
            empty={
              <NoPeople
                title={t(q === undefined ? "members.empty" : "members.noMatch")}
                searched={q !== undefined}
                role={roleFilter}
                onClear={() => find("")}
              />
            }
          />
          <CursorListFailure list={members} />
          <ListPagination list={listed} />
          <Text variant="meta">{t("members.primaryOwnerDoes")}</Text>
          {/* While the list has its own failure on screen, that alert speaks
              for the outage. */}
          {probe.error &&
          !members.error &&
          !isApiError(probe.error, "FORBIDDEN") ? (
            <LoadFailure error={probe.error} onRetry={retry} />
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * The head button of the 멤버 and 초대 tabs. It waits on the first member page
 * for the roles it may offer.
 */
function InviteButton() {
  const { t } = useI18n();
  const { client } = useWerft();
  const manages = useHasPermission("member.manage");
  const members = useQuery({ ...firstMembersQuery(client), enabled: manages });
  const reason = usePermissionReason("member.manage", members);
  // The read is the permission probe: when it failed, nobody knows, and the
  // list under the head says why.
  const failed = members.isError && !isApiError(members.error, "FORBIDDEN");
  if (!manages || failed) return null;
  return (
    <InviteDialog
      reason={reason}
      assignableRoles={offeredInviteRoles(members.data)}
      refusal={(error, role) => memberRefusal(t, error, role)}
    />
  );
}

type LeftWithoutAdmin = {
  readonly name: string;
  readonly agents: readonly { id: string; name: string }[];
};

const menuButtonOf = (userId: string | undefined) =>
  document.querySelector<HTMLElement>(
    `[data-member-id="${userId}"] button[aria-haspopup=menu]`,
  ) ?? peopleSearch();

function MemberTable({
  items,
  empty,
}: {
  /** The rows shown: the loaded members the role choice lets through. */
  readonly items: readonly MemberRow[];
  /** Stands in for the table while it has no rows. */
  readonly empty: ReactNode;
}) {
  const { t, locale } = useI18n();
  const notify = useNotify();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const viewerRole = useRole();
  const self = useMe()?.user?.id;
  const navigate = useNavigate();
  // Kept once answered: the dialog says it while it closes, and hands the
  // keyboard back to that row.
  const [asked, setAsked] = useState<AskedOfMember | null>(null);
  const [asking, setAsking] = useState(false);
  // Whose tokens are shown; the row is read from the list as it is now.
  const [tokensOf, setTokensOf] = useState<string>();
  const [tokensOpen, setTokensOpen] = useState(false);
  const [left, setLeft] = useState<LeftWithoutAdmin | null>(null);
  // Whose company account is still off, kept like `asked` while it closes.
  const [waiting, setWaiting] = useState<MemberRow | null>(null);
  const [waitingOpen, setWaitingOpen] = useState(false);

  const reload = () =>
    queryClient.invalidateQueries({ queryKey: queryKeysOf(client).members });
  const fail = (error: ApiError, action: MemberAction) => {
    // These are confirmed in a dialog that has closed by now. Lifting a login
    // block has none: it is said beside the row's menu.
    if (action !== "unblock")
      notify(memberRefusal(t, error, viewerRole, action), { tone: "error" });
    // A refusal means the rows' verdicts were stale: read them again.
    if (error.status === 403 || error.status === 409) void reload();
  };

  const changeRole = useMutation<
    MemberView,
    ApiError,
    { member: MemberRow; role: WorkspaceRole }
  >({
    mutationFn: ({ member, role }) =>
      unwrap(
        client.PATCH("/v1/members/{user_id}", {
          params: { path: { user_id: member.user_id } },
          body: { role },
        }),
      ),
    onSuccess: async (updated) => {
      notify(
        t("members.roleChanged", {
          name: updated.display_name,
          role: roleLabel(t, updated.role),
        }),
      );
      await reload();
    },
    onError: (error) => fail(error, "role"),
    // After the list is read again, so a row the role choice now drops is
    // gone before the keyboard looks for it.
    onSettled: () => setAsking(false),
  });

  const setAccess = useMutation<
    {
      member: MemberView;
      receipt_id: string | null;
      agents_left_without_manager: readonly { id: string; name: string }[];
    },
    ApiError,
    { member: MemberRow; enable: boolean }
  >({
    mutationFn: ({ member, enable }) => {
      const params = { path: { user_id: member.user_id } };
      return unwrap(
        enable
          ? client.POST("/v1/members/{user_id}/enable", { params, body: {} })
          : client.POST("/v1/members/{user_id}/disable", { params, body: {} }),
      );
    },
    onSuccess: async (result, { member, enable }) => {
      setAsking(false);
      setAsked({ member, to: enable ? "enable" : "disable" });
      const name = result.member.display_name;
      const agents = result.agents_left_without_manager;
      // Never refused: the person is cut off, and these agents wait for a new
      // owner. The notice over the list stays until the next change.
      setLeft(!enable && agents.length > 0 ? { name, agents } : null);
      if (enable || agents.length === 0)
        notify(t(enable ? "members.enabled" : "members.disabled", { name }));
      void queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).invites,
      });
      await reload();
    },
    onError: (error, { enable }) => {
      setAsking(false);
      fail(error, enable ? "enable" : "disable");
    },
  });

  const unblock = useMutation<{ member: MemberView }, ApiError, MemberRow>({
    mutationFn: (member) =>
      unwrap(
        client.POST("/v1/members/{user_id}/unblock", {
          params: { path: { user_id: member.user_id } },
        }),
      ),
    onSuccess: async ({ member }) => {
      notify(t("members.unblocked", { name: member.display_name }));
      await reload();
    },
    onError: (error) => fail(error, "unblock"),
  });

  const ask = (next: AskedOfMember) => {
    setAsked(next);
    setAsking(true);
  };
  const waitForCompany = (member: MemberRow) => {
    setWaiting(member);
    setWaitingOpen(true);
  };
  const busy = changeRole.isPending || setAccess.isPending || unblock.isPending;

  return (
    <>
      {/* Empty until it has something to say, so a screen reader hears it. */}
      <output className="block empty:hidden">
        {left ? <LeftWithoutAdminNotice {...left} /> : null}
      </output>
      {items.length === 0 ? (
        empty
      ) : (
        <MemberTableFrame label={t("members.tableLabel")}>
          {items.map((member) => {
            const disabled = member.disabled_at !== null;
            const nextRole = member.role === "owner" ? "member" : "owner";
            const blocked = !disabled && Boolean(member.blocked_at);
            const state = (
              <StatusText
                status={disabled ? "idle" : blocked ? "failed" : "done"}
              >
                {t(
                  disabled
                    ? "members.state.suspended"
                    : blocked
                      ? "members.state.blocked"
                      : "members.state.active",
                )}
              </StatusText>
            );
            const endedBy =
              (disabled || blocked) && member.company_account?.ended_by
                ? t("members.companyAccount.from", {
                    provider: member.company_account.ended_by,
                  })
                : null;
            const apart =
              (member.company_account?.unlinked_from ??
              member.company_account?.to_connect) ? (
                <CompanyAccountApart
                  name={member.display_name}
                  provider={member.company_account.unlinked_from}
                  off={disabled || blocked}
                  wayIn={member.company_account.way_in}
                />
              ) : null;
            const tokens = member.token_revocations ?? [];
            const settling = tokens.some(
              (token) => token.state === "unconfirmed",
            ) ? (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto whitespace-normal p-0 text-left"
                aria-label={t("members.tokens.openFor", {
                  name: member.display_name,
                })}
                onClick={() => {
                  setTokensOf(member.user_id);
                  setTokensOpen(true);
                }}
              >
                {t("members.tokens.unconfirmed")}
              </Button>
            ) : tokens.length > 0 ? (
              <StatusText status="run" className="whitespace-normal">
                {t("members.tokens.revoking")}
              </StatusText>
            ) : null;
            // An older server sends no time at all: that is not "never".
            const lastSeen = member.last_active_at ? (
              <RelativeTime
                value={member.last_active_at}
                locale={locale}
                tableForm
              />
            ) : member.last_active_at === null ? (
              t("members.lastSeen.never")
            ) : null;
            const teams = member.teams?.map((team) => team.name).join(", ");
            return (
              <TableRow
                key={member.user_id}
                data-disabled={disabled}
                data-member-id={member.user_id}
              >
                <TableCell
                  lead={
                    <MemberPhoto
                      name={member.display_name}
                      photo={member.photo_url}
                    />
                  }
                  summary={
                    <>
                      <span className="block truncate">{member.email}</span>
                      {disabled || blocked || apart || teams ? (
                        <TableFacts
                          facts={[
                            disabled || blocked ? state : null,
                            endedBy,
                            apart,
                            settling,
                            teams,
                          ]}
                        />
                      ) : null}
                    </>
                  }
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Text
                      as="span"
                      weight="medium"
                      truncate
                      // It gives way; its badge does not.
                      className="min-w-12"
                      data-gives=""
                      title={member.display_name}
                    >
                      {member.display_name}
                    </Text>
                    {member.user_id === self ? (
                      <Text as="span" variant="meta" className="shrink-0">
                        ({t("members.you")})
                      </Text>
                    ) : null}
                    {member.primary_owner ? (
                      <Badge variant="gray">{t("permissions.owner")}</Badge>
                    ) : member.role === "member" ? null : (
                      <RoleBadge role={member.role} />
                    )}
                  </span>
                </TableCell>
                <TableCell>
                  <span className="flex flex-wrap items-center gap-x-2">
                    {state}
                    {endedBy ? (
                      <Text as="span" variant="meta" className="basis-full">
                        {endedBy}
                      </Text>
                    ) : null}
                    {apart ? <span className="basis-full">{apart}</span> : null}
                    {settling}
                  </span>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  <span className={LONG_CELL}>{member.email}</span>
                </TableCell>
                <TableCell title={teams}>
                  {/* An older server names no teams: that is not "none". */}
                  {teams === "" ? (
                    <>
                      <span aria-hidden="true">—</span>
                      <span className="sr-only">{t("members.noTeams")}</span>
                    </>
                  ) : (
                    <span className={LONG_CELL}>{teams}</span>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {lastSeen}
                </TableCell>
                <TableCell variant="actions" keepOnPhone={true}>
                  {/* Disabling revoked the keys and froze the sessions. */}
                  {disabled ? (
                    <Button
                      asChild
                      size="sm"
                      variant="outline"
                      className="mr-1.5"
                    >
                      <Link
                        to="/members/$userId/frozen"
                        params={{ userId: member.user_id }}
                      >
                        {t("members.frozen.title")}
                      </Link>
                    </Button>
                  ) : null}
                  <RowMenu
                    row
                    text={t("members.column.actions")}
                    label={t("members.menuFor", { name: member.display_name })}
                    disabled={busy}
                  >
                    {(close) => (
                      <>
                        {disabled ? null : (
                          <RowMenuItem
                            onSelect={() => {
                              close();
                              void navigate({
                                to: "/members/$userId/keys",
                                params: { userId: member.user_id },
                              });
                            }}
                          >
                            {t("members.keys.open")}
                          </RowMenuItem>
                        )}
                        <RowMenuItem
                          reason={reasonOf(
                            t,
                            "role",
                            member.actions.change_role[nextRole],
                          )}
                          onSelect={() => {
                            close();
                            ask({ member, to: nextRole });
                          }}
                        >
                          {t(
                            nextRole === "owner"
                              ? "members.promote"
                              : "members.demote",
                          )}
                        </RowMenuItem>
                        {blocked && member.actions.unblock ? (
                          <RowMenuItem
                            reason={reasonOf(
                              t,
                              "unblock",
                              member.actions.unblock,
                            )}
                            onSelect={() => {
                              close();
                              if (waitsForCompany(member.actions.unblock))
                                waitForCompany(member);
                              else unblock.mutate(member);
                            }}
                          >
                            {t("members.unblock")}
                          </RowMenuItem>
                        ) : null}
                        {disabled ? (
                          <RowMenuItem
                            reason={reasonOf(
                              t,
                              "enable",
                              member.actions.enable,
                            )}
                            onSelect={() => {
                              close();
                              if (waitsForCompany(member.actions.enable))
                                waitForCompany(member);
                              else ask({ member, to: "enable" });
                            }}
                          >
                            {t("members.enable")}
                          </RowMenuItem>
                        ) : (
                          <RowMenuItem
                            tone="danger"
                            reason={reasonOf(
                              t,
                              "disable",
                              member.actions.disable,
                            )}
                            onSelect={() => {
                              close();
                              ask({ member, to: "disable" });
                            }}
                          >
                            {t("members.disable")}
                          </RowMenuItem>
                        )}
                      </>
                    )}
                  </RowMenu>
                </TableCell>
              </TableRow>
            );
          })}
        </MemberTableFrame>
      )}
      {unblock.error ? (
        <RefusalNote>
          {memberRefusal(t, unblock.error, viewerRole, "unblock")}
        </RefusalNote>
      ) : null}
      <MemberActionDialog
        asked={asked}
        open={asking}
        busy={busy}
        onClose={() => setAsking(false)}
        onConfirm={({ member, to }) => {
          if (to === "enable" || to === "disable")
            setAccess.mutate({ member, enable: to === "enable" });
          else changeRole.mutate({ member, role: to });
        }}
        fallbackFocus={() => menuButtonOf(asked?.member.user_id)}
      />
      <ConfirmDialog
        open={waitingOpen}
        onOpenChange={setWaitingOpen}
        title={t("members.companyAccount.title", {
          provider: waiting?.company_account?.off_at ?? "",
        })}
        consequence={t("members.companyAccount.why", {
          name: waiting?.display_name ?? "",
        })}
        confirmLabel={t("members.companyAccount.ok")}
        cancelLabel={null}
        onConfirm={() => setWaitingOpen(false)}
        fallbackFocus={() => menuButtonOf(waiting?.user_id)}
      />
      <UnconfirmedTokensDialog
        member={items.find((one) => one.user_id === tokensOf)}
        open={tokensOpen}
        onClose={() => setTokensOpen(false)}
        returnFocus={() => menuButtonOf(tokensOf)?.focus()}
      />
    </>
  );
}

/** After a member is disabled: the agents no one manages now, and the way there. */
function LeftWithoutAdminNotice({ name, agents }: LeftWithoutAdmin) {
  const { t } = useI18n();
  const assigns = useHasPermission("agent.without_manager.assign");
  return (
    <Alert variant="amber">
      <AlertDescription>
        {t("members.leftWithoutAdmin", {
          name,
          count: agents.length,
          agents: agents.map((agent) => agent.name).join(", "),
        })}{" "}
        {assigns ? (
          <TextLink asChild>
            <Link to="/agents/ownerless">{t("members.assignAdmins")}</Link>
          </TextLink>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
