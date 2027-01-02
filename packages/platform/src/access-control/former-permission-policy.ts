import { createHash } from "node:crypto";
import {
  type CustomRole,
  type PermissionPolicy,
  permissionPolicySchema,
  type WorkspacePermissionRule,
} from "@werft-ai/contracts";
import { z } from "zod";

// Up to v0.7.0 a policy also had groups: named rules that roles and
// assignments pointed at. Policies saved then, files exported then and what an
// older server still running saves have that shape, and this is the one place
// that reads it. Whoever a policy is for may do the same before and after.

const { roles, assignments } = permissionPolicySchema.shape;
const ids = z.array(roles.element.shape.id);
const formerPolicySchema = permissionPolicySchema.extend({
  groups: roles,
  roles: z.array(roles.element.extend({ groups: ids })),
  assignments: z.array(assignments.element.extend({ groups: ids })),
});
type FormerPolicy = z.infer<typeof formerPolicySchema>;

const NAME_MAX = 100;
export const nameKey = (name: string) => name.normalize("NFKC").toLowerCase();

/** One rule for each action; a denial wins, as it does between two roles. */
function merged(lists: readonly WorkspacePermissionRule[][]) {
  const rules = new Map<string, WorkspacePermissionRule>();
  for (const rule of lists.flat()) {
    if (rule.effect === "deny" || !rules.has(rule.action))
      rules.set(rule.action, rule);
  }
  return [...rules.values()];
}

/** `name`, or the first of `name 2`, `name 3`… that no role has. */
function freeName(name: string, taken: ReadonlySet<string>) {
  for (let free = name, n = 2; ; n += 1) {
    if (!taken.has(nameKey(free))) return free;
    const end = ` ${n}`;
    let cut = "";
    // By character: half of one is refused by the database.
    for (const char of name) {
      if (cut.length + char.length + end.length > NAME_MAX) break;
      cut += char;
    }
    free = cut + end;
  }
}

/**
 * The group's own id, so the same policy reads the same each time and an
 * export compares with what is saved. Another only where a role has that id.
 */
function freeId(id: string, taken: ReadonlySet<string>) {
  let free = id;
  while (taken.has(free)) {
    const hex = createHash("sha256").update(free).digest("hex");
    free = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  }
  return free;
}

function rolesOnly(former: FormerPolicy): PermissionPolicy {
  const { groups, ...policy } = former;
  const rulesOf = new Map(groups.map((group) => [group.id, group.permissions]));
  const roleIds = new Set(former.roles.map((role) => role.id));
  const names = new Set(former.roles.map((role) => nameKey(role.name)));
  const inRoles = new Set(former.roles.flatMap((role) => role.groups));
  const given = new Set(former.assignments.flatMap((entry) => entry.groups));
  const roleOf = new Map<string, string>();
  const made: CustomRole[] = [];
  for (const { id, name, permissions } of groups) {
    // One only roles use lives on in them; one nothing uses is kept.
    if (inRoles.has(id) && !given.has(id)) continue;
    const role = {
      id: freeId(id, roleIds),
      name: freeName(name, names),
      permissions,
    };
    names.add(nameKey(role.name));
    roleOf.set(id, role.id);
    made.push(role);
  }
  return {
    ...policy,
    roles: [
      ...former.roles.map(({ groups: within, permissions, ...role }) => ({
        ...role,
        permissions: merged([
          permissions,
          ...within.map((id) => rulesOf.get(id) ?? []),
        ]),
      })),
      ...made,
    ],
    assignments: former.assignments.map(({ groups: direct, ...entry }) => ({
      ...entry,
      roles: [...entry.roles, ...direct.flatMap((id) => roleOf.get(id) ?? [])],
    })),
  };
}

/** Why a former policy is no valid one, which reading it as roles would hide. */
function faultOf(former: FormerPolicy) {
  const { groups } = former;
  const known = new Set(groups.map((group) => group.id));
  const twice = (values: readonly string[]) =>
    new Set(values).size !== values.length;
  if (
    twice(groups.map((group) => group.id)) ||
    twice(groups.map((group) => nameKey(group.name))) ||
    [...groups, ...former.roles].some((entry) =>
      twice(entry.permissions.map((rule) => rule.action)),
    ) ||
    former.roles.some((role) => twice(role.groups))
  )
    return "duplicate_entry" as const;
  return [...former.roles, ...former.assignments].some((entry) =>
    entry.groups.some((id) => !known.has(id)),
  )
    ? ("unknown_group" as const)
    : null;
}

/** Nothing is judged by these any more, so a rule on one decides nothing. */
const RETIRED_ACTIONS = new Set<unknown>([
  "conversation.hide_request",
  "session.cleanup_restore",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The policy without its rules on retired actions, saved or exported before. */
function withoutRetired(policy: Record<string, unknown>) {
  const kept = (entry: unknown) =>
    isRecord(entry) && Array.isArray(entry.permissions)
      ? {
          ...entry,
          permissions: entry.permissions.filter(
            (rule) => !isRecord(rule) || !RETIRED_ACTIONS.has(rule.action),
          ),
        }
      : entry;
  return Object.fromEntries(
    Object.entries(policy).map(([key, value]) => [
      key,
      Array.isArray(value) ? value.map(kept) : value,
    ]),
  );
}

/**
 * A policy of either shape, as roles alone. A field or a target of neither
 * shape refuses the whole policy: dropping one could widen what it allows.
 */
export function readPolicyShape(
  saved: unknown,
):
  | { policy: PermissionPolicy }
  | { fault: "invalid_schema" | "duplicate_entry" | "unknown_group" } {
  const input = isRecord(saved) ? withoutRetired(saved) : saved;
  if (isRecord(input) && "groups" in input) {
    const former = formerPolicySchema.safeParse(input);
    if (!former.success) return { fault: "invalid_schema" };
    const fault = faultOf(former.data);
    return fault ? { fault } : { policy: rolesOnly(former.data) };
  }
  const parsed = permissionPolicySchema.safeParse(input);
  return parsed.success ? { policy: parsed.data } : { fault: "invalid_schema" };
}

/**
 * The shape a policy is saved in. A server of v0.7.0 or before, running beside
 * this one or gone back to, refuses a policy without its groups, and then
 * judges no one; with empty ones it judges the same as this server.
 */
export function storedPermissionPolicy(policy: PermissionPolicy): FormerPolicy {
  return {
    ...policy,
    groups: [],
    roles: policy.roles.map((role) => ({ ...role, groups: [] })),
    assignments: policy.assignments.map((entry) => ({ ...entry, groups: [] })),
  };
}
export type StoredPermissionPolicy = FormerPolicy | PermissionPolicy;
