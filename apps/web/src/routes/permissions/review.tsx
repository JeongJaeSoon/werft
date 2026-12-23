import type {
  AuthorizationAction,
  PermissionPolicy,
  PermissionPreview,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import {
  Badge,
  EmptyState,
  SettingsSection,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import type { RefObject } from "react";
import { useI18n } from "../../i18n/i18n.tsx";
import {
  ActiveText,
  actionName,
  CHANGE,
  EFFECT,
  type Entry,
  entryKey,
  entryName,
  entryNames,
  TargetName,
  targetFacts,
} from "./names.tsx";

const SECTIONS = [
  ["groups", "permissions.groups"],
  ["roles", "permissions.roles"],
  ["assignments", "permissions.assignments"],
] as const;

type Change = PermissionPreview["changes"][number];

/** What saving would change, entry by entry, before and after. */
export function Review({
  data,
  preview,
  titleRef,
}: {
  readonly data: WorkspacePermissions;
  readonly preview: PermissionPreview;
  readonly titleRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { t } = useI18n();
  return (
    <>
      <SettingsSection
        title={t("permissions.review")}
        description={t("permissions.reviewHint")}
        titleRef={titleRef}
      >
        {preview.changes.length === 0 ? (
          <EmptyState framed title={t("permissions.none")} />
        ) : null}
      </SettingsSection>
      {SECTIONS.map(([section, title]) => {
        const changes = preview.changes.filter(
          (row) => row.section === section,
        );
        return changes.length === 0 ? null : (
          <SettingsSection key={section} title={t(title)}>
            {changes.map((change) => (
              <ChangeCard
                key={change.id}
                data={data}
                next={preview.policy}
                change={change}
              />
            ))}
          </SettingsSection>
        );
      })}
    </>
  );
}

function ChangeCard({
  data,
  next,
  change: { section, id, change },
}: {
  readonly data: WorkspacePermissions;
  readonly next: PermissionPolicy;
  readonly change: Change;
}) {
  const { t } = useI18n();
  const find = (policy: PermissionPolicy) =>
    (policy[section] as readonly Entry[]).find((row) => entryKey(row) === id);
  const before = find(data.policy);
  const after = find(next);
  const entry = after ?? before;
  if (!entry) return null;
  const rows: { item: string; before: string; after: string }[] = [];
  const add = (item: string, before: string, after: string) => {
    if (before !== after) rows.push({ item, before, after });
  };
  if (before && after && "name" in before && "name" in after)
    add(t("permissions.name"), before.name, after.name);
  for (const field of ["roles", "groups"] as const) {
    const said = (value: Entry | undefined, policy: PermissionPolicy) =>
      value && field in value
        ? entryNames(
            t,
            field,
            (value as Partial<Record<typeof field, string[]>>)[field] ?? [],
            policy,
          )
        : "—";
    add(
      t(field === "roles" ? "permissions.roles" : "permissions.groups"),
      said(before, data.policy),
      said(after, next),
    );
  }
  const effect = (value: Entry | undefined, action: AuthorizationAction) =>
    value
      ? t(
          EFFECT[
            value.permissions.find((rule) => rule.action === action)?.effect ??
              "unset"
          ],
        )
      : "—";
  const said = [before, after].flatMap((value) => value?.permissions ?? []);
  for (const { action } of data.matrix)
    if (said.some((rule) => rule.action === action))
      add(actionName(t, action), effect(before, action), effect(after, action));
  const facts = "target" in entry ? targetFacts(t, data, entry.target) : null;
  const name =
    "target" in entry
      ? (facts?.name ?? id)
      : entryName(t, section === "roles" ? "roles" : "groups", entry, [
          ...(after ? next : data.policy)[
            section === "roles" ? "roles" : "groups"
          ],
        ]);
  const label = `${name}, ${t(CHANGE[change])}`;
  return (
    <section
      aria-label={label}
      className="flex min-w-0 flex-col gap-3 rounded-card border p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={change === "remove" ? "red" : "gray"}>
          {t(CHANGE[change])}
        </Badge>
        {facts ? (
          <>
            <TargetName facts={facts} />
            {facts.email ? (
              <Text
                as="span"
                variant="sub"
                className="[overflow-wrap:anywhere]"
              >
                {facts.email}
              </Text>
            ) : null}
            {facts.active ? null : <ActiveText active={false} />}
          </>
        ) : (
          <bdi className="font-medium [overflow-wrap:anywhere]">{name}</bdi>
        )}
      </div>
      {rows.length === 0 ? (
        <Text variant="sub">{t("permissions.noRule")}</Text>
      ) : (
        <TableContainer label={label}>
          <Table aria-label={label} stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t("permissions.item")}</TableHead>
                <TableHead scope="col" ratio={1}>
                  {t("permissions.before")}
                </TableHead>
                <TableHead scope="col" ratio={1}>
                  {t("permissions.after")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.item}>
                  <TableCell
                    summary={`${t("permissions.before")} ${row.before} · ${t("permissions.after")} ${row.after}`}
                  >
                    {row.item}
                  </TableCell>
                  <TableCell>{row.before}</TableCell>
                  <TableCell>{row.after}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </section>
  );
}
