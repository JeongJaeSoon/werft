import { describe, expect, test } from "bun:test";
import {
  type MemoryAccess,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import {
  aboveMemoryCeiling,
  createMemoryAccessService,
} from "./access-settings.ts";
import type {
  MemoryAccessStore,
  SetAgentMemoryAccessResult,
} from "./ports/memory-access-store.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const ADMIN = crypto.randomUUID();
const MEMBER = crypto.randomUUID();

const user = (id: string, role: WorkspaceRole): Caller =>
  callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
const admin = user(ADMIN, "admin");
const member = user(MEMBER, "member");
// A key an admin made, holding every scope an admin has.
const adminKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("admin")],
  },
  { kind: "api" },
  crypto.randomUUID(),
  { creatorId: ADMIN },
);

function serviceWith(
  agentResult: SetAgentMemoryAccessResult = {
    outcome: "saved",
    receiptId: null,
  },
) {
  const calls: string[] = [];
  const store: MemoryAccessStore = {
    agentAccess: async () => ({
      memoryAccess: "read_only",
      ceiling: "read_write",
    }),
    ceiling: async () => "read_only",
    async setAgentAccess(input) {
      calls.push(`agent:${input.agentId}:${input.access}`);
      return agentResult;
    },
    async setCeiling(input) {
      calls.push(
        `ceiling:${input.workspaceId}:${input.actorUserId}:${input.ceiling}`,
      );
      return { outcome: "saved", receiptId: null };
    },
  };
  return {
    calls,
    service: createMemoryAccessService({
      // The admin's key reads as its creator, so the policy lets it manage.
      authorization: createAuthorizationPolicy({
        identity: {
          reread: async (subject) => ({
            status: "ok",
            principal: subject.principal,
            ...(subject.principal.kind === "api_key"
              ? { keyCreator: { userId: ADMIN, role: "admin" } }
              : {}),
          }),
        },
      }),
      store,
    }),
  };
}

const outcome = async (promise: Promise<unknown>) => {
  try {
    return JSON.stringify(await promise);
  } catch (error) {
    const failure = error as { code: string; details?: unknown };
    return `${failure.code} ${JSON.stringify(failure.details ?? null)}`;
  }
};

/** A body reader that records whether the service got as far as the body. */
const body = (value: MemoryAccess, read: string[]) => async () => {
  read.push(value);
  return value;
};

describe("aboveMemoryCeiling", () => {
  test("an agent setting may be the ceiling or lower, never higher", () => {
    const table = (["off", "read_only", "read_write"] as const).flatMap(
      (setting) =>
        (["off", "read_only", "read_write"] as const).map(
          (ceiling) =>
            `${setting} under ${ceiling}: ${aboveMemoryCeiling(setting, ceiling) ? "refused" : "taken"}`,
        ),
    );
    expect(table).toEqual([
      "off under off: taken",
      "off under read_only: taken",
      "off under read_write: taken",
      "read_only under off: refused",
      "read_only under read_only: taken",
      "read_only under read_write: taken",
      "read_write under off: refused",
      "read_write under read_only: refused",
      "read_write under read_write: taken",
    ]);
  });
});

describe("the memory access service", () => {
  test("an agent's setting is saved by its manager and answered as it then reads", async () => {
    const { service, calls } = serviceWith();
    expect(
      await outcome(
        service.putAgentMemoryAccess(admin, AGENT, async () => "read_only"),
      ),
    ).toBe('{"memory_access":"read_only","workspace_ceiling":"read_write"}');
    expect(calls).toEqual([`agent:${AGENT}:read_only`]);
  });

  test("a member who does not manage the agent, and an admin's key, are refused before the body is read", async () => {
    const { service, calls } = serviceWith();
    const read: string[] = [];
    expect(
      await outcome(
        service.putAgentMemoryAccess(member, AGENT, body("read_write", read)),
      ),
    ).toBe('FORBIDDEN {"reason_code":"role"}');
    expect(
      await outcome(
        service.putAgentMemoryAccess(adminKey, AGENT, body("read_write", read)),
      ),
    ).toBe('FORBIDDEN {"reason_code":"role"}');
    expect(await outcome(service.getAgentMemoryAccess(adminKey, AGENT))).toBe(
      'FORBIDDEN {"reason_code":"role"}',
    );
    expect(read).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("a setting above the ceiling is 400 MEMORY_ACCESS_ABOVE_CEILING naming the ceiling", async () => {
    const { service } = serviceWith({
      outcome: "above_ceiling",
      ceiling: "read_only",
    });
    expect(
      await outcome(
        service.putAgentMemoryAccess(admin, AGENT, async () => "read_write"),
      ),
    ).toBe('MEMORY_ACCESS_ABOVE_CEILING {"ceiling":"read_only"}');
  });

  test("each other store refusal maps to its error", async () => {
    const cases: [SetAgentMemoryAccessResult, string][] = [
      [{ outcome: "not_found" }, "NOT_FOUND null"],
      [{ outcome: "actor_inactive" }, "FORBIDDEN null"],
      [{ outcome: "outranked" }, 'FORBIDDEN {"reason_code":"role"}'],
    ];
    for (const [result, expected] of cases) {
      const { service } = serviceWith(result);
      expect(
        await outcome(
          service.putAgentMemoryAccess(admin, AGENT, async () => "off"),
        ),
      ).toBe(expected);
    }
  });

  test("the ceiling is saved by a workspace admin only, never with a key", async () => {
    const { service, calls } = serviceWith();
    const read: string[] = [];
    expect(
      await outcome(
        service.putMemoryCeiling(member, WORKSPACE, body("off", read)),
      ),
    ).toBe('FORBIDDEN {"reason_code":"role"}');
    expect(
      await outcome(
        service.putMemoryCeiling(adminKey, WORKSPACE, body("off", read)),
      ),
    ).toBe('FORBIDDEN {"reason_code":"role"}');
    expect(read).toEqual([]);
    expect(calls).toEqual([]);
    expect(
      await outcome(
        service.putMemoryCeiling(admin, WORKSPACE, body("off", read)),
      ),
    ).toBe('{"access_ceiling":"read_only"}');
    expect(calls).toEqual([`ceiling:${WORKSPACE}:${ADMIN}:off`]);
  });

  test("a member reads the ceiling, a key does not; another workspace's id is not found", async () => {
    const { service } = serviceWith();
    expect(await outcome(service.getMemoryCeiling(member, WORKSPACE))).toBe(
      '{"access_ceiling":"read_only"}',
    );
    // A key may read the workspace, but memory settings are for people.
    expect(await outcome(service.getMemoryCeiling(adminKey, WORKSPACE))).toBe(
      'FORBIDDEN {"reason_code":"person_required"}',
    );
    expect(
      await outcome(service.getMemoryCeiling(admin, crypto.randomUUID())),
    ).toBe("NOT_FOUND null");
  });
});
