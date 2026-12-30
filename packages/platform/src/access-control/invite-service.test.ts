import { describe, expect, test } from "bun:test";
import { SESSION_SCOPE_VALUES, type WorkspaceRole } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { createInviteService, INVITE_TTL_MS } from "./invite-service.ts";
import { type Caller, callerFor, createAuthorizationPolicy } from "./policy.ts";
import {
  type InviteRecord,
  type InviteStore,
  inviteRefusal,
  type MemberRecord,
  revokeRefusal,
  roleRefusal,
} from "./ports/identity-store.ts";
import { SessionServiceError } from "./service-errors.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const ADMIN = "019a0000-0000-7000-8000-0000000000a1";
const MEMBER = "019a0000-0000-7000-8000-0000000000a2";
const KEY = "019a0000-0000-7000-8000-0000000000k1";

const INVITE: InviteRecord = {
  id: "019a0000-0000-7000-8000-0000000000c1",
  workspaceId: WORKSPACE,
  email: "invitee@example.com",
  role: "member",
  invitedBy: ADMIN,
  status: "pending",
  expiresAt: new Date("2026-10-18T00:00:00.000Z"),
  acceptedAt: null,
  revokedAt: null,
  createdAt: new Date("2026-10-11T00:00:00.000Z"),
};

const REVOCATION = {
  id: "019a0000-0000-7000-8000-0000000000d1",
  state: "unconfirmed" as const,
  server_name: "Docs",
  server_origin: "https://docs.example.com",
};

const MEMBER_ROW: MemberRecord = {
  userId: MEMBER,
  email: "member@example.com",
  displayName: "Member",
  role: "owner",
  disabledAt: null,
  createdAt: new Date("2026-10-11T00:00:00.000Z"),
};

function user(id: string, role: WorkspaceRole): Caller {
  return callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
}

const workspaceKey: Parameters<typeof callerFor>[0] = {
  kind: "api_key",
  id: KEY,
  owner_id: WORKSPACE,
  workspace_id: WORKSPACE,
  scopes: [...SESSION_SCOPE_VALUES],
};

function store(overrides: Partial<InviteStore> = {}): InviteStore {
  const unreachable = async (): Promise<never> => {
    throw new Error("store reached");
  };
  return {
    createInvite: unreachable,
    listInvites: unreachable,
    revokeInvite: unreachable,
    peekInvite: unreachable,
    acceptInvite: unreachable,
    listMembers: unreachable,
    changeMemberRole: unreachable,
    ...overrides,
  };
}

function service(overrides: Partial<InviteStore> = {}) {
  return createInviteService({
    authorization: createAuthorizationPolicy(),
    store: store(overrides),
  });
}

const EVERY_ENTRY = {
  issueInvite: (s: ReturnType<typeof service>, c: Caller) =>
    s.issueInvite(c, {
      email: "invitee@example.com",
      role: "member",
      tokenHash: new Uint8Array(32),
    }),
  listInvites: (s: ReturnType<typeof service>, c: Caller) => s.listInvites(c),
  revokeInvite: (s: ReturnType<typeof service>, c: Caller) =>
    s.revokeInvite(c, INVITE.id),
  listMembers: (s: ReturnType<typeof service>, c: Caller) =>
    s.listMembers(c, { limit: 50 }),
  changeMemberRole: (s: ReturnType<typeof service>, c: Caller) =>
    s.changeMemberRole(c, MEMBER, "owner"),
};

describe("invite service", () => {
  for (const [name, call] of Object.entries(EVERY_ENTRY)) {
    test(`${name}: a member and a workspace key are refused before the store`, async () => {
      const s = service();
      await expect(call(s, user(MEMBER, "member"))).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        call(s, callerFor(workspaceKey, { kind: "api" }, crypto.randomUUID())),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  }

  test("an invite expires seven days out and is written as the calling owner", async () => {
    let asked: Parameters<InviteStore["createInvite"]>[0] | undefined;
    const s = service({
      createInvite: async (input) => {
        asked = input;
        return { outcome: "created", invite: INVITE };
      },
    });
    await expect(
      EVERY_ENTRY.issueInvite(s, user(ADMIN, "owner")),
    ).resolves.toEqual(INVITE);
    expect(INVITE_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(asked?.ttlMs).toBe(INVITE_TTL_MS);
    expect(asked?.actor).toMatchObject({
      userId: ADMIN,
      workspaceId: WORKSPACE,
    });
    expect(asked?.receiptId).not.toBe(asked?.id);
    // The allow goes to the store unrecorded, for it to keep or turn down.
    expect(asked?.decision.decision.outcome).toBe("allow");
    expect(asked?.decision.request.action).toBe("member.manage");
  });

  test("an invite to an address that stays with somebody's account says whose it is, to whoever manages the members", async () => {
    const s = service({
      createInvite: async () => ({ outcome: "address_stays", name: "Kim" }),
    });
    await expect(
      EVERY_ENTRY.issueInvite(s, user(ADMIN, "owner")),
    ).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "address_stays", member_name: "Kim" },
    });
    await expect(
      EVERY_ENTRY.issueInvite(s, user(MEMBER, "member")),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("each write's rule outcomes are its refusals; the rest leave the allow", () => {
    const table = <O extends string>(of: (o: O) => unknown, outcomes: O[]) =>
      Object.fromEntries(outcomes.map((o) => [o, of(o)]));
    expect(
      table(inviteRefusal, ["created", "already_member", "actor_inactive"]),
    ).toEqual({
      created: null,
      already_member: null,
      actor_inactive: "role",
    });
    expect(
      table(revokeRefusal, [
        "revoked",
        "already_revoked",
        "not_found",
        "accepted",
        "actor_inactive",
      ]),
    ).toEqual({
      revoked: null,
      already_revoked: null,
      not_found: null,
      accepted: null,
      actor_inactive: "role",
    });
    expect(
      table(roleRefusal, [
        "changed",
        "unchanged",
        "not_found",
        "member_disabled",
        "account_disabled",
        "actor_inactive",
        "self_protected",
        "last_owner",
        "emergency_login",
      ]),
    ).toEqual({
      changed: null,
      unchanged: null,
      not_found: null,
      member_disabled: null,
      account_disabled: null,
      actor_inactive: "role",
      self_protected: "self_protected",
      last_owner: "last_owner",
      emergency_login: "emergency_login",
    });
  });

  test("store outcomes become the API's error codes", async () => {
    const admin = user(ADMIN, "owner");
    await expect(
      EVERY_ENTRY.issueInvite(
        service({ createInvite: async () => ({ outcome: "already_member" }) }),
        admin,
      ),
    ).rejects.toMatchObject({
      code: "ALREADY_EXISTS",
      details: { field: "email", reason_code: "already_member" },
    });
    await expect(
      EVERY_ENTRY.issueInvite(
        service({ createInvite: async () => ({ outcome: "actor_inactive" }) }),
        admin,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      EVERY_ENTRY.revokeInvite(
        service({ revokeInvite: async () => ({ outcome: "accepted" }) }),
        admin,
      ),
    ).rejects.toMatchObject({ code: "INVITE_USED" });
    await expect(
      EVERY_ENTRY.revokeInvite(
        service({ revokeInvite: async () => ({ outcome: "not_found" }) }),
        admin,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      EVERY_ENTRY.revokeInvite(
        service({ revokeInvite: async () => ({ outcome: "already_revoked" }) }),
        admin,
      ),
    ).resolves.toBeUndefined();
    await expect(
      EVERY_ENTRY.changeMemberRole(
        service({ changeMemberRole: async () => ({ outcome: "last_owner" }) }),
        admin,
      ),
    ).rejects.toMatchObject({ code: "LAST_OWNER" });
    await expect(
      EVERY_ENTRY.changeMemberRole(
        service({
          changeMemberRole: async () => ({ outcome: "emergency_login" }),
        }),
        admin,
      ),
    ).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "emergency_login" },
    });
    await expect(
      EVERY_ENTRY.changeMemberRole(
        service({
          changeMemberRole: async () => ({ outcome: "primary_owner" }),
        }),
        admin,
      ),
    ).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "primary_owner" },
    });
    await expect(
      EVERY_ENTRY.changeMemberRole(
        service({
          changeMemberRole: async () => ({ outcome: "actor_inactive" }),
        }),
        admin,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      EVERY_ENTRY.changeMemberRole(
        service({
          changeMemberRole: async () => ({
            outcome: "changed",
            member: MEMBER_ROW,
          }),
        }),
        admin,
      ),
    ).resolves.toMatchObject({ user_id: MEMBER, role: "owner" });
  });

  test("lists read the caller's workspace and render API views", async () => {
    const s = service({
      listInvites: async (workspaceId) =>
        workspaceId === WORKSPACE ? [INVITE] : [],
      listMembers: async (workspaceId, query) => ({
        items:
          workspaceId === WORKSPACE && query.q === "x"
            ? [
                {
                  ...MEMBER_ROW,
                  membershipDisabled: false,
                  accountDisabled: false,
                  primaryOwner: true,
                  blockedAt: new Date("2026-10-12T00:00:00.000Z"),
                  endedByProvider: null,
                  offAtProvider: "Hanbit SSO",
                  newCompanyAccount: true,
                  unlinkedFromProvider: "Hanbit SSO",
                  toConnect: true,
                  wayBackIn: "none",
                  tokenRevocations: [REVOCATION],
                  assignedAgents: [],
                  teams: [],
                  lastActiveAt: null,
                },
              ]
            : [],
        next_cursor: "next",
        total: 7,
      }),
    });
    const admin = user(ADMIN, "owner");
    expect(await s.listInvites(admin)).toEqual([
      expect.objectContaining({
        id: INVITE.id,
        status: "pending",
        expires_at: "2026-10-18T00:00:00.000Z",
      }),
    ]);
    expect(await s.listMembers(admin, { limit: 50, q: "x" })).toEqual({
      items: [
        expect.objectContaining({
          user_id: MEMBER,
          disabled_at: null,
          primary_owner: true,
          blocked_at: "2026-10-12T00:00:00.000Z",
          token_revocations: [REVOCATION],
          actions: expect.objectContaining({
            disable: { allowed: false, reason: "primary_owner" },
            unblock: { allowed: false, reason: "company_account_off" },
          }),
          company_account: {
            ended_by: null,
            off_at: "Hanbit SSO",
            new_account: true,
            unlinked_from: "Hanbit SSO",
            to_connect: true,
            way_in: "none",
          },
        }),
      ],
      next_cursor: "next",
      total: 7,
      assignable_roles: ["owner", "member"],
    });
  });
});

describe("each store outcome keeps its code, words, status and answer byte for byte", () => {
  const RUN = {
    issue: ["createInvite", EVERY_ENTRY.issueInvite],
    revoke: ["revokeInvite", EVERY_ENTRY.revokeInvite],
    role: ["changeMemberRole", EVERY_ENTRY.changeMemberRole],
  } as const;

  const error = (
    code: string,
    message: string,
    status: number,
    details: unknown = null,
  ) => ({ code, message, status, retry: undefined, details });
  const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
  const NOT_A_MANAGER = error(
    "FORBIDDEN",
    "This principal no longer manages the members of the workspace",
    403,
  );
  const VIEW = {
    user_id: MEMBER,
    email: "member@example.com",
    display_name: "Member",
    role: "owner",
    disabled_at: null,
    created_at: "2026-10-11T00:00:00.000Z",
  };

  const ROWS: [keyof typeof RUN, Record<string, unknown>, unknown][] = [
    ["issue", { outcome: "created", invite: INVITE }, INVITE],
    [
      "issue",
      { outcome: "already_member" },
      error(
        "ALREADY_EXISTS",
        "This email already belongs to a member of the workspace",
        409,
        { field: "email", reason_code: "already_member" },
      ),
    ],
    ["issue", { outcome: "actor_inactive" }, NOT_A_MANAGER],
    ["revoke", { outcome: "revoked" }, undefined],
    ["revoke", { outcome: "already_revoked" }, undefined],
    ["revoke", { outcome: "not_found" }, NOT_FOUND],
    [
      "revoke",
      { outcome: "accepted" },
      error("INVITE_USED", "The invite was already accepted", 409),
    ],
    ["revoke", { outcome: "actor_inactive" }, NOT_A_MANAGER],
    ["role", { outcome: "changed", member: MEMBER_ROW }, VIEW],
    ["role", { outcome: "unchanged", member: MEMBER_ROW }, VIEW],
    ["role", { outcome: "not_found" }, NOT_FOUND],
    [
      "role",
      { outcome: "last_owner" },
      error(
        "LAST_OWNER",
        "The workspace must keep at least one owner who can sign in",
        409,
      ),
    ],
    [
      "role",
      { outcome: "emergency_login" },
      error(
        "REVISION_CONFLICT",
        "While password sign-in is closed, this person is the one who can still sign in with a password; open password sign-in first",
        409,
        { reason_code: "emergency_login" },
      ),
    ],
    ["role", { outcome: "actor_inactive" }, NOT_A_MANAGER],
    [
      "role",
      { outcome: "self_protected" },
      error("SELF_PROTECTED", "A manager cannot change their own role", 403),
    ],
    [
      "role",
      { outcome: "member_disabled" },
      error(
        "MEMBER_DISABLED",
        "The membership is disabled; enable it first",
        409,
      ),
    ],
    [
      "role",
      { outcome: "account_disabled" },
      error(
        "ACCOUNT_DISABLED",
        "The account is suspended; lift the suspension first",
        409,
      ),
    ],
    // A kind no write answers, or a name every object inherits, is no
    // refusal: it goes the success way, where a role change has no member.
    ...(
      [
        ["issue", undefined],
        ["revoke", undefined],
        ["role", { thrown: "TypeError" }],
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
      const [storeMethod, run] = RUN[method];
      let seen: unknown;
      try {
        seen = await run(
          service({
            [storeMethod]: async () => result,
          } as Partial<InviteStore>),
          user(ADMIN, "owner"),
        );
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
