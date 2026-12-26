import { describe, expect, test } from "bun:test";
import {
  type ApplyCredentialLifetimesResponse,
  CREDENTIAL_LIFETIME_DEFAULT_DAYS,
  type CredentialLifetimeApplyPreview,
  type CredentialLifetimes,
  type LoginSettingsView,
  type Principal,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  type LoginSettingsRecord,
  type LoginSettingsStore,
  SessionServiceError,
} from "@werft-ai/platform";
import { refusal } from "@werft-ai/platform/testing/refusal";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { createLoginSettingsAdmin } from "./login-settings.ts";
import { primaryOwnerIs } from "./test-support/primary-owner.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const USERS = {
  admin: "019a0000-0000-7000-8000-0000000000c1",
  member: "019a0000-0000-7000-8000-0000000000c3",
} as const;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function caller(who: keyof typeof USERS): Caller {
  return callerFor(
    userPrincipal(USERS[who], WORKSPACE, who),
    { kind: "web" },
    crypto.randomUUID(),
  );
}

const otherAdmin = callerFor(
  userPrincipal("019a0000-0000-7000-8000-0000000000c2", WORKSPACE, "admin"),
  { kind: "web" },
  crypto.randomUUID(),
);

const apiKey = callerFor(
  {
    kind: "api_key",
    id: "key-1",
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("admin")],
  } as Principal,
  { kind: "api" },
  crypto.randomUUID(),
);

const RECORD: LoginSettingsRecord = {
  passwordLogin: "on",
  emergencyAdmin: {
    userId: USERS.admin,
    email: "admin@example.com",
    displayName: "Admin",
    eligible: true,
  },
  enabledProviders: 1,
};
const VIEW: LoginSettingsView = {
  password_login: "on",
  emergency_admin: {
    user_id: USERS.admin,
    email: "admin@example.com",
    display_name: "Admin",
    eligible: true,
  },
  enabled_providers: 1,
};

const LIFETIMES: CredentialLifetimes = {
  ...CREDENTIAL_LIFETIME_DEFAULT_DAYS,
  agent_key_max_days: null,
};

const PREVIEW: CredentialLifetimeApplyPreview = {
  personal: { count: 2, last_used_at: "2026-12-15T08:30:00.000Z" },
  agent: null,
  operator_without_expiry: 1,
};

const APPLIED: ApplyCredentialLifetimesResponse = {
  personal: 2,
  agent: 0,
  expires_at: "2027-01-16T03:00:00.000Z",
  receipt_id: crypto.randomUUID(),
};

type StoreMethod = keyof LoginSettingsStore;

/** The service over a store that answers what a test tells it to. */
function service(answers: Partial<Record<StoreMethod, unknown>> = {}) {
  const asked: Array<{ method: StoreMethod; input: unknown }> = [];
  const answering =
    (method: StoreMethod, fallback: unknown) => async (input?: unknown) => {
      asked.push({ method, input });
      return answers[method] ?? fallback;
    };
  const store = {
    read: answering("read", RECORD),
    emergencyAdminCandidates: answering("emergencyAdminCandidates", []),
    hasProviderAccount: answering("hasProviderAccount", true),
    setPasswordLogin: answering("setPasswordLogin", {
      outcome: "unchanged",
      settings: RECORD,
    }),
    setEmergencyAdmin: answering("setEmergencyAdmin", {
      outcome: "unchanged",
      settings: RECORD,
    }),
    readCredentialLifetimes: answering("readCredentialLifetimes", LIFETIMES),
    setCredentialLifetimes: answering("setCredentialLifetimes", LIFETIMES),
    previewCredentialLifetimeApply: answering(
      "previewCredentialLifetimeApply",
      PREVIEW,
    ),
    applyCredentialLifetimes: answering("applyCredentialLifetimes", APPLIED),
  } as unknown as LoginSettingsStore;
  const admin = createLoginSettingsAdmin({
    authorization: createAuthorizationPolicy({
      identity: primaryOwnerIs(USERS.admin),
      agents: { agentOf: async () => null, relationTo: async () => null },
      decisions: { record: async () => {} },
    }),
    store,
  });
  return { admin, asked };
}

describe("sign-in settings service", () => {
  test("both methods are the signed-in admin's: a member and an admin's API key see and change nothing", async () => {
    const { admin, asked } = service();
    for (const who of [caller("member"), apiKey]) {
      for (const attempt of [
        admin.read(who),
        admin.change(who, { password_login: "emergency_only" }),
        admin.change(who, { emergency_admin_user_id: USERS.admin }),
        admin.readLifetimes(who),
        admin.changeLifetimes(who, { web_session_max_days: 30 }),
        admin.previewLifetimeApply(who),
        admin.applyLifetimes(who),
      ]) {
        expect((await refusal(attempt)).code).toBe("FORBIDDEN");
      }
    }
    expect(asked).toEqual([]);
  });

  test("an admin who is not the primary owner changes no sign-in method, and reaches no store", async () => {
    const { admin, asked } = service();
    for (const change of [
      { password_login: "emergency_only" as const },
      { emergency_admin_user_id: USERS.admin },
    ]) {
      expect((await refusal(admin.change(otherAdmin, change))).code).toBe(
        "FORBIDDEN",
      );
    }
    expect(asked).toEqual([]);
  });

  test("a change the store refuses after a handover is recorded as a denial", async () => {
    for (const change of [
      { password_login: "emergency_only" as const },
      { emergency_admin_user_id: USERS.admin },
    ]) {
      let owner: string = USERS.admin;
      const denied: string[] = [];
      const handOver = async () => {
        owner = "";
        throw new SessionServiceError("FORBIDDEN", "handed over");
      };
      const admin = createLoginSettingsAdmin({
        authorization: createAuthorizationPolicy({
          identity: {
            reread: (who) => primaryOwnerIs(owner).reread(who),
          },
          agents: { agentOf: async () => null, relationTo: async () => null },
          decisions: {
            record: async ({ request, decision }) => {
              if (decision.outcome === "deny") denied.push(request.action);
            },
          },
        }),
        store: {
          hasProviderAccount: async () => true,
          setPasswordLogin: handOver,
          setEmergencyAdmin: handOver,
        } as unknown as LoginSettingsStore,
      });
      expect((await refusal(admin.change(caller("admin"), change))).code).toBe(
        "FORBIDDEN",
      );
      expect(denied).toEqual(["login_method.manage"]);
    }
  });

  test("an admin's preview reads their workspace, and their apply goes to the store as theirs", async () => {
    const { admin, asked } = service();
    expect(await admin.previewLifetimeApply(caller("admin"))).toEqual(PREVIEW);

    const by = caller("admin");
    expect(await admin.applyLifetimes(by)).toEqual(APPLIED);
    expect(asked).toEqual([
      { method: "previewCredentialLifetimeApply", input: WORKSPACE },
      {
        method: "applyCredentialLifetimes",
        input: {
          userId: USERS.admin,
          workspaceId: WORKSPACE,
          receiptId: expect.stringMatching(UUID),
          requestId: by.requestId,
        },
      },
    ]);
  });

  test("an admin reads the credential lifetimes, and a change goes to the store as the admin's and answers its receipt", async () => {
    const { admin, asked } = service();
    expect(await admin.readLifetimes(caller("admin"))).toEqual({
      lifetimes: LIFETIMES,
    });

    const by = caller("admin");
    const change = { web_session_max_days: 30, agent_key_max_days: null };
    const changed = await admin.changeLifetimes(by, change);
    expect(asked).toEqual([
      { method: "readCredentialLifetimes", input: undefined },
      {
        method: "setCredentialLifetimes",
        input: {
          change,
          audit: {
            userId: USERS.admin,
            workspaceId: WORKSPACE,
            receiptId: expect.stringMatching(UUID),
            requestId: by.requestId,
          },
        },
      },
    ]);
    // The receipt the response names is the one the store was told to write.
    expect(changed).toEqual({
      lifetimes: LIFETIMES,
      receipt_id: (asked[1]?.input as { audit: { receiptId: string } }).audit
        .receiptId,
    });
  });

  test("an admin reads the settings with who can be named, and one with no emergency admin", async () => {
    const { admin, asked } = service({
      emergencyAdminCandidates: [
        { userId: USERS.admin, email: "admin@example.com", displayName: "A" },
      ],
    });
    expect(await admin.read(caller("admin"))).toEqual({
      settings: VIEW,
      emergency_admin_candidates: [
        { user_id: USERS.admin, email: "admin@example.com", display_name: "A" },
      ],
      caller_has_provider_account: true,
    });
    // The candidates of the caller's workspace, and the caller's own
    // provider account, nobody else's.
    expect(asked.slice(-2)).toEqual([
      { method: "emergencyAdminCandidates", input: WORKSPACE },
      { method: "hasProviderAccount", input: USERS.admin },
    ]);
    expect(
      await service({
        read: { ...RECORD, emergencyAdmin: null, enabledProviders: 0 },
        hasProviderAccount: false,
      }).admin.read(caller("admin")),
    ).toEqual({
      settings: { ...VIEW, emergency_admin: null, enabled_providers: 0 },
      emergency_admin_candidates: [],
      caller_has_provider_account: false,
    });
  });

  test("a change goes to the store as the admin's, with a receipt id of its own", async () => {
    const closed = { ...RECORD, passwordLogin: "emergency_only" as const };
    const { admin, asked } = service({
      setPasswordLogin: {
        outcome: "changed",
        settings: closed,
        sessionsRevoked: 4,
      },
      setEmergencyAdmin: {
        outcome: "changed",
        settings: RECORD,
        sessionsRevoked: 1,
      },
    });
    const first = caller("admin");
    const second = caller("admin");
    expect(
      await admin.change(first, { password_login: "emergency_only" }),
    ).toEqual({
      settings: { ...VIEW, password_login: "emergency_only" },
      sessions_revoked: 4,
    });
    expect(
      await admin.change(second, { emergency_admin_user_id: USERS.admin }),
    ).toEqual({ settings: VIEW, sessions_revoked: 1 });

    // Each change's receipt names the request that made it.
    const audit = (requestId: string) => ({
      userId: USERS.admin,
      workspaceId: WORKSPACE,
      receiptId: expect.stringMatching(UUID),
      requestId,
    });
    expect(asked).toEqual([
      {
        method: "setPasswordLogin",
        input: { value: "emergency_only", audit: audit(first.requestId) },
      },
      {
        method: "setEmergencyAdmin",
        input: { userId: USERS.admin, audit: audit(second.requestId) },
      },
    ]);
    const receiptIds = asked.map(
      ({ input }) =>
        (input as { audit: { receiptId: string } }).audit.receiptId,
    );
    expect(new Set(receiptIds).size).toBe(2);
  });

  test("a value that was already set answers the settings and no sessions ended", async () => {
    const { admin } = service();
    expect(
      await admin.change(caller("admin"), { password_login: "on" }),
    ).toEqual({ settings: VIEW, sessions_revoked: 0 });
    expect(
      await admin.change(caller("admin"), {
        emergency_admin_user_id: USERS.admin,
      }),
    ).toEqual({ settings: VIEW, sessions_revoked: 0 });
  });

  test("each refusal of the store is a conflict that names its reason", async () => {
    for (const [method, change, reasons] of [
      [
        "setPasswordLogin",
        { password_login: "emergency_only" },
        ["no_provider", "no_emergency_admin", "locks_out_actor"],
      ],
      [
        "setEmergencyAdmin",
        { emergency_admin_user_id: USERS.admin },
        ["not_eligible", "locks_out_actor"],
      ],
    ] as const) {
      for (const reason of reasons) {
        const { admin } = service({ [method]: { outcome: reason } });
        expect(await refusal(admin.change(caller("admin"), change))).toEqual({
          code: "REVISION_CONFLICT",
          details: { reason_code: reason },
        });
      }
    }
  });

  test("a change that names both fields, or neither, reaches no store method", async () => {
    const { admin, asked } = service();
    for (const change of [
      {},
      { password_login: "on" as const, emergency_admin_user_id: USERS.admin },
    ]) {
      expect((await refusal(admin.change(caller("admin"), change))).code).toBe(
        "BAD_REQUEST",
      );
    }
    expect(asked).toEqual([]);
  });
});
