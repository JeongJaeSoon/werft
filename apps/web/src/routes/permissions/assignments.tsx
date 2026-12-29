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
  NativeSelect,
  RadioGroup,
  RadioGroupItem,
  SearchInput,
  Text,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { type Translate, useI18n } from "../../i18n/i18n.tsx";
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

export function Assignments({
  data,
  policy,
  update,
  picked,
  onPick,
}: EditProps & {
  readonly picked: Pick;
  readonly onPick: (next: Pick) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const rows = policy.assignments.map((entry) => ({
    key: targetKey(entry.target),
    entry,
    facts: targetFacts(t, data, entry.target),
  }));
  const inactive = rows.filter(({ facts }) => !facts.active).length;
  // Nothing inactive is left to show once the last one is removed.
  const only = filter === "inactive" && inactive === 0 ? "" : filter;
  const words = query.trim().toLowerCase();
  const shown = rows.filter(
    ({ facts }) =>
      (!only ||
        (only === "inactive" ? !facts.active : facts.target.kind === only)) &&
      matches(facts, words),
  );
  const current = shown.find(({ key }) => key === picked.id) ?? shown[0];
  const change = (patch: Partial<PermissionAssignment>) =>
    update({
      ...policy,
      assignments: policy.assignments.map((entry) =>
        entry === current?.entry ? { ...entry, ...patch } : entry,
      ),
    });
  const unassign = () => {
    setConfirming(false);
    onPick({ open: false });
    update({
      ...policy,
      assignments: policy.assignments.filter(
        (entry) => entry !== current?.entry,
      ),
    });
  };
  const shownPick = {
    id: current?.key,
    open: picked.open && current?.key === picked.id,
  };
  return (
    <div className="flex flex-col gap-4">
      {inactive > 0 && only !== "inactive" ? (
        <Alert variant="blue">
          <AlertDescription>
            {t("permissions.inactiveCount", { count: inactive })}
          </AlertDescription>
          <AlertActions>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setQuery("");
                setFilter("inactive");
              }}
            >
              {t("permissions.showInactive")}
            </Button>
          </AlertActions>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {rows.length > 0 ? (
          <>
            <SearchInput
              type="search"
              aria-label={t("permissions.findTarget")}
              placeholder={t("permissions.findTarget")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              wrapperClassName="max-md:max-w-none max-md:basis-full"
            />
            <NativeSelect
              aria-label={t("permissions.target")}
              value={only}
              onChange={(event) => setFilter(event.target.value)}
            >
              <option value="">{t("permissions.targets.all")}</option>
              <option value="user">{t("permissions.targets.user")}</option>
              <option value="team">{t("permissions.targets.team")}</option>
              <option value="inactive">
                {t("permissions.targets.inactive")}
              </option>
            </NativeSelect>
          </>
        ) : null}
        <Button
          ref={opener}
          type="button"
          variant="outline"
          className="ml-auto"
          onClick={() => setAdding(true)}
        >
          <Plus aria-hidden="true" />
          {t("permissions.addTarget")}
        </Button>
      </div>
      <EntrySplit
        label={t("permissions.assignments")}
        list={
          shown.length === 0 ? (
            rows.length === 0 ? (
              <EmptyState framed title={t("permissions.noAssignments")} />
            ) : (
              <EmptyState
                framed
                title={t("permissions.noTarget")}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setQuery("");
                      setFilter("");
                    }}
                  >
                    {t("permissions.clear")}
                  </Button>
                }
              />
            )
          ) : (
            <EntryTable
              label={t("permissions.assignments")}
              heads={[
                { name: t("permissions.target"), ratio: 2 },
                { name: t("members.column.email"), ratio: 2 },
                { name: t("permissions.edit"), ratio: 2 },
                { name: t("permissions.exceptions"), ratio: 1 },
                { name: t("permissions.state"), ratio: 0 },
              ]}
              rows={shown.map(({ key, entry, facts }) => ({
                key,
                name: facts.name,
                face: (
                  <TargetName facts={facts}>
                    <DraftMark
                      saved={data.policy}
                      section="assignments"
                      entry={entry}
                    />
                  </TargetName>
                ),
                cells: [
                  facts.email ?? "—",
                  entryNames(t, entry.roles, policy),
                  exceptionsText(t, entry.permissions),
                ],
              }))}
              status={(key) => (
                <ActiveText
                  active={shown.some(
                    (row) => row.key === key && row.facts.active,
                  )}
                />
              )}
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
                  {current.facts.primaryOwner
                    ? `${current.facts.email} · ${t("permissions.owner")}`
                    : current.facts.email}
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
            <RoleChecks
              policy={policy}
              ids={current.entry.roles}
              onChange={(roles) => change({ roles })}
            />
            <Text variant="sub">{t("permissions.builtInsElsewhere")}</Text>
            <Rules
              title={t("permissions.exceptions")}
              matrix={data.matrix}
              permissions={current.entry.permissions}
              noDeny={current.facts.primaryOwner}
              onChange={(permissions) => change({ permissions })}
            />
            <div>
              <Button
                type="button"
                variant="danger"
                // A denial kept for someone inactive is easy to lose unnoticed.
                onClick={() =>
                  !current.facts.active &&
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
          fallbackFocus={() => opener.current}
        />
      ) : null}
      <AddTarget
        open={adding}
        onOpenChange={setAdding}
        opener={opener.current}
        choices={targetsOf(data)
          .filter(
            (target) => !rows.some(({ key }) => key === targetKey(target)),
          )
          .map((target) => targetFacts(t, data, target))}
        onAdd={(target) => {
          update({
            ...policy,
            assignments: [
              ...policy.assignments,
              { target, roles: [], permissions: [] },
            ],
          });
          setQuery("");
          setFilter("");
          onPick({ id: targetKey(target), open: true });
        }}
      />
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
                        : "permissions.user",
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
