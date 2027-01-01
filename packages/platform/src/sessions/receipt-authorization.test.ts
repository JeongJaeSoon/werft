import { describe, expect, test } from "bun:test";
import type { Receipt } from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  createAuthorizationPolicy,
  type IdentityReader,
} from "../access-control/policy.ts";
import { createSessionService } from "./session-service.ts";

const WORKSPACE = crypto.randomUUID();

const receipt: Receipt = {
  id: "4d6d1a3e-1f1c-4c3a-9f3e-2b1c1d1e1f10",
  operation: "close",
  target_ref: { session_id: "own-session", turn_id: null, request_id: null },
  status: "succeeded",
  result: null,
  error: null,
  created_at: "2026-10-28T00:00:00Z",
  updated_at: "2026-10-28T00:00:00Z",
};

const bound: IdentityReader = {
  reread: async (subject) => ({
    status: "ok",
    principal: subject.principal,
    keyAgentId: "own-agent",
  }),
};

/** What a store that cannot be read fails with. */
const DOWN = new Error("down");

function service(stored: Receipt | null = receipt, identity = bound) {
  const authorization = createAuthorizationPolicy({
    identity,
    agents: {
      agentOf: async (_owner, resource) => {
        if (resource.id === "unread-session") throw DOWN;
        return resource.id === "own-session" ? "own-agent" : "other-agent";
      },
      relationTo: async () => null,
    },
    sessions: {
      visibleTo: async () => true,
      originOf: async () => null,
      cleanedUp: async () => null,
      hiddenByAdmin: async () => false,
    },
    storageUnavailable: (error) => error === DOWN,
  });
  const unreachable = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error("unexpected store call");
      },
    },
  ) as never;
  return createSessionService({
    place: { observe: async () => {} },
    authorization,
    inputs: unreachable,
    controls: unreachable,
    catalog: unreachable,
    limits: unreachable,
    reader: new Proxy(
      {},
      {
        get: (_target, name) =>
          name === "getReceipt"
            ? async (owner: string) => (owner === WORKSPACE ? stored : null)
            : () => {
                throw new Error("unexpected reader call");
              },
      },
    ) as never,
  });
}

test("an agent key reads the receipt of its own session", async () => {
  expect(await service().getReceipt(testCaller(WORKSPACE), receipt.id)).toEqual(
    receipt,
  );
});

test("an agent key cannot read another agent's session receipt", async () => {
  const other = {
    ...receipt,
    target_ref: {
      session_id: "other-session",
      turn_id: null,
      request_id: null,
    },
  };
  expect(await refusal(service(other), testCaller(WORKSPACE))).toEqual(
    await refusal(service(null), testCaller(WORKSPACE)),
  );
});

/** All a refused read answers with. */
async function refusal(
  reading: ReturnType<typeof service>,
  caller: ReturnType<typeof testCaller>,
) {
  const error = (await reading
    .getReceipt(caller, receipt.id)
    .catch((thrown: unknown) => thrown)) as {
    code: string;
    message: string;
    details?: unknown;
  };
  const { code, message, details } = error;
  return { code, message, details };
}

test("an agent key is told of a receipt outside its agent what it is told of one that is not there", async () => {
  const other: Receipt = {
    ...receipt,
    target_ref: {
      resource: { kind: "agent", id: "own-agent" },
      workspace_id: WORKSPACE,
    },
  };
  const missing = await refusal(service(null), testCaller(WORKSPACE));
  expect(missing).toMatchObject({ code: "NOT_FOUND", details: null });
  expect(await refusal(service(other), testCaller(WORKSPACE))).toEqual(missing);
  expect(await refusal(service(), testCaller(crypto.randomUUID()))).toEqual(
    missing,
  );
});

test("a key without the scope is refused alike whether the receipt is there or not", async () => {
  const caller = testCaller(WORKSPACE, ["sessions:write"]);
  const refused = await refusal(service(), caller);
  expect(refused.code).toBe("FORBIDDEN");
  expect(await refusal(service(null), caller)).toEqual(refused);
});

const CREATOR = crypto.randomUUID();
const personal: IdentityReader = {
  reread: async (subject) => ({
    status: "ok",
    principal: subject.principal,
    keyCreator: { userId: CREATOR, role: "owner" },
  }),
};

describe.each([
  ["an agent's key", bound, undefined],
  ["an owner's personal key", personal, CREATOR],
])("%s", (_name, identity, creator) => {
  const keyWith = (...args: Parameters<typeof testCaller>) => {
    const caller = testCaller(...args);
    return {
      ...caller,
      subject: { ...caller.subject, actor_user_id: creator },
    };
  };
  const caller = keyWith(WORKSPACE);
  const byThisKey = {
    principal: { kind: "api_key", id: WORKSPACE },
    actor_user_id: null,
    agent_id: null,
  } as const;
  const setting: Receipt = {
    ...receipt,
    operation: "set_web_search",
    target_ref: {
      resource: { kind: "workspace", id: WORKSPACE },
      workspace_id: WORKSPACE,
    },
    status: "failed",
    result: { after: "intranet" },
    error: { code: "BAD_REQUEST", message: "intranet is ours" },
  };

  test("reads the receipt of a session it sees, and none of a setting", async () => {
    expect(
      await service(receipt, identity).getReceipt(caller, receipt.id),
    ).toEqual(receipt);
    expect(await refusal(service(setting, identity), caller)).toEqual(
      await refusal(service(null, identity), caller),
    );
  });

  test("reads how what it did itself ended, with the scope to read", async () => {
    const own = { ...setting, actor: byThisKey };
    const read = await service(own, identity).getReceipt(caller, receipt.id);
    expect(read).toEqual({
      ...own,
      result: null,
      error: { code: "BAD_REQUEST", message: expect.any(String) },
    });
    expect(JSON.stringify(read)).not.toContain("intranet");
    const another = { ...byThisKey.principal, id: crypto.randomUUID() };
    expect(
      await refusal(
        service(
          { ...own, actor: { ...byThisKey, principal: another } },
          identity,
        ),
        caller,
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(
      await refusal(
        service(own, identity),
        keyWith(WORKSPACE, ["sessions:write"]),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
  });
});

test("a receipt whose session could not be read is asked for again, not said to be missing", async () => {
  const unread = {
    ...receipt,
    target_ref: { ...receipt.target_ref, session_id: "unread-session" },
  } as Receipt;
  expect(await refusal(service(unread), testCaller(WORKSPACE))).toMatchObject({
    code: "BACKEND_UNAVAILABLE",
  });
});

test("receipt disclosure still requires a live identity and read scope", async () => {
  await expect(
    service().getReceipt(testCaller(WORKSPACE, ["sessions:write"]), receipt.id),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  for (const identity of [
    { reread: async () => ({ status: "disabled" as const }) },
    {
      reread: async () => {
        throw new Error("identity unavailable");
      },
    },
  ]) {
    await expect(
      service(receipt, identity).getReceipt(testCaller(WORKSPACE), receipt.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  }
});
