import { describe, expect, test } from "bun:test";
import {
  listSessionCleanupsResponseSchema,
  SESSION_SCOPE_VALUES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import type {
  SessionCleanupAdminStore,
  SessionCleanupRestore,
  SessionCleanupRow,
} from "./ports/session-cleanup-admin.ts";
import { createSessionCleanupAdminService } from "./session-cleanup-admin.ts";

const WORKSPACE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();

const policy = createAuthorizationPolicy({
  identity: { reread: async (s) => ({ status: "ok", principal: s.principal }) },
});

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

// A key holding every scope, made by an owner: still no role of its own.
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

const ROW: SessionCleanupRow = {
  sessionId: SESSION,
  state: "deleted",
  cause: "unused",
  title: null,
  agentId: null,
  requestedByUserId: null,
  slackPermalink: null,
  lastUsedAt: new Date("2026-08-01T00:00:00.000Z"),
  notifiedAt: new Date("2026-11-01T00:00:00.000Z"),
  deleteAfter: new Date("2026-11-08T00:00:00.000Z"),
  slackNotice: "sent",
  deletedAt: new Date("2026-11-08T00:00:01.000Z"),
  purgeAfter: new Date("2026-12-08T00:00:01.000Z"),
  restorable: true,
  deferredAt: null,
  deferredReason: null,
};

function service(restored: SessionCleanupRestore) {
  const asked: Parameters<SessionCleanupAdminStore["restore"]>[0][] = [];
  const viewers: (string | null)[] = [];
  const store: SessionCleanupAdminStore = {
    list: async ({ viewer }) => {
      viewers.push(viewer.userId);
      return {
        counts: { notified: 0, deleted: 1, purging: 0, purged: 2, deferred: 0 },
        items: [ROW],
        nextCursor: null,
      };
    },
    restore: async (input) => {
      asked.push(input);
      return restored;
    },
  };
  return {
    asked,
    viewers,
    cleanups: createSessionCleanupAdminService({
      authorization: policy,
      store,
      newId: () => RECEIPT,
    }),
  };
}

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: { code: string }) => error.code,
  );

describe("the owner's list of the unused-session cleanup", () => {
  test("is an owner's alone, and answers the contract's shape", async () => {
    const { cleanups, viewers } = service({ outcome: "not_found" });
    const query = { state: "deleted", limit: 50 } as const;
    const admin = person("owner");
    const listed = await cleanups.list(admin, query);
    // Read as that owner, whose role opens no title.
    expect(viewers).toEqual([admin.actor?.userId as string]);
    expect(listSessionCleanupsResponseSchema.parse(listed)).toEqual(listed);
    expect(listed.items[0]).toMatchObject({
      session_id: SESSION,
      deleted_at: "2026-11-08T00:00:01.000Z",
      purge_after: "2026-12-08T00:00:01.000Z",
      restorable: true,
      deferred_reason: null,
    });
    expect(await codeOf(cleanups.list(person("member"), query))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(cleanups.list(adminsKey, query))).toBe("FORBIDDEN");
  });
});

describe("the restore of a session the cleanup hid", () => {
  test("is a signed-in owner's, who is named with the receipt", async () => {
    const restoredAt = new Date("2026-11-10T09:00:00.000Z");
    const { cleanups, asked } = service({ outcome: "restored", restoredAt });
    const admin = person("owner");
    expect(await cleanups.restore(admin, SESSION.toUpperCase())).toEqual({
      session_id: SESSION,
      state: "restored",
      restored_at: "2026-11-10T09:00:00.000Z",
    });
    expect(asked).toEqual([
      {
        workspaceId: WORKSPACE,
        sessionId: SESSION,
        userId: admin.actor?.userId as string,
        principal: admin,
        receiptId: RECEIPT,
      },
    ]);
    for (const caller of [person("member"), adminsKey]) {
      const refused = service({ outcome: "restored", restoredAt });
      expect(await codeOf(refused.cleanups.restore(caller, SESSION))).toBe(
        "FORBIDDEN",
      );
      expect(refused.asked).toEqual([]);
    }
  });

  test("answers not found for a session the workspace does not have", async () => {
    const { cleanups } = service({ outcome: "not_found" });
    expect(await codeOf(cleanups.restore(person("owner"), SESSION))).toBe(
      "NOT_FOUND",
    );
  });

  test("answers REQUEST_STALE with the cleanup's state for one it cannot bring back", async () => {
    for (const state of ["purging", "purged", "notified", "deleted", null]) {
      const { cleanups } = service({ outcome: "not_restorable", state });
      const refused = await cleanups
        .restore(person("owner"), SESSION)
        .catch((error) => error);
      expect(refused).toMatchObject({
        code: "REQUEST_STALE",
        details: { reason_code: "not_restorable", state },
      });
    }
  });
});
