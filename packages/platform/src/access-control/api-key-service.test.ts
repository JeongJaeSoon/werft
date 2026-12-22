import { describe, expect, test } from "bun:test";
import {
  type CreateApiKeyRequest,
  SESSION_SCOPE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { createApiKeyService } from "./api-key-service.ts";
import {
  type AgentAuthority,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "./policy.ts";
import {
  type IssueKeyInput,
  keyIssueRefusal,
  keyRevokeRefusal,
  type WorkspaceKey,
  type WorkspaceKeyStore,
} from "./ports/api-key-store.ts";
import { SessionServiceError } from "./service-errors.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const ADMIN = "019a0000-0000-7000-8000-0000000000a2";
const MEMBER = "019a0000-0000-7000-8000-0000000000a3";
const AGENT_ADMIN = "019a0000-0000-7000-8000-0000000000a4";
const AGENT_A = "019a0000-0000-7000-8000-00000000b0a1";
const AGENT_B = "019a0000-0000-7000-8000-00000000b0b1";

const agents: AgentAuthority = {
  agentOf: async (_ws, resource) => resource.id,
  isAdmin: async (_ws, agentId, userId) =>
    agentId === AGENT_A && userId === AGENT_ADMIN,
};

function user(id: string, role: WorkspaceRole): Caller {
  return callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
}

function fakeStore() {
  const keys = new Map<string, WorkspaceKey>();
  const issued: IssueKeyInput[] = [];
  const store: WorkspaceKeyStore = {
    async issue(input) {
      issued.push(input);
      // The store's cap, as far as the decision it is handed says.
      const held = new Set(input.decision.decision.effective_scopes);
      const beyond = input.scopes.filter((scope) => !held.has(scope));
      if (beyond.length > 0) return { outcome: "scope_not_grantable", beyond };
      const key: WorkspaceKey = {
        id: input.id,
        workspaceId: input.workspaceId,
        kind: input.kind,
        name: input.name,
        agentId: input.agentId,
        createdByUserId: input.createdByUserId,
        createdByDisplayName: "Issuer",
        scopes: [...input.scopes],
        createdAt: new Date("2026-10-11T00:00:00.000Z"),
        expiresAt: input.expiresAt,
        revokedAt: null,
        lastUsedAt: null,
        lifetimeAppliedAt: null,
      };
      keys.set(key.id, key);
      return { outcome: "issued", key };
    },
    find: async (_ws, id) => keys.get(id) ?? null,
    async list() {
      return { items: [...keys.values()], nextCursor: null };
    },
    async listOfMember() {
      return null;
    },
    async revoke(input) {
      const key = keys.get(input.keyId);
      if (!key) return { outcome: "not_found" };
      if (key.revokedAt) return { outcome: "already_revoked", key };
      key.revokedAt = new Date("2026-10-11T01:00:00.000Z");
      return { outcome: "revoked", key };
    },
  };
  return { store, issued, keys };
}

function service(store = fakeStore()) {
  return {
    ...store,
    keys: createApiKeyService({
      authorization: createAuthorizationPolicy({ agents }),
      store: store.store,
      mint: () => ({ secret: "csp_test", hash: new Uint8Array([1]) }),
      now: () => new Date("2026-10-11T00:00:00.000Z"),
    }),
  };
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SessionServiceError);
  return error as SessionServiceError;
}

const personal: CreateApiKeyRequest = {
  kind: "personal",
  scopes: ["sessions:read"],
};
const agentKey = (agent: string): CreateApiKeyRequest => ({
  kind: "agent",
  scopes: ["sessions:read", "sessions:write"],
  agent_id: agent,
});

describe("issuing a key", () => {
  test("a member issues their own personal key and nothing else", async () => {
    const { keys, issued } = service();
    const caller = user(MEMBER, "member");
    const created = await keys.issue(caller, personal);
    expect(created).toMatchObject({
      secret: "csp_test",
      key: { kind: "personal", created_by: MEMBER, agent_id: null },
    });
    expect(issued[0]?.createdByUserId).toBe(MEMBER);

    const denied = await refusal(keys.issue(caller, agentKey(AGENT_A)));
    expect(denied.code).toBe("FORBIDDEN");
    expect(denied.details).toEqual({ reason_code: "role" });
  });

  test("an admin issues any agent's key", async () => {
    const { keys } = service();
    const created = await keys.issue(user(ADMIN, "admin"), agentKey(AGENT_B));
    expect(created.key).toMatchObject({ kind: "agent", agent_id: AGENT_B });
  });

  test("the name the issuer gives is kept, and none is null", async () => {
    const { keys, issued } = service();
    const caller = user(ADMIN, "admin");
    const named = await keys.issue(caller, { ...personal, name: "laptop" });
    expect(named.key.name).toBe("laptop");
    expect(issued[0]?.name).toBe("laptop");
    expect((await keys.issue(caller, personal)).key.name).toBeNull();
  });

  test("an agent's admin issues keys for that agent only", async () => {
    const { keys } = service();
    const caller = user(AGENT_ADMIN, "member");
    expect((await keys.issue(caller, agentKey(AGENT_A))).key.agent_id).toBe(
      AGENT_A,
    );
    expect((await refusal(keys.issue(caller, agentKey(AGENT_B)))).code).toBe(
      "FORBIDDEN",
    );
  });

  test("never above what the issuer holds now", async () => {
    const { keys } = service();
    const member = await refusal(
      keys.issue(user(MEMBER, "member"), {
        ...personal,
        scopes: ["sessions:read", "sessions:recover"],
      }),
    );
    expect(member.code).toBe("SCOPE_NOT_GRANTABLE");
    expect(member.message).toContain("sessions:recover");
    // An admin holds recover, so the same key is theirs to make.
    expect(
      (
        await keys.issue(user(ADMIN, "admin"), {
          kind: "personal",
          scopes: [...SESSION_SCOPE_VALUES],
        })
      ).key.scopes,
    ).toContain("sessions:recover");
  });

  test("an agent key takes any scope its issuer holds, sessions:approve included (GA-8)", async () => {
    const { keys } = service();
    const issued = await keys.issue(user(ADMIN, "admin"), {
      ...agentKey(AGENT_A),
      scopes: [...SESSION_SCOPE_VALUES],
    });
    expect(issued.key.scopes).toEqual([...SESSION_SCOPE_VALUES]);
    expect(issued.key.scopes).toContain("sessions:approve");
    const beyond = await refusal(
      keys.issue(user(AGENT_ADMIN, "member"), {
        ...agentKey(AGENT_A),
        scopes: ["sessions:approve", "sessions:recover"],
      }),
    );
    expect(beyond.code).toBe("SCOPE_NOT_GRANTABLE");
    expect(beyond.message).toContain("sessions:recover");
  });

  test("an API key issues no key, its own kind included", async () => {
    const { keys, issued } = service();
    const caller = callerFor(
      {
        kind: "api_key",
        id: "019a0000-0000-7000-8000-0000000000e1",
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: [...SESSION_SCOPE_VALUES],
      },
      { kind: "api" },
      crypto.randomUUID(),
      { creatorId: ADMIN },
    );
    for (const body of [personal, agentKey(AGENT_A)]) {
      expect((await refusal(keys.issue(caller, body))).code).toBe("FORBIDDEN");
    }
    expect(issued).toHaveLength(0);
  });

  test("the store's recheck under the issuer's lock has the last word", async () => {
    for (const [outcome, code] of [
      ["outranked", "FORBIDDEN"],
      ["scope_not_grantable", "SCOPE_NOT_GRANTABLE"],
    ] as const) {
      const fake = fakeStore();
      fake.store.issue = async (input) => {
        fake.issued.push(input);
        return outcome === "outranked" ? { outcome } : { outcome, beyond: [] };
      };
      const { keys } = service(fake);
      expect(
        (await refusal(keys.issue(user(ADMIN, "admin"), agentKey(AGENT_B))))
          .code,
      ).toBe(code);
      expect(fake.issued[0]?.issuerRoles).toEqual(["admin"]);
    }
    const { keys, issued: own } = service();
    await keys.issue(user(MEMBER, "member"), personal);
    expect(own[0]?.issuerRoles).toEqual(["admin", "member"]);
    // The allow goes to the store unrecorded, for it to keep or turn down.
    expect(own[0]?.decision.decision.outcome).toBe("allow");
    expect(own[0]?.decision.request.action).toBe("api_key.manage_own");
  });

  test("the store's rule outcomes are its refusals; the rest leave the allow", () => {
    const table = <O extends string>(of: (o: O) => unknown, outcomes: O[]) =>
      Object.fromEntries(outcomes.map((o) => [o, of(o)]));
    expect(
      table(keyIssueRefusal, [
        "issued",
        "agent_not_found",
        "actor_inactive",
        "outranked",
        "scope_not_grantable",
        "expiry_beyond_lifetime",
      ]),
    ).toEqual({
      issued: null,
      agent_not_found: null,
      actor_inactive: "role",
      outranked: "role",
      scope_not_grantable: "scope_not_grantable",
      // A bad request by someone who may issue: the allow stands.
      expiry_beyond_lifetime: null,
    });
    expect(
      table(keyRevokeRefusal, [
        "revoked",
        "already_revoked",
        "not_found",
        "actor_inactive",
        "outranked",
      ]),
    ).toEqual({
      revoked: null,
      already_revoked: null,
      not_found: null,
      actor_inactive: "role",
      outranked: "role",
    });
  });

  test("a past expiry is refused", async () => {
    const { keys } = service();
    const error = await refusal(
      keys.issue(user(MEMBER, "member"), {
        ...personal,
        expires_at: "2026-10-10T00:00:00.000Z",
      }),
    );
    expect(error.code).toBe("BAD_REQUEST");
  });

  test("the expiry asked for reaches the store as it is, a blank one as null: the store puts it inside the lifetime", async () => {
    const { keys, issued } = service();
    await keys.issue(user(MEMBER, "member"), personal);
    await keys.issue(user(MEMBER, "member"), {
      ...personal,
      expires_at: "2031-10-11T00:00:00.000Z",
    });
    expect(issued.map((input) => input.expiresAt)).toEqual([
      null,
      new Date("2031-10-11T00:00:00.000Z"),
    ]);
  });
});

describe("revoking a key", () => {
  test("another person's personal key does not exist for the caller", async () => {
    const { keys } = service();
    const { key } = await keys.issue(user(MEMBER, "member"), personal);
    expect(
      (await refusal(keys.revoke(user(ADMIN, "admin"), key.id))).code,
    ).toBe("NOT_FOUND");
    const revoked = await keys.revoke(user(MEMBER, "member"), key.id);
    expect(revoked.key.revoked_at).not.toBeNull();
    expect(revoked.receipt_id).not.toBeNull();
    // A second revoke changes nothing and writes no receipt.
    expect(
      (await keys.revoke(user(MEMBER, "member"), key.id)).receipt_id,
    ).toBeNull();
  });

  test("an agent's key falls to that agent's admin, another agent's does not", async () => {
    const { keys } = service();
    const admin = user(ADMIN, "admin");
    const bound = (await keys.issue(admin, agentKey(AGENT_A))).key;
    const plain = (await keys.issue(admin, agentKey(AGENT_B))).key;
    const caller = user(AGENT_ADMIN, "member");
    expect((await refusal(keys.revoke(caller, plain.id))).code).toBe(
      "FORBIDDEN",
    );
    expect((await keys.revoke(caller, bound.id)).key.revoked_at).not.toBeNull();
  });
});

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  const RECEIPT = crypto.randomUUID();
  const KEY: WorkspaceKey = {
    id: crypto.randomUUID(),
    workspaceId: WORKSPACE,
    kind: "personal",
    name: null,
    agentId: null,
    createdByUserId: ADMIN,
    createdByDisplayName: "Issuer",
    scopes: ["sessions:read"],
    createdAt: new Date("2026-10-11T00:00:00.000Z"),
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    lifetimeAppliedAt: null,
  };
  const keysAnswering = (result: Record<string, unknown>) =>
    createApiKeyService({
      authorization: createAuthorizationPolicy({ agents }),
      store: {
        issue: async () => result as never,
        revoke: async () => result as never,
        find: async () => KEY,
        list: async () => ({ items: [], nextCursor: null }),
        listOfMember: async () => null,
      },
      mint: () => ({ secret: "minted", hash: new Uint8Array([1]) }),
      newId: () => RECEIPT,
      now: () => new Date("2026-10-11T00:00:00.000Z"),
    });
  const RUN = {
    issue: (s: ReturnType<typeof keysAnswering>) =>
      s.issue(user(ADMIN, "admin"), personal),
    revoke: (s: ReturnType<typeof keysAnswering>) =>
      s.revoke(user(ADMIN, "admin"), KEY.id),
  };

  const error = (
    code: string,
    message: string,
    status: number,
    details: unknown = null,
  ) => ({ code, message, status, retry: undefined, details });
  const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
  const INACTIVE = error(
    "FORBIDDEN",
    "This principal is no longer a member of the workspace",
    403,
  );
  const OUTRANKED = error(
    "FORBIDDEN",
    "The caller no longer holds this right",
    403,
    { reason_code: "role" },
  );

  const ROWS: [keyof typeof RUN, Record<string, unknown>, unknown][] = [
    ["issue", { outcome: "issued", key: KEY }, RECEIPT],
    ["issue", { outcome: "actor_inactive" }, INACTIVE],
    ["issue", { outcome: "outranked" }, OUTRANKED],
    ["issue", { outcome: "agent_not_found" }, NOT_FOUND],
    [
      "issue",
      {
        outcome: "scope_not_grantable",
        beyond: ["sessions:write", "sessions:read"],
      },
      error(
        "SCOPE_NOT_GRANTABLE",
        "The issuer does not hold sessions:write, sessions:read",
        403,
      ),
    ],
    [
      "issue",
      { outcome: "expiry_beyond_lifetime", maxDays: 30 },
      error(
        "BAD_REQUEST",
        "expires_at is at most 30 days from now for this kind of key",
        400,
        { reason_code: "expires_beyond_max", max_days: 30 },
      ),
    ],
    ["revoke", { outcome: "revoked", key: KEY }, RECEIPT],
    ["revoke", { outcome: "already_revoked", key: KEY }, null],
    ["revoke", { outcome: "not_found" }, NOT_FOUND],
    ["revoke", { outcome: "actor_inactive" }, INACTIVE],
    ["revoke", { outcome: "outranked" }, OUTRANKED],
    // A kind no write answers, or a name every object inherits: an issue
    // that did not issue is not found; a revoke goes the success way, where
    // there is no key.
    ...(
      [
        ["issue", NOT_FOUND],
        ["revoke", { thrown: "TypeError" }],
      ] as const
    ).flatMap(
      ([method, answer]): [
        keyof typeof RUN,
        Record<string, unknown>,
        unknown,
      ][] =>
        ["somewhere_else", "toString", "constructor", "__proto__"].map(
          (outcome) => [method, { outcome }, answer],
        ),
    ),
  ];

  for (const [method, result, expected] of ROWS) {
    test(`${method} → ${result.outcome}`, async () => {
      let seen: unknown;
      try {
        seen = (await RUN[method](keysAnswering(result))).receipt_id;
      } catch (thrown) {
        seen =
          thrown instanceof SessionServiceError
            ? {
                code: thrown.code,
                message: thrown.message,
                status: API_ERROR_DEFINITIONS[thrown.code].status,
                retry: thrown.retry,
                details: thrown.details,
              }
            : { thrown: (thrown as object).constructor.name };
      }
      expect(seen).toEqual(expected);
    });
  }
});
