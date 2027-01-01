import type {
  AuthorizationAction,
  PermissionPolicy,
  WorkspacePermissionRule,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import { Alert, AlertDescription, Text } from "@werft-ai/ui";
import { useI18n } from "../../i18n/i18n.tsx";
import { actionName, type Target } from "./names.tsx";

/** The active people of a team; undefined from a server older than the field. */
const peopleIn = (data: WorkspacePermissions, target: Target) =>
  data.teams.find(({ id }) => id === target.id)?.member_ids;

/** The active teams and people the targets reach, each person once. */
export function reachOf(
  data: WorkspacePermissions,
  targets: readonly Target[],
) {
  const teams = new Set<string>();
  const people = new Set<string>();
  for (const target of targets) {
    if (target.kind === "user") {
      if (data.users.some(({ id }) => id === target.id)) people.add(target.id);
    } else if (data.teams.some(({ id }) => id === target.id)) {
      teams.add(target.id);
      for (const id of peopleIn(data, target) ?? []) people.add(id);
    }
  }
  return { teams: teams.size, people: people.size };
}

/** Whom a policy gives a role to. */
export const holdersOf = (policy: PermissionPolicy, role: string) =>
  policy.assignments
    .filter((row) => row.roles.includes(role))
    .map((row) => row.target);

/** The actions `before` denied and `after` no longer does. */
export const freed = (
  before: readonly WorkspacePermissionRule[],
  after: readonly WorkspacePermissionRule[],
): AuthorizationAction[] =>
  before
    .filter(
      ({ action, effect }) =>
        effect === "deny" &&
        !after.some((rule) => rule.action === action && rule.effect === "deny"),
    )
    .map(({ action }) => action);

export function FreedNote({
  actions,
}: {
  readonly actions: readonly AuthorizationAction[];
}) {
  const { t, locale } = useI18n();
  if (actions.length === 0) return null;
  return (
    <Text as="span" variant="sub">
      {t("permissions.freed", {
        list: new Intl.ListFormat(locale).format(
          actions.map((action) => actionName(t, action)),
        ),
      })}
    </Text>
  );
}

/**
 * What giving a team something means: who gets it now, and that from then on
 * only an owner changes who is in the team.
 */
export function TeamNote({
  data,
  target,
}: {
  readonly data: WorkspacePermissions;
  readonly target: Target;
}) {
  const { t, locale } = useI18n();
  const ids = target.kind === "team" ? peopleIn(data, target) : undefined;
  if (ids === undefined) return null;
  const names = ids.map(
    (id) => data.users.find((user) => user.id === id)?.name ?? id,
  );
  return (
    <Alert variant="blue">
      <AlertDescription>
        {names.length === 0
          ? t("permissions.teamEmpty")
          : t(
              names.length === 1
                ? "permissions.teamPerson"
                : "permissions.teamPeople",
              {
                count: names.length,
                names: new Intl.ListFormat(locale).format(names),
              },
            )}
      </AlertDescription>
      <AlertDescription>{t("permissions.teamOwnersOnly")}</AlertDescription>
    </Alert>
  );
}
