import { expect, test } from "bun:test";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  type PermissionPolicySnapshot,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  countedRead,
  createAuthorizationPolicy,
  createPermissionService,
  type DecisionEntry,
  emptyPermissionPolicy,
  requirePermissionRevision,
} from "@werft-ai/platform";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerPermissionRoutes } from "./permissions.ts";

const createApiApp = recordRouteErrors(
  "routes/access-control/permissions.test.ts",
);
const workspaceId = crypto.randomUUID(),
  userId = crypto.randomUUID();
const { identity, keyStore, cookieFor } = fakeWebSessions(workspaceId);
const policy = emptyPermissionPolicy(workspaceId);
const snapshot: PermissionPolicySnapshot = { revision: 3, policy };
const inactive_targets = [
  {
    target: { kind: "user" as const, id: crypto.randomUUID() },
    name: "Former",
    email: "former@example.invalid",
  },
  { target: { kind: "team" as const, id: crypto.randomUUID() }, name: "Old" },
];
const recorded: DecisionEntry[] = [];
const service = createPermissionService({
  authorization: createAuthorizationPolicy({
    decisions: { record: async (entry) => void recorded.push(entry) },
  }),
  store: {
    async directory() {
      return {
        ...snapshot,
        previous: null,
        users: [
          {
            id: userId,
            role: "member",
            name: "Member",
            email: "member@example.invalid",
          },
        ],
        teams: [],
        inactive_targets,
      };
    },
    async teamIds() {
      return new Set();
    },
    async sources() {
      return [];
    },
    async replace(actor, next) {
      expect(actor.workspaceId).toBe(workspaceId);
      requirePermissionRevision(snapshot.revision, next.revision);
      return { ...next, revision: 4 };
    },
  },
});
const app = createApiApp({
  identity,
  keyStore,
  registerRoutes: (router) => registerPermissionRoutes(router, service),
});
const path = "/v1/workspace/permissions";
const preview = `${path}/preview`;
const effective = `/v1/members/${userId}/permissions`;
const readExport = `${path}/export?format=yaml`;
function request(
  url: string,
  body?: unknown,
  role: "owner" | "member" = "owner",
) {
  return app.request(url, {
    method: body === undefined ? "GET" : url === preview ? "POST" : "PUT",
    headers: {
      Cookie: cookieFor(role),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test("a member cannot inspect the catalog or another member, export, preview or save", async () => {
  for (const url of [path, effective, readExport])
    expect((await request(url, undefined, "member")).status).toBe(403);
  expect(
    (await request(preview, { revision: 3, document: policy }, "member"))
      .status,
  ).toBe(403);
  expect((await request(path, snapshot, "member")).status).toBe(403);
});

test("each export is a record of its own in the audit log, refused or not; the screen's read is an ordinary allow", async () => {
  const recordsOf = async (url: string, role: "owner" | "member") => {
    recorded.length = 0;
    await request(url, undefined, role);
    return recorded.map((entry) => [
      entry.request.action,
      entry.decision.outcome,
      entry.ordinary === true,
      countedRead(entry),
    ]);
  };
  expect(await recordsOf(readExport, "owner")).toEqual([
    ["member.manage", "allow", false, false],
  ]);
  expect(await recordsOf(readExport, "member")).toEqual([
    ["member.manage", "deny", false, false],
  ]);
  expect(await recordsOf(path, "owner")).toEqual([
    ["member.manage", "allow", true, true],
  ]);
});

test("a manager can export and review a versioned change before applying it", async () => {
  expect(await (await request(path)).json()).toMatchObject({
    ...snapshot,
    users: [{ id: userId, email: "member@example.invalid" }],
    inactive_targets,
  });
  expect(await (await request(effective)).json()).toMatchObject({
    user_id: userId,
    revision: 3,
  });
  const exported = (await (await request(readExport)).json()) as {
    document: string;
  };
  expect(
    await (
      await request(preview, { revision: 3, document: exported.document })
    ).json(),
  ).toEqual({ ...snapshot, changes: [] });
  const role = {
    id: crypto.randomUUID(),
    name: "Auditors",
    permissions: [{ action: "audit_log.read", effect: "allow" }],
  };
  const edited = { ...policy, roles: [role] };
  const diff = await request(preview, { revision: 3, document: edited });
  expect(await diff.json()).toEqual({
    revision: 3,
    policy: edited,
    changes: [{ section: "roles", id: role.id, change: "add" }],
  });
  expect(
    await (await request(path, { revision: 3, policy: edited })).json(),
  ).toEqual({ revision: 4, policy: edited });
});

test("a file exported while there were groups is reviewed as roles, and only a file may have them", async () => {
  const id = crypto.randomUUID();
  const permissions = [{ action: "audit_log.read", effect: "allow" }];
  const former = {
    ...policy,
    groups: [{ id, name: "Auditors", permissions }],
    assignments: [
      {
        target: { kind: "user", id: userId },
        roles: [],
        groups: [id],
        permissions: [],
      },
    ],
  };
  const reviewed = await request(preview, {
    revision: 3,
    document: JSON.stringify(former),
  });
  expect(await reviewed.json()).toMatchObject({
    policy: {
      roles: [{ id, name: "Auditors", permissions }],
      assignments: [{ roles: [id], permissions: [] }],
    },
  });
  expect((await request(path, { revision: 3, policy: former })).status).toBe(
    400,
  );
  expect(
    (await request(preview, { revision: 3, document: former })).status,
  ).toBe(400);
});

test("what a member may do only inside an agent is conditional, not unset", async () => {
  const { permissions } = (await (await request(effective)).json()) as {
    permissions: { action: string; result: string }[];
  };
  const result = (action: string) =>
    permissions.find((row) => row.action === action)?.result;
  expect(result("usage.agent_read")).toBe("conditional");
  expect(result("conversation_turn.read")).toBe("conditional");
  expect(result("usage.people_read")).toBe("unset");
});

test("both writes reject invalid bodies, stale versions and oversized documents", async () => {
  for (const url of [path, preview]) {
    expect((await request(url, {})).status).toBe(400);
    expect(
      (
        await request(url, {
          revision: 2,
          ...(url === preview ? { document: policy } : { policy }),
        })
      ).status,
    ).toBe(409);
    expect(
      (await request(url, { document: "x".repeat(REQUEST_BODY_MAX_BYTES) }))
        .status,
    ).toBe(413);
  }
  expect((await request(`${path}/export?format=csv`)).status).toBe(400);
  expect((await request("/v1/members/invalid/permissions")).status).toBe(404);
  expect(
    (await request(`/v1/members/${crypto.randomUUID()}/permissions`)).status,
  ).toBe(404);
});
