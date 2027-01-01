import type { PermissionAssignment } from "@werft-ai/contracts";
import {
  Alert,
  AlertActions,
  AlertDescription,
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  FieldLabel,
  FilterBar,
  NativeSelect,
  RadioGroup,
  RadioGroupItem,
  SearchInput,
  Text,
} from "@werft-ai/ui";
import { useRef, useState } from "react";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { FormDialog } from "../settings-entries.tsx";
import {
  type EditProps,
  EntrySplit,
  EntryTable,
  EntryTitle,
  type Pick,
  RoleChecks,
  Rules,
} from "./entry.tsx";
import {
  ActiveText,
  DraftMark,
  entryNames,
  type Target,
  TargetFace,
  type TargetFacts,
  TargetName,
  targetFacts,
  targetKey,
  targetsOf,
} from "./names.tsx";
import { TeamNote } from "./reach.tsx";

const COUNTS = [
  ["deny", "permissions.denied"],
  ["allow", "permissions.allowed"],
] as const;

/** Only how many: the entry beside the list says which. */
function exceptionsText(
  t: Translate,
  permissions: PermissionAssignment["permissions"],
) {
  return (
    COUNTS.map(([effect, key]) => ({
      key,
      count: permissions.filter((rule) => rule.effect === effect).length,
    }))
      .filter(({ count }) => count > 0)
      .map(({ key, count }) => t(key, { count }))
      .join(" · ") || "—"
  );
}

const matches = (facts: TargetFacts, words: string) =>
  `${facts.name} ${facts.email ?? ""}`.toLowerCase().includes(words);

const holds = ({ roles, permissions }: PermissionAssignment) =>
  roles.length > 0 || permissions.length > 0;
const savedEmpty = (saved: PermissionAssignment | undefined) =>
  saved !== undefined && !holds(saved);

/** What the list of each kind is called and says. */
const LISTS = {
  user: {
    name: "permissions.targets.user",
    head: "role.member",
    all: "permissions.all.user",
    find: "permissions.findTarget",
    noMatch: "permissions.noPerson",
    none: "members.empty",
    inactive: "permissions.inactive.user",
  },
  team: {
    name: "permissions.targets.team",
    head: "permissions.team",
    all: "permissions.all.team",
    find: "teams.listSearch",
    noMatch: "teams.listNoMatch",
    none: "teams.empty",
    inactive: "permissions.inactive.team",
  },
} as const satisfies Record<Target["kind"], Record<string, MessageKey>>;

/** Every member or every team, and the roles each is given. */
export function Assignments({
  data,
  policy,
  update,
  of,
  picked,
  onPick,
  onAccess,
}: EditProps & {
  readonly of: Target["kind"];
  readonly picked: Pick;
  readonly onPick: (next: Pick) => void;
  /** Opens what a member can do in the end; a team has no such page. */
  readonly onAccess?: (id: string) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const words = LISTS[of];
  // The saved ones stand first and stay there while the draft changes them.
  const rows = [
    ...new Map(
      [
        ...data.policy.assignments.map(({ target }) => target),
        ...targetsOf(data),
        ...policy.assignments.map(({ target }) => target),
      ]
        .filter(({ kind }) => kind === of)
        .map((target) => [targetKey(target), target]),
    ),
  ]
    .map(([key, target]) => {
      const given = policy.assignments.find(
        (entry) => targetKey(entry.target) === key,
      );
      return {
        key,
        given,
        entry: given ?? { target, roles: [], permissions: [] },
        facts: targetFacts(t, data, target),
        saved: data.policy.assignments.find(
          (entry) => targetKey(entry.target) === key,
        ),
      };
    })
    .filter(({ given, facts }) => given || facts.active);
  const inactive = rows.filter(({ facts }) => !facts.active).length;
  // Nothing inactive is left to show once the last one is removed.
  const only = filter && inactive > 0;
  const typed = query.trim().toLowerCase();
  const shown = rows.filter(
    ({ facts }) => (!only || !facts.active) && matches(facts, typed),
  );
  const current = shown.find(({ key }) => key === picked.id) ?? shown[0];
  const change = (patch: Partial<PermissionAssignment>) => {
    if (!current) return;
    const { key, given, facts, saved } = current;
    const next = { ...current.entry, ...patch };
    // One left with nothing is as if it were never given. An inactive one
    // stays until it is deleted, or its row would go while it is edited.
    const kept = holds(next) || !facts.active || savedEmpty(saved);
    update({
      ...policy,
      assignments: given
        ? policy.assignments.flatMap((entry) =>
            targetKey(entry.target) !== key ? [entry] : kept ? [next] : [],
          )
        : [...policy.assignments, ...(kept ? [next] : [])],
    });
  };
  const unassign = () => {
    setConfirming(false);
    onPick({ open: false });
    update({
      ...policy,
      assignments: policy.assignments.filter(
        (entry) => entry !== current?.given,
      ),
    });
  };
  // The role each has already, before the ones given here.
  const baseOf = ({ target, primaryOwner }: TargetFacts) => {
    const person =
      target.kind === "user"
        ? data.users.find(({ id }) => id === target.id)
        : undefined;
    return (
      person && t(primaryOwner ? "role.primaryOwner" : `role.${person.role}`)
    );
  };
  const shownPick = {
    id: current?.key,
    open: picked.open && current?.key === picked.id,
  };
  return (
    <div className="flex flex-col gap-4">
      {inactive > 0 && !only ? (
        <Alert variant="blue">
          <AlertDescription>
            {t(words.inactive, { count: inactive })}
          </AlertDescription>
          <AlertActions>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setQuery("");
                setFilter(true);
              }}
            >
              {t("permissions.showInactive")}
            </Button>
          </AlertActions>
        </Alert>
      ) : null}
      {rows.length > 0 ? (
        <FilterBar>
          <SearchInput
            ref={search}
            type="search"
            aria-label={t(words.find)}
            placeholder={t(words.find)}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {inactive > 0 ? (
            <NativeSelect
              aria-label={t("permissions.state")}
              value={only ? "inactive" : ""}
              onChange={(event) => setFilter(event.target.value !== "")}
            >
              <option value="">{t(words.all)}</option>
              <option value="inactive">
                {t("permissions.targets.inactive")}
              </option>
            </NativeSelect>
          ) : null}
        </FilterBar>
      ) : null}
      <EntrySplit
        label={t(words.name)}
        list={
          shown.length === 0 ? (
            rows.length === 0 ? (
              <EmptyState framed title={t(words.none)} />
            ) : (
              <EmptyState
                framed
                title={t(words.noMatch)}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setQuery("");
                      setFilter(false);
                    }}
                  >
                    {t("permissions.clear")}
                  </Button>
                }
              />
            )
          ) : (
            <EntryTable
              framed={false}
              label={t(words.name)}
              heads={[
                { name: t(words.head), ratio: 2 },
                { name: t("permissions.edit"), ratio: 3 },
                { name: t("permissions.exceptions"), ratio: 1 },
              ]}
              rows={shown.map(({ key, given, saved, entry, facts }) => ({
                key,
                name: facts.name,
                lead: <TargetFace name={facts.name} />,
                face: (
                  <TargetName facts={facts} face={false}>
                    {given || saved ? (
                      <DraftMark
                        saved={data.policy}
                        section="assignments"
                        entry={entry}
                      />
                    ) : null}
                    {facts.active ? null : <ActiveText active={false} />}
                  </TargetName>
                ),
                cells: [
                  [
                    baseOf(facts),
                    entry.roles.length > 0
                      ? entryNames(t, entry.roles, policy)
                      : undefined,
                  ]
                    .filter(Boolean)
                    .join(", ") || "—",
                  exceptionsText(t, entry.permissions),
                ],
              }))}
              picked={shownPick}
              onPick={onPick}
            />
          )
        }
        picked={shownPick}
        onPick={onPick}
      >
        {current ? (
          <>
            <div className="flex flex-col gap-1">
              <EntryTitle>
                <TargetName facts={current.facts} />
              </EntryTitle>
              {current.facts.email ? (
                <Text variant="sub" className="[overflow-wrap:anywhere]">
                  {current.facts.email}
                </Text>
              ) : null}
            </div>
            {current.facts.active ? null : (
              <Alert variant="blue">
                <AlertDescription>
                  {t("permissions.inactiveNote")}
                </AlertDescription>
              </Alert>
            )}
            {current.facts.active ? (
              <TeamNote data={data} target={current.entry.target} />
            ) : null}
            {baseOf(current.facts) ? (
              <Text variant="sub">
                {t("permissions.builtIn")}: {baseOf(current.facts)}
              </Text>
            ) : null}
            <RoleChecks
              policy={policy}
              ids={current.entry.roles}
              onChange={(roles) => change({ roles })}
            />
            <Rules
              title={t("permissions.exceptions")}
              matrix={data.matrix}
              permissions={current.entry.permissions}
              noDeny={current.facts.primaryOwner}
              onChange={(permissions) => change({ permissions })}
            />
            {current.facts.active && onAccess ? (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onAccess(current.entry.target.id)}
                >
                  {t("permissions.finalAccess")}
                </Button>
              </div>
            ) : null}
            {/* Someone active loses what is given by clearing it, which an
                entry saved with nothing has no way to. */}
            {current.given &&
            (!current.facts.active || savedEmpty(current.saved)) ? (
              <div>
                <Button
                  type="button"
                  variant="danger"
                  // A denial kept for someone inactive is easy to lose
                  // unnoticed.
                  onClick={() =>
                    current.entry.permissions.some(
                      ({ effect }) => effect === "deny",
                    )
                      ? setConfirming(true)
                      : unassign()
                  }
                >
                  {t("permissions.unassign")}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </EntrySplit>
      {current ? (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={t("permissions.unassignTitle", { name: current.facts.name })}
          consequence={t("permissions.unassignBody", {
            roles: current.entry.roles.length,
            exceptions: current.entry.permissions.length,
          })}
          confirmLabel={t("permissions.unassign")}
          cancelLabel={t("common.cancel")}
          tone="danger"
          onConfirm={unassign}
          fallbackFocus={() => search.current}
        />
      ) : null}
    </div>
  );
}

/** Picks one of the people and teams it is given. */
export function AddTarget({
  open,
  onOpenChange,
  opener,
  choices,
  onAdd,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly opener: HTMLElement | null;
  readonly choices: readonly TargetFacts[];
  readonly onAdd: (target: Target) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");
  const words = query.trim().toLowerCase();
  const shown = choices.filter((facts) => matches(facts, words));
  const choice = shown.find(({ target }) => targetKey(target) === picked);
  const close = (next: boolean) => {
    setQuery("");
    setPicked("");
    onOpenChange(next);
  };
  return (
    <FormDialog
      open={open}
      onOpenChange={close}
      opener={opener}
      pending={false}
      title={t("permissions.addTarget")}
      description={t("permissions.addTargetHint")}
      error={null}
      submitLabel={t("permissions.addSubmit")}
      pendingLabel={t("permissions.addSubmit")}
      blocked={choice === undefined}
      onSubmit={() => {
        if (!choice) return;
        close(false);
        onAdd(choice.target);
      }}
    >
      <SearchInput
        type="search"
        aria-label={t("permissions.findTarget")}
        placeholder={t("permissions.findTarget")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        // Sized for a row: in this column its basis would be a height.
        wrapperClassName="max-w-none flex-none"
      />
      {shown.length === 0 ? (
        <EmptyState title={t("permissions.noTarget")} />
      ) : (
        <RadioGroup
          aria-label={t("permissions.target")}
          value={picked}
          onValueChange={setPicked}
          className="max-h-72 overflow-y-auto p-1"
        >
          {shown.map((facts) => (
            <Field key={targetKey(facts.target)} orientation="horizontal">
              <RadioGroupItem value={targetKey(facts.target)} />
              <FieldLabel className="min-w-0 flex-wrap font-normal">
                <TargetName facts={facts} />
                <Text
                  as="span"
                  variant="sub"
                  className="[overflow-wrap:anywhere]"
                >
                  {facts.email ??
                    t(
                      facts.target.kind === "team"
                        ? "permissions.team"
                        : "role.member",
                    )}
                </Text>
              </FieldLabel>
            </Field>
          ))}
        </RadioGroup>
      )}
    </FormDialog>
  );
}
