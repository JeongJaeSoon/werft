import { describe, expect, test } from "bun:test";
import {
  AUTHORIZATION_ACTION_VALUES,
  actionAppliesTo,
  authorizationDecisionSchema,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { type Caller, callerFor, createAuthorizationPolicy } from "./policy.ts";
import { requirePermitted } from "./require-permitted.ts";
import { SessionServiceError } from "./service-errors.ts";

// The cleanup of unused sessions hides a deleted session from every action
// on it; only one who could have seen it hears when.

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const CLEANED_AT = new Date("2026-11-08T00:00:01.000Z");

function person(role: WorkspaceRole): Caller {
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

const creator = person("member");
const stranger = person("member");
const admin = person("owner");

function policy(cleanedUp: Date | null) {
  return createAuthorizationPolicy({
    identity: {
      reread: async (s) => ({
        status: "ok",
        principal: s.principal,
        // The owner here is the primary owner, who may audit read.
        ...(s.principal.id === admin.actor?.userId
          ? { primaryOwner: true }
          : {}),
      }),
    },
    agents: { agentOf: async () => AGENT, relationTo: async () => null },
    sessions: {
      // A private session of its creator: the owner reads it only with a reason.
      visibleTo: async (_owner, _id, viewer) =>
        viewer.userId === creator.actor?.userId,
      originOf: async () => ({
        creatorUserId: creator.actor?.userId ?? null,
        creatorApiKeyId: null,
      }),
      cleanedUp: async (_owner, id) => (id === SESSION ? cleanedUp : null),
      hiddenByAdmin: async () => false,
    },
    decisions: { record: async () => {} },
  });
}

const SESSION_ACTIONS = AUTHORIZATION_ACTION_VALUES.filter((action) =>
  actionAppliesTo(action, "session"),
);

function ask(caller: Caller, action: (typeof SESSION_ACTIONS)[number]) {
  return {
    subject: {
      ...caller.subject,
      justification: "checking the session",
      ...(action === "session.audit_read"
        ? {
            justification_category: "other" as const,
            justification_reference: "SEC-1",
          }
        : {}),
    },
    action,
    resource: { kind: "session" as const, id: SESSION, owner_scope: WORKSPACE },
    request_id: "r",
  };
}

describe("a session the cleanup of unused sessions hid", () => {
  test("the same policy allows the creator's read and the owner's audit read while it is not hidden", async () => {
    const shown = policy(null);
    expect((await shown.authorize(ask(creator, "session.read"))).outcome).toBe(
      "allow",
    );
    expect(
      (await shown.authorize(ask(admin, "session.audit_read"))).outcome,
    ).toBe("allow");
  });

  test("refuses every action on it but an owner's emergency stop, and gives its date only to one who could see it", async () => {
    const hidden = policy(CLEANED_AT);
    expect(SESSION_ACTIONS).toContain("session.audit_read");
    for (const action of SESSION_ACTIONS) {
      for (const caller of [creator, stranger, admin]) {
        const decision = await hidden.authorize(ask(caller, action));
        expect(authorizationDecisionSchema.parse(decision)).toEqual(decision);
        // An emergency stop is by role alone and opens nothing of the session.
        const stop = action === "session.execution_revoke" && caller === admin;
        expect(decision.outcome, `${action}`).toBe(stop ? "allow" : "deny");
        if (caller !== creator) {
          expect(decision.cleaned_up_at, `${action}`).toBeUndefined();
          expect(decision.reason_code, `${action}`).not.toBe("cleaned_up");
        }
      }
    }
    const read = await hidden.authorize(ask(creator, "session.read"));
    expect(read).toMatchObject({
      reason_code: "cleaned_up",
      cleaned_up_at: "2026-11-08T00:00:01.000Z",
    });
    const audit = await hidden.authorize(ask(admin, "session.audit_read"));
    expect(audit.reason_code).toBe("not_found");
  });

  test("answers 404 with the date it was hidden to its creator, a plain 404 to anyone else", async () => {
    const hidden = policy(CLEANED_AT);
    const refusal = (caller: Caller) =>
      requirePermitted(hidden, caller, "session.read", {
        kind: "session",
        id: SESSION,
      }).catch((error: unknown) => error);
    const told = await refusal(creator);
    expect(told).toBeInstanceOf(SessionServiceError);
    expect(told).toMatchObject({
      code: "NOT_FOUND",
      message: "This session was cleaned up on 2026-11-08",
      details: {
        reason_code: "cleaned_up",
        cleaned_up_at: "2026-11-08T00:00:01.000Z",
      },
    });
    const plain = await refusal(stranger);
    expect(plain).toMatchObject({
      code: "NOT_FOUND",
      message: "Resource not found",
    });
    expect(JSON.stringify(plain)).not.toContain("2026-11-08");
  });

  test("leaves its restore to an owner, on the workspace", async () => {
    const hidden = policy(CLEANED_AT);
    const restore = (caller: Caller) =>
      hidden.authorize({
        subject: caller.subject,
        action: "session.cleanup_restore",
        resource: { kind: "workspace", id: WORKSPACE, owner_scope: WORKSPACE },
        request_id: "r",
      });
    expect((await restore(admin)).outcome).toBe("allow");
    expect(await restore(creator)).toMatchObject({
      outcome: "deny",
      reason_code: "role",
    });
  });
});
