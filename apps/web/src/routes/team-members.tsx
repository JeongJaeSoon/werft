import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { TeamDetail, TeamMemberRole } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  Combobox,
  ConfirmDialog,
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
  FieldDescription,
  FieldLabel,
  FilterBar,
  ItemCount,
  PHONE_QUERY,
  RefusalNote,
  RemoveButton,
  RowLink,
  RowList,
  RowListItem,
  RowMenu,
  RowMenuItem,
  SearchInput,
  SegmentedControl,
  SegmentedControlItem,
  SettingsSection,
  StatusText,
  TableCell,
  TableFacts,
  TableHead,
  TableRow,
  TableTime,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { queryKeysOf } from "../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../auth/guard.tsx";
import { MemberPhoto } from "../components/agent-avatar.tsx";
import { ChoiceWindow } from "../components/choice-window.tsx";
import { MakingFoot } from "../components/making-foot.tsx";
import { LONG_CELL, MemberTableFrame } from "../components/member-table.tsx";
import { type PickablePerson, usePeople } from "../components/people-picker.ts";
import { SEARCH_MAX, SEARCH_SETTLE_MS } from "../components/search-term.ts";
import { useSentPress } from "../components/sent-press.ts";
import { useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { FormDialog } from "./settings-entries.tsx";
import { TEAM_ROLE_LABEL } from "./team-directory.tsx";

type TeamMember = TeamDetail["members"][number];

const TEAM_ROLES: readonly TeamMemberRole[] = ["manager", "member"];

type TeamRoleFilter = "all" | TeamMemberRole;

/** The server changes no one whose workspace membership is suspended. */
const isActive = (member: TeamMember) => member.disabled_at === null;
const manages = (member: TeamMember) =>
  isActive(member) && member.role === "manager";

function matches(member: TeamMember, needle: string): boolean {
  return [member.display_name, member.email].some(
    (text) => text?.normalize("NFKC").toLowerCase().includes(needle) ?? false,
  );
}

/** People of the team to give a role, or to take out of it (`null`). */
interface Change {
  readonly members: readonly TeamMember[];
  readonly to: TeamMemberRole | null;
}

/**
 * Who could take over when a change would leave the team no active manager:
 * the server refuses that change, so one of them is made a manager first.
 */
function successorsOf(
  team: TeamDetail,
  { members, to }: Change,
): readonly TeamMember[] {
  if (to === "manager") return [];
  const going = new Set(members.map((member) => member.user_id));
  const staying = team.members.filter(
    (member) => isActive(member) && !going.has(member.user_id),
  );
  return members.some(manages) && !staying.some(manages) ? staying : [];
}

export function TeamMembers({ team }: { readonly team: TeamDetail }) {
  const { t, locale } = useI18n();
  const notify = useNotify();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const changes = team.actions?.includes("team.members.manage") ?? false;
  // Whoever is in a team with a role or an exception of its own holds what
  // that gives, so only an owner says who that is.
  const everyTeam = useHasPermission("team.manage");
  const heldByOwners = changes && team.has_assignment === true && !everyTeam;
  const movesPeople = changes && !heldByOwners;
  // The server sends an email only to those who read the member list.
  const emails = team.members.some((member) => member.email !== undefined);
  const nameOf = (member: TeamMember) =>
    member.display_name ?? member.email ?? t("agentAdmins.unnamed");
  const [asking, setAsking] = useState<Change | null>(null);
  const [successor, setSuccessor] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<TeamRoleFilter>("all");
  const search = useRef<HTMLInputElement>(null);
  const successorId = useId();
  // On a phone people are chosen only once it is asked for: until then a row
  // has its name and its own button.
  const phone = useMediaQuery(PHONE_QUERY, false);
  const [several, setSeveral] = useState(false);
  const choosing = changes && (!phone || several);
  const onlyChoosing = phone && several;
  const everyone = useRef<HTMLButtonElement>(null);
  const [roleOpener, setRoleOpener] = useState<HTMLElement | null>(null);
  const [pickingRole, setPickingRole] = useState(false);
  useEffect(() => {
    if (onlyChoosing) everyone.current?.focus();
  }, [onlyChoosing]);
  const stopChoosing = () => {
    setSeveral(false);
    setChosen(new Set());
  };

  const setRole = (userId: string, next: TeamMemberRole) =>
    unwrap(
      client.PATCH("/v1/teams/{team_id}/members/{user_id}", {
        params: { path: { team_id: team.id, user_id: userId } },
        body: { role: next },
      }),
    );
  const sent = useSentPress();
  const apply = useMutation<
    { done: TeamMember[]; failed: { member: TeamMember; error: ApiError }[] },
    ApiError,
    Change & { readonly successor?: string | null },
    ReturnType<typeof sent>
  >({
    mutationFn: async ({ members, to, successor: next }) => {
      if (next) await setRole(next, "manager");
      const done: TeamMember[] = [];
      const failed: { member: TeamMember; error: ApiError }[] = [];
      for (const member of members) {
        try {
          await (to === null
            ? unwrap(
                client.DELETE("/v1/teams/{team_id}/members/{user_id}", {
                  params: {
                    path: { team_id: team.id, user_id: member.user_id },
                  },
                }),
              )
            : setRole(member.user_id, to));
          done.push(member);
        } catch (error) {
          failed.push({ member, error: error as ApiError });
        }
      }
      return { done, failed };
    },
    onMutate: () => {
      setRefused(null);
      return sent();
    },
    onSettled: async () => {
      setAsking(null);
      await refreshTeam(queryClient, client, team.id);
    },
    onSuccess: ({ done, failed }, { to }, stands) => {
      const [first] = done;
      if (first) {
        // Whoever was refused stays chosen, to be tried again.
        setChosen(new Set(failed.map(({ member }) => member.user_id)));
        notify(
          to === null
            ? t("teams.memberRemoved", { name: nameOf(first) })
            : done.length === 1
              ? t("teams.roleChanged", {
                  name: nameOf(first),
                  role: t(TEAM_ROLE_LABEL[to]),
                })
              : t("teams.rolesChanged", {
                  count: done.length,
                  role: t(TEAM_ROLE_LABEL[to]),
                }),
        );
      }
      if (failed.length === 0) {
        setSeveral(false);
        return;
      }
      const why = reasons(
        t,
        role,
        failed.map(({ member, error }) => ({ name: nameOf(member), error })),
      ).join(" ");
      if (stands(why)) setRefused(why);
    },
    onError: (error) =>
      setRefused(refusalText(t, error, "team.members.manage", role)),
  });

  const successors = asking ? successorsOf(team, asking) : [];
  const ask = (change: Change) => {
    // Making someone a team member asks nothing, unless it takes the last
    // manager; anything else is said first.
    if (change.to === "member" && successorsOf(team, change).length === 0) {
      apply.mutate(change);
      return;
    }
    setSuccessor(null);
    setAsking(change);
  };

  const needle = query.trim().normalize("NFKC").toLowerCase();
  const found = needle
    ? team.members.filter((member) => matches(member, needle))
    : team.members;
  const countOf = (filter: TeamRoleFilter) =>
    found.filter((member) => filter === "all" || member.role === filter).length;
  const shown =
    roleFilter === "all"
      ? found
      : found.filter((member) => member.role === roleFilter);
  const clear = () => {
    setQuery("");
    search.current?.focus();
  };
  // Only who is on screen is changed: a choice hidden by the search waits.
  const choosable = shown.filter(isActive);
  const picked = choosable.filter((member) => chosen.has(member.user_id));
  const choose = (members: readonly TeamMember[], on: boolean) => {
    const next = new Set(chosen);
    for (const { user_id } of members)
      if (on) next.add(user_id);
      else next.delete(user_id);
    setChosen(next);
  };

  const listEmpty = team.members.length === 0;
  const searchLabel = t(emails ? "teams.search" : "teams.searchByName");
  const searchField = (
    <SearchInput
      ref={search}
      type="search"
      aria-label={searchLabel}
      placeholder={searchLabel}
      maxLength={SEARCH_MAX}
      value={query}
      onChange={(event) => setQuery(event.target.value)}
      wrapperClassName={phone ? "min-w-0 flex-1" : undefined}
    />
  );

  return (
    <SettingsSection
      title={t("teams.members")}
      titleAs="h3"
      badge={<ItemCount count={team.members.length} countLabel={undefined} />}
      description={t("teams.membersHint")}
      actions={
        movesPeople && !onlyChoosing ? (
          <AddMembersDialog team={team} />
        ) : undefined
      }
      box={listEmpty}
    >
      {heldByOwners ? (
        <Text variant="meta">{t("teams.hasAssignment")}</Text>
      ) : null}
      {listEmpty || team.members.some(manages) ? null : (
        <Alert variant="amber">
          <AlertDescription>
            {t("teams.nameManager")}{" "}
            {t(changes ? "teams.nameManagerHow" : "teams.nameManagerAsk")}
          </AlertDescription>
        </Alert>
      )}
      {listEmpty ? (
        <EmptyState title={t("teams.noMembers")} />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <FilterBar>
              <SegmentedControl
                aria-label={t("teams.filter.label")}
                value={roleFilter}
                onValueChange={(next) => setRoleFilter(next as TeamRoleFilter)}
              >
                <SegmentedControlItem value="all" count={countOf("all")}>
                  {t("members.filter.all")}
                </SegmentedControlItem>
                {TEAM_ROLES.map((value) => (
                  <SegmentedControlItem
                    key={value}
                    value={value}
                    count={countOf(value)}
                  >
                    {t(TEAM_ROLE_LABEL[value])}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
              {phone ? (
                <div className="flex items-center gap-2">
                  {searchField}
                  {changes && !several && choosable.length > 1 ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="w-auto!"
                      onClick={() => setSeveral(true)}
                    >
                      {t("teams.chooseSeveral")}
                    </Button>
                  ) : null}
                </div>
              ) : (
                searchField
              )}
            </FilterBar>
            {choosing && choosable.length > 0 ? (
              <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
                <Field orientation="horizontal" className="w-auto">
                  <Checkbox
                    ref={everyone}
                    checked={
                      picked.length === 0
                        ? false
                        : picked.length === choosable.length
                          ? true
                          : "indeterminate"
                    }
                    onCheckedChange={(on) => choose(choosable, on === true)}
                  />
                  <FieldLabel>
                    {/* As wide as before a choice, so the buttons stay. */}
                    <span
                      data-label={t("teams.chooseAll")}
                      className="inline-grid before:invisible before:h-0 before:content-[attr(data-label)]"
                    >
                      {picked.length === 0
                        ? t("teams.chooseAll")
                        : t("teams.chosen", { count: picked.length })}
                    </span>
                  </FieldLabel>
                </Field>
                {/* A phone has them at its foot. */}
                {(phone ? [] : TEAM_ROLES).map((to) => {
                  const members = picked.filter((member) => member.role !== to);
                  return (
                    <Button
                      key={to}
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-disabled={
                        members.length === 0 || apply.isPending || undefined
                      }
                      onClick={() => {
                        if (members.length > 0 && !apply.isPending)
                          ask({ members, to });
                      }}
                    >
                      {t(ROLE_ACTION[to])}
                    </Button>
                  );
                })}
              </div>
            ) : null}
          </div>
          {shown.length === 0 ? (
            found.length === 0 ? (
              <EmptyState
                className="w-full"
                title={t("teams.noMatch")}
                description={t(
                  emails ? "teams.noMatchHint" : "teams.listNoMatchHint",
                )}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={clear}
                  >
                    {t("members.clearSearch")}
                  </Button>
                }
              />
            ) : (
              <EmptyState
                className="w-full"
                title={t("teams.filter.empty", {
                  role: t(TEAM_ROLE_LABEL[roleFilter as TeamMemberRole]),
                })}
              />
            )
          ) : (
            <MemberTableFrame
              framed
              label={t("teams.tableLabel")}
              headers={
                <>
                  <TableHead scope="col">{t("members.column.name")}</TableHead>
                  <TableHead scope="col">
                    {t("members.column.status")}
                  </TableHead>
                  {emails && (
                    <TableHead scope="col">
                      {t("members.column.email")}
                    </TableHead>
                  )}
                  <TableHead scope="col" variant="nowrap">
                    {t("teams.column.addedAt")}
                  </TableHead>
                  {changes && (
                    <TableHead scope="col" variant="actions">
                      <span className="sr-only">
                        {t("members.column.actions")}
                      </span>
                    </TableHead>
                  )}
                </>
              }
            >
              {shown.map((member) => {
                const name = nameOf(member);
                const inactive = !isActive(member);
                const status = (
                  <StatusText status={inactive ? "idle" : "done"}>
                    {t(
                      inactive
                        ? "members.state.suspended"
                        : "members.state.active",
                    )}
                  </StatusText>
                );
                const next = member.role === "member" ? "manager" : "member";
                return (
                  <TableRow
                    key={member.user_id}
                    data-disabled={inactive}
                    data-member-id={member.user_id}
                  >
                    <TableCell
                      lead={
                        <>
                          {choosing ? (
                            <span className="mr-2 grid content-center justify-start">
                              <Checkbox
                                aria-label={t("teams.choose", { name })}
                                checked={
                                  !inactive && chosen.has(member.user_id)
                                }
                                disabled={inactive}
                                onCheckedChange={(on) =>
                                  choose([member], on === true)
                                }
                              />
                            </span>
                          ) : null}
                          <MemberPhoto name={name} photo={member.photo_url} />
                        </>
                      }
                      summary={<TableFacts facts={[status, member.email]} />}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Text
                          as="span"
                          weight="medium"
                          truncate
                          className="min-w-12"
                          data-gives=""
                          title={name}
                        >
                          {name}
                        </Text>
                        {member.role === "manager" ? (
                          <Badge>{t("role.teamManager")}</Badge>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell>{status}</TableCell>
                    {emails && (
                      <TableCell className="text-muted-foreground">
                        <span className={LONG_CELL}>{member.email}</span>
                      </TableCell>
                    )}
                    <TableCell
                      variant="nowrap"
                      className="text-caption text-muted-foreground tabular-nums"
                    >
                      <TableTime value={member.added_at} locale={locale} />
                    </TableCell>
                    {changes && !onlyChoosing && (
                      <TableCell variant="actions" keepOnPhone={true}>
                        {/* The server refuses a role change or a removal on a
                            suspended member: its button stays, named and
                            focusable, but does not open. */}
                        <RowMenu
                          row
                          text={t("members.column.actions")}
                          label={t("members.menuFor", { name })}
                          disabled={inactive || apply.isPending}
                        >
                          {(close) => (
                            <>
                              <RowMenuItem
                                onSelect={() => {
                                  close();
                                  ask({ members: [member], to: next });
                                }}
                              >
                                {t(ROLE_ACTION[next])}
                              </RowMenuItem>
                              {movesPeople ? (
                                <RowMenuItem
                                  tone="danger"
                                  label={t("teams.removeMemberFor", { name })}
                                  onSelect={() => {
                                    close();
                                    ask({ members: [member], to: null });
                                  }}
                                >
                                  {t("teams.removeMember")}
                                </RowMenuItem>
                              ) : null}
                            </>
                          )}
                        </RowMenu>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </MemberTableFrame>
          )}
        </div>
      )}
      <RefusalNote>{refused}</RefusalNote>
      {onlyChoosing ? (
        <MakingFoot>
          <Button type="button" variant="outline" onClick={stopChoosing}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            aria-disabled={picked.length === 0 || apply.isPending || undefined}
            onClick={(event) => {
              if (picked.length === 0 || apply.isPending) return;
              setRoleOpener(event.currentTarget);
              setPickingRole(true);
            }}
          >
            {t("teams.changeRoles")}
          </Button>
        </MakingFoot>
      ) : null}
      <ChoiceWindow
        open={pickingRole}
        onClose={() => setPickingRole(false)}
        opener={roleOpener}
        title={t("teams.changeRoles")}
      >
        <RowList variant="joined">
          {TEAM_ROLES.map((to) => {
            const members = picked.filter((member) => member.role !== to);
            return (
              <RowListItem key={to} opens={members.length > 0}>
                <RowLink inset={true}>
                  <button
                    type="button"
                    disabled={members.length === 0}
                    className="cursor-pointer border-0 bg-transparent p-0 text-left text-control disabled:text-muted-foreground"
                    onClick={() => {
                      setPickingRole(false);
                      ask({ members, to });
                    }}
                  >
                    {t(ROLE_ACTION[to])}
                  </button>
                </RowLink>
              </RowListItem>
            );
          })}
        </RowList>
      </ChoiceWindow>
      <ConfirmDialog
        open={asking?.to === null && successors.length === 0}
        onOpenChange={(open) => {
          if (!open && !apply.isPending) setAsking(null);
        }}
        title={t("teams.removeMemberTitle", {
          name: asking?.members[0] ? nameOf(asking.members[0]) : "",
          team: team.name,
        })}
        consequence={t("teams.removeMemberConsequence")}
        confirmLabel={t("teams.removeMember")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={apply.isPending}
        onConfirm={() => {
          if (asking) apply.mutate(asking);
        }}
      />
      <ConfirmDialog
        open={asking?.to === "manager"}
        fallbackFocus={() => roleOpener}
        onOpenChange={(open) => {
          if (!open && !apply.isPending) setAsking(null);
        }}
        title={
          asking && asking.members.length > 1
            ? t("teams.promoteManyTitle", { count: asking.members.length })
            : t("teams.promoteTitle", {
                name: asking?.members[0] ? nameOf(asking.members[0]) : "",
              })
        }
        consequence={t("teams.promoteConsequence")}
        confirmLabel={t(ROLE_ACTION.manager)}
        cancelLabel={t("common.cancel")}
        busy={apply.isPending}
        onConfirm={() => {
          if (asking) apply.mutate(asking);
        }}
      />
      <FormDialog
        open={successors.length > 0}
        onOpenChange={() => setAsking(null)}
        pending={apply.isPending}
        title={t("teams.successor.title")}
        description={t("teams.successor.description")}
        error={null}
        submitLabel={t(
          asking?.to === null
            ? "teams.successor.remove"
            : "teams.successor.demote",
        )}
        pendingLabel={t("settings.saving")}
        blocked={successor === null}
        destructive={asking?.to === null}
        onSubmit={() => {
          if (asking && successor) apply.mutate({ ...asking, successor });
        }}
      >
        <Field>
          <FieldLabel htmlFor={successorId}>
            {t("teams.successor.label")}
          </FieldLabel>
          <Combobox
            id={successorId}
            options={successors.map((member) => ({
              value: member.user_id,
              label: nameOf(member),
            }))}
            value={successor}
            onValueChange={(value) => setSuccessor(value)}
            placeholder={t("teams.searchByName")}
            emptyMessage={t("teams.pickEmpty")}
            resultCountMessage={(count) => t("teams.pickCount", { count })}
          />
        </Field>
      </FormDialog>
    </SettingsSection>
  );
}

const ROLE_ACTION = {
  manager: "teams.promoteConfirm",
  member: "teams.demote",
} as const satisfies Record<TeamMemberRole, string>;

/** Who was refused, one sentence for each reason. */
function reasons(
  t: ReturnType<typeof useI18n>["t"],
  role: string | undefined,
  failed: readonly { readonly name: string; readonly error: ApiError }[],
  line: "teams.addFailed" | "teams.changeFailed" = "teams.changeFailed",
): string[] {
  const byReason = new Map<string, string[]>();
  for (const { name, error } of failed) {
    const why = refusalText(t, error, "team.members.manage", role);
    byReason.set(why, [...(byReason.get(why) ?? []), name]);
  }
  return [...byReason].map(([reason, names]) =>
    t(line, { names: names.join(", "), reason }),
  );
}

function refreshTeam(
  queryClient: ReturnType<typeof useQueryClient>,
  client: ReturnType<typeof useWerft>["client"],
  teamId: string,
) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: queryKeysOf(client).team(teamId),
    }),
    queryClient.invalidateQueries({ queryKey: queryKeysOf(client).teams }),
  ]);
}

type AddResult = {
  readonly added: readonly PickablePerson[];
  readonly failed: readonly {
    readonly member: PickablePerson;
    readonly error: ApiError;
  }[];
};

function AddMembersDialog({ team }: { readonly team: TeamDetail }) {
  const { t } = useI18n();
  const notify = useNotify();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<readonly PickablePerson[]>([]);
  // The server makes whoever comes to a team nobody manages its manager.
  const unmanaged = !team.members.some(manages);
  const [asRole, setAsRole] = useState<TeamMemberRole>("member");
  const joinRole = unmanaged ? "manager" : asRole;
  const nameOf = (person: PickablePerson) =>
    person.display_name ?? person.email ?? t("agentAdmins.unnamed");
  // Who was refused, said inside the dialog while it stays open: the page
  // behind is hidden from assistive tech until it closes. Who joined is the
  // toast's to say.
  const [refused, setRefused] = useState<string | null>(null);

  const sent = useSentPress();
  const add = useMutation<
    AddResult,
    never,
    readonly PickablePerson[],
    ReturnType<typeof sent>
  >({
    mutationFn: async (people) => {
      const added: PickablePerson[] = [];
      const failed: { member: PickablePerson; error: ApiError }[] = [];
      for (const member of people) {
        try {
          await unwrap(
            client.POST("/v1/teams/{team_id}/members", {
              params: { path: { team_id: team.id } },
              body: { user_id: member.user_id, role: joinRole },
            }),
          );
          added.push(member);
        } catch (failure) {
          failed.push({ member, error: failure as ApiError });
        }
      }
      return { added, failed };
    },
    onMutate: () => {
      setRefused(null);
      return sent();
    },
    onSuccess: async ({ added, failed }, _, stands) => {
      // Only who joined leaves the picks: the refused stay for a retry, and
      // anyone picked while the requests ran waits for the next one.
      const joined = new Set(added.map((member) => member.user_id));
      const left = picked.filter((member) => !joined.has(member.user_id));
      setPicked(left);
      if (left.length === 0) setOpen(false);
      const [first] = added;
      const joinedText = first
        ? added.length === 1
          ? t("teams.memberAdded", { name: nameOf(first) })
          : t("teams.membersAdded", { count: added.length })
        : null;
      if (joinedText) notify(joinedText);
      const why = reasons(
        t,
        role,
        failed.map(({ member, error }) => ({ name: nameOf(member), error })),
        "teams.addFailed",
      ).join(" ");
      if (why !== "" && stands(why)) setRefused(why);
      if (added.length > 0) await refreshTeam(queryClient, client, team.id);
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (add.isPending) return;
        setRefused(null);
        setPicked([]);
        setAsRole("member");
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          <Plus aria-hidden="true" />
          {t("teams.addOpen")}
        </Button>
      </DialogTrigger>
      {/* Many picks or a long refusal must not push the buttons off screen. */}
      <DialogContent className="max-h-[calc(100dvh-var(--werft-space-8))] overflow-y-auto">
        <AddMembersForm
          team={team}
          picked={picked}
          onPickedChange={setPicked}
          nameOf={nameOf}
          role={joinRole}
          onRoleChange={unmanaged ? undefined : setAsRole}
          pending={add.isPending}
          refused={refused}
          onSubmit={() => {
            if (picked.length > 0 && !add.isPending) add.mutate(picked);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

// Mounted while the dialog is open, so the picker asks the server only then.
function AddMembersForm({
  team,
  picked,
  onPickedChange,
  nameOf,
  role: joinRole,
  onRoleChange,
  pending,
  refused,
  onSubmit,
}: {
  readonly team: TeamDetail;
  readonly picked: readonly PickablePerson[];
  readonly onPickedChange: (picked: readonly PickablePerson[]) => void;
  readonly nameOf: (person: PickablePerson) => string;
  readonly role: TeamMemberRole;
  /** Absent where the server leaves no choice. */
  readonly onRoleChange: ((role: TeamMemberRole) => void) | undefined;
  readonly pending: boolean;
  readonly refused: string | null;
  readonly onSubmit: () => void;
}) {
  const { t } = useI18n();
  const role = useRole();
  const pickerId = useId();
  const [term, setTerm] = useState("");
  const read = usePeople({ teamId: team.id }, term);

  const taken = new Set([
    ...team.members.map((member) => member.user_id),
    ...picked.map((member) => member.user_id),
  ]);
  const candidates = read.people.filter((person) => !taken.has(person.user_id));
  const reason = read.error
    ? refusalText(t, read.error, "team.members.manage", role)
    : null;
  // Only an unsearched, fully read list proves nobody is left to add.
  const noneLeft =
    read.isSuccess &&
    term.trim() === "" &&
    !read.hasNextPage &&
    candidates.length === 0;
  const nothingLeft = noneLeft && picked.length === 0;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("teams.addTitle", { team: team.name })}</DialogTitle>
        <DialogDescription>{t("teams.addHint")}</DialogDescription>
      </DialogHeader>
      <RefusalNote>
        {[refused, reason].filter((text) => text !== null).join(" ")}
      </RefusalNote>
      <Field>
        <FieldLabel htmlFor={pickerId}>{t("teams.pickMember")}</FieldLabel>
        <Combobox
          id={pickerId}
          options={candidates.map((member) => ({
            value: member.user_id,
            label: nameOf(member),
            ...(member.email && { description: member.email }),
          }))}
          value={null}
          clearOnSelect={true}
          maxLength={SEARCH_MAX}
          filter="none"
          onQueryChange={setTerm}
          debounceMs={SEARCH_SETTLE_MS}
          hasMore={read.hasNextPage}
          onLoadMore={read.fetchNextPage}
          onValueChange={(value) => {
            const member = candidates.find((m) => m.user_id === value);
            if (member) onPickedChange([...picked, member]);
          }}
          placeholder={t(
            read.byEmail ? "teams.pickPlaceholder" : "teams.searchByName",
          )}
          loading={read.isPending}
          loadingMessage={t("teams.pickLoading")}
          emptyMessage={t(noneLeft ? "teams.noCandidates" : "teams.pickEmpty")}
          resultCountMessage={(count) => t("teams.pickCount", { count })}
        />
      </Field>
      {picked.length > 0 && (
        <ul
          aria-label={t("teams.picked")}
          className="m-0 flex list-none flex-wrap gap-2 p-0"
        >
          {picked.map((member) => (
            <li
              key={member.user_id}
              className="inline-flex items-center gap-1 rounded-full border bg-surface-sunken py-0.5 ps-3 pe-1 text-caption"
            >
              <span className="max-w-48 truncate" title={member.email}>
                {nameOf(member)}
              </span>
              <RemoveButton
                aria-label={t("teams.unpick", { name: nameOf(member) })}
                disabled={pending}
                onClick={() => {
                  onPickedChange(
                    picked.filter((m) => m.user_id !== member.user_id),
                  );
                  // The button leaves with its person; the search box keeps the keyboard.
                  document.getElementById(pickerId)?.focus();
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <Field>
        <FieldLabel>{t("teams.joinRole")}</FieldLabel>
        {onRoleChange ? (
          <SegmentedControl
            aria-label={t("teams.joinRole")}
            value={joinRole}
            onValueChange={(next) => onRoleChange(next as TeamMemberRole)}
          >
            {(["member", "manager"] as const).map((value) => (
              <SegmentedControlItem key={value} value={value}>
                {t(TEAM_ROLE_LABEL[value])}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        ) : null}
        <FieldDescription>
          {t(
            onRoleChange
              ? joinRole === "manager"
                ? "teams.promoteConsequence"
                : "teams.memberDoes"
              : "teams.joinsAsManager",
          )}
        </FieldDescription>
      </Field>
      {nothingLeft && <Text variant="meta">{t("teams.noCandidates")}</Text>}
      <DialogFooter>
        <DialogClose asChild>
          <Button
            type="button"
            variant="outline"
            aria-disabled={pending || undefined}
          >
            {t("common.cancel")}
          </Button>
        </DialogClose>
        {/* aria-disabled, not disabled: Enter on it keeps the focus there. */}
        <Button
          type="submit"
          aria-disabled={pending || picked.length === 0 || undefined}
        >
          {picked.length > 1
            ? t("teams.addMembers", { count: picked.length })
            : t("teams.addOpen")}
        </Button>
      </DialogFooter>
    </form>
  );
}
