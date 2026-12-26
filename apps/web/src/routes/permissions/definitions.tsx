import type {
  PermissionPolicy,
  WorkspacePermissionRule,
} from "@werft-ai/contracts";
import {
  Button,
  EmptyState,
  Field,
  FieldError,
  FieldLabel,
  Input,
  SegmentedControl,
  SegmentedControlItem,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { type Translate, useI18n } from "../../i18n/i18n.tsx";
import {
  Checks,
  type EditProps,
  EntrySplit,
  EntryTitle,
  type Pick,
  Rules,
} from "./entry.tsx";
import {
  actionName,
  DraftMark,
  EFFECT,
  entryName,
  entryNames,
} from "./names.tsx";

export interface DefinitionPick extends Pick {
  readonly section: "roles" | "groups";
}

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

/** The policy without one role or group, nor anything that names it. */
function without(
  policy: PermissionPolicy,
  section: "roles" | "groups",
  id: string,
): PermissionPolicy {
  const others = (ids: readonly string[]) => ids.filter((item) => item !== id);
  const next = {
    ...policy,
    assignments: policy.assignments.map((row) => ({
      ...row,
      [section]: others(row[section]),
    })),
  };
  return section === "roles"
    ? { ...next, roles: policy.roles.filter((role) => role.id !== id) }
    : {
        ...next,
        groups: policy.groups.filter((group) => group.id !== id),
        roles: policy.roles.map((role) => ({
          ...role,
          groups: others(role.groups),
        })),
      };
}

export function Definitions({
  data,
  policy,
  update,
  picked,
  onPick,
  attempt,
}: EditProps & {
  readonly picked: DefinitionPick;
  readonly onPick: (next: DefinitionPick) => void;
  /** How often a review was refused for a missing name; 0 for never. */
  readonly attempt: number;
}) {
  const { t } = useI18n();
  const { section } = picked;
  const roles = section === "roles";
  const rows = policy[section];
  const current = rows.find(({ id }) => id === picked.id) ?? rows[0];
  const role = policy.roles.find(({ id }) => id === current?.id);
  const change = (patch: {
    name?: string;
    groups?: string[];
    permissions?: WorkspacePermissionRule[];
  }) =>
    update({
      ...policy,
      [section]: rows.map((row) =>
        row.id === current?.id ? { ...row, ...patch } : row,
      ),
    });
  const uses = (id: string) =>
    [...(roles ? [] : policy.roles), ...policy.assignments].filter((row) =>
      ("roles" in row && roles ? row.roles : row.groups).includes(id),
    ).length;
  const label = t(roles ? "permissions.roles" : "permissions.groups");
  const nameless = current !== undefined && !current.name.trim();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          aria-label={t("permissions.edit")}
          value={section}
          onValueChange={(next) =>
            onPick({
              section: next === "groups" ? "groups" : "roles",
              open: false,
            })
          }
        >
          <SegmentedControlItem value="roles" count={policy.roles.length}>
            {t("permissions.roles")}
          </SegmentedControlItem>
          <SegmentedControlItem value="groups" count={policy.groups.length}>
            {t("permissions.groups")}
          </SegmentedControlItem>
        </SegmentedControl>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            const added = {
              id: crypto.randomUUID(),
              name: "",
              permissions: [],
            };
            update(
              roles
                ? {
                    ...policy,
                    roles: [...policy.roles, { ...added, groups: [] }],
                  }
                : { ...policy, groups: [...policy.groups, added] },
            );
            onPick({ section, id: added.id, open: true });
          }}
        >
          <Plus aria-hidden="true" />
          {t(roles ? "permissions.createRole" : "permissions.createGroup")}
        </Button>
      </div>
      <EntrySplit
        label={label}
        heads={[
          { name: t("permissions.name"), ratio: 2 },
          ...(roles ? [{ name: t("permissions.groups"), ratio: 2 }] : []),
          { name: t("permissions.rules"), ratio: 2 },
          {
            name: t(roles ? "permissions.assign" : "permissions.usedBy"),
            ratio: 0,
          },
        ]}
        rows={rows.map((row) => {
          const name = entryName(t, section, row, rows);
          return {
            key: row.id,
            name,
            face: (
              <span className="inline-flex max-w-full min-w-0 items-center gap-2">
                <bdi className="truncate font-medium">{name}</bdi>
                <DraftMark saved={data.policy} section={section} entry={row} />
              </span>
            ),
            cells: [
              ...("groups" in row
                ? [entryNames(t, "groups", row.groups, policy)]
                : []),
              rulesText(t, row.permissions),
              String(uses(row.id)),
            ],
          };
        })}
        picked={{
          id: current?.id,
          open: picked.open && current?.id === picked.id,
        }}
        onPick={(next) => onPick({ section, ...next })}
        empty={
          <EmptyState
            framed
            title={t(roles ? "permissions.noRoles" : "permissions.noGroups")}
          />
        }
      >
        {current ? (
          <>
            <EntryTitle>
              <bdi>{entryName(t, section, current, rows)}</bdi>
            </EntryTitle>
            {/* A refused review draws the field again, which takes the
                keyboard to it. */}
            <Field key={`${current.id}:${attempt}`}>
              <FieldLabel>{t("permissions.name")}</FieldLabel>
              <Input
                value={current.name}
                maxLength={100}
                autoComplete="off"
                autoFocus={nameless}
                onChange={(event) => change({ name: event.target.value })}
              />
              {attempt > 0 && nameless ? (
                <FieldError>{t("permissions.noName")}</FieldError>
              ) : null}
            </Field>
            {role ? (
              <Checks
                section="groups"
                policy={policy}
                ids={role.groups}
                onChange={(groups) => change({ groups })}
              />
            ) : null}
            <Rules
              title={t("permissions.rules")}
              matrix={data.matrix}
              permissions={current.permissions}
              onChange={(permissions) => change({ permissions })}
            />
            <div>
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  update(without(policy, section, current.id));
                  onPick({ section, open: false });
                }}
              >
                {t("permissions.delete")}
              </Button>
            </div>
          </>
        ) : null}
      </EntrySplit>
    </div>
  );
}
