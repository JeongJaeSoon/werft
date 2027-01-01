import { describe, expect, test } from "bun:test";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type AgentAuthority,
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { createAutoModeAllowRuleService } from "./auto-mode-allow-rules.ts";
import type {
  AutoModeAllowRulePlace,
  AutoModeAllowRuleStore,
  SaveAutoModeAllowRuleResult,
} from "./ports/auto-mode-allow-rule-store.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const OWNER = crypto.randomUUID();
const MANAGER = crypto.randomUUID();
const MEMBER = crypto.randomUUID();
const RULE_ID = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const TEXT = "Deploys to staging are allowed.";

const user = (id: string, role: WorkspaceRole) =>
  callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
const owner = user(OWNER, "owner");
const manager = user(MANAGER, "member");
const member = user(MEMBER, "member");
// A key an owner made, holding every scope an owner has.
const ownerKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("owner")],
  },
  { kind: "api" },
  crypto.randomUUID(),
  { creatorId: OWNER },
);

const agents: AgentAuthority = {
  async agentOf(workspaceId, resource) {
    return workspaceId === WORKSPACE &&
      resource.kind === "agent" &&
      resource.id === AGENT
      ? AGENT
      : null;
  },
  async relationTo(workspaceId, agentId, userId) {
    if (workspaceId !== WORKSPACE || agentId !== AGENT) return null;
    if (userId === MANAGER) return "manager";
    return userId === MEMBER ? "team_member" : null;
  },
};

const realPolicy = createAuthorizationPolicy({
  agents,
  identity: {
    reread: async (subject) => ({
      status: "ok",
      principal: subject.principal,
      ...(subject.principal.kind === "api_key"
        ? { keyCreator: { userId: OWNER, role: "owner" } }
        : {}),
    }),
  },
});
const allowingPolicy = {
  authorize: async () => ({ outcome: "allow", reason_code: "role" }),
} as unknown as AuthorizationPolicy;

const rule = (id: string, text: string) => ({
  id,
  text,
  updated_by: OWNER,
  updated_at: "2027-01-01T00:00:00.000Z",
});

function serviceWith({
  saved = {
    outcome: "saved",
    rule: rule(RULE_ID, TEXT),
    receiptId: RECEIPT,
  },
  authorization = realPolicy,
}: {
  saved?: SaveAutoModeAllowRuleResult;
  authorization?: AuthorizationPolicy;
} = {}) {
  const calls: unknown[] = [];
  const called = (change: { principal: unknown }) => {
    const { principal: _, ...rest } = change;
    calls.push(rest);
  };
  const store: AutoModeAllowRuleStore = {
    list: async ({ agentId }) => [
      agentId === null ? rule("above", "workspace's") : rule("own", "agent's"),
    ],
    inAutoMode: async () => true,
    people: async () => [],
    async add(change) {
      called(change);
      return saved;
    },
    async edit(change) {
      called(change);
      return saved;
    },
    async remove(change) {
      called(change);
      return saved.outcome === "not_found" || saved.outcome === "actor_inactive"
        ? saved
        : { outcome: "deleted", receiptId: RECEIPT };
    },
  };
  return {
    calls,
    service: createAutoModeAllowRuleService({
      authorization,
      store,
      changes: async () => [],
    }),
  };
}
type Service = ReturnType<typeof serviceWith>["service"];

const PLACES: [string, AutoModeAllowRulePlace][] = [
  ["the workspace", { workspaceId: WORKSPACE, agentId: null }],
  ["an agent", { workspaceId: WORKSPACE, agentId: AGENT }],
];

/** What each of the three changes answers, and whether its body was read. */
async function changes(
  service: Service,
  caller: Caller,
  place: AutoModeAllowRulePlace,
) {
  const read: string[] = [];
  const body = (of: string) => async () => {
    read.push(of);
    return { text: TEXT };
  };
  const answers = [
    await outcome(service.add(caller, place, body("add"))),
    await outcome(service.edit(caller, place, RULE_ID, body("edit"))),
    await outcome(service.remove(caller, place, RULE_ID)),
  ];
  return { read, answers };
}

async function outcome(promise: Promise<unknown>) {
  try {
    return await promise;
  } catch (error) {
    const { code, details } = error as { code: string; details?: unknown };
    return { code, details };
  }
}

const refusedFor = (reason_code: string) =>
  Array.from({ length: 3 }, () => ({
    code: "FORBIDDEN",
    details: { reason_code },
  }));

describe("auto mode's allow rules", () => {
  test.each(PLACES)(
    "[보안] an owner adds, edits and deletes a rule of %s, the text as written",
    async (_, place) => {
      const { service, calls } = serviceWith();
      expect((await changes(service, owner, place)).answers).toEqual([
        { rule: rule(RULE_ID, TEXT), receipt_id: RECEIPT },
        { rule: rule(RULE_ID, TEXT), receipt_id: RECEIPT },
        { receipt_id: RECEIPT },
      ]);
      const change = { ...place, actorUserId: OWNER };
      expect(calls).toEqual([
        { ...change, text: TEXT },
        { ...change, ruleId: RULE_ID, text: TEXT },
        { ...change, ruleId: RULE_ID },
      ]);
    },
  );

  test.each(PLACES)(
    "[보안] the agent's manager, a member and an owner's key change no rule of %s, and their body stays unread",
    async (_, place) => {
      const { service, calls } = serviceWith();
      for (const caller of [manager, member]) {
        expect(await changes(service, caller, place)).toEqual({
          read: [],
          answers: refusedFor("role"),
        });
      }
      const byKey = await changes(service, ownerKey, place);
      expect(byKey.read).toEqual([]);
      expect(
        byKey.answers.map((answer) => (answer as { code: string }).code),
      ).toEqual(["FORBIDDEN", "FORBIDDEN", "FORBIDDEN"]);
      expect(calls).toEqual([]);
    },
  );

  test("[보안] a key is refused even by a policy that allows it", async () => {
    const { service, calls } = serviceWith({ authorization: allowingPolicy });
    for (const [, place] of PLACES) {
      expect(await changes(service, ownerKey, place)).toEqual({
        read: [],
        answers: refusedFor("person_required"),
      });
    }
    expect(calls).toEqual([]);
  });

  test("[보안] an owner of another workspace neither reads nor changes one", async () => {
    const { service, calls } = serviceWith();
    const elsewhere = crypto.randomUUID();
    const stranger = callerFor(
      userPrincipal(crypto.randomUUID(), elsewhere, "owner"),
      { kind: "web" },
      crypto.randomUUID(),
    );
    const { read, answers } = await changes(service, stranger, {
      workspaceId: WORKSPACE,
      agentId: null,
    });
    answers.push(
      await outcome(service.ofWorkspace(stranger, WORKSPACE)),
      await outcome(service.ofAgent(stranger, AGENT)),
      await outcome(service.changesOfAgent(stranger, AGENT)),
    );
    expect(answers.map((answer) => (answer as { code: string }).code)).toEqual(
      Array.from({ length: 6 }, () => "NOT_FOUND"),
    );
    expect([read, calls]).toEqual([[], []]);
  });

  test("[보안] a member outside the agent's team does not read its rules", async () => {
    const { service } = serviceWith();
    const outsider = user(crypto.randomUUID(), "member");
    for (const read of [
      service.ofAgent(outsider, AGENT),
      service.changesOfAgent(outsider, AGENT),
    ]) {
      expect(await outcome(read)).toMatchObject({ code: "NOT_FOUND" });
    }
  });

  test("[보안] an owner's key reads the rules of neither place", async () => {
    const { service } = serviceWith();
    for (const read of [
      service.ofWorkspace(ownerKey, WORKSPACE),
      service.ofAgent(ownerKey, AGENT),
      service.changesOfAgent(ownerKey, AGENT),
    ]) {
      expect(await outcome(read)).toMatchObject({ code: "FORBIDDEN" });
    }
  });

  test("the agent's team and the owners read its rules, with the workspace's apart from them", async () => {
    const { service } = serviceWith();
    const rules = {
      rules: [rule("own", "agent's")],
      workspace_rules: [rule("above", "workspace's")],
      in_auto_mode: true,
      people: [],
    };
    for (const caller of [owner, manager, member]) {
      expect(await outcome(service.ofAgent(caller, AGENT))).toEqual(rules);
      expect(await outcome(service.changesOfAgent(caller, AGENT))).toEqual({
        items: [],
        people: [],
      });
    }
  });

  test("a rule past a limit is a bad request that says how much has to go", async () => {
    const refusal = {
      reason_code: "too_many_allow_rules",
      max: 50,
      over: 1,
    } as const;
    const { service } = serviceWith({
      saved: { outcome: "refused", refusal },
    });
    const place = { workspaceId: WORKSPACE, agentId: null };
    const failed = service.add(owner, place, async () => ({ text: TEXT }));
    expect(await outcome(failed)).toEqual({
      code: "BAD_REQUEST",
      details: refusal,
    });
    expect(failed).rejects.toThrow("room for 50 rules here; delete 1");
  });

  test("a rule that is gone is not found, and an owner who left is refused", async () => {
    for (const [result, code] of [
      ["not_found", "NOT_FOUND"],
      ["actor_inactive", "FORBIDDEN"],
    ] as const) {
      const { service } = serviceWith({ saved: { outcome: result } });
      const { answers } = await changes(service, owner, {
        workspaceId: WORKSPACE,
        agentId: AGENT,
      });
      expect(
        answers.map((answer) => (answer as { code: string }).code),
      ).toEqual([code, code, code]);
    }
  });
});
