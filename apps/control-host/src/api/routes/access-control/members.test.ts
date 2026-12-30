import { describe, expect, test } from "bun:test";
import {
  type ListMembersQuery,
  listDepartedRequesterSessionsResponseSchema,
  listMembersResponseSchema,
  scopesForRole,
  setAccessResponseSchema,
  updateMemberResponseSchema,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createInviteService,
  createMemberService,
  InvalidCursorError,
  type InviteService,
  type InviteStore,
  type MemberRecord,
  type MemberRowRecord,
  type MemberService,
  type MemberStore,
} from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor, keyBearerFor } from "../../test-support/bearer.ts";
import { registerMemberRoutes } from "./members.ts";

const createApiApp = recordRouteErrors("routes/access-control/members.test.ts");

const SESSION = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const WORKSPACE = crypto.randomUUID();
// A signed-in member, as the policy reads one.
const MEMBER_CALLER = callerFor(
  {
    kind: "user",
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE,
    role: "member",
    scopes: [...scopesForRole("member")],
  },
  { kind: "web" },
  crypto.randomUUID(),
);
const DEPARTED = "019a0000-0000-7000-8000-0000000000c1";
const AGENT = "5e7f9a1b-2c3d-4e5f-8a6b-7c8d9e0f1a2b";
const OWNER_USER = "019a0000-0000-7000-8000-0000000000a1";
const RECEIPT = "4d6d1a3e-1f1c-4c3a-9f3e-2b1c1d1e1f10";
const PULL_REQUEST = {
  number: 7,
  url: "https://example.invalid/pull/7",
};

const allowing: AuthorizationPolicy = {
  authorize: async () => ({
    outcome: "allow",
    reason_code: "ok",
    effective_scopes: [],
    policy_version: "test",
    decision_id: crypto.randomUUID(),
  }),
};

const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );

function store(overrides: Partial<MemberStore> = {}): MemberStore {
  return {
    setAccess: async () => ({ outcome: "not_found" }),
    departureOf: async () => null,
    unblock: async () => ({ outcome: "not_found" }),
    confirmTokenRevoked: async () => ({ outcome: "not_found" }),
    listFrozenSessions: async () => ({
      items: [
        {
          sessionId: SESSION,
          agentId: AGENT,
          departedUserId: DEPARTED,
          status: "stopped",
          admissionState: "active",
          revision: 4,
          createdAt: new Date("2026-10-11T00:00:00.000Z"),
          frozenAt: new Date("2026-10-11T01:00:00.000Z"),
          openPullRequests: [PULL_REQUEST],
        },
      ],
      total: 1,
    }),
    listDepartedRequesterSessions: async () => ({
      items: [
        {
          sessionId: SESSION,
          createdAt: new Date("2026-10-11T00:00:00.000Z"),
          departedUserId: DEPARTED,
          departedDisplayName: "Member",
        },
      ],
      total: 1,
    }),
    ...overrides,
  };
}

function asPerson(caller: Caller): Caller {
  return {
    ...caller,
    subject: {
      ...caller.subject,
      principal: {
        kind: "user",
        id: OWNER_USER,
        workspace_id: caller.ownerId,
        role: "owner",
        scopes: [],
      },
    },
    actor: {
      principal: { kind: "user", id: OWNER_USER },
      userId: OWNER_USER,
      workspaceId: caller.ownerId,
      apiKeyId: null,
    },
  };
}

const MEMBER: MemberRecord = {
  userId: DEPARTED,
  email: "member@example.com",
  displayName: "Member",
  role: "member",
  disabledAt: null,
  createdAt: new Date("2026-10-11T00:00:00.000Z"),
};

const MEMBER_ROW: MemberRowRecord = {
  ...MEMBER,
  membershipDisabled: false,
  accountDisabled: false,
  primaryOwner: false,
  blockedAt: null,
  endedByProvider: null,
  offAtProvider: null,
  newCompanyAccount: false,
  unsureAtProvider: null,
  tokenRevocations: [],
  assignedAgents: [
    { id: "00000000-0000-4000-8000-0000000000a1", name: "Ops", via: "team" },
  ],
  teams: [
    { id: "00000000-0000-4000-8000-0000000000b1", name: "Docs" },
    { id: "00000000-0000-4000-8000-0000000000b2", name: "Platform" },
  ],
  lastActiveAt: new Date("2026-10-20T09:00:00.000Z"),
};

function roleStore(overrides: Partial<InviteStore> = {}): InviteStore {
  const unused = async () => {
    throw new Error("not used by the member routes");
  };
  return {
    createInvite: unused,
    listInvites: unused,
    revokeInvite: unused,
    peekInvite: unused,
    acceptInvite: unused,
    listMembers: async () => ({
      items: [MEMBER_ROW],
      next_cursor: null,
      total: 1,
    }),
    changeMemberRole: async (input) => ({
      outcome: "changed",
      member: { ...MEMBER, role: input.role },
    }),
    ...overrides,
  };
}

function app(
  memberStore: MemberStore = store(),
  options: {
    authorization?: AuthorizationPolicy;
    person?: boolean;
    roles?: InviteStore;
  } = {},
) {
  const service = createMemberService({
    authorization: options.authorization ?? allowing,
    store: memberStore,
  });
  const invites = createInviteService({
    authorization: options.authorization ?? allowing,
    store: options.roles ?? roleStore(),
  });
  const roles: Pick<InviteService, "listMembers" | "changeMemberRole"> =
    options.person === false
      ? invites
      : {
          listMembers: (caller, query) =>
            invites.listMembers(asPerson(caller), query),
          changeMemberRole: (caller, userId, role) =>
            invites.changeMemberRole(asPerson(caller), userId, role),
        };
  const routed: MemberService =
    options.person === false
      ? service
      : {
          listDepartedRequesterSessions: (caller, agentId) =>
            service.listDepartedRequesterSessions(asPerson(caller), agentId),
          listFrozenSessions: (caller) =>
            service.listFrozenSessions(asPerson(caller)),
          disableMember: (caller, id, reason) =>
            service.disableMember(asPerson(caller), id, reason),
          enableMember: (caller, ...asked) =>
            service.enableMember(asPerson(caller), ...asked),
          disableUser: (caller, id, reason) =>
            service.disableUser(asPerson(caller), id, reason),
          enableUser: (caller, ...asked) =>
            service.enableUser(asPerson(caller), ...asked),
          getDeparture: (caller, id) =>
            service.getDeparture(asPerson(caller), id),
          unblockMember: (caller, id) =>
            service.unblockMember(asPerson(caller), id),
          confirmTokenRevoked: (caller, id, revocation) =>
            service.confirmTokenRevoked(asPerson(caller), id, revocation),
        };
  return createApiApp({
    registerRoutes: (router) => registerMemberRoutes(router, routed, roles),
  });
}

const owner = { Authorization: bearerFor("owner-a") };
// An API key, which the /v1 middleware turns away from a person's routes.
const key = { Authorization: keyBearerFor("owner-a") };

describe("GET /v1/workspace/frozen-sessions", () => {
  const path = "/v1/workspace/frozen-sessions";

  test("frozen sessions list metadata only", async () => {
    const response = await app().request(path, { headers: owner });
    expect(response.status).toBe(200);
    // The raw body: a field the schema would strip is one that leaked.
    expect(await response.json()).toEqual({
      items: [
        {
          session_id: SESSION,
          agent_id: AGENT,
          departed_user_id: DEPARTED,
          status: "stopped",
          admission_state: "active",
          revision: 4,
          created_at: "2026-10-11T00:00:00.000Z",
          frozen_at: "2026-10-11T01:00:00.000Z",
          open_pull_requests: [PULL_REQUEST],
        },
      ],
      total: 1,
    });
  });

  test("refuses an API key whatever its scopes", async () => {
    const response = await app(store(), {
      authorization: createAuthorizationPolicy(),
      person: false,
    }).request(path, { headers: key });
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe("FORBIDDEN");
  });

  test("refuses a signed-in member", async () => {
    const service = createMemberService({
      authorization: createAuthorizationPolicy(),
      store: store(),
    });
    const response = await createApiApp({
      registerRoutes: (router) =>
        registerMemberRoutes(
          router,
          {
            ...service,
            listFrozenSessions: () => service.listFrozenSessions(MEMBER_CALLER),
          },
          createInviteService({ authorization: allowing, store: roleStore() }),
        ),
    }).request(path, { headers: owner });
    expect(response.status).toBe(403);
  });

  test("requires authentication", async () => {
    expect((await app().request(path)).status).toBe(401);
  });

  test("maps a storage outage to 503", async () => {
    const response = await app(store({ listFrozenSessions: outage })).request(
      path,
      { headers: owner },
    );
    expect(response.status).toBe(503);
  });

  test("nothing takes a frozen session over", async () => {
    const response = await app().request(`/v1/sessions/${SESSION}/takeover`, {
      method: "POST",
      headers: owner,
    });
    expect(response.status).toBe(404);
  });
});

describe("GET /v1/agents/{id}/departed-requester-sessions", () => {
  const path = `/v1/agents/${AGENT}/departed-requester-sessions`;

  // A member of the workspace who administers `administers`, if anything.
  async function asMember(administers: string | null) {
    const service = createMemberService({
      authorization: createAuthorizationPolicy({
        agents: {
          agentOf: async (_workspace, resource) => resource.id,
          relationTo: async (_workspace, agentId) =>
            agentId === administers ? "manager" : null,
        },
      }),
      store: store(),
    });
    return createApiApp({
      registerRoutes: (router) =>
        registerMemberRoutes(
          router,
          {
            ...service,
            listDepartedRequesterSessions: (_, agentId) =>
              service.listDepartedRequesterSessions(MEMBER_CALLER, agentId),
          },
          createInviteService({ authorization: allowing, store: roleStore() }),
        ),
    }).request(path, { headers: owner });
  }

  test("answers the agent's manager", async () => {
    const response = await asMember(AGENT);
    expect(response.status).toBe(200);
    expect(
      listDepartedRequesterSessionsResponseSchema.parse(await response.json()),
    ).toEqual({
      items: [
        {
          session_id: SESSION,
          created_at: "2026-10-11T00:00:00.000Z",
          departed_user: { id: DEPARTED, display_name: "Member" },
        },
      ],
      total: 1,
    });
  });

  test("refuses another agent's manager and a member", async () => {
    for (const administers of [crypto.randomUUID(), null]) {
      const response = await asMember(administers);
      expect(response.status).toBe(403);
    }
  });

  test("answers 404 for an id that is no agent", async () => {
    const response = await app(
      store({ listDepartedRequesterSessions: async () => null }),
    ).request(path, { headers: owner });
    expect(response.status).toBe(404);
  });
});

describe("GET /v1/members", () => {
  test("lists the workspace's members", async () => {
    const response = await app().request("/v1/members", { headers: owner });
    expect(response.status).toBe(200);
    expect(listMembersResponseSchema.parse(await response.json())).toEqual({
      items: [
        {
          user_id: DEPARTED,
          email: "member@example.com",
          display_name: "Member",
          role: "member",
          disabled_at: null,
          created_at: "2026-10-11T00:00:00.000Z",
          actions: {
            change_role: {
              owner: { allowed: true },
              member: { allowed: false, reason: "unchanged" },
            },
            disable: { allowed: true },
            enable: { allowed: false, reason: "unchanged" },
            unblock: { allowed: false, reason: "unchanged" },
          },
          blocked_at: null,
          company_account: {
            ended_by: null,
            off_at: null,
            new_account: false,
            unsure_at: null,
          },
          token_revocations: [],
          assigned_agents: [
            {
              id: "00000000-0000-4000-8000-0000000000a1",
              name: "Ops",
              via: "team",
            },
          ],
          teams: [
            { id: "00000000-0000-4000-8000-0000000000b1", name: "Docs" },
            { id: "00000000-0000-4000-8000-0000000000b2", name: "Platform" },
          ],
          last_active_at: "2026-10-20T09:00:00.000Z",
          primary_owner: false,
        },
      ],
      next_cursor: null,
      total: 1,
      assignable_roles: ["owner", "member"],
    });
  });

  test("passes the trimmed query and the page on", async () => {
    const seen: ListMembersQuery[] = [];
    const response = await app(store(), {
      roles: roleStore({
        listMembers: async (_workspaceId, query) => {
          seen.push(query);
          return { items: [MEMBER_ROW], next_cursor: "page-2", total: 2 };
        },
      }),
    }).request("/v1/members?q=%20Ki%25_%20&limit=1&cursor=abc", {
      headers: owner,
    });
    expect(response.status).toBe(200);
    expect((await response.json()).next_cursor).toBe("page-2");
    expect(seen).toEqual([{ q: "Ki%_", limit: 1, cursor: "abc" }]);
  });

  test("defaults to a page of 50 without cursor or q", async () => {
    const seen: ListMembersQuery[] = [];
    await app(store(), {
      roles: roleStore({
        listMembers: async (_workspaceId, query) => {
          seen.push(query);
          return { items: [], next_cursor: null, total: 0 };
        },
      }),
    }).request("/v1/members", { headers: owner });
    expect(seen).toEqual([{ limit: 50 }]);
  });

  test.each([
    ["an empty q", "q="],
    ["a blank q", "q=%20%20"],
    ["a q of 201 characters", `q=${"a".repeat(201)}`],
    ["limit 0", "limit=0"],
    ["limit 101", "limit=101"],
  ])("answers %s with 400", async (_name, search) => {
    const response = await app().request(`/v1/members?${search}`, {
      headers: owner,
    });
    expect(response.status).toBe(400);
  });

  test("splits user_ids on commas and refuses a malformed or too long list", async () => {
    const seen: ListMembersQuery[] = [];
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    const listing = app(store(), {
      roles: roleStore({
        listMembers: async (_workspaceId, query) => {
          seen.push(query);
          return { items: [], next_cursor: null, total: 0 };
        },
      }),
    });
    const ok = await listing.request(`/v1/members?user_ids=${ids.join(",")}`, {
      headers: owner,
    });
    expect(ok.status).toBe(200);
    expect(seen).toEqual([{ limit: 50, user_ids: ids }]);
    const tooMany = Array.from({ length: 101 }, () => crypto.randomUUID());
    for (const search of [
      "user_ids=",
      "user_ids=not-a-uuid",
      `user_ids=${ids[0]},`,
      `user_ids=${tooMany.join(",")}`,
    ]) {
      const response = await listing.request(`/v1/members?${search}`, {
        headers: owner,
      });
      expect(response.status).toBe(400);
    }
  });

  test("accepts a q of 200 characters", async () => {
    const response = await app().request(`/v1/members?q=${"a".repeat(200)}`, {
      headers: owner,
    });
    expect(response.status).toBe(200);
  });

  test("answers a cursor the store rejects with 400", async () => {
    const response = await app(store(), {
      roles: roleStore({
        listMembers: async () => {
          throw new InvalidCursorError();
        },
      }),
    }).request("/v1/members?cursor=forged", { headers: owner });
    expect(response.status).toBe(400);
  });

  test("refuses an API key whatever its scopes", async () => {
    const response = await app(store(), {
      authorization: createAuthorizationPolicy(),
      person: false,
    }).request("/v1/members", { headers: key });
    expect(response.status).toBe(403);
  });

  test("maps a storage outage to 503", async () => {
    const response = await app(store(), {
      roles: roleStore({ listMembers: outage }),
    }).request("/v1/members", { headers: owner });
    expect(response.status).toBe(503);
  });
});

describe("PATCH /v1/members/{user_id}", () => {
  const patch = (
    api: ReturnType<typeof app>,
    body: unknown = { role: "owner" },
    id = DEPARTED,
    caller: Record<string, string> = owner,
  ) =>
    api.request(`/v1/members/${id}`, {
      method: "PATCH",
      headers: { ...caller, "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  test("changes the role and answers the member", async () => {
    let asked: { userId: string; role: string; actor: string } | undefined;
    const response = await patch(
      app(store(), {
        roles: roleStore({
          changeMemberRole: async (input) => {
            asked = {
              userId: input.userId,
              role: input.role,
              actor: input.actor.userId,
            };
            return {
              outcome: "changed",
              member: { ...MEMBER, role: input.role },
            };
          },
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(updateMemberResponseSchema.parse(await response.json()).role).toBe(
      "owner",
    );
    expect(asked).toEqual({
      userId: DEPARTED,
      role: "owner",
      actor: OWNER_USER,
    });
  });

  test.each([
    ["self_protected", 403, "SELF_PROTECTED"],
    ["member_disabled", 409, "MEMBER_DISABLED"],
    ["account_disabled", 409, "ACCOUNT_DISABLED"],
  ] as const)("a %s refusal answers %d %s", async (outcome, status, code) => {
    const response = await patch(
      app(store(), {
        roles: roleStore({ changeMemberRole: async () => ({ outcome }) }),
      }),
      { role: "member" },
    );
    expect(response.status).toBe(status);
    expect((await errorOf(response)).code).toBe(code);
  });

  test("the role it already has answers 200 and writes nothing", async () => {
    const response = await patch(
      app(store(), {
        roles: roleStore({
          changeMemberRole: async () => ({
            outcome: "unchanged",
            member: MEMBER,
          }),
        }),
      }),
      { role: "member" },
    );
    expect(response.status).toBe(200);
  });

  test("the last owner cannot be demoted", async () => {
    const response = await patch(
      app(store(), {
        roles: roleStore({
          changeMemberRole: async () => ({ outcome: "last_owner" }),
        }),
      }),
      { role: "member" },
    );
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe("LAST_OWNER");
  });

  test("whoever alone signs in with a password cannot be demoted, and the refusal says why", async () => {
    const response = await patch(
      app(store(), {
        roles: roleStore({
          changeMemberRole: async () => ({ outcome: "emergency_login" }),
        }),
      }),
      { role: "member" },
    );
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "emergency_login" },
    });
  });

  test("a member who is not here, or a malformed id, is not found", async () => {
    const missing = await patch(
      app(store(), {
        roles: roleStore({
          changeMemberRole: async () => ({ outcome: "not_found" }),
        }),
      }),
    );
    expect(missing.status).toBe(404);
    expect((await patch(app(), { role: "owner" }, "nope")).status).toBe(404);
  });

  test("a body that is not a role patch is refused", async () => {
    expect((await patch(app(), { role: "guest" })).status).toBe(400);
    expect((await patch(app(), { disabled: true })).status).toBe(400);
    const huge = JSON.stringify({ role: "owner", pad: "x".repeat(2_000_000) });
    expect((await patch(app(), huge)).status).toBe(413);
  });

  test("an owner who was demoted meanwhile is refused", async () => {
    const response = await patch(
      app(store(), {
        roles: roleStore({
          changeMemberRole: async () => ({ outcome: "actor_inactive" }),
        }),
      }),
    );
    expect(response.status).toBe(403);
  });

  test("refuses an API key whatever its scopes", async () => {
    const response = await patch(
      app(store(), {
        authorization: createAuthorizationPolicy(),
        person: false,
      }),
      { role: "owner" },
      DEPARTED,
      key,
    );
    expect(response.status).toBe(403);
  });

  test("maps a storage outage to 503", async () => {
    const response = await patch(
      app(store(), { roles: roleStore({ changeMemberRole: outage }) }),
    );
    expect(response.status).toBe(503);
  });
});

describe("what an owner reads and settles of a member who leaves", () => {
  const REVOCATION = "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d";
  const at = {
    departureOf: ["GET", "departure"],
    unblock: ["POST", "unblock"],
    confirmTokenRevoked: ["POST", `token-revocations/${REVOCATION}/confirm`],
  } as const;
  const names = Object.keys(at) as (keyof typeof at)[];
  const ask = (
    api: ReturnType<typeof app>,
    name: keyof typeof at,
    id = DEPARTED,
    headers = owner,
  ) =>
    api.request(`/v1/members/${id}/${at[name][1]}`, {
      method: at[name][0],
      headers,
    });

  test("each answers what the store did, for the member asked about", async () => {
    const asked: unknown[] = [];
    const api = app(
      store({
        departureOf: async (_workspaceId, userId) => {
          asked.push(userId);
          return {
            agentsWithoutManager: [{ id: AGENT, name: "Ops" }],
            pendingInvites: 2,
          };
        },
        unblock: async (input) => {
          asked.push(input.userId, input.actor.userId);
          return { outcome: "changed", member: MEMBER, receiptId: RECEIPT };
        },
        confirmTokenRevoked: async (input) => {
          asked.push(input.userId, input.actor.userId, input.revocationId);
          return { outcome: "confirmed" };
        },
      }),
    );
    expect(await (await ask(api, "departureOf")).json()).toEqual({
      agents_without_manager: [{ id: AGENT, name: "Ops" }],
      pending_invites: 2,
    });
    expect(await (await ask(api, "unblock")).json()).toMatchObject({
      member: { user_id: DEPARTED },
      receipt_id: RECEIPT,
    });
    expect((await ask(api, "confirmTokenRevoked")).status).toBe(200);
    expect(asked).toEqual([
      DEPARTED,
      ...[DEPARTED, OWNER_USER],
      ...[DEPARTED, OWNER_USER, REVOCATION],
    ]);
  });

  test.each(names)(
    "%s refuses an API key, nobody and a stranger's id",
    async (name) => {
      const judged = app(store(), {
        authorization: createAuthorizationPolicy(),
        person: false,
      });
      expect((await ask(judged, name, DEPARTED, key)).status).toBe(403);
      expect(
        (await ask(app(), name, DEPARTED, { Authorization: "" })).status,
      ).toBe(401);
      expect((await ask(app(), name)).status).toBe(404);
      expect((await ask(app(), name, "nope")).status).toBe(404);
      expect((await ask(app(store({ [name]: outage })), name)).status).toBe(
        503,
      );
    },
  );

  test("your own block is not yours to lift", async () => {
    const response = await ask(
      app(store({ unblock: async () => ({ outcome: "self_protected" }) })),
      "unblock",
    );
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe("SELF_PROTECTED");
  });
});

describe.each([
  ["members", "disable", true],
  ["members", "enable", false],
  ["users", "disable", true],
  ["users", "enable", false],
] as const)("POST /v1/%s/{user_id}/%s", (base, action, disabled) => {
  const scope = base === "members" ? "membership" : "account";
  const post = (
    api: ReturnType<typeof app>,
    body: unknown = { reason: "left the team" },
    id = DEPARTED,
    caller: Record<string, string> = owner,
  ) =>
    api.request(`/v1/${base}/${id}/${action}`, {
      method: "POST",
      headers: { ...caller, "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const answering = (result: Awaited<ReturnType<MemberStore["setAccess"]>>) =>
    app(store({ setAccess: async () => result }));

  test("asks the store as the acting owner and answers the member and receipt", async () => {
    let asked: Parameters<MemberStore["setAccess"]>[0] | undefined;
    const response = await post(
      app(
        store({
          setAccess: async (input) => {
            asked = input;
            return {
              outcome: "changed",
              member: MEMBER,
              receiptId: RECEIPT,
              effects: { disabled: false, sessionsReleased: 0 },
            };
          },
        }),
      ),
    );
    expect(response.status).toBe(200);
    expect(setAccessResponseSchema.parse(await response.json())).toEqual({
      member: {
        user_id: DEPARTED,
        email: "member@example.com",
        display_name: "Member",
        role: "member",
        disabled_at: null,
        created_at: "2026-10-11T00:00:00.000Z",
      },
      receipt_id: RECEIPT,
      agents_left_without_manager: [],
    });
    expect(asked).toMatchObject({
      actor: { userId: OWNER_USER },
      userId: DEPARTED,
      scope,
      disabled,
      reason: "left the team",
    });
  });

  test("a state already as asked answers without a receipt", async () => {
    const response = await post(
      answering({ outcome: "unchanged", member: MEMBER }),
      {},
    );
    expect(response.status).toBe(200);
    expect(
      setAccessResponseSchema.parse(await response.json()).receipt_id,
    ).toBeNull();
  });

  test("a body that is not an access change is refused; a reason over 1 KiB is too large", async () => {
    expect((await post(app(), { role: "owner" })).status).toBe(400);
    expect((await post(app(), "not json")).status).toBe(400);
    expect((await post(app(), { reason: "é".repeat(513) })).status).toBe(413);
  });

  test("requires authentication", async () => {
    const response = await app().request(`/v1/${base}/${DEPARTED}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  test("an API key, a demoted owner and an account elsewhere are refused", async () => {
    const byKey = await post(
      app(store(), {
        authorization: createAuthorizationPolicy(),
        person: false,
      }),
      { reason: "left the team" },
      DEPARTED,
      key,
    );
    expect(byKey.status).toBe(403);
    for (const outcome of ["actor_inactive", "elsewhere"] as const) {
      expect((await post(answering({ outcome }))).status).toBe(403);
    }
  });

  test("a person who is not here, or a malformed id, is not found", async () => {
    expect((await post(answering({ outcome: "not_found" }))).status).toBe(404);
    expect((await post(app(), {}, "nope")).status).toBe(404);
  });

  test("maps a storage outage to 503", async () => {
    expect((await post(app(store({ setAccess: outage })))).status).toBe(503);
  });

  if (disabled) {
    test("a disable that leaves agents with no manager still succeeds and names them", async () => {
      const agent = {
        id: "0b6f4c5e-8a39-4d6a-9f0e-6c1a2b3d4e5f",
        name: "재무 분석가",
      };
      const response = await post(
        answering({
          outcome: "changed",
          member: MEMBER,
          receiptId: RECEIPT,
          effects: {
            disabled: true,
            revokedWebSessions: 0,
            revokedPersonalKeys: 0,
            revokedLinkedAccounts: 0,
            revokedInviteIds: [],
            sessionsFrozen: 0,
            turnsStopped: 0,
            agentsLeftWithoutAdmin: [agent],
          },
        }),
      );
      expect(response.status).toBe(200);
      expect(
        setAccessResponseSchema.parse(await response.json())
          .agents_left_without_manager,
      ).toEqual([agent]);
    });

    test("yourself cannot be disabled", async () => {
      const self = await post(answering({ outcome: "self_protected" }));
      expect(self.status).toBe(403);
      expect((await errorOf(self)).code).toBe("SELF_PROTECTED");
    });

    test("whoever alone signs in with a password cannot be disabled, and the refusal says why", async () => {
      const response = await post(answering({ outcome: "emergency_login" }));
      expect(response.status).toBe(409);
      expect(await errorOf(response)).toMatchObject({
        code: "REVISION_CONFLICT",
        details: { reason_code: "emergency_login" },
      });
    });
  }
  if (disabled && scope === "membership") {
    test("the last owner cannot be disabled", async () => {
      const last = await post(answering({ outcome: "last_owner" }));
      expect(last.status).toBe(409);
      expect((await errorOf(last)).code).toBe("LAST_OWNER");
    });
  }
  if (!disabled) {
    test("what the owner was told of a new company account goes with it, none when not said, and a refusal says it changed", async () => {
      const asked: unknown[] = [];
      const api = app(
        store({
          setAccess: async (input) => {
            asked.push(input.newCompanyAccount);
            return { outcome: "company_account_changed" };
          },
        }),
      );
      const refused = await post(api, {});
      expect(refused.status).toBe(409);
      expect(await errorOf(refused)).toMatchObject({
        code: "REVISION_CONFLICT",
        details: { reason_code: "company_account_changed" },
      });
      await post(api, { new_company_account: true });
      expect(asked).toEqual([false, true]);
    });
  }
  if (!disabled && scope === "membership") {
    test("a suspended account is not enabled through its membership", async () => {
      const response = await post(answering({ outcome: "account_disabled" }));
      expect(response.status).toBe(409);
      expect((await errorOf(response)).code).toBe("ACCOUNT_DISABLED");
    });
  }
});
