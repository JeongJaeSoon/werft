import type {
  AuthorizationAction,
  EffectivePermissions,
  PermissionAssignment,
  PermissionPolicy,
  PermissionPreview,
  WorkspacePermissionRule,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import {
  Button,
  Checkbox,
  Input,
  NativeSelect,
  SettingRow,
  SettingsSection,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useState } from "react";
import { PHONE_LINE, PHONE_ROW } from "../../components/stacked-cells.ts";
import {
  isMessageKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../../i18n/i18n.tsx";

function label(t: Translate, action: AuthorizationAction) {
  const key: MessageKey = `permission.${action}`;
  return isMessageKey(key) ? t(key) : action;
}

type Matrix = WorkspacePermissions["matrix"];

export function PermissionMatrix({ matrix }: { matrix: Matrix }) {
  const { t } = useI18n();
  const [filter, setFilter] = useState("");
  const fields = [
    t("auditLog.action.label"),
    t("role.admin"),
    t("role.member"),
    t("permissions.agentAdmin"),
    t("permissions.assign"),
  ];
  return (
    <SettingsSection
      title={t("permissions.base")}
      description={t("permissions.hint")}
    >
      <Input
        className="max-w-80"
        aria-label={t("permissions.search")}
        placeholder={t("permissions.search")}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <TableContainer label={t("permissions.base")} framed>
        <Table aria-label={t("permissions.base")} stackOnPhone>
          <TableHeader>
            <TableRow>
              {fields.map((f, i) => (
                <TableHead
                  key={f}
                  scope="col"
                  ratio={i === 0 ? 1 : 0}
                  variant={i === 0 ? "default" : "nowrap"}
                >
                  {f}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {matrix.map((row) => {
              const title = label(t, row.action);
              if (
                ![title, row.action, row.scope]
                  .join(" ")
                  .toLowerCase()
                  .includes(filter.trim().toLowerCase())
              )
                return null;
              function initial(role: "admin" | "member") {
                if (row.check === "unavailable")
                  return t("permissions.unavailable");
                if (row.primary_owner && row.roles.includes(role))
                  return t("permissions.reason");
                if (row.check === "resource" && row.action !== "workspace.read")
                  return t("permissions.conditional");
                if (!row.roles.includes(role))
                  return t(
                    row.agent_inside
                      ? "permissions.conditional"
                      : "permissions.unset",
                  );
                return row.scope
                  ? t("permissions.scope")
                  : t("permissions.allow");
              }
              const cells = [
                initial("admin"),
                initial("member"),
                row.agent_admin || row.agent_inside
                  ? t("permissions.conditional")
                  : "—",
                row.assignable
                  ? t("permissions.assignable")
                  : t("permissions.locked"),
              ];
              return (
                <TableRow key={row.action} className={PHONE_ROW}>
                  <TableCell
                    className={`${PHONE_LINE} whitespace-normal wrap-anywhere py-2`}
                  >
                    <strong>{title}</strong>
                    {title !== row.action && <div>{row.action}</div>}
                    {row.scope && <div>{row.scope}</div>}
                  </TableCell>
                  {cells.map((v, i) => (
                    <TableCell
                      key={fields[i + 1]}
                      keepOnPhone
                      variant="nowrap"
                      className={PHONE_LINE}
                      data-label={fields[i + 1]}
                    >
                      {v}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </SettingsSection>
  );
}

type EditProps = {
  data: WorkspacePermissions;
  policy: PermissionPolicy;
  update: (next: PermissionPolicy) => void;
};
type Entry =
  | PermissionPolicy["roles"][number]
  | PermissionPolicy["groups"][number]
  | PermissionAssignment;

function Rules({
  matrix,
  policy,
  entry,
  change,
}: {
  matrix: Matrix;
  policy: PermissionPolicy;
  entry: Entry;
  change: (patch: Partial<PermissionAssignment>) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {(["roles", "groups"] as const).map((section) => {
        const ids =
          section === "roles" && "roles" in entry
            ? entry.roles
            : section === "groups" && "groups" in entry
              ? entry.groups
              : null;
        if (!ids || !policy[section].length) return null;
        return (
          <fieldset className="flex flex-wrap gap-4" key={section}>
            <legend>{t(`permissions.${section}`)}</legend>
            {policy[section].map(({ id, name }) => (
              <label
                htmlFor={`permission-${section}-${id}`}
                className="flex min-w-0 items-center gap-2 [overflow-wrap:anywhere]"
                key={id}
              >
                <Checkbox
                  id={`permission-${section}-${id}`}
                  checked={ids.includes(id)}
                  onCheckedChange={(checked) =>
                    change({
                      [section]:
                        checked === true
                          ? [...ids, id]
                          : ids.filter((v) => v !== id),
                    })
                  }
                />
                <bdi>{name || t("permissions.name")}</bdi>
              </label>
            ))}
          </fieldset>
        );
      })}
      <SettingsSection
        title={t(
          "target" in entry ? "permissions.exceptions" : "permissions.rules",
        )}
        description={t("permissions.conflict")}
        rows={matrix
          .filter((row) => row.assignable)
          .map(({ action }) => {
            const value =
              entry.permissions.find((p) => p.action === action)?.effect ??
              "unset";
            return (
              <SettingRow
                key={action}
                title={label(t, action)}
                control={
                  <NativeSelect
                    aria-label={label(t, action)}
                    value={value}
                    onChange={(e) => {
                      const effect = e.target.value;
                      const permissions: WorkspacePermissionRule[] =
                        entry.permissions.filter((p) => p.action !== action);
                      if (effect === "allow" || effect === "deny")
                        permissions.push({ action, effect });
                      change({ permissions });
                    }}
                  >
                    <option value="unset">{t("permissions.unset")}</option>
                    <option value="allow">{t("permissions.allow")}</option>
                    <option value="deny">{t("permissions.deny")}</option>
                  </NativeSelect>
                }
              />
            );
          })}
      />
    </>
  );
}

export function Definitions({ data, policy, update }: EditProps) {
  const { t } = useI18n();
  const [selected, select] = useState<string>();
  const [section, setSection] = useState<"roles" | "groups">("roles");
  const rows = policy[section];
  const current = rows.find((r) => r.id === selected) ?? rows[0];
  function change(
    patch: Partial<Pick<Entry, "permissions">> & {
      name?: string;
      groups?: string[];
    },
  ) {
    update({
      ...policy,
      [section]: rows.map((row) =>
        row.id === current?.id ? { ...row, ...patch } : row,
      ),
    });
  }
  function remove(id: string) {
    const remaining = rows.filter((r) => r.id !== id);
    update({
      ...policy,
      roles: policy.roles.map((role) => ({
        ...role,
        groups: role.groups.filter((g) => g !== id || section !== "groups"),
      })),
      assignments: policy.assignments.map((a) => ({
        ...a,
        [section]: a[section].filter((item) => item !== id),
      })),
      [section]: remaining,
    });
  }
  const add = t(
    section === "roles" ? "permissions.createRole" : "permissions.createGroup",
  );
  return (
    <SettingsSection
      title={t("permissions.edit")}
      actions={
        <Button
          variant="outline"
          onClick={() => {
            const id = crypto.randomUUID();
            update({
              ...policy,
              [section]: [
                ...rows,
                {
                  id,
                  name: "",
                  permissions: [],
                  ...(section === "roles" ? { groups: [] } : {}),
                },
              ],
            });
            select(id);
          }}
        >
          <Plus />
          {add}
        </Button>
      }
    >
      <div className="flex flex-wrap gap-2">
        <NativeSelect
          aria-label={t("permissions.edit")}
          value={section}
          onChange={(e) => {
            setSection(e.target.value === "roles" ? "roles" : "groups");
            select(undefined);
          }}
        >
          <option value="roles">{t("permissions.roles")}</option>
          <option value="groups">{t("permissions.groups")}</option>
        </NativeSelect>
        {current && (
          <NativeSelect
            aria-label={t(`permissions.${section}`)}
            value={current.id}
            onChange={(e) => select(e.target.value)}
          >
            {rows.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name || add}
              </option>
            ))}
          </NativeSelect>
        )}
      </div>
      {current && (
        <>
          <Input
            aria-label={t("permissions.name")}
            placeholder={t("permissions.name")}
            className="max-w-80"
            value={current.name}
            onChange={(e) => change({ name: e.target.value })}
          />
          <Rules
            matrix={data.matrix}
            policy={policy}
            entry={current}
            change={change}
          />
          <div>
            <Button variant="outline" onClick={() => remove(current.id)}>
              {t("workspace.delete")}
            </Button>
          </div>
        </>
      )}
    </SettingsSection>
  );
}

const keyOf = ({ kind, id }: PermissionAssignment["target"]) => `${kind}:${id}`;

function targetName(
  t: Translate,
  data: WorkspacePermissions,
  target: PermissionAssignment["target"],
) {
  const list = target.kind === "user" ? data.users : data.teams;
  return [
    t(target.kind === "user" ? "permissions.user" : "permissions.team"),
    list.find((u) => u.id === target.id)?.name ?? t("permissions.inactive"),
    target.id.slice(-8),
  ].join(" · ");
}

export function Assignments({ data, policy, update }: EditProps) {
  const { t } = useI18n();
  const [selected, select] = useState("");
  const targets = new Map<string, PermissionAssignment["target"]>();
  for (const { id } of data.users)
    targets.set(`user:${id}`, { kind: "user", id });
  for (const { id } of data.teams)
    targets.set(`team:${id}`, { kind: "team", id });
  for (const { target } of policy.assignments)
    targets.set(keyOf(target), target);
  const target = targets.get(selected) ?? targets.values().next().value;
  if (!target) return null;
  const key = keyOf(target);
  const current = policy.assignments.find((a) => keyOf(a.target) === key);
  const entry = current ?? { target, roles: [], groups: [], permissions: [] };
  const others = policy.assignments.filter((a) => keyOf(a.target) !== key);
  return (
    <SettingsSection
      title={t("permissions.assignments")}
      actions={
        <NativeSelect
          aria-label={t("permissions.target")}
          value={key}
          onChange={(e) => select(e.target.value)}
        >
          {Array.from(targets, ([key, item]) => (
            <option key={key} value={key}>
              {targetName(t, data, item)}
            </option>
          ))}
        </NativeSelect>
      }
    >
      <Rules
        matrix={data.matrix}
        policy={policy}
        entry={entry}
        change={(patch) =>
          update({
            ...policy,
            assignments: [...others, { ...entry, ...patch }],
          })
        }
      />
      {current && (
        <div>
          <Button
            variant="outline"
            onClick={() => update({ ...policy, assignments: others })}
          >
            {t("workspace.delete")}
          </Button>
        </div>
      )}
    </SettingsSection>
  );
}

export function EffectiveAccess({
  data,
  result,
}: {
  data: WorkspacePermissions;
  result: EffectivePermissions;
}) {
  const { t } = useI18n();
  const { roles, groups } = data.policy;
  return (
    <SettingsSection
      title={t("permissions.savedAccess")}
      description={t("permissions.conflict")}
      rows={result.permissions.map((row) => {
        const sources = row.sources.map((source) =>
          [
            targetName(t, data, source.target),
            roles.find((r) => r.id === source.role_id)?.name,
            groups.find((g) => g.id === source.group_id)?.name,
            t(`permissions.${source.effect}`),
          ]
            .filter(Boolean)
            .join(" › "),
        );
        return (
          <SettingRow
            key={row.action}
            title={label(t, row.action)}
            description={[
              `${t("permissions.source")} › ${t(`role.${result.role}`)}`,
              ...sources,
            ].join(" · ")}
            actions={<strong>{t(`permissions.${row.result}`)}</strong>}
          />
        );
      })}
    />
  );
}

export function Changes({
  data,
  preview,
}: {
  data: WorkspacePermissions;
  preview: PermissionPreview;
}) {
  const { t } = useI18n();
  return (
    <SettingsSection
      title={t("permissions.review")}
      description={t("permissions.reviewHint")}
    >
      {preview.changes.length === 0 && <p>{t("permissions.none")}</p>}
      {preview.changes.map(({ section, id, change }) => {
        const row = (policy: PermissionPolicy) =>
          policy[section].find(
            (r) => ("target" in r ? keyOf(r.target) : r.id) === id,
          );
        const before = row(data.policy);
        const after = row(preview.policy);
        const entry = after ?? before;
        const name =
          entry &&
          ("target" in entry ? targetName(t, data, entry.target) : entry.name);
        return (
          <details key={section + id}>
            <summary className="cursor-pointer [overflow-wrap:anywhere]">
              {t(`permissions.${section}`)} ·{" "}
              {t(
                change === "edit"
                  ? "permissions.change"
                  : change === "add"
                    ? "permissions.add"
                    : "permissions.remove",
              )}{" "}
              · <bdi>{name ?? id}</bdi>
            </summary>
            {(
              [
                ["permissions.before", before, data.policy],
                ["permissions.after", after, preview.policy],
              ] as const
            ).map(
              ([side, value, policy]) =>
                value && (
                  <div key={side} className="py-2 [overflow-wrap:anywhere]">
                    <strong>{t(side)}</strong>
                    {"name" in value && (
                      <div>
                        <bdi>{value.name}</bdi>
                      </div>
                    )}
                    {"roles" in value &&
                      value.roles.map((id) => (
                        <div key={id}>
                          {t("permissions.roles")} ·{" "}
                          <bdi>
                            {policy.roles.find((r) => r.id === id)?.name ?? id}
                          </bdi>
                        </div>
                      ))}
                    {"groups" in value &&
                      value.groups.map((id) => (
                        <div key={id}>
                          {t("permissions.groups")} ·{" "}
                          <bdi>
                            {policy.groups.find((g) => g.id === id)?.name ?? id}
                          </bdi>
                        </div>
                      ))}
                    {value.permissions.map(({ action, effect }) => (
                      <div key={action}>
                        {label(t, action)} · {t(`permissions.${effect}`)}
                      </div>
                    ))}
                  </div>
                ),
            )}
          </details>
        );
      })}
    </SettingsSection>
  );
}
