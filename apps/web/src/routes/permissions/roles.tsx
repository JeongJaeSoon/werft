import type {
  CustomRole,
  PermissionPolicy,
  WorkspacePermissionRule,
} from "@werft-ai/contracts";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  ItemCount,
  SettingsSection,
  Text,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { type Translate, useI18n } from "../../i18n/i18n.tsx";
import { AddTarget } from "./assignments.tsx";
import { BaseRoleDetail, BaseRoleList, baseRoleOf } from "./base-roles.tsx";
import {
  type EditProps,
  EntrySplit,
  EntryTable,
  EntryTitle,
  type Pick,
  Rules,
} from "./entry.tsx";
import {
  ActiveText,
  actionName,
  DraftMark,
  EFFECT,
  entryName,
  type Target,
  TargetName,
  targetFacts,
  targetKey,
  targetsOf,
} from "./names.tsx";
import { FreedNote, freed, holdersOf } from "./reach.tsx";

/** Denials first, so a cut cell still says which it is. */
function rulesText(
  t: Translate,
  permissions: readonly WorkspacePermissionRule[],
) {
  return (
    (["deny", "allow"] as const)
      .map((effect) => ({
        effect,
        names: permissions
          .filter((rule) => rule.effect === effect)
          .map((rule) => actionName(t, rule.action)),
      }))
      .filter(({ names }) => names.length > 0)
      .map(({ effect, names }) => `${t(EFFECT[effect])}: ${names.join(", ")}`)
      .join(" · ") || "—"
  );
}

/** The policy without a role, or with it taken from `only`; no empty entry stays. */
const without = (
  policy: PermissionPolicy,
  id: string,
  only?: string,
): PermissionPolicy => ({
  ...policy,
  roles: only ? policy.roles : policy.roles.filter((role) => role.id !== id),
  assignments: policy.assignments
    .map((row) =>
      row.roles.includes(id) && (!only || targetKey(row.target) === only)
        ? { ...row, roles: row.roles.filter((role) => role !== id) }
        : row,
    )
    .filter((row, index) =>
      row === policy.assignments[index]
        ? true
        : row.roles.length > 0 || row.permissions.length > 0,
    ),
});

const give = (
  policy: PermissionPolicy,
  id: string,
  target: Target,
): PermissionPolicy => {
  const key = targetKey(target);
  const has = policy.assignments.some((row) => targetKey(row.target) === key);
  return {
    ...policy,
    assignments: has
      ? policy.assignments.map((row) =>
          targetKey(row.target) === key
            ? { ...row, roles: [...row.roles, id] }
            : row,
        )
      : [...policy.assignments, { target, roles: [id], permissions: [] }],
  };
};

/** Names shown before the rest are only counted. */
const NAMED = 2;

export function Roles({
  data,
  policy,
  update,
  picked,
  onPick,
  onWhole,
  attempt,
}: EditProps & {
  readonly picked: Pick;
  readonly onPick: (next: Pick) => void;
  readonly onWhole: () => void;
  /** How often a review was refused for a missing name; 0 for never. */
  readonly attempt: number;
}) {
  const { t } = useI18n();
  const rows = policy.roles;
  const base = baseRoleOf(picked.id);
  const current = base
    ? undefined
    : (rows.find(({ id }) => id === picked.id) ?? rows[0]);
  const holderNames = (id: string) => {
    const names = holdersOf(policy, id).map(
      (target) => targetFacts(t, data, target).name,
    );
    if (names.length === 0) return "—";
    const shown = names.slice(0, NAMED).join(", ");
    return names.length > NAMED
      ? t("permissions.moreHolders", {
          names: shown,
          count: names.length - NAMED,
        })
      : shown;
  };
  const shown = {
    id: base ? picked.id : current?.id,
    open: picked.open,
  };
  return (
    <EntrySplit
      label={t("permissions.roles")}
      list={
        <>
          <SettingsSection
            title={t("permissions.ownRoles")}
            badge={<ItemCount count={rows.length} countLabel={undefined} />}
            actions={
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const added = {
                    id: crypto.randomUUID(),
                    name: "",
                    permissions: [],
                  };
                  update({ ...policy, roles: [...rows, added] });
                  onPick({ id: added.id, open: true });
                }}
              >
                <Plus aria-hidden="true" />
                {t("permissions.createRole")}
              </Button>
            }
          >
            {rows.length === 0 ? (
              <EmptyState framed title={t("permissions.noRoles")} />
            ) : (
              <EntryTable
                label={t("permissions.ownRoles")}
                heads={[
                  { name: t("permissions.name"), ratio: 1 },
                  { name: t("permissions.rules"), ratio: 2 },
                  { name: t("permissions.holdersShort"), ratio: 1 },
                ]}
                rows={rows.map((row) => {
                  const name = entryName(t, row, rows);
                  return {
                    key: row.id,
                    name,
                    face: (
                      <span className="inline-flex max-w-full min-w-0 items-center gap-2">
                        <bdi className="truncate font-medium">{name}</bdi>
                        <DraftMark
                          saved={data.policy}
                          section="roles"
                          entry={row}
                        />
                      </span>
                    ),
                    cells: [rulesText(t, row.permissions), holderNames(row.id)],
                  };
                })}
                picked={shown}
                onPick={onPick}
              />
            )}
          </SettingsSection>
          <BaseRoleList picked={shown} onPick={onPick} onWhole={onWhole} />
        </>
      }
      picked={shown}
      onPick={onPick}
    >
      {base ? (
        <BaseRoleDetail id={base} />
      ) : current ? (
        <RoleEditor
          key={current.id}
          data={data}
          policy={policy}
          update={update}
          role={current}
          attempt={attempt}
          onDeleted={() => onPick({ open: false })}
        />
      ) : null}
    </EntrySplit>
  );
}

function RoleEditor({
  data,
  policy,
  update,
  role,
  attempt,
  onDeleted,
}: EditProps & {
  readonly role: CustomRole;
  readonly attempt: number;
  readonly onDeleted: () => void;
}) {
  const { t, locale } = useI18n();
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const name = entryName(t, role, policy.roles);
  const change = (patch: Partial<CustomRole>) =>
    update({
      ...policy,
      roles: policy.roles.map((row) =>
        row.id === role.id ? { ...row, ...patch } : row,
      ),
    });
  const holders = holdersOf(policy, role.id).map((target) =>
    targetFacts(t, data, target),
  );
  const held = new Set(holders.map(({ target }) => targetKey(target)));
  const nameless = !role.name.trim();
  const remove = () => {
    setDeleting(false);
    update(without(policy, role.id));
    onDeleted();
  };
  return (
    <>
      <EntryTitle>
        <bdi>{name}</bdi>
      </EntryTitle>
      {/* A refused review draws the field again, which takes the keyboard to
          it. */}
      <Field key={attempt}>
        <FieldLabel>{t("permissions.name")}</FieldLabel>
        <Input
          value={role.name}
          maxLength={100}
          autoComplete="off"
          autoFocus={nameless}
          onChange={(event) => change({ name: event.target.value })}
        />
        {attempt > 0 && nameless ? (
          <FieldError>{t("permissions.noName")}</FieldError>
        ) : null}
      </Field>
      <Rules
        title={t("permissions.rules")}
        matrix={data.matrix}
        permissions={role.permissions}
        onChange={(permissions) => change({ permissions })}
      />
      <FieldSet className="gap-2">
        <FieldLegend variant="label" className="mb-1">
          {t("permissions.holders")}
          <ItemCount count={holders.length} countLabel={undefined} />
        </FieldLegend>
        {holders.length === 0 ? (
          <Text variant="sub">{t("permissions.noHolder")}</Text>
        ) : (
          <ul
            aria-label={t("permissions.holders")}
            className="m-0 flex list-none flex-col p-0"
          >
            {holders.map((facts) => (
              <li
                key={targetKey(facts.target)}
                className="flex items-center justify-between gap-2 border-b py-2 last:border-b-0"
              >
                <TargetName facts={facts}>
                  {facts.active ? null : <ActiveText active={false} />}
                </TargetName>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={t("permissions.takeFrom", { name: facts.name })}
                  onClick={() => {
                    update(without(policy, role.id, targetKey(facts.target)));
                    // The button goes with its row.
                    opener.current?.focus();
                  }}
                >
                  {t("permissions.take")}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div>
          <Button
            ref={opener}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setAdding(true)}
          >
            <Plus aria-hidden="true" />
            {t("permissions.addTarget")}
          </Button>
        </div>
      </FieldSet>
      <div>
        <Button
          type="button"
          variant="danger"
          onClick={() => (holders.length > 0 ? setDeleting(true) : remove())}
        >
          {t("permissions.delete")}
        </Button>
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t("permissions.deleteTitle", { name })}
        consequence={
          <span className="flex flex-col gap-2">
            <span>
              {t("permissions.deleteLoses", {
                names: new Intl.ListFormat(locale).format(
                  holders.map((facts) => facts.name),
                ),
              })}
            </span>
            <FreedNote actions={freed(role.permissions, [])} />
            <span>{t("permissions.deleteReview")}</span>
          </span>
        }
        confirmLabel={t("permissions.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        onConfirm={remove}
      />
      <AddTarget
        open={adding}
        onOpenChange={setAdding}
        opener={opener.current}
        choices={targetsOf(data)
          .filter((target) => !held.has(targetKey(target)))
          .map((target) => targetFacts(t, data, target))}
        onAdd={(target) => update(give(policy, role.id, target))}
      />
    </>
  );
}
