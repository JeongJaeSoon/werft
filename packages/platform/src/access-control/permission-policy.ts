import { isDeepStrictEqual } from "node:util";
import {
  AUTHORIZATION_ACTION_VALUES,
  type AuthorizationAction,
  type PermissionAssignment,
  type PermissionPolicy,
  type PermissionPreview,
  type PermissionSource,
  relationHolds,
  scopesForRole,
  WORKSPACE_ROLE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { parseDocument, stringify } from "yaml";
import {
  needsOf,
  OUT_OF_SHARE_ACTIONS,
  scopeOf,
  workspaceRelation,
} from "./action-rules.ts";
import { nameKey, readPolicyShape } from "./former-permission-policy.ts";
import { SessionServiceError } from "./service-errors.ts";

// A grant may replace only a workspace role check. Scope, visibility,
// approval and agent relationship checks never consult a grant.
const ASSIGNABLE = [
  "audit_log.read",
  "agent.create",
  "session.submit",
  "session.control",
] as const satisfies readonly AuthorizationAction[];

export const ASSIGNABLE_ACTIONS: ReadonlySet<AuthorizationAction> = new Set(
  ASSIGNABLE,
);

/** An action no assignment changes, so a role read under lock settles it. */
export type RoleAction = Exclude<
  AuthorizationAction,
  (typeof ASSIGNABLE)[number]
>;

function workspaceHolds(
  role: string,
  action: AuthorizationAction,
  primaryOwner: boolean,
): boolean {
  const needed = needsOf(action)?.workspace;
  return (
    needed !== undefined &&
    relationHolds("workspace", workspaceRelation(role, primaryOwner), needed)
  );
}

/** Workspace defaults. A scope is necessary but does not prove resource access. */
export const permissionMatrix = AUTHORIZATION_ACTION_VALUES.map((action) => {
  const scope = scopeOf(action);
  const needs = needsOf(action);
  return {
    action,
    roles: scope
      ? [...WORKSPACE_ROLE_VALUES].filter((role) =>
          scopesForRole(role).includes(scope),
        )
      : action === "workspace.read"
        ? [...WORKSPACE_ROLE_VALUES]
        : WORKSPACE_ROLE_VALUES.filter((role) =>
            workspaceHolds(role, action, true),
          ),
    scope: scope ?? null,
    agent_manager: needs?.agent !== undefined,
    team_manager: needs?.agent !== undefined || needs?.team !== undefined,
    team_member:
      (needs?.agent !== undefined &&
        relationHolds("agent", "team_member", needs.agent)) ||
      (needs?.team !== undefined &&
        relationHolds("team", "member", needs.team)),
    primary_owner: needs?.workspace === "primary_owner",
    outside_share: OUT_OF_SHARE_ACTIONS.has(action),
    assignable: ASSIGNABLE_ACTIONS.has(action),
    check: scope ? "scope" : needs ? "role" : "resource",
  } as const;
});

export function emptyPermissionPolicy(workspaceId: string): PermissionPolicy {
  return {
    version: 1,
    workspace_id: workspaceId,
    roles: [],
    assignments: [],
  };
}

function invalid(
  reason: string,
  message = "Invalid workspace permission policy",
): never {
  throw new SessionServiceError("BAD_REQUEST", message, undefined, {
    reason_code: reason,
  });
}

function readDocument(text: string): unknown {
  try {
    // JSON is a YAML subset. One parser rejects duplicate keys in both formats.
    const doc = parseDocument(text, { uniqueKeys: true, stringKeys: true });
    if (!doc.errors.length && !doc.warnings.length)
      return doc.toJS({ maxAliasCount: 0 });
  } catch {
    // Parser messages can contain excerpts from the uploaded document.
  }
  return invalid("invalid_document");
}

export function exportPermissionPolicy(
  policy: PermissionPolicy,
  format: "json" | "yaml",
): string {
  return format === "json"
    ? JSON.stringify(policy, null, 2)
    : stringify(policy, { aliasDuplicateObjects: false });
}

function unique<T extends string>(values: T[]): Set<T> {
  const set = new Set(values);
  if (set.size !== values.length) invalid("duplicate_entry");
  return set;
}

const targetKey = ({ target }: PermissionAssignment) =>
  `${target.kind}:${target.id}`;

/**
 * Validate imports, edits and what is saved alike, of today's shape or the one
 * with groups. The store checks live targets again under lock.
 */
export function validatePermissionPolicy(
  input: unknown,
  workspaceId: string,
): PermissionPolicy {
  const read = readPolicyShape(
    typeof input === "string" ? readDocument(input) : input,
  );
  if ("fault" in read) invalid(read.fault);
  const { policy } = read;
  if (policy.workspace_id !== workspaceId) invalid("wrong_workspace");
  const roles = unique(policy.roles.map((role) => role.id));
  unique(policy.assignments.map(targetKey));
  unique(policy.roles.map((role) => nameKey(role.name)));
  for (const entry of [...policy.roles, ...policy.assignments]) {
    for (const action of unique(entry.permissions.map((p) => p.action))) {
      if (!ASSIGNABLE_ACTIONS.has(action)) invalid("not_assignable");
    }
    if ("roles" in entry) {
      for (const id of unique(entry.roles))
        if (!roles.has(id)) invalid("unknown_role");
    }
  }
  return policy;
}

const denies = (entry: PermissionAssignment | undefined, action: string) =>
  entry?.permissions.some((p) => p.action === action && p.effect === "deny") ===
  true;

/**
 * Preview against a specific revision, using live targets from that workspace.
 * A target no longer live keeps an assignment the current revision, or the
 * one before it (an undo), already has; the primary owner keeps a denial the
 * current one has, which permissionSources leaves out.
 */
export function previewPermissionPolicy(
  current: PermissionPolicy,
  input: unknown,
  targets: {
    user: ReadonlySet<string>;
    team: ReadonlySet<string>;
    primaryOwner: string | null;
    previous: PermissionPolicy | null;
  },
) {
  const policy = validatePermissionPolicy(input, current.workspace_id);
  const saved = new Map(current.assignments.map((a) => [targetKey(a), a]));
  const known = new Set([
    ...saved.keys(),
    ...(targets.previous?.assignments.map(targetKey) ?? []),
  ]);
  for (const entry of policy.assignments) {
    const { target, permissions } = entry;
    const key = targetKey(entry);
    if (!targets[target.kind].has(target.id) && !known.has(key))
      invalid("unknown_target");
    if (
      target.kind === "user" &&
      target.id === targets.primaryOwner &&
      permissions.some(
        ({ action }) =>
          denies(entry, action) && !denies(saved.get(key), action),
      )
    )
      invalid(
        "primary_owner_denied",
        "The primary owner cannot be denied a permission",
      );
  }
  const changes: PermissionPreview["changes"] = [];
  for (const section of ["roles", "assignments"] as const) {
    const index = (doc: PermissionPolicy) =>
      new Map(
        doc[section].map(
          (row) => ["target" in row ? targetKey(row) : row.id, row] as const,
        ),
      );
    const before = index(current);
    const after = index(policy);
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      if (isDeepStrictEqual(before.get(id), after.get(id))) continue;
      changes.push({
        section,
        id,
        change: !after.has(id) ? "remove" : before.has(id) ? "edit" : "add",
      });
    }
  }
  return { policy, changes };
}

/**
 * Expand only the person's direct assignments and current teams in this
 * workspace. No denial reaches the workspace's primary owner, however it
 * came to them: the one exception to a denial winning.
 */
export function permissionSources(
  policy: PermissionPolicy,
  userId: string,
  teamIds: ReadonlySet<string>,
  primaryOwner: boolean,
): PermissionSource[] {
  // By kind, so that another kind of target does not compile without its own.
  const reached: Record<
    PermissionAssignment["target"]["kind"],
    ReadonlySet<string>
  > = { user: new Set([userId]), team: teamIds };
  const roles = new Map(policy.roles.map((role) => [role.id, role]));
  const sources: PermissionSource[] = [];
  for (const { target, permissions, roles: given } of policy.assignments) {
    if (!reached[target.kind].has(target.id)) continue;
    for (const rule of permissions)
      sources.push({ ...rule, target, role_id: null });
    for (const role_id of given) {
      const role = roles.get(role_id);
      if (!role) invalid("unknown_role");
      for (const rule of role.permissions)
        sources.push({ ...rule, target, role_id });
    }
  }
  return primaryOwner
    ? sources.filter(({ effect }) => effect !== "deny")
    : sources;
}

/** Starting a task submits work to a session after its conversation checks. */
export function permissionFor(action: AuthorizationAction) {
  return action === "task.spawn" ? "session.submit" : action;
}

/** An absent rule preserves the existing decision. Any explicit denial wins. */
export function permissionEffect(
  action: AuthorizationAction,
  sources: readonly PermissionSource[],
) {
  const permission = permissionFor(action);
  if (!ASSIGNABLE_ACTIONS.has(permission)) return null;
  let allowed = false;
  for (const rule of sources) {
    if (rule.action !== permission) continue;
    if (rule.effect === "deny") return "deny";
    allowed = true;
  }
  return allowed ? "allow" : null;
}

export function holdsWorkspacePermission(
  role: WorkspaceRole,
  action: AuthorizationAction,
  sources: readonly PermissionSource[],
  primaryOwner = false,
): boolean {
  // A scope's permission is no workspace right, however it was assigned.
  if (needsOf(action) === undefined) return false;
  const effect = permissionEffect(action, sources);
  return effect === null
    ? workspaceHolds(role, action, primaryOwner)
    : effect === "allow";
}

/**
 * What a store asks of the role it holds locked; null is no live member. An
 * action of the primary owner's needs `primaryOwner`, read under a lock too.
 */
export function roleHolds(
  role: string | null | undefined,
  action: RoleAction,
  primaryOwner = false,
) {
  return (
    role != null &&
    holdsWorkspacePermission(role as WorkspaceRole, action, [], primaryOwner)
  );
}

/** The roles `roleHolds` answers yes to, for a store that asks it in SQL. */
export const rolesHolding = (action: RoleAction): WorkspaceRole[] =>
  WORKSPACE_ROLE_VALUES.filter((role) => roleHolds(role, action));
