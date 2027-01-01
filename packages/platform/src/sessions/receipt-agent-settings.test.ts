import { expect, test } from "bun:test";
import {
  type Receipt,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { createSessionService } from "./session-service.ts";

// agent-rbac (b), receipt reads: a receipt that records an agent's settings
// is read as agent.settings_read, one about a session as session.read.
const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-00000000a0a1";
const SESSION = "019a0000-0000-7000-8000-00000000e0a1";
const PEOPLE = {
  W: ["owner", "019a0000-0000-7000-8000-0000000000c1"],
  L: ["member", "019a0000-0000-7000-8000-0000000000c2"],
  T: ["member", "019a0000-0000-7000-8000-0000000000c3"],
  O: ["member", "019a0000-0000-7000-8000-0000000000c4"],
} as const satisfies Record<string, readonly [WorkspaceRole, string]>;
const PRIMARY_OWNER = "019a0000-0000-7000-8000-0000000000c5";

const base = {
  id: "4d6d1a3e-1f1c-4c3a-9f3e-2b1c1d1e1f10",
  status: "succeeded",
  error: null,
  created_at: "2026-10-28T00:00:00Z",
  updated_at: "2026-10-28T00:00:00Z",
} as const;

const onAgent: Receipt = {
  ...base,
  operation: "set_agent_web_search",
  target_ref: {
    resource: { kind: "agent", id: AGENT },
    workspace_id: WORKSPACE,
  },
  result: { before: false, after: true },
};
const onBinding: Receipt = {
  ...base,
  operation: "set_surface_binding",
  target_ref: {
    resource: { kind: "surface_binding", id: crypto.randomUUID() },
    workspace_id: WORKSPACE,
  },
  result: { agent_id: AGENT, channel_id: "C1" },
};
// A start the policy refused for unbound credentials, as
// credential-bindings.ts writes it.
const refusedStart: Receipt = {
  ...base,
  operation: "create_session",
  status: "failed",
  target_ref: {
    resource: { kind: "agent", id: AGENT },
    workspace_id: WORKSPACE,
  },
  result: { agent_id: AGENT, release_id: crypto.randomUUID() },
};
const onSession: Receipt = {
  ...base,
  operation: "close",
  target_ref: { session_id: SESSION, turn_id: null, request_id: null },
  result: null,
};

function serviceWithNothing() {
  return service(onAgent, true, null, true);
}
function service(
  stored: Receipt,
  sessionVisible = true,
  hiddenFrom: keyof typeof PEOPLE | null = null,
  absent = false,
) {
  const authorization = createAuthorizationPolicy({
    identity: {
      reread: async (s) => ({
        status: "ok",
        principal: s.principal,
        ...(s.principal.id === PRIMARY_OWNER ? { primaryOwner: true } : {}),
        ...(s.principal.kind === "api_key"
          ? { keyCreator: { userId: PEOPLE.W[1], role: PEOPLE.W[0] } }
          : {}),
      }),
    },
    agents: {
      agentOf: async (_ws, resource) =>
        resource.kind === "agent" && resource.id === AGENT
          ? AGENT
          : resource.kind === "session" && resource.id === SESSION
            ? AGENT
            : null,
      relationTo: async (_ws, _agent, userId) =>
        userId === PEOPLE.L[1]
          ? "manager"
          : userId === PEOPLE.L[1] || userId === PEOPLE.T[1]
            ? "team_member"
            : null,
    },
    sessions: {
      visibleTo: async () => sessionVisible,
      originOf: async () => null,
      cleanedUp: async () => null,
      hiddenByAdmin: async () => false,
    },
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
    reader: {
      getReceipt: async () => (absent ? null : stored),
      routineAgent: async () => AGENT,
      hiddenAgentRefs: async (
        _owner: string,
        viewer: { userId: string | null },
      ) => ({
        agentIds: new Set<string>(
          hiddenFrom && viewer.userId === PEOPLE[hiddenFrom][1] ? [AGENT] : [],
        ),
        releaseIds: new Set<string>(),
      }),
      memoryFileShown: async () => ({
        file: false,
        folderIds: new Set<string>(),
      }),
    } as never,
  });
}

async function readers(
  stored: Receipt,
  sessionVisible = true,
  hiddenFrom: keyof typeof PEOPLE | null = null,
) {
  const got: Record<string, string> = {};
  for (const [who, [role, id]] of Object.entries(PEOPLE)) {
    const caller = callerFor(
      {
        kind: "user",
        id,
        workspace_id: WORKSPACE,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      "r",
    );
    try {
      await service(stored, sessionVisible, hiddenFrom).getReceipt(
        caller,
        stored.id,
      );
      got[who] = "ok";
    } catch (error) {
      got[who] = (error as { code: string }).code;
    }
  }
  return got;
}

test("a receipt on an agent's settings is read by those inside it", async () => {
  const inside = { W: "ok", L: "ok", T: "ok", O: "NOT_FOUND" };
  expect(await readers(onAgent)).toEqual(inside);
  expect(await readers(onBinding)).toEqual(inside);
});

test("an owner's personal key finds no receipt on an agent's settings", async () => {
  const caller = callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: ["sessions:read"],
    },
    { kind: "api" },
    "r",
    { creatorId: PEOPLE.W[1] },
  );
  for (const stored of [onAgent, onBinding]) {
    await expect(
      service(stored).getReceipt(caller, stored.id),
    ).rejects.toMatchObject({ code: "NOT_FOUND", details: null });
  }
});

test("a binding receipt that names no agent is shown to nobody", async () => {
  const nameless = { ...onBinding, result: { channel_id: "C1" } };
  expect(await readers(nameless)).toEqual({
    W: "NOT_FOUND",
    L: "NOT_FOUND",
    T: "NOT_FOUND",
    O: "NOT_FOUND",
  });
});

test("a refused start is read by those inside the agent and who asked for it, a session's receipt by who sees the session", async () => {
  const everyone = { W: "ok", L: "ok", T: "ok", O: "ok" };
  expect(await readers(refusedStart)).toEqual({ ...everyone, O: "NOT_FOUND" });
  const askedByO = {
    principal: { kind: "user", id: PEOPLE.O[1] },
    actor_user_id: PEOPLE.O[1],
    agent_id: null,
  } as const;
  expect(await readers({ ...refusedStart, actor: askedByO })).toEqual(everyone);
  expect(await readers(onSession)).toEqual(everyone);
  expect(await readers(onSession, false)).toEqual({
    W: "NOT_FOUND",
    L: "NOT_FOUND",
    T: "NOT_FOUND",
    O: "NOT_FOUND",
  });
});

const onRoutine: Receipt = {
  ...base,
  operation: "pause_routine",
  target_ref: {
    resource: { kind: "routine", id: crypto.randomUUID() },
    workspace_id: WORKSPACE,
  },
  result: {},
};

test.each<[string, Receipt]>([
  ["an agent's settings", { ...onAgent, operation: "save_agent_settings" }],
  ["a refused start", refusedStart],
  ["a channel's binding", onBinding],
  ["a routine", onRoutine],
])(
  "whoever is not told of the agent does not find a receipt on %s, whatever they hold on it",
  async (_on, stored) => {
    expect(await readers(stored)).toMatchObject({ L: "ok", T: "ok" });
    expect(await readers(stored, true, "L")).toMatchObject({
      L: "NOT_FOUND",
      T: "ok",
    });
  },
);

test.each(["delete_agent", "delete_memory_again"] as const)(
  "%s: how many memory files went is told to the primary owner alone, and to anyone else it reads the same whether there were any",
  async (operation) => {
    const read = (id: string, role: WorkspaceRole, memory_files: number) =>
      service({
        ...onAgent,
        operation,
        result: { deleted: "as before", memory_files },
      }).getReceipt(
        callerFor(
          {
            kind: "user",
            id,
            workspace_id: WORKSPACE,
            role,
            scopes: [...scopesForRole(role)],
          },
          { kind: "web" },
          "r",
        ),
        onAgent.id,
      );
    expect((await read(PRIMARY_OWNER, "owner", 7)).result).toEqual({
      deleted: "as before",
      memory_files: 7,
    });
    for (const [role, id] of [PEOPLE.W, PEOPLE.L]) {
      const some = await read(id, role, 7);
      expect(some.result).toEqual({ deleted: "as before" });
      expect(some).toEqual(await read(id, role, 0));
    }
  },
);

test("a hidden receipt is refused exactly as a missing one is", async () => {
  const outcome = async (stored: Receipt | null, hide: boolean) => {
    const caller = callerFor(
      {
        kind: "user",
        id: PEOPLE.O[1],
        workspace_id: WORKSPACE,
        role: "member",
        scopes: [...scopesForRole("member")],
      },
      { kind: "web" },
      "r",
    );
    const reader = service(stored ?? onAgent, true, hide ? "O" : null);
    try {
      await (stored === null
        ? missing(caller)
        : reader.getReceipt(caller, onAgent.id));
      return "ok";
    } catch (error) {
      return (error as { code: string }).code;
    }
  };
  const missing = (caller: ReturnType<typeof callerFor>) =>
    serviceWithNothing().getReceipt(caller, onAgent.id);
  expect(await outcome(onAgent, true)).toBe(await outcome(null, false));
});
