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
  owner: "019a0000-0000-7000-8000-0000000000c1",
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
  userPrincipal("019a0000-0000-7000-8000-0000000000c2", WORKSPACE, "owner"),
  { kind: "web" },
  crypto.randomUUID(),
);

const apiKey = callerFor(
  {
    kind: "api_key",
    id: "key-1",
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("owner")],
  } as Principal,
  { kind: "api" },
  crypto.randomUUID(),
);

const RECORD: LoginSettingsRecord = {
  passwordLogin: "on",
  emergencyLogin: {
    userId: USERS.owner,
    email: "owner@example.com",
    ready: true,
  },
  enabledProviders: 1,
};
const VIEW: LoginSettingsView = {
  password_login: "on",
  emergency_login: { ready: true },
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
    setPasswordLogin: answering("setPasswordLogin", {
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
      identity: primaryOwnerIs(USERS.owner),
      agents: { agentOf: async () => null, relationTo: async () => null },
      decisions: { record: async () => {} },
    }),
    store,
  });
  return { admin, asked };
}

describe("sign-in settings service", () => {
  test("both methods are the signed-in owner's: a member and an owner's API key see and change nothing", async () => {
    const { admin, asked } = service();
    for (const who of [caller("member"), apiKey]) {
      for (const attempt of [
        admin.read(who),
        admin.change(who, { password_login: "emergency_only" }),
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

  test("an owner who is not the primary owner changes no sign-in method, and reaches no store", async () => {
    const { admin, asked } = service();
    expect(
      (
        await refusal(
          admin.change(otherAdmin, { password_login: "emergency_only" }),
        )
      ).code,
    ).toBe("FORBIDDEN");
    expect(asked).toEqual([]);
  });

  test("a change the store refuses after a handover is recorded as a denial", async () => {
    let owner: string = USERS.owner;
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
        setPasswordLogin: handOver,
      } as unknown as LoginSettingsStore,
    });
    const change = { password_login: "emergency_only" as const };
    expect((await refusal(admin.change(caller("owner"), change))).code).toBe(
      "FORBIDDEN",
    );
    expect(denied).toEqual(["login_method.manage"]);
  });

  test("an owner's preview reads their workspace, and their apply goes to the store as theirs", async () => {
    const { admin, asked } = service();
    expect(await admin.previewLifetimeApply(caller("owner"))).toEqual(PREVIEW);

    const by = caller("owner");
    expect(await admin.applyLifetimes(by)).toEqual(APPLIED);
    expect(asked).toEqual([
      { method: "previewCredentialLifetimeApply", input: WORKSPACE },
      {
        method: "applyCredentialLifetimes",
        input: {
          userId: USERS.owner,
          workspaceId: WORKSPACE,
          receiptId: expect.stringMatching(UUID),
          requestId: by.requestId,
        },
      },
    ]);
  });

  test("an owner reads the credential lifetimes, and a change goes to the store as the owner's and answers its receipt", async () => {
    const { admin, asked } = service();
    expect(await admin.readLifetimes(caller("owner"))).toEqual({
      lifetimes: LIFETIMES,
    });

    const by = caller("owner");
    const change = { web_session_max_days: 30, agent_key_max_days: null };
    const changed = await admin.changeLifetimes(by, change);
    expect(asked).toEqual([
      { method: "readCredentialLifetimes", input: undefined },
      {
        method: "setCredentialLifetimes",
        input: {
          change,
          audit: {
            userId: USERS.owner,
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

  test("an owner reads the settings, and whether the primary owner is ready to sign in alone", async () => {
    expect(await service().admin.read(caller("owner"))).toEqual({
      settings: VIEW,
    });
    // Neither who it is nor their address: the caller may be another owner.
    const unready = { userId: USERS.member, email: "a@b.c", ready: false };
    expect(
      await service({
        read: { ...RECORD, emergencyLogin: unready },
      }).admin.read(caller("owner")),
    ).toEqual({ settings: { ...VIEW, emergency_login: { ready: false } } });
  });

  test("a change goes to the store as the owner's, with a receipt id of its own", async () => {
    const closed = { ...RECORD, passwordLogin: "emergency_only" as const };
    const { admin, asked } = service({
      setPasswordLogin: {
        outcome: "changed",
        settings: closed,
        sessionsRevoked: 4,
      },
    });
    const first = caller("owner");
    expect(
      await admin.change(first, { password_login: "emergency_only" }),
    ).toEqual({
      settings: { ...VIEW, password_login: "emergency_only" },
      sessions_revoked: 4,
    });
    // The change's receipt names the request that made it.
    const audit = (requestId: string) => ({
      userId: USERS.owner,
      workspaceId: WORKSPACE,
      receiptId: expect.stringMatching(UUID),
      requestId,
    });
    expect(asked).toEqual([
      {
        method: "setPasswordLogin",
        input: { value: "emergency_only", audit: audit(first.requestId) },
      },
    ]);
  });

  test("a value that was already set answers the settings and no sessions ended", async () => {
    const { admin } = service();
    expect(
      await admin.change(caller("owner"), { password_login: "on" }),
    ).toEqual({ settings: VIEW, sessions_revoked: 0 });
  });

  test("each refusal of the store is a conflict that names its reason", async () => {
    for (const reason of ["no_provider", "no_password"]) {
      const { admin } = service({ setPasswordLogin: { outcome: reason } });
      expect(
        await refusal(
          admin.change(caller("owner"), { password_login: "emergency_only" }),
        ),
      ).toEqual({
        code: "REVISION_CONFLICT",
        details: { reason_code: reason },
      });
    }
  });
});
