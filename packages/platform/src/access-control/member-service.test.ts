import { describe, expect, test } from "bun:test";
import { createMemberService } from "./member-service.ts";
import { callerFor, createAuthorizationPolicy } from "./policy.ts";
import type { DecisionEntry } from "./ports/decision-log.ts";
import {
  accessRefusal,
  type MemberStore,
  type SetAccessResult,
} from "./ports/member-store.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const ADMIN = "019a0000-0000-7000-8000-0000000000a1";
const MEMBER = "019a0000-0000-7000-8000-0000000000a2";
const KEY = "019a0000-0000-7000-8000-0000000000c1";

const member = {
  userId: MEMBER,
  email: "member@example.com",
  displayName: "Member",
  role: "member" as const,
  disabledAt: null,
  createdAt: new Date("2026-10-01T00:00:00Z"),
};

function serviceAnswering(result: SetAccessResult) {
  const calls: Parameters<MemberStore["setAccess"]>[0][] = [];
  const recorded: DecisionEntry[] = [];
  const service = createMemberService({
    authorization: createAuthorizationPolicy({
      decisions: { record: async (entry) => void recorded.push(entry) },
    }),
    store: {
      setAccess: async (input) => {
        calls.push(input);
        return result;
      },
      listAwaitingTakeover: async () => ({ items: [], total: 0 }),
      takeOver: async () => ({ outcome: "not_found" }),
    },
    sessions: { privateChannels: async () => [] },
  });
  return { service, calls, recorded };
}

function asAdmin() {
  return callerFor(
    {
      kind: "user",
      id: ADMIN,
      workspace_id: WORKSPACE,
      role: "admin",
      scopes: ["sessions:read"],
    },
    { kind: "api" },
    crypto.randomUUID(),
  );
}

describe("member access", () => {
  test("turning yourself off is the store's refusal, under its locks", async () => {
    const { service, calls } = serviceAnswering({ outcome: "self_protected" });
    for (const disable of [service.disableMember, service.disableUser]) {
      await expect(
        disable(asAdmin(), ADMIN.toUpperCase()),
      ).rejects.toMatchObject({ code: "SELF_PROTECTED" });
    }
    expect(calls).toMatchObject([{ userId: ADMIN }, { userId: ADMIN }]);
  });

  test("a member and an API key never reach the store", async () => {
    const { service, calls, recorded } = serviceAnswering({
      outcome: "not_found",
    });
    const asMember = callerFor(
      {
        kind: "user",
        id: MEMBER,
        workspace_id: WORKSPACE,
        role: "member",
        scopes: ["sessions:read"],
      },
      { kind: "api" },
      crypto.randomUUID(),
    );
    const asKey = callerFor(
      {
        kind: "api_key",
        id: KEY,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: ["sessions:read"],
      },
      { kind: "api" },
      crypto.randomUUID(),
      { creatorId: null },
    );
    for (const caller of [asMember, asKey]) {
      await expect(service.disableMember(caller, ADMIN)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(calls).toEqual([]);
    expect(
      recorded.map(({ decision }) => [decision.outcome, decision.reason_code]),
    ).toEqual([
      ["deny", "role"],
      ["deny", "role"],
    ]);
  });

  test("an allow is left for the store to keep with the change", async () => {
    const { service, calls, recorded } = serviceAnswering({
      outcome: "self_protected",
    });
    await expect(service.disableMember(asAdmin(), ADMIN)).rejects.toThrow();
    expect(recorded).toEqual([]);
    expect(calls[0]?.decision).toMatchObject({
      request: {
        action: "member.manage",
        resource: { owner_scope: WORKSPACE },
      },
      decision: { outcome: "allow", reason_code: "ok" },
    });
  });

  test("the rules among the store's outcomes are refusals; the rest let the allow stand", () => {
    const outcomes: SetAccessResult["outcome"][] = [
      "changed",
      "unchanged",
      "not_found",
      "account_disabled",
      "actor_inactive",
      "elsewhere",
      "self_protected",
      "last_admin",
      "emergency_admin",
    ];
    expect(
      Object.fromEntries(outcomes.map((o) => [o, accessRefusal(o)])),
    ).toEqual({
      changed: null,
      unchanged: null,
      not_found: null,
      account_disabled: null,
      actor_inactive: "role",
      elsewhere: "role",
      self_protected: "self_protected",
      last_admin: "last_admin",
      emergency_admin: "emergency_admin",
    });
  });

  test("the store is asked as the acting admin, in the caller's workspace, with the reason", async () => {
    const { service, calls } = serviceAnswering({
      outcome: "unchanged",
      member,
    });
    const done = await service.enableUser(
      asAdmin(),
      MEMBER.toUpperCase(),
      "back",
    );
    expect(done).toEqual({
      member: {
        user_id: MEMBER,
        email: "member@example.com",
        display_name: "Member",
        role: "member",
        disabled_at: null,
        created_at: "2026-10-01T00:00:00.000Z",
      },
      receiptId: null,
      effects: null,
    });
    expect(calls).toMatchObject([
      {
        actor: { workspaceId: WORKSPACE, userId: ADMIN },
        userId: MEMBER,
        scope: "account",
        disabled: false,
        reason: "back",
      },
    ]);
  });

  test("each refusal from the store keeps its own error code", async () => {
    const cases = [
      ["not_found", "NOT_FOUND"],
      ["last_admin", "LAST_ADMIN"],
      ["elsewhere", "FORBIDDEN"],
      ["self_protected", "SELF_PROTECTED"],
      ["account_disabled", "ACCOUNT_DISABLED"],
      ["actor_inactive", "FORBIDDEN"],
    ] as const;
    for (const [outcome, code] of cases) {
      const { service } = serviceAnswering({ outcome });
      await expect(
        service.disableMember(asAdmin(), MEMBER),
      ).rejects.toMatchObject({ code });
    }
  });

  test("the emergency admin is turned off in neither scope: a conflict that names why", async () => {
    const { service } = serviceAnswering({ outcome: "emergency_admin" });
    for (const attempt of [
      () => service.disableMember(asAdmin(), MEMBER),
      () => service.disableUser(asAdmin(), MEMBER),
    ]) {
      await expect(attempt()).rejects.toMatchObject({
        code: "REVISION_CONFLICT",
        details: { reason_code: "emergency_admin" },
      });
    }
  });
});
