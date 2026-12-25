import { expect, test } from "bun:test";
import {
  effectivePermissionsSchema,
  type PermissionPolicy,
  workspacePermissionsSchema,
} from "@werft-ai/contracts";
import { emptyPermissionPolicy } from "./permission-policy.ts";
import { createPermissionService } from "./permission-service.ts";
import { callerFor, createAuthorizationPolicy } from "./policy.ts";
import type { PermissionStore } from "./ports/permission-store.ts";

const workspace = crypto.randomUUID();
const team = crypto.randomUUID();
const admin = {
  kind: "user",
  id: crypto.randomUUID(),
  workspace_id: workspace,
  role: "admin",
  scopes: [],
} as const;
const member = { ...admin, id: crypto.randomUUID(), role: "member" } as const;
const manager = callerFor({ ...admin, scopes: [] }, { kind: "web" }, "request");
const policy: PermissionPolicy = {
  ...emptyPermissionPolicy(workspace),
  assignments: [
    {
      target: { kind: "team", id: team },
      permissions: [
        { action: "audit_log.read", effect: "allow" },
        { action: "session.submit", effect: "deny" },
      ],
      groups: [],
      roles: [],
    },
  ],
};
const snapshot = { revision: 2, policy };
const store: PermissionStore = {
  async directory() {
    return {
      ...snapshot,
      previous: null,
      users: [{ id: member.id, name: "Member", role: member.role }],
      teams: [{ id: team, name: "Reviews" }],
    };
  },
  async teamIds() {
    return new Set([team]);
  },
  async sources() {
    throw Error("unexpected policy lookup");
  },
  async replace() {
    throw Error("unexpected write");
  },
};
const service = createPermissionService({
  authorization: createAuthorizationPolicy(),
  store,
});

test("only a signed-in workspace manager can read, import, export or change the directory", async () => {
  if (!manager.actor) throw Error("Missing fixture actor");
  const restricted = createPermissionService({
    authorization: createAuthorizationPolicy(),
    store: {
      ...store,
      async directory() {
        throw Error("unexpected directory access");
      },
    },
  });
  for (const caller of [
    callerFor({ ...member, scopes: [] }, { kind: "web" }, "request"),
    callerFor({ ...admin, scopes: [] }, { kind: "api" }, "request"),
    callerFor(
      {
        kind: "api_key",
        id: crypto.randomUUID(),
        owner_id: workspace,
        workspace_id: workspace,
        scopes: [],
      },
      { kind: "api" },
      "request",
      { creatorId: admin.id },
    ),
    { ...manager, actor: { ...manager.actor, userId: member.id } },
  ]) {
    for (const request of [
      () => restricted.get(caller),
      () => restricted.preview(caller, { revision: 2, document: "bad" }),
      () => restricted.replace(caller, snapshot),
      () => restricted.export(caller, "yaml"),
      () => restricted.effective(caller, member.id),
    ])
      await expect(request()).rejects.toMatchObject({ code: "FORBIDDEN" });
  }
});

test("edits must address live targets in the revision the manager reviewed", async () => {
  expect(
    workspacePermissionsSchema.parse(await service.get(manager)).revision,
  ).toBe(2);
  const { document } = await service.export(manager, "yaml");
  expect(await service.preview(manager, { revision: 2, document })).toEqual({
    ...snapshot,
    changes: [],
  });
  await expect(
    service.preview(manager, { revision: 1, document }),
  ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  await expect(
    service.preview(manager, {
      revision: 2,
      document: document.replace(team, crypto.randomUUID()),
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    service.replace(manager, {
      revision: 2,
      policy: emptyPermissionPolicy(crypto.randomUUID()),
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
});

test("the explanation distinguishes team rules, inherited rights, missing rights and resource-dependent checks", async () => {
  await expect(
    service.effective(manager, crypto.randomUUID()),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const { permissions } = effectivePermissionsSchema.parse(
    await service.effective(manager, member.id),
  );
  const byAction = Object.fromEntries(
    permissions.map((row) => [row.action, row]),
  );
  expect(byAction["audit_log.read"]).toMatchObject({
    result: "allow",
    sources: [{ target: { kind: "team", id: team } }],
  });
  expect(byAction["session.submit"]?.result).toBe("deny");
  expect(byAction["task.spawn"]).toMatchObject({
    result: "deny",
    sources: [{ action: "session.submit" }],
  });
  expect(byAction["session.rename"]?.result).toBe("conditional");
  expect(byAction["session.recover"]?.result).toBe("unset");
  expect(byAction["workspace.read"]?.result).toBe("allow");
  expect(byAction["member.manage"]?.result).toBe("unset");
  expect(byAction["binding.approve"]?.result).toBe("conditional");
  expect(byAction["usage.agent_read"]?.result).toBe("conditional");
  expect(byAction["usage.people_read"]?.result).toBe("unset");
  expect(byAction["session.read"]?.result).toBe("conditional");
  expect(byAction["memory.read"]?.result).toBe("unavailable");
});
