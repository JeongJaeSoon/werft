import type {
  CustomRole,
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
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { type Translate, useI18n } from "../../i18n/i18n.tsx";
import {
  type EditProps,
  EntrySplit,
  EntryTitle,
  type Pick,
  Rules,
} from "./entry.tsx";
import { actionName, DraftMark, EFFECT, entryName } from "./names.tsx";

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

/** The policy without one role, nor anything that names it. */
const without = (policy: PermissionPolicy, id: string): PermissionPolicy => ({
  ...policy,
  roles: policy.roles.filter((role) => role.id !== id),
  assignments: policy.assignments.map((row) => ({
    ...row,
    roles: row.roles.filter((role) => role !== id),
  })),
});

export function Roles({
  data,
  policy,
  update,
  picked,
  onPick,
  attempt,
}: EditProps & {
  readonly picked: Pick;
  readonly onPick: (next: Pick) => void;
  /** How often a review was refused for a missing name; 0 for never. */
  readonly attempt: number;
}) {
  const { t } = useI18n();
  const rows = policy.roles;
  const current = rows.find(({ id }) => id === picked.id) ?? rows[0];
  const change = (patch: Partial<CustomRole>) =>
    update({
      ...policy,
      roles: rows.map((row) =>
        row.id === current?.id ? { ...row, ...patch } : row,
      ),
    });
  const uses = (id: string) =>
    policy.assignments.filter((row) => row.roles.includes(id)).length;
  const nameless = current !== undefined && !current.name.trim();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-end gap-2">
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
      </div>
      <EntrySplit
        label={t("permissions.roles")}
        heads={[
          { name: t("permissions.name"), ratio: 2 },
          { name: t("permissions.rules"), ratio: 2 },
          { name: t("permissions.assign"), ratio: 0 },
        ]}
        rows={rows.map((row) => {
          const name = entryName(t, row, rows);
          return {
            key: row.id,
            name,
            face: (
              <span className="inline-flex max-w-full min-w-0 items-center gap-2">
                <bdi className="truncate font-medium">{name}</bdi>
                <DraftMark saved={data.policy} section="roles" entry={row} />
              </span>
            ),
            cells: [rulesText(t, row.permissions), String(uses(row.id))],
          };
        })}
        picked={{ id: current?.id, open: picked.open }}
        onPick={onPick}
        empty={<EmptyState framed title={t("permissions.noRoles")} />}
      >
        {current ? (
          <>
            <EntryTitle>
              <bdi>{entryName(t, current, rows)}</bdi>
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
                  update(without(policy, current.id));
                  onPick({ open: false });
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
