import { expect, test } from "bun:test";
import {
  AUTHORIZATION_ACTION_VALUES,
  type PermissionPolicy,
  type WorkspacePermissionRule,
} from "@werft-ai/contracts";
import {
  emptyPermissionPolicy,
  exportPermissionPolicy,
  holdsWorkspacePermission,
  permissionEffect,
  permissionMatrix,
  permissionSources,
  previewPermissionPolicy,
  validatePermissionPolicy,
} from "./permission-policy.ts";
import { SessionServiceError } from "./service-errors.ts";

const workspace = crypto.randomUUID();
const user = crypto.randomUUID();
const team = crypto.randomUUID();
const targets = { user: new Set([user]), team: new Set([team]) };
const allow: WorkspacePermissionRule = {
  action: "audit_log.read",
  effect: "allow",
};
const deny: WorkspacePermissionRule = { ...allow, effect: "deny" };
const group = { id: crypto.randomUUID(), name: "Audit", permissions: [allow] };
const role = {
  id: crypto.randomUUID(),
  name: "Reviewer",
  groups: [group.id],
  permissions: [],
};
const backup = { ...role, id: crypto.randomUUID(), name: "Backup" };
const policy: PermissionPolicy = {
  ...emptyPermissionPolicy(workspace),
  groups: [
    group,
    {
      id: crypto.randomUUID(),
      name: "Pause",
      permissions: [{ action: "session.submit", effect: "deny" }],
    },
  ],
  roles: [role, backup],
  assignments: [
    {
      target: { kind: "team", id: team },
      roles: [role.id],
      groups: [],
      permissions: [],
    },
    {
      target: { kind: "user", id: user },
      roles: [],
      groups: [],
      permissions: [deny],
    },
  ],
};

test("the catalog covers every action and only explicitly delegated actions are editable", () => {
  expect(permissionMatrix.map((row) => row.action)).toEqual([
    ...AUTHORIZATION_ACTION_VALUES,
  ]);
  expect(
    permissionMatrix
      .filter((row) => row.assignable)
      .map((row) => row.action)
      .sort(),
  ).toEqual([
    "agent.create",
    "audit_log.read",
    "session.control",
    "session.submit",
  ]);
  for (const row of permissionMatrix.filter((row) => !row.assignable)) {
    expect(() =>
      validatePermissionPolicy(
        {
          ...policy,
          groups: [
            { ...group, permissions: [{ ...allow, action: row.action }] },
          ],
        },
        workspace,
      ),
    ).toThrow(SessionServiceError);
  }
});

test("absence keeps the base role, a team grants via a role and group, and a personal denial wins in either order", () => {
  const other = crypto.randomUUID();
  const absent = permissionSources(policy, other, new Set());
  expect(permissionEffect(allow.action, absent)).toBeNull();
  expect(holdsWorkspacePermission("member", allow.action, absent)).toBe(false);
  expect(holdsWorkspacePermission("admin", allow.action, absent)).toBe(true);
  const inherited = permissionSources(policy, other, new Set([team]));
  expect(inherited).toEqual([
    {
      ...allow,
      target: { kind: "team", id: team },
      group_id: group.id,
      role_id: role.id,
    },
  ]);
  expect(holdsWorkspacePermission("member", allow.action, inherited)).toBe(
    true,
  );
  const both = permissionSources(policy, user, new Set([team]));
  expect(permissionEffect(allow.action, both)).toBe("deny");
  expect(holdsWorkspacePermission("admin", allow.action, both.reverse())).toBe(
    false,
  );
  expect(holdsWorkspacePermission("member", "member.manage", both)).toBe(false);
});

test("multiple direct roles and groups keep all paths and a group denial beats personal allow", () => {
  const edited = structuredClone(policy);
  edited.assignments = [
    {
      target: { kind: "user", id: user },
      roles: edited.roles.map((r) => r.id),
      groups: edited.groups.map((g) => g.id),
      permissions: [{ action: "session.submit", effect: "allow" }],
    },
  ];
  const sources = permissionSources(
    validatePermissionPolicy(edited, workspace),
    user,
    new Set(),
  );
  expect(
    sources.filter((s) => s.action === allow.action).map((s) => s.role_id),
  ).toEqual([null, ...edited.roles.map((r) => r.id)]);
  expect(permissionEffect("session.submit", sources)).toBe("deny");
  expect(permissionEffect("session.control", sources)).toBeNull();
});

test("JSON and YAML round trip through the same preview as edits, including removals", () => {
  const edited = structuredClone(policy);
  edited.roles.pop();
  edited.groups[0] = { ...group, name: "New name" };
  edited.assignments.push({
    target: { kind: "user", id: team },
    roles: [],
    groups: [group.id],
    permissions: [],
  });
  for (const input of [
    edited,
    exportPermissionPolicy(edited, "json"),
    exportPermissionPolicy(edited, "yaml"),
  ]) {
    expect(
      previewPermissionPolicy(policy, input, {
        ...targets,
        user: new Set([user, team]),
      }),
    ).toEqual({
      policy: edited,
      changes: [
        { section: "groups", id: group.id, change: "edit" },
        { section: "roles", id: backup.id, change: "remove" },
        { section: "assignments", id: `user:${team}`, change: "add" },
      ],
    });
  }
  expect(previewPermissionPolicy(policy, policy, targets).changes).toEqual([]);
});

test("imports cannot change workspace, invent targets, shadow names, smuggle links or bypass protected actions", () => {
  for (const input of [
    { ...policy, workspace_id: crypto.randomUUID() },
    { ...policy, version: 2 },
    { ...policy, extra: true },
    { ...policy, roles: [role, role] },
    {
      ...policy,
      roles: [role, { ...role, id: crypto.randomUUID(), name: "REVIEWER " }],
    },
    { ...policy, groups: [] },
    { ...policy, roles: [] },
    { ...policy, assignments: [...policy.assignments, ...policy.assignments] },
    { ...policy, groups: [{ ...group, permissions: [allow, deny] }] },
    {
      ...policy,
      roles: [
        { ...role, permissions: [{ ...allow, action: "session.audit_read" }] },
      ],
    },
    {
      ...policy,
      assignments: [
        {
          ...policy.assignments[0],
          permissions: [{ ...allow, action: "workspace.manage" }],
        },
      ],
    },
  ]) {
    for (const candidate of [input, JSON.stringify(input)])
      expect(() => previewPermissionPolicy(policy, candidate, targets)).toThrow(
        SessionServiceError,
      );
  }
  for (const kind of ["team", "user"])
    expect(() =>
      previewPermissionPolicy(policy, policy, {
        ...targets,
        [kind]: new Set(),
      }),
    ).toThrow(SessionServiceError);
  const json = JSON.stringify(policy);
  for (const text of [
    json.replace("{", '{"version":1,'),
    `${json}\n---\n{}`,
    `version: 1\nworkspace_id: ${workspace}\nroles: &r []\ngroups: *r\nassignments: []`,
    "!!unknown {}",
  ]) {
    expect(() => validatePermissionPolicy(text, workspace)).toThrow(
      SessionServiceError,
    );
  }
});
