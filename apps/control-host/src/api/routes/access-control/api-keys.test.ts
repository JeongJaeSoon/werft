import { describe, expect, test } from "bun:test";
import {
  type ApiKeyView,
  createApiKeyResponseSchema,
  listApiKeysResponseSchema,
  REQUEST_BODY_MAX_BYTES,
  revokeApiKeyResponseSchema,
  revokeMemberApiKeyResponseSchema,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  type ApiKeyService,
  type Caller,
  createApiKeyService,
  createAuthorizationPolicy,
  InvalidCursorError,
  SessionServiceError,
  type WorkspaceKey,
  type WorkspaceKeyStore,
} from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor, keyBearerFor } from "../../test-support/bearer.ts";
import { registerApiKeyRoutes } from "./api-keys.ts";

const createApiApp = recordRouteErrors(
  "routes/access-control/api-keys.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const KEY = "019a0000-0000-7000-8000-0000000000e1";
const SECRET = `csp_${"a".repeat(43)}`;
const owner = {
  Authorization: bearerFor(WORKSPACE),
  "Content-Type": "application/json",
};

const VIEW: ApiKeyView = {
  id: KEY,
  kind: "personal",
  name: null,
  workspace_id: WORKSPACE,
  agent_id: null,
  created_by: "019a0000-0000-7000-8000-0000000000a1",
  created_by_user: {
    id: "019a0000-0000-7000-8000-0000000000a1",
    display_name: "Issuer",
  },
  scopes: ["sessions:read"],
  created_at: "2026-10-11T00:00:00.000Z",
  expires_at: null,
  revoked_at: null,
  last_used_at: null,
  lifetime_applied_at: null,
};

const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );

function app(service: Partial<ApiKeyService>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerApiKeyRoutes(router, service as ApiKeyService),
  });
}

function create(api: ReturnType<typeof app>, body: unknown) {
  return api.request("/v1/api-keys", {
    method: "POST",
    headers: owner,
    body: JSON.stringify(body),
  });
}

describe("POST /v1/api-keys", () => {
  test("returns the secret once, uncached", async () => {
    const response = await create(
      app({
        issue: async () => ({ key: VIEW, secret: SECRET, receipt_id: KEY }),
      }),
      { kind: "personal", scopes: ["sessions:read"] },
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(createApiKeyResponseSchema.parse(await response.json()).secret).toBe(
      SECRET,
    );
  });

  test("an oversized body is refused before the service", async () => {
    const response = await create(app({}), {
      kind: "personal",
      scopes: ["sessions:read"],
      pad: "x".repeat(REQUEST_BODY_MAX_BYTES),
    });
    expect(response.status).toBe(413);
  });

  test("a personal key bound to an agent or to a named user, an agent key bound to none, or a blank name is malformed", async () => {
    let reached = false;
    const service = {
      issue: async () => {
        reached = true;
        throw new Error("unreachable");
      },
    };
    for (const body of [
      { kind: "personal", scopes: ["sessions:read"], agent_id: KEY },
      {
        kind: "personal",
        scopes: ["sessions:read"],
        user_id: crypto.randomUUID(),
      },
      { kind: "agent", scopes: ["sessions:read"] },
      { kind: "service", scopes: ["sessions:read"] },
      { kind: "personal", scopes: ["sessions:read"], name: "" },
    ]) {
      expect((await create(app(service), body)).status).toBe(400);
    }
    expect(reached).toBe(false);
  });

  test("a refusal names the policy's reason", async () => {
    const response = await create(
      app({
        issue: async () => {
          throw new SessionServiceError("FORBIDDEN", "no", undefined, {
            reason_code: "role",
          });
        },
      }),
      { kind: "agent", scopes: ["sessions:read"], agent_id: KEY },
    );
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toMatchObject({
      code: "FORBIDDEN",
      details: { reason_code: "role" },
    });
  });

  test("scopes above the issuer answer SCOPE_NOT_GRANTABLE", async () => {
    const response = await create(
      app({
        issue: async () => {
          throw new SessionServiceError("SCOPE_NOT_GRANTABLE", "no");
        },
      }),
      { kind: "personal", scopes: ["sessions:recover"] },
    );
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe("SCOPE_NOT_GRANTABLE");
  });

  test("an unknown agent and an outage", async () => {
    const missing = await create(
      app({
        issue: async () => {
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        },
      }),
      { kind: "agent", scopes: ["sessions:read"], agent_id: KEY },
    );
    expect(missing.status).toBe(404);
    const down = await create(app({ issue: outage }), {
      kind: "personal",
      scopes: ["sessions:read"],
    });
    expect(down.status).toBe(503);
  });
});

describe("GET /v1/api-keys", () => {
  test("lists a page, refuses and fails closed", async () => {
    const queries: unknown[] = [];
    const paged = app({
      list: async (_caller, query) => {
        queries.push(query);
        if (query.cursor === "forged") throw new InvalidCursorError();
        return { items: [VIEW], next_cursor: "next" };
      },
    });
    const listed = await paged.request("/v1/api-keys", { headers: owner });
    expect(listed.status).toBe(200);
    expect(listApiKeysResponseSchema.parse(await listed.json())).toEqual({
      items: [VIEW],
      next_cursor: "next",
    });
    expect(
      (
        await paged.request("/v1/api-keys?limit=2&cursor=abc", {
          headers: owner,
        })
      ).status,
    ).toBe(200);
    expect(queries).toEqual([{ limit: 50 }, { limit: 2, cursor: "abc" }]);
    for (const bad of ["?cursor=forged", "?limit=0", "?limit=101"]) {
      const response = await paged.request(`/v1/api-keys${bad}`, {
        headers: owner,
      });
      expect(response.status, bad).toBe(400);
      expect((await errorOf(response)).code, bad).toBe("BAD_REQUEST");
    }

    const refused = await app({
      list: async () => {
        throw new SessionServiceError("FORBIDDEN", "no");
      },
    }).request("/v1/api-keys", { headers: owner });
    expect(refused.status).toBe(403);

    const down = await app({ list: outage }).request("/v1/api-keys", {
      headers: owner,
    });
    expect(down.status).toBe(503);
  });
});

describe("DELETE /v1/api-keys/{id}", () => {
  function revoke(service: Partial<ApiKeyService>, id = KEY) {
    return app(service).request(`/v1/api-keys/${id}`, {
      method: "DELETE",
      headers: owner,
    });
  }

  test("revokes, and a second revoke has no receipt", async () => {
    let asked: string | undefined;
    const response = await revoke({
      revoke: async (_caller, id) => {
        asked = id;
        return { key: VIEW, receipt_id: null };
      },
    });
    expect(response.status).toBe(200);
    expect(asked).toBe(KEY);
    expect(
      revokeApiKeyResponseSchema.parse(await response.json()).receipt_id,
    ).toBeNull();
  });

  test("a malformed id, a refusal and an outage", async () => {
    expect((await revoke({}, "not-a-key")).status).toBe(404);
    expect(
      (
        await revoke({
          revoke: async () => {
            throw new SessionServiceError("FORBIDDEN", "no");
          },
        })
      ).status,
    ).toBe(403);
    expect((await revoke({ revoke: outage })).status).toBe(503);
  });
});

describe("an owner and a member's personal keys", () => {
  const MEMBER = "019a0000-0000-7000-8000-0000000000c2";
  const OTHER_WORKSPACE = "019a0000-0000-7000-8000-0000000000f2";
  const LIST = `/v1/members/${MEMBER}/api-keys`;
  const REVOKE = `${LIST}/${KEY}/revoke`;
  const listed: WorkspaceKey = {
    id: KEY,
    workspaceId: WORKSPACE,
    kind: "personal",
    name: "laptop",
    agentId: null,
    createdByUserId: MEMBER,
    createdByDisplayName: "Member",
    scopes: ["sessions:read"],
    createdAt: new Date("2026-10-11T00:00:00.000Z"),
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    lifetimeAppliedAt: null,
  };

  // The member belongs to WORKSPACE alone, as the real store would read it.
  function memberKeys(
    options: { role?: "member"; revoked?: unknown[]; down?: boolean } = {},
  ) {
    const service = createApiKeyService({
      authorization: createAuthorizationPolicy(),
      store: {
        list: async () => ({
          items: [
            {
              ...listed,
              revokedAt: listed.createdAt,
              adminRevocation: { reason: "leaked" },
            },
          ],
          nextCursor: null,
        }),
        listOfMember: async (workspaceId: string) => {
          if (options.down) await outage();
          return workspaceId === WORKSPACE
            ? { displayName: "Member", items: [listed], nextCursor: null }
            : null;
        },
        revoke: async (input: Parameters<WorkspaceKeyStore["revoke"]>[0]) => {
          if (options.down) await outage();
          if (input.workspaceId !== WORKSPACE) return { outcome: "not_found" };
          const again = (options.revoked?.length ?? 0) > 0;
          options.revoked?.push(input.byAdmin);
          return {
            outcome: again ? "already_revoked" : "revoked",
            key: listed,
          };
        },
      } as unknown as WorkspaceKeyStore,
      mint: () => {
        throw new Error("these routes issue nothing");
      },
    });
    const asMember = (caller: Caller): Caller => {
      const principal = caller.subject.principal;
      if (principal?.kind !== "user") return caller;
      return {
        ...caller,
        subject: {
          ...caller.subject,
          principal: {
            ...principal,
            role: "member",
            scopes: [...scopesForRole("member")],
          },
        },
      };
    };
    return app(
      options.role === "member"
        ? {
            listForMember: (caller, userId, query) =>
              service.listForMember(asMember(caller), userId, query),
            revokeForMember: (caller, target) =>
              service.revokeForMember(asMember(caller), target),
          }
        : service,
    );
  }

  const list = (api: ReturnType<typeof app>, headers = owner, path = LIST) =>
    api.request(path, { headers });
  const revoke = (
    api: ReturnType<typeof app>,
    body: unknown = { reason: "leaked" },
    headers = owner,
    path = REVOKE,
  ) =>
    api.request(path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

  test("a row carries the name and the times, and nothing of the key", async () => {
    const response = await list(memberKeys());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      member: { display_name: "Member" },
      items: [
        {
          id: KEY,
          name: "laptop",
          created_at: "2026-10-11T00:00:00.000Z",
          last_used_at: null,
        },
      ],
      next_cursor: null,
    });
  });

  test("the list of whose key it is says a workspace owner revoked it, and why", async () => {
    const response = await list(memberKeys(), owner, "/v1/api-keys");
    expect(await response.json()).toMatchObject({
      items: [{ revoked_by_other: { reason: "leaked" } }],
    });
  });

  test("a revoke hands the trimmed reason on, and a second one has no receipt", async () => {
    const revoked: unknown[] = [];
    const api = memberKeys({ revoked });
    const first = await revoke(api, { reason: "  leaked  " });
    expect(first.status).toBe(200);
    expect(
      revokeMemberApiKeyResponseSchema.parse(await first.json()).receipt_id,
    ).not.toBeNull();
    const second = await revoke(api);
    expect(await second.json()).toEqual({ receipt_id: null });
    expect(revoked[0]).toEqual({ ownerUserId: MEMBER, reason: "leaked" });
  });

  test("a revoke without a reason of 1 to 1000 characters changes nothing", async () => {
    const revoked: unknown[] = [];
    const api = memberKeys({ revoked });
    for (const body of [
      {},
      { reason: "" },
      { reason: "   " },
      { reason: "x".repeat(1001) },
    ]) {
      expect((await revoke(api, body)).status, JSON.stringify(body)).toBe(400);
    }
    const oversized = { reason: "x".repeat(REQUEST_BODY_MAX_BYTES) };
    expect((await revoke(api, oversized)).status).toBe(413);
    expect(revoked).toEqual([]);
    expect((await revoke(api, { reason: "x".repeat(1000) })).status).toBe(200);
  });

  test("an API key, a member and another workspace's owner are refused on both routes", async () => {
    const revoked: unknown[] = [];
    const apiKey = {
      ...owner,
      Authorization: keyBearerFor(WORKSPACE),
    };
    const elsewhere = {
      ...owner,
      Authorization: bearerFor(OTHER_WORKSPACE),
    };
    const api = memberKeys({ revoked });
    const member = memberKeys({ role: "member", revoked });

    expect((await list(api, apiKey)).status).toBe(403);
    expect((await revoke(api, undefined, apiKey)).status).toBe(403);
    expect((await list(member)).status).toBe(403);
    expect((await revoke(member)).status).toBe(403);
    expect((await list(api, elsewhere)).status).toBe(404);
    expect((await revoke(api, undefined, elsewhere)).status).toBe(404);
    expect(revoked).toEqual([]);
  });

  test("a malformed id, a malformed cursor and an outage", async () => {
    const api = memberKeys();
    expect((await list(api, owner, "/v1/members/nobody/api-keys")).status).toBe(
      404,
    );
    expect(
      (await revoke(api, undefined, owner, `${LIST}/not-a-key/revoke`)).status,
    ).toBe(404);
    expect((await list(api, owner, `${LIST}?limit=0`)).status).toBe(400);
    const down = memberKeys({ down: true });
    expect((await list(down)).status).toBe(503);
    expect((await revoke(down)).status).toBe(503);
  });
});
