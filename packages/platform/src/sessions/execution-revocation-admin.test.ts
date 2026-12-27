import { describe, expect, test } from "bun:test";
import {
  adminRestoreSessionExecutionResponseSchema,
  adminRevokeSessionExecutionResponseSchema,
  SESSION_SCOPE_VALUES,
  SESSION_STOP_LIFT_REASON_VALUES,
  SESSION_STOP_REASON_VALUES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { createExecutionRevocationAdminService } from "./execution-revocation-admin.ts";
import type {
  ExecutionRestore,
  ExecutionRevocation,
  ExecutionRevocationAdminStore,
  ExecutionRevocationInput,
} from "./ports/execution-revocation-admin.ts";

const WORKSPACE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const EXECUTION = crypto.randomUUID();
const NOW = new Date("2026-12-16T00:00:00.000Z");

const STOP = "secret_exposed";
const LIFT = "resolved";

const identity: Parameters<typeof createAuthorizationPolicy>[0]["identity"] = {
  reread: async (s) => ({ status: "ok", principal: s.principal }),
};
const policy = createAuthorizationPolicy({ identity });

function person(role: WorkspaceRole) {
  return callerFor(
    {
      kind: "user",
      id: crypto.randomUUID(),
      workspace_id: WORKSPACE,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    "r",
  );
}

// A key holding every scope, made by an admin: still no role of its own.
const adminsKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...SESSION_SCOPE_VALUES],
  },
  { kind: "api" },
  "r",
  { creatorId: crypto.randomUUID() },
);

function service(
  revocation: ExecutionRevocation,
  restore: ExecutionRestore = { outcome: "restored" },
) {
  const asked: ExecutionRevocationInput[] = [];
  const store: ExecutionRevocationAdminStore = {
    revoke: async (input) => {
      asked.push(input);
      return revocation;
    },
    restore: async (input) => {
      asked.push(input);
      return restore;
    },
  };
  return {
    asked,
    revocations: createExecutionRevocationAdminService({
      authorization: policy,
      store,
      now: () => NOW,
    }),
  };
}

const REVOKED: ExecutionRevocation = {
  outcome: "revoked",
  revokedAt: NOW,
  receiptId: RECEIPT,
  receiptStatus: "accepted",
};

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: { code: string; details: unknown }) => ({
      code: error.code,
      details: error.details,
    }),
  );

describe("a workspace admin's execution revocation", () => {
  test("is a signed-in admin's, on a session of the admin's own workspace", async () => {
    const { revocations, asked } = service(REVOKED);
    const revoked = await revocations.revoke(
      person("admin"),
      SESSION.toUpperCase(),
      STOP,
    );
    expect(adminRevokeSessionExecutionResponseSchema.parse(revoked)).toEqual(
      revoked,
    );
    // Ids, a state and times only, whatever the session is behind.
    expect(revoked).toEqual({
      session_id: SESSION,
      state: "revoked",
      revoked_at: NOW.toISOString(),
      receipt_id: RECEIPT,
      receipt_status: "accepted",
    });
    expect(asked).toEqual([
      {
        workspaceId: WORKSPACE,
        sessionId: SESSION,
        reason: STOP,
        now: NOW,
      },
    ]);
  });

  test("the audit log keeps who asked, for which session and why, refused or not", async () => {
    const kept: unknown[] = [];
    const watched = createExecutionRevocationAdminService({
      authorization: createAuthorizationPolicy({
        identity,
        decisions: {
          record: async ({ request, decision }) => {
            kept.push([
              request.subject.principal.id,
              request.action,
              request.resource,
              request.subject.justification,
              decision.outcome,
            ]);
          },
        },
      }),
      store: {
        revoke: async () => REVOKED,
        restore: async () => ({ outcome: "restored" }),
      },
      now: () => NOW,
    });
    const admin = person("admin");
    const member = person("member");
    await watched.revoke(admin, SESSION.toUpperCase(), STOP);
    await watched.restore(admin, SESSION, LIFT);
    await failure(watched.revoke(member, SESSION, STOP));
    const row = (who: typeof admin, reason: string, outcome: string) => [
      who.subject.principal.id,
      "session.execution_revoke",
      { kind: "session", id: SESSION, owner_scope: WORKSPACE },
      reason,
      outcome,
    ];
    expect(kept).toEqual([
      row(admin, STOP, "allow"),
      row(admin, LIFT, "allow"),
      row(member, STOP, "deny"),
    ]);
  });

  test("no value is both a reason to stop and a reason to lift", () => {
    const lifts: readonly string[] = SESSION_STOP_LIFT_REASON_VALUES;
    expect(
      SESSION_STOP_REASON_VALUES.filter((value) => lifts.includes(value)),
    ).toEqual([]);
  });

  test("refuses a member and an admin's API key before the store", async () => {
    for (const caller of [person("member"), adminsKey]) {
      const { revocations, asked } = service(REVOKED);
      expect(
        await failure(revocations.revoke(caller, SESSION, STOP)),
      ).toMatchObject({ code: "FORBIDDEN" });
      expect(
        await failure(revocations.restore(caller, SESSION, LIFT)),
      ).toMatchObject({ code: "FORBIDDEN" });
      expect(asked).toEqual([]);
    }
  });

  test("answers an already revoked session as revoked, with no new receipt", async () => {
    const { revocations } = service({
      outcome: "already_revoked",
      revokedAt: NOW,
    });
    expect(await revocations.revoke(person("admin"), SESSION, STOP)).toEqual({
      session_id: SESSION,
      state: "revoked",
      revoked_at: NOW.toISOString(),
      receipt_id: null,
      receipt_status: null,
    });
  });

  test("maps what the store could not do to the API's refusals", async () => {
    const admin = person("admin");
    const cases: [ExecutionRevocation, unknown][] = [
      [{ outcome: "not_found" }, { code: "NOT_FOUND" }],
      [{ outcome: "closed" }, { code: "SESSION_CLOSED", details: null }],
      [
        { outcome: "unsupported" },
        {
          code: "REQUEST_STALE",
          details: { reason_code: "legacy_binding" },
        },
      ],
    ];
    for (const [outcome, refusal] of cases) {
      const { revocations } = service(outcome);
      expect(
        await failure(revocations.revoke(admin, SESSION, STOP)),
      ).toMatchObject(refusal as object);
    }
  });
});

describe("a workspace admin's restore of a revoked execution", () => {
  test("lifts it, and says when there was nothing to lift", async () => {
    for (const outcome of ["restored", "not_revoked"] as const) {
      const { revocations } = service(REVOKED, { outcome });
      const restored = await revocations.restore(
        person("admin"),
        SESSION,
        LIFT,
      );
      expect(
        adminRestoreSessionExecutionResponseSchema.parse(restored),
      ).toEqual({ session_id: SESSION, state: outcome });
    }
  });

  test("waits for the revoked execution to be seen gone", async () => {
    const { revocations } = service(REVOKED, {
      outcome: "execution_unconfirmed",
      executionId: EXECUTION,
    });
    expect(
      await failure(revocations.restore(person("admin"), SESSION, LIFT)),
    ).toEqual({
      code: "REQUEST_STALE",
      details: {
        reason_code: "execution_unconfirmed",
        execution_id: EXECUTION,
      },
    });
    const operators = service(REVOKED, { outcome: "operator_revoked" });
    expect(
      await failure(
        operators.revocations.restore(person("admin"), SESSION, LIFT),
      ),
    ).toEqual({
      code: "REQUEST_STALE",
      details: { reason_code: "operator_revoked" },
    });
    const missing = service(REVOKED, { outcome: "not_found" });
    expect(
      await failure(
        missing.revocations.restore(person("admin"), SESSION, LIFT),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
  });
});
