import { isApiError } from "@werft-ai/client";
import type {
  AuthorizationAction,
  PermissionAssignment,
  PermissionPolicy,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import { Avatar, Badge, personInitials, StatusText } from "@werft-ai/ui";
import type { ReactNode } from "react";
import { reasonKey } from "../../components/refusal.ts";
import {
  errorKey,
  isMessageKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../../i18n/i18n.tsx";

export function actionName(t: Translate, action: AuthorizationAction) {
  const key: MessageKey = `permission.${action}`;
  return isMessageKey(key) ? t(key) : action;
}

/** Why the server refused a policy or a download, in the reader's words. */
export function failureText(t: Translate, error: unknown) {
  if (isApiError(error, "BAD_REQUEST"))
    return t(
      reasonKey(error, {
        primary_owner_denied: "permissions.primaryOwnerDenied",
      }) ?? "permissions.invalid",
    );
  return t(errorKey(isApiError(error) ? error.code : "UNKNOWN"));
}

export type Matrix = WorkspacePermissions["matrix"];
export type Target = PermissionAssignment["target"];
export type Section = "roles" | "assignments";
export type Entry = PermissionPolicy[Section][number];

export const targetKey = ({ kind, id }: Target) => `${kind}:${id}`;
export const entryKey = (entry: Entry) =>
  "target" in entry ? targetKey(entry.target) : entry.id;

/** The active people and teams, whom a role can be given to. */
export const targetsOf = (data: WorkspacePermissions): Target[] => [
  ...data.users.map(({ id }) => ({ kind: "user" as const, id })),
  ...data.teams.map(({ id }) => ({ kind: "team" as const, id })),
];

interface Named {
  readonly id: string;
  readonly name: string;
}

/** A role's name, with its id's end where two share one. */
export function entryName(t: Translate, entry: Named, peers: readonly Named[]) {
  const name = entry.name.trim();
  if (!name) return t("permissions.createRole");
  return peers.filter((peer) => peer.name.trim() === name).length > 1
    ? `${name} · ${entry.id.slice(-8)}`
    : name;
}

/** The names of the listed roles, or a dash. */
export function entryNames(
  t: Translate,
  ids: readonly string[],
  policy: PermissionPolicy,
) {
  const peers = policy.roles;
  return (
    ids
      .map((id) => {
        const entry = peers.find((peer) => peer.id === id);
        return entry ? entryName(t, entry, peers) : id;
      })
      .join(", ") || "—"
  );
}

export interface TargetFacts {
  readonly target: Target;
  readonly name: string;
  readonly email: string | undefined;
  readonly active: boolean;
  readonly primaryOwner: boolean;
}

/** Who or what an assignment names, also when they are no longer active. */
export function targetFacts(
  t: Translate,
  data: WorkspacePermissions,
  target: Target,
): TargetFacts {
  const person =
    target.kind === "user"
      ? data.users.find(({ id }) => id === target.id)
      : undefined;
  const live =
    person ??
    (target.kind === "team"
      ? data.teams.find(({ id }) => id === target.id)
      : undefined);
  const inactive = data.inactive_targets?.find(
    (row) => targetKey(row.target) === targetKey(target),
  );
  return {
    target,
    name: live?.name ?? inactive?.name ?? t("permissions.inactiveTarget"),
    email: person?.email ?? inactive?.email,
    active: live !== undefined,
    primaryOwner: person?.primary_owner === true,
  };
}

export const TargetFace = ({ name }: Pick<TargetFacts, "name">) => (
  <Avatar initials={personInitials(name)} />
);

export function TargetName({
  facts,
  face = true,
  children,
}: {
  readonly facts: TargetFacts;
  /** Off where the row draws it at its front. */
  readonly face?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-2">
      {face ? <TargetFace name={facts.name} /> : null}
      <bdi className="truncate font-medium text-foreground">{facts.name}</bdi>
      {children}
    </span>
  );
}

export function ActiveText({ active }: { readonly active: boolean }) {
  const { t } = useI18n();
  return (
    <StatusText status={active ? "done" : "idle"}>
      {t(active ? "permissions.state.active" : "permissions.state.inactive")}
    </StatusText>
  );
}

export const EFFECT = {
  unset: "permissions.unset",
  allow: "permissions.allow",
  deny: "permissions.deny",
} as const satisfies Record<string, MessageKey>;

export const CHANGE = {
  add: "permissions.add",
  edit: "permissions.change",
  remove: "permissions.remove",
} as const satisfies Record<string, MessageKey>;

/** What the draft did to a row, beside its name. */
export function DraftMark({
  saved,
  section,
  entry,
}: {
  readonly saved: PermissionPolicy;
  readonly section: Section;
  readonly entry: Entry;
}) {
  const { t } = useI18n();
  const rows: readonly Entry[] = saved[section];
  const old = rows.find((row) => entryKey(row) === entryKey(entry));
  if (old && JSON.stringify(old) === JSON.stringify(entry)) return null;
  return <Badge>{t(old ? CHANGE.edit : CHANGE.add)}</Badge>;
}
