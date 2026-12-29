import { describe, expect, test } from "bun:test";
import {
  AUTHORIZATION_ACTION_VALUES,
  type AuthorizationAction,
  type AuthorizationDecision,
  type AuthorizationRequest,
  authorizationDecisionSchema,
  type Principal,
  SESSION_SCOPE_VALUES,
  type SessionScope,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { createInterruptService } from "../sessions/interrupt-service.ts";
import { createPendingRequestService } from "../sessions/pending-service.ts";
import type { RequestPlace } from "../sessions/ports/session-share-store.ts";
import { createSessionService } from "../sessions/session-service.ts";
import { createUsageService } from "../usage/usage-service.ts";
import { judgedAction } from "./action-rules.ts";
import {
  ACTION_SCOPES,
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  deciderKeyOf,
  type IdentityReader,
  type IdentityReading,
  MANAGEMENT_ROLES,
  mustRecord,
  noAgentAuthority,
  RECORDED_ALLOW_ACTIONS,
  receiptActorOf,
} from "./policy.ts";
import type { DecisionLog } from "./ports/decision-log.ts";
import {
  AuthorizationUndecidedError,
  SessionServiceError,
} from "./service-errors.ts";

// Any store call means the refusal came too late.
const unreachable = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error("the store must not be reached");
    },
  },
) as never;

function services(authorization: AuthorizationPolicy) {
  const sessions = createSessionService({
    place: { observe: async () => {} },
    authorization,
    inputs: unreachable,
    controls: unreachable,
    reader: new Proxy(
      {},
      {
        get: (_target, name) =>
          name === "getReceipt"
            ? async () => null
            : () => {
                throw new Error("the store must not be reached");
              },
      },
    ) as never,
    catalog: unreachable,
    releases: unreachable,
    limits: unreachable,
  });
  const pending = createPendingRequestService({
    authorization,
    store: unreachable,
  });
  const interrupts = createInterruptService({
    authorization,
    store: unreachable,
  });
  const usage = createUsageService({
    authorization,
    reader: unreachable,
    limits: unreachable,
  });
  return { sessions, pending, interrupts, usage };
}

type Services = ReturnType<typeof services>;
const id = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const input = unreachable;

// Every service entry point with the action it needs. createSession is
// asked about the agent its release names, so it has its own test below.
const entryPoints: [
  string,
  AuthorizationAction,
  (s: Services, actor: Caller) => Promise<unknown>,
][] = [
  [
    "appendMessage",
    "session.submit",
    (s, actor) => s.sessions.appendMessage(actor, id, input),
  ],
  [
    "terminateSession",
    "session.control",
    // `input` answers every property; a justification would ride along.
    (s, actor) =>
      s.sessions.terminateSession(actor, id, {
        idempotencyKey: "key-1",
        body: input,
      }),
  ],
  [
    "pauseSession",
    "session.control",
    (s, actor) => s.sessions.pauseSession(actor, id, input),
  ],
  [
    "resumeSession",
    "session.control",
    (s, actor) => s.sessions.resumeSession(actor, id, input),
  ],
  [
    "decideRecovery",
    "session.recover",
    (s, actor) =>
      s.sessions.decideRecovery(actor, id, {
        idempotencyKey: "key-1",
        body: input,
      }),
  ],
  [
    "listSessions",
    "session.read",
    (s, actor) => s.sessions.listSessions(actor, input),
  ],
  [
    "getSession",
    "session.read",
    (s, actor) => s.sessions.getSession(actor, id),
  ],
  [
    "listTurns",
    "session.read",
    (s, actor) => s.sessions.listTurns(actor, id, input),
  ],
  ["getTurn", "session.read", (s, actor) => s.sessions.getTurn(actor, id, "1")],
  [
    "readEvents",
    "session.read",
    (s, actor) => s.sessions.readEvents(actor, id, input),
  ],
  [
    "getReceipt",
    "session.read",
    (s, actor) => s.sessions.getReceipt(actor, id),
  ],
  [
    "listPendingRequests",
    "session.read",
    (s, actor) => s.pending.listPendingRequests(actor, id),
  ],
  [
    "answer",
    "session.approve",
    (s, actor) => s.pending.answer(actor, id, input),
  ],
  [
    "interrupt",
    "session.control",
    (s, actor) => s.interrupts.interrupt(actor, id, input),
  ],
  [
    "getSessionUsage",
    "session.read",
    (s, actor) => s.usage.getSessionUsage(actor, id),
  ],
];

const policy = createAuthorizationPolicy();

function without(scope: SessionScope): SessionScope[] {
  return SESSION_SCOPE_VALUES.filter((held) => held !== scope);
}

describe("service entry points without HTTP", () => {
  test("createSession refuses a key from before workspaces, which names no agent, before any store", async () => {
    const legacy = callerFor(
      {
        kind: "api_key",
        id: KEY,
        owner_id: WORKSPACE_A,
        workspace_id: null,
        scopes: [...SESSION_SCOPE_VALUES],
      },
      { kind: "api" },
      "r",
    );
    const error = await services(policy)
      .sessions.createSession(legacy, {
        idempotencyKey: "k",
        body: { agent_release_id: "rel-1", message: "hi" },
      })
      .catch((e) => e);
    expect(error).toMatchObject({ code: "NOT_FOUND" });
  });

  for (const [name, action, call] of entryPoints) {
    const scope = ACTION_SCOPES[action] as SessionScope;
    test(`${name} is FORBIDDEN without ${scope}`, async () => {
      const error = await call(
        services(policy),
        testCaller(WORKSPACE_A, without(scope)),
      ).catch((e) => e);
      expect(error).toBeInstanceOf(SessionServiceError);
      expect(error).toMatchObject({
        code: "FORBIDDEN",
        message: `This principal does not hold ${scope}`,
      });
    });

    test(`${name} is NOT_FOUND for a caller holding another owner's partition`, async () => {
      const error = await call(services(policy), {
        ...testCaller(WORKSPACE_A),
        ownerId: WORKSPACE_B,
      }).catch((e) => e);
      expect(error).toMatchObject({ code: "NOT_FOUND" });
    });

    test(`${name} is FORBIDDEN when the decision throws`, async () => {
      const broken = createAuthorizationPolicy({
        identity: {
          reread: async () => {
            throw new Error("connection terminated");
          },
        },
      });
      const error = await call(services(broken), testCaller(WORKSPACE_A)).catch(
        (e) => e,
      );
      expect(error).toMatchObject({ code: "FORBIDDEN" });
    });
  }

  test("every entry point passes on a store it could not read as a retryable BACKEND_UNAVAILABLE", async () => {
    const down = Object.assign(new Error("connection terminated"), {
      code: "57P01",
    });
    const undecided = createAuthorizationPolicy({
      identity: {
        reread: async () => {
          throw down;
        },
      },
      storageUnavailable: (error) => error === down,
    });
    for (const [, , call] of entryPoints) {
      const error = await call(
        services(undecided),
        testCaller(WORKSPACE_A),
      ).catch((e) => e);
      expect(error).toBeInstanceOf(AuthorizationUndecidedError);
      expect(error).toMatchObject({
        code: "BACKEND_UNAVAILABLE",
        retry: { afterSeconds: 1 },
        cause: down,
      });
    }
  });

  test("a policy that rejects instead of deciding is a refusal", async () => {
    const rejecting: AuthorizationPolicy = {
      authorize: () => Promise.reject(new Error("boom")),
    };
    for (const [, , call] of entryPoints) {
      const error = await call(
        services(rejecting),
        testCaller(WORKSPACE_A),
      ).catch((e) => e);
      expect(error).toMatchObject({ code: "FORBIDDEN" });
    }
  });

  test("asks about the caller's subject, the action and a session in its partition", async () => {
    const asked: AuthorizationRequest[] = [];
    const recording: AuthorizationPolicy = {
      authorize: async (request) => {
        asked.push(request);
        return policy.authorize({ ...request, action: "workspace.manage" });
      },
    };
    const actor = testCaller(WORKSPACE_A);
    for (const [, , call] of entryPoints) {
      await call(services(recording), actor).catch(() => {});
    }
    expect(asked.map((request) => request.action)).toEqual(
      entryPoints.map(([, action]) => action),
    );
    for (const request of asked) {
      expect(request.subject).toBe(actor.subject);
      expect(request.request_id).toBe(actor.requestId);
      expect(request.resource).toMatchObject({
        kind: "session",
        owner_scope: WORKSPACE_A,
      });
    }
    expect(asked.filter((request) => request.resource.id === null).length).toBe(
      2,
    ); // listSessions, getReceipt
  });
});

const WORKSPACE_A = "019a0000-0000-7000-8000-0000000000a1";
const WORKSPACE_B = "019a0000-0000-7000-8000-0000000000b1";
const USER = "019a0000-0000-7000-8000-0000000000c1";
const INSTALLATION = "019a0000-0000-7000-8000-0000000000d1";
const SESSION = "019a0000-0000-7000-8000-0000000000e1";

const member: Principal = {
  kind: "user",
  id: USER,
  workspace_id: WORKSPACE_A,
  role: "member",
  scopes: without("sessions:recover"),
};

function request(
  caller: Caller,
  overrides: Partial<AuthorizationRequest> = {},
): AuthorizationRequest {
  return {
    subject: caller.subject,
    action: "session.read",
    resource: { kind: "session", id: SESSION, owner_scope: caller.ownerId },
    request_id: caller.requestId,
    ...overrides,
  };
}

async function decide(
  req: AuthorizationRequest,
  using: AuthorizationPolicy = policy,
) {
  const decision = await using.authorize(req);
  // Every decision, refusals included, is a well-formed contract value.
  return authorizationDecisionSchema.parse(decision);
}

describe("authorize", () => {
  const web = callerFor(member, { kind: "web" }, "req-1");

  test("allows what the role and the membership both hold", async () => {
    const decision = await decide(request(web));
    expect(decision).toMatchObject({
      outcome: "allow",
      reason_code: "ok",
      effective_scopes: without("sessions:recover"),
      policy_version: "m17",
    });
  });

  test("a resource in another workspace does not exist", async () => {
    const decision = await decide(
      request(web, {
        resource: { kind: "session", id: SESSION, owner_scope: WORKSPACE_B },
      }),
    );
    expect(decision).toMatchObject({
      outcome: "deny",
      reason_code: "not_found",
      effective_scopes: [],
    });
  });

  test("an autonomous run, with no person or key asking, is refused", async () => {
    const decision = await decide(
      request(web, {
        subject: { principal: null, surface: { kind: "api" } },
      }),
    );
    expect(decision).toMatchObject({
      outcome: "deny",
      reason_code: "no_requester",
    });
  });

  test("an installation with no person behind it is unlinked", async () => {
    const installation = callerFor(
      {
        kind: "installation",
        id: INSTALLATION,
        owner_id: "service-owner",
        workspace_id: WORKSPACE_A,
        scopes: ["sessions:read"],
      },
      {
        kind: "slack",
        channel_kind: "public_channel",
        slack_user_kind: "member",
        agent_id: "019a0000-0000-7000-8000-00000000b0c1",
      },
      "req-2",
    );
    expect(await decide(request(installation))).toMatchObject({
      outcome: "deny",
      reason_code: "unlinked",
    });
    expect(
      await decide(
        request(installation, {
          subject: { ...installation.subject, actor_user_id: USER },
        }),
      ),
    ).toMatchObject({ outcome: "deny", reason_code: "unlinked" });
  });

  test("slack speaks only through an installation that names the user's kind", async () => {
    const slack = callerFor(
      member,
      { kind: "slack", slack_user_kind: "member" },
      "req-3",
    );
    expect(await decide(request(slack))).toMatchObject({
      outcome: "deny",
      reason_code: "error",
    });
  });

  test("an agent acting for the requester has no ceiling to judge against yet", async () => {
    const decision = await decide(
      request(web, {
        subject: {
          ...web.subject,
          agent: {
            agent_id: "019a0000-0000-7000-8000-0000000000f1",
            release_id: "release-1",
          },
        },
      }),
    );
    expect(decision).toMatchObject({
      outcome: "deny",
      reason_code: "agent_ceiling",
    });
  });

  test("an action with no rule, or on a resource it cannot apply to, is an error", async () => {
    expect(
      await decide(
        request(web, {
          action: "memory.read",
          resource: {
            kind: "workspace",
            id: WORKSPACE_A,
            owner_scope: WORKSPACE_A,
          },
        }),
      ),
    ).toMatchObject({ outcome: "deny", reason_code: "error" });
    expect(
      await decide(
        request(web, {
          action: "session.recover",
          resource: {
            kind: "session_link",
            id: SESSION,
            owner_scope: WORKSPACE_A,
          },
        }),
      ),
    ).toMatchObject({ outcome: "deny", reason_code: "error" });
  });

  test("a malformed request is an error, not a throw", async () => {
    const decision = await decide({
      ...request(web),
      action: "sessions:read",
    } as unknown as AuthorizationRequest);
    expect(decision).toMatchObject({ outcome: "deny", reason_code: "error" });
  });

  test("an identity read that throws or fails is an error", async () => {
    const failing = (reread: IdentityReader["reread"]) =>
      createAuthorizationPolicy({ identity: { reread } });
    expect(
      await decide(
        request(web),
        failing(async () => {
          throw new Error("connection terminated");
        }),
      ),
    ).toMatchObject({ outcome: "deny", reason_code: "error" });
    expect(
      await decide(
        request(web),
        failing(() => Promise.reject(new Error("deadlock detected"))),
      ),
    ).toMatchObject({ outcome: "deny", reason_code: "error" });
  });

  test("the identity read decides, not the principal the request carried", async () => {
    const reads: unknown[] = [];
    const disabled = createAuthorizationPolicy({
      identity: {
        reread: async (subject) => {
          reads.push(subject.principal);
          return { status: "disabled" };
        },
      },
    });
    expect(await decide(request(web), disabled)).toMatchObject({
      outcome: "deny",
      reason_code: "disabled",
    });
    await decide(request(web), disabled);
    // Read again for each decision, never remembered.
    expect(reads).toEqual([member, member]);
  });

  test("each decision has its own id", async () => {
    const first = await decide(request(web));
    const second = await decide(request(web));
    expect(first.decision_id).not.toBe(second.decision_id);
  });
});

const OWNER_USER = "019a0000-0000-7000-8000-0000000000c2";
const KEY = "019a0000-0000-7000-8000-0000000000f1";

const owner: Principal = {
  kind: "user",
  id: OWNER_USER,
  workspace_id: WORKSPACE_A,
  role: "admin",
  scopes: [...SESSION_SCOPE_VALUES],
};

function workspaceKey(scopes: readonly SessionScope[]): Principal {
  return {
    kind: "api_key",
    id: KEY,
    owner_id: WORKSPACE_A,
    workspace_id: WORKSPACE_A,
    scopes: [...scopes],
  };
}

function personalKeyReader(
  role: "admin" | "member",
  status: "ok" | "disabled" = "ok",
): IdentityReader {
  return {
    reread: async (subject) =>
      status === "ok"
        ? {
            status: "ok",
            principal: subject.principal,
            keyCreator: { userId: USER, role },
          }
        : { status },
  };
}

const MANAGEMENT_ACTIONS: AuthorizationAction[] = [
  "workspace.manage",
  "member.manage",
  "api_key.manage",
  "api_key.manage_own",
  "agent.manage",
  "binding.manage",
];

function onWorkspace(
  caller: Caller,
  action: AuthorizationAction,
): AuthorizationRequest {
  return request(caller, {
    action,
    resource: { kind: "workspace", id: WORKSPACE_A, owner_scope: WORKSPACE_A },
  });
}

describe("management actions", () => {
  const ownerWeb = callerFor(owner, { kind: "web" }, "req-o");
  const memberWeb = callerFor(member, { kind: "web" }, "req-m");

  test("an owner takes every management action", async () => {
    for (const action of MANAGEMENT_ACTIONS) {
      expect(await decide(onWorkspace(ownerWeb, action))).toMatchObject({
        outcome: "allow",
        reason_code: "ok",
      });
    }
  });

  test("a member takes only its own key's, and is refused the rest for the role", async () => {
    for (const action of MANAGEMENT_ACTIONS) {
      expect(await decide(onWorkspace(memberWeb, action))).toMatchObject(
        action === "api_key.manage_own"
          ? { outcome: "allow", reason_code: "ok" }
          : { outcome: "deny", reason_code: "role" },
      );
    }
  });

  test("no key takes a management action or issues a key, whatever its scopes", async () => {
    const service = callerFor(
      workspaceKey(SESSION_SCOPE_VALUES),
      { kind: "api" },
      "req-k",
      { creatorId: null },
    );
    const personal = callerFor(
      workspaceKey(SESSION_SCOPE_VALUES),
      { kind: "api" },
      "req-p",
      { creatorId: USER },
    );
    for (const action of MANAGEMENT_ACTIONS) {
      expect(await decide(onWorkspace(service, action))).toMatchObject({
        outcome: "deny",
        reason_code: "role",
      });
      expect(
        await decide(
          onWorkspace(personal, action),
          createAuthorizationPolicy({ identity: personalKeyReader("admin") }),
        ),
      ).toMatchObject({ outcome: "deny", reason_code: "role" });
    }
  });

  test("another workspace's member or session is not found", async () => {
    expect(
      await decide(
        request(ownerWeb, {
          action: "member.manage",
          resource: { kind: "session", id: SESSION, owner_scope: WORKSPACE_B },
        }),
      ),
    ).toMatchObject({ outcome: "deny", reason_code: "not_found" });
  });

  test("a disabled owner is refused before the role is read", async () => {
    expect(
      await decide(
        onWorkspace(ownerWeb, "member.manage"),
        createAuthorizationPolicy({
          identity: { reread: async () => ({ status: "disabled" }) },
        }),
      ),
    ).toMatchObject({ outcome: "deny", reason_code: "disabled" });
  });
});

describe("personal and service keys", () => {
  const personal = callerFor(
    workspaceKey(SESSION_SCOPE_VALUES),
    { kind: "api" },
    "req-p",
    { creatorId: USER },
  );

  test("a personal key holds the narrower of its scopes and its creator's current role", async () => {
    const asMember = createAuthorizationPolicy({
      identity: personalKeyReader("member"),
    });
    expect(
      await decide(request(personal, { action: "session.recover" }), asMember),
    ).toMatchObject({
      outcome: "deny",
      reason_code: "role",
      effective_scopes: without("sessions:recover"),
    });
    expect(await decide(request(personal), asMember)).toMatchObject({
      outcome: "allow",
    });
    const asOwner = createAuthorizationPolicy({
      identity: personalKeyReader("admin"),
    });
    expect(
      await decide(request(personal, { action: "session.recover" }), asOwner),
    ).toMatchObject({ outcome: "allow" });
    const narrowKey = callerFor(
      workspaceKey(["sessions:read"]),
      { kind: "api" },
      "req-n",
      { creatorId: USER },
    );
    expect(
      await decide(request(narrowKey, { action: "session.submit" }), asOwner),
    ).toMatchObject({
      outcome: "deny",
      reason_code: "role",
      effective_scopes: ["sessions:read"],
    });
  });

  test("a personal key whose creator is disabled is refused; a service key is not", async () => {
    expect(
      await decide(
        request(personal),
        createAuthorizationPolicy({
          identity: personalKeyReader("admin", "disabled"),
        }),
      ),
    ).toMatchObject({ outcome: "deny", reason_code: "disabled" });
    const service = callerFor(
      workspaceKey(SESSION_SCOPE_VALUES),
      { kind: "api" },
      "req-s",
      { creatorId: null },
    );
    expect(
      await decide(request(service, { action: "session.recover" })),
    ).toMatchObject({
      outcome: "allow",
      effective_scopes: SESSION_SCOPE_VALUES,
    });
  });

  test("a subject naming a person the stored identity does not is an error", async () => {
    const claimed = {
      ...request(
        callerFor(workspaceKey(SESSION_SCOPE_VALUES), { kind: "api" }, "r"),
      ),
    };
    claimed.subject = { ...claimed.subject, actor_user_id: USER };
    expect(await decide(claimed)).toMatchObject({
      outcome: "deny",
      reason_code: "error",
    });
    const otherCreator = createAuthorizationPolicy({
      identity: {
        reread: async (subject) => ({
          status: "ok",
          principal: subject.principal,
          keyCreator: { userId: OWNER_USER, role: "admin" },
        }),
      },
    });
    expect(await decide(request(personal), otherCreator)).toMatchObject({
      outcome: "deny",
      reason_code: "error",
    });
  });
});

describe("naming a release", () => {
  const web = callerFor(member, { kind: "web" }, "req-release");

  test("a release is named only on a session about to start", async () => {
    const using = createAuthorizationPolicy();
    expect(
      await decide(
        request(web, {
          resource: {
            kind: "session",
            id: SESSION,
            owner_scope: web.ownerId,
            release_id: "rel-1",
          },
        }),
        using,
      ),
    ).toMatchObject({ reason_code: "error" });
    expect(
      await decide(
        request(web, {
          resource: {
            kind: "session",
            id: null,
            owner_scope: web.ownerId,
            release_id: "rel-1",
          },
        }),
        using,
      ),
    ).toMatchObject({ reason_code: "error" });
  });

  test("a start on a channel binding takes only a release of that agent", async () => {
    const agentId = "019a0000-0000-7000-8000-00000000b0c1";
    const onTeam = { ...noAgentAuthority, isInside: async () => true };
    const answer = async (owner: string | null | undefined) =>
      (
        await decide(
          request(web, {
            action: "session.submit",
            resource: {
              kind: "surface_binding",
              id: null,
              owner_scope: web.ownerId,
              agent_id: agentId,
              release_id: "rel-1",
            },
          }),
          createAuthorizationPolicy({
            agents:
              owner === undefined
                ? onTeam
                : { ...onTeam, agentOfRelease: async () => owner },
          }),
        )
      ).reason_code;

    expect(await answer(agentId.toUpperCase())).toBe("ok");
    expect(await answer("019a0000-0000-7000-8000-00000000b0c2")).toBe(
      "agent_ceiling",
    );
    expect(await answer(null)).toBe("agent_ceiling");
    expect(await answer(undefined)).toBe("error");
  });
});

describe("callerFor records who acts", () => {
  test("a cookie user is recorded as themselves in their workspace", () => {
    expect(callerFor(member, { kind: "web" }, "r").actor).toEqual({
      principal: { kind: "user", id: USER },
      userId: USER,
      workspaceId: WORKSPACE_A,
      apiKeyId: null,
      agentId: null,
      apiKeyIssuerId: null,
      apiKeyKind: null,
    });
  });

  test("an agent key's receipts name its agent; a cookie user's name none", () => {
    const agent = callerFor(
      workspaceKey(["sessions:write"]),
      { kind: "api" },
      "r",
      { creatorId: null, agentId: "agent-1" },
    );
    expect(receiptActorOf(agent)).toEqual({
      principal: { kind: "api_key", id: KEY },
      actor_user_id: null,
      agent_id: "agent-1",
    });
    const web = callerFor(member, { kind: "web" }, "r", {
      creatorId: null,
      agentId: "agent-1",
    });
    expect(receiptActorOf(web)?.agent_id).toBeNull();
  });

  test("a service key names no person, a personal key its creator", () => {
    const key = workspaceKey(["sessions:read"]);
    expect(
      callerFor(key, { kind: "api" }, "r", { creatorId: null }).actor,
    ).toEqual({
      principal: { kind: "api_key", id: KEY },
      userId: null,
      workspaceId: WORKSPACE_A,
      apiKeyId: KEY,
      agentId: null,
      apiKeyIssuerId: null,
      apiKeyKind: null,
    });
    const personal = callerFor(key, { kind: "api" }, "r", {
      creatorId: USER,
    });
    expect(personal.actor?.userId).toBe(USER);
    expect(personal.subject.actor_user_id).toBe(USER);
  });

  test("the key behind a decision names its issuer, an agent key's too (GA-8)", () => {
    const key = workspaceKey(["sessions:approve"]);
    const agent = callerFor(key, { kind: "api" }, "r", {
      creatorId: null,
      agentId: "agent-1",
      issuerId: USER,
    });
    expect(deciderKeyOf(agent)).toEqual({
      id: KEY,
      kind: "agent",
      issued_by_user_id: USER,
    });
    const personal = callerFor(key, { kind: "api" }, "r", {
      creatorId: USER,
      issuerId: USER,
    });
    expect(deciderKeyOf(personal)).toEqual({
      id: KEY,
      kind: "personal",
      issued_by_user_id: USER,
    });
    const operator = callerFor(key, { kind: "api" }, "r", {
      creatorId: null,
      issuerId: null,
      kind: "operator",
    });
    expect(deciderKeyOf(operator)).toEqual({
      id: KEY,
      kind: "operator",
      issued_by_user_id: null,
    });
    expect(deciderKeyOf(callerFor(member, { kind: "web" }, "r"))).toBeNull();
  });

  test("a principal without its stored key row names no key, even when its id is a UUID", () => {
    const unstored: Principal = {
      kind: "api_key",
      id: KEY,
      owner_id: KEY,
      workspace_id: null,
      scopes: [...SESSION_SCOPE_VALUES],
    };
    expect(
      callerFor(unstored, { kind: "api" }, "r").actor?.apiKeyId,
    ).toBeNull();
  });
});

describe("decision log", () => {
  const web = callerFor(member, { kind: "web" }, "req-log");

  function logged(fail = false) {
    const entries: Parameters<DecisionLog["record"]>[0][] = [];
    const decisions: DecisionLog = {
      async record(entry) {
        if (fail) throw new Error("audit store down");
        entries.push(entry);
      },
    };
    // SESSION is the member's own, so the member may answer it.
    const sessions = {
      visibleTo: async () => true,
      originOf: async () => ({ creatorUserId: USER, creatorApiKeyId: null }),
      cleanedUp: async () => null,
      hiddenByAdmin: async () => false,
    };
    return {
      entries,
      policy: createAuthorizationPolicy({ decisions, sessions }),
    };
  }

  test("keeps every refusal with the request that asked", async () => {
    const { entries, policy: using } = logged();
    const decision = await decide(
      request(web, { action: "session.recover" }),
      using,
    );
    expect(entries).toEqual([
      {
        request: request(web, { action: "session.recover" }),
        decision,
        ordinary: false,
      },
    ]);
    expect(entries[0]?.request.request_id).toBe("req-log");
  });

  test("keeps a plain read as an ordinary allow, and an approval as none", async () => {
    const { entries, policy: using } = logged();
    const read = await decide(request(web), using);
    expect(read.outcome).toBe("allow");
    expect(entries).toEqual([
      { request: request(web), decision: read, ordinary: true },
    ]);
    const approval = await decide(
      request(web, { action: "session.approve" }),
      using,
    );
    expect(approval.outcome).toBe("allow");
    expect(entries.slice(1)).toEqual([
      {
        request: request(web, { action: "session.approve" }),
        decision: approval,
        ordinary: false,
      },
    ]);
  });

  test("the ordinary allows are eight actions, and a reason or a Slack submit makes one no ordinary allow", () => {
    const allowed: AuthorizationDecision = {
      outcome: "allow",
      reason_code: "ok",
      effective_scopes: [],
      policy_version: "m17",
      decision_id: crypto.randomUUID(),
    };
    // Of the actions the policy can allow at all: one with no rule yet
    // (artifact.read) is refused whoever asks.
    const ordinary = AUTHORIZATION_ACTION_VALUES.filter(
      (action) =>
        judgedAction(action) && !mustRecord(request(web, { action }), allowed),
    );
    expect([...ordinary].sort()).toEqual([
      "agent.read",
      "agent.settings_read",
      "session.control",
      "session.read",
      "session.recover",
      "session.rename",
      "session.submit",
      "workspace.read",
    ]);
    for (const action of ordinary) {
      expect(
        mustRecord(request(web, { action }), { ...allowed, outcome: "deny" }),
      ).toBe(true);
      const reasoned = request(web, { action });
      expect(
        mustRecord(
          {
            ...reasoned,
            subject: { ...reasoned.subject, justification: "incident" },
          },
          allowed,
        ),
      ).toBe(true);
    }
  });

  test("on a request that only reads, a change's permission is an ordinary allow; a refusal, a reason and the reads named as such are kept", () => {
    const allowed: AuthorizationDecision = {
      outcome: "allow",
      reason_code: "ok",
      effective_scopes: [],
      policy_version: "m17",
      decision_id: crypto.randomUUID(),
    };
    const get = (action: AuthorizationAction, more = {}) => {
      const asked = request(web, { action });
      return {
        ...asked,
        subject: { ...asked.subject, read_only: true as const, ...more },
      };
    };
    const kept = AUTHORIZATION_ACTION_VALUES.filter(
      (action) => judgedAction(action) && mustRecord(get(action), allowed),
    );
    expect([...kept].sort()).toEqual([
      "agent.budget_read",
      "audit_log.read",
      "audit_target.list",
      "binding.reenable",
      "conversation.post",
      "conversation.view",
      "conversation_turn.read",
      "egress_access.read",
      "egress_denial.read",
      "egress_destination.read",
      "judgment.read",
      "launch_record.read",
      "session.admin_list",
      "session.approve",
      "session.audit_read",
      "session.share",
      "task.spawn",
      "usage.agent_read",
      "usage.installation_read",
      "usage.people_read",
    ]);
    for (const action of ["workspace.manage", "member.manage"] as const) {
      expect(mustRecord(get(action), allowed)).toBe(false);
      expect(mustRecord(request(web, { action }), allowed)).toBe(true);
      expect(mustRecord(get(action), { ...allowed, outcome: "deny" })).toBe(
        true,
      );
      expect(
        mustRecord(get(action, { justification: "incident" }), allowed),
      ).toBe(true);
    }
  });

  test("keeps every Slack input, and not a Slack read that was allowed", () => {
    const slack = callerFor(member, { kind: "slack" }, "req-slack");
    const allowed: AuthorizationDecision = {
      outcome: "allow",
      reason_code: "ok",
      effective_scopes: [],
      policy_version: "m17",
      decision_id: crypto.randomUUID(),
    };
    expect(
      mustRecord(request(slack, { action: "session.submit" }), allowed),
    ).toBe(true);
    expect(mustRecord(request(slack), allowed)).toBe(false);
    expect(
      mustRecord(request(web, { action: "session.submit" }), allowed),
    ).toBe(false);
  });

  test("every management action is kept when allowed", () => {
    for (const action of Object.keys(MANAGEMENT_ROLES)) {
      expect(RECORDED_ALLOW_ACTIONS.has(action as AuthorizationAction)).toBe(
        true,
      );
    }
  });

  test("records a Slack input the policy refuses", async () => {
    const { entries, policy: using } = logged();
    const slack = callerFor(member, { kind: "slack" }, "req-slack");
    await decide(request(slack, { action: "session.submit" }), using);
    expect(entries.map((entry) => entry.request.subject.surface.kind)).toEqual([
      "slack",
    ]);
  });

  test("an allow that cannot be kept is refused, a plain read too", async () => {
    const { policy: using } = logged(true);
    const approval = await decide(
      request(web, { action: "session.approve" }),
      using,
    );
    expect(approval).toMatchObject({ outcome: "deny", reason_code: "error" });
    // Nothing is read under an allow that is on no record.
    expect(await decide(request(web), using)).toMatchObject({
      outcome: "deny",
      reason_code: "error",
    });
  });

  test("a plain read whose row cannot be written while storage is down is undecided, not allowed", async () => {
    const down = new Error("terminating connection");
    const using = createAuthorizationPolicy({
      decisions: {
        async record() {
          throw down;
        },
      },
      sessions: {
        visibleTo: async () => true,
        originOf: async () => ({ creatorUserId: USER, creatorApiKeyId: null }),
        cleanedUp: async () => null,
        hiddenByAdmin: async () => false,
      },
      storageUnavailable: (error) => error === down,
    });
    await expect(decide(request(web), using)).rejects.toBeInstanceOf(
      AuthorizationUndecidedError,
    );
  });

  test("record: false keeps nothing of a plain read, allowed or refused", async () => {
    const { entries, policy: using } = logged();
    const offered = await using.authorize(request(web), { record: false });
    expect(offered.outcome).toBe("allow");
    const refused = await using.authorize(
      request(web, { action: "session.recover" }),
      { record: false },
    );
    expect(refused.outcome).toBe("deny");
    expect(entries).toEqual([]);
  });

  test('record: "deny" keeps no plain read that is still allowed, and the refusal it turns into', async () => {
    const entries: Parameters<DecisionLog["record"]>[0][] = [];
    let visible = true;
    const using = createAuthorizationPolicy({
      decisions: {
        async record(entry) {
          entries.push(entry);
        },
      },
      sessions: {
        visibleTo: async () => visible,
        originOf: async () => ({ creatorUserId: USER, creatorApiKeyId: null }),
        cleanedUp: async () => null,
        hiddenByAdmin: async () => false,
      },
    });
    const first = await using.authorize(request(web));
    const again = await using.authorize(request(web), { record: "deny" });
    expect([first.outcome, again.outcome]).toEqual(["allow", "allow"]);
    expect(entries.map((entry) => entry.decision)).toEqual([first]);
    visible = false;
    const since = await using.authorize(request(web), { record: "deny" });
    expect(since.outcome).toBe("deny");
    expect(entries.map((entry) => [entry.decision, entry.ordinary])).toEqual([
      [first, true],
      [since, false],
    ]);
  });

  test('record: "deny" keeps a refusal and leaves an allow to its store', async () => {
    const { entries, policy: using } = logged();
    const approval = await using.authorize(
      request(web, { action: "session.approve" }),
      { record: "deny" },
    );
    expect(approval.outcome).toBe("allow");
    expect(entries).toEqual([]);
    const refused = await using.authorize(
      request(web, { action: "session.recover" }),
      { record: "deny" },
    );
    expect(entries.map((entry) => entry.decision)).toEqual([refused]);
  });

  test("a refusal stays a refusal when it cannot be kept", async () => {
    const { policy: using } = logged(true);
    const decision = await decide(
      request(web, { action: "session.recover" }),
      using,
    );
    expect(decision).toMatchObject({ outcome: "deny", reason_code: "role" });
  });

  test("a malformed request is refused without a row", async () => {
    const { entries, policy: using } = logged();
    const decision = await decide(
      { ...request(web), request_id: "" } as AuthorizationRequest,
      using,
    );
    expect(decision.outcome).toBe("deny");
    expect(entries).toEqual([]);
  });

  test("records the decision it returns, id included", async () => {
    const { entries, policy: using } = logged();
    const decision = await decide(
      request(web, { action: "session.recover" }),
      using,
    );
    expect(entries[0]?.decision.decision_id).toBe(decision.decision_id);
  });
});

describe("access axes", () => {
  const web = callerFor(member, { kind: "web" }, "req-access");
  const SERVER = "019a0000-0000-7000-8000-0000000000f1";
  const turn = { session_id: SESSION, turn_id: 1 };
  const acts: AuthorizationRequest[] = [
    request(web, {
      action: "memory.read",
      resource: { kind: "memory", id: null, owner_scope: web.ownerId },
      access: { axis: "memory", scopes: ["session", "agent"], ...turn },
    }),
    request(web, {
      action: "memory.write",
      resource: { kind: "memory", id: null, owner_scope: web.ownerId },
      access: { axis: "memory", scopes: ["session"], ...turn },
    }),
    request(web, {
      action: "mcp.use",
      resource: { kind: "mcp_server", id: SERVER, owner_scope: web.ownerId },
      access: {
        axis: "mcp",
        server_id: SERVER,
        tool: "search",
        attempt_id: "att-1",
        ...turn,
      },
    }),
    request(web, {
      action: "delivery.send",
      access: { axis: "delivery", ...turn },
    }),
  ];

  function logged() {
    const entries: Parameters<DecisionLog["record"]>[0][] = [];
    const decisions: DecisionLog = {
      async record(entry) {
        entries.push(entry);
      },
    };
    return { entries, policy: createAuthorizationPolicy({ decisions }) };
  }

  test("an access act is refused by a policy assembled without its log", async () => {
    const unlogged = createAuthorizationPolicy();
    for (const act of acts) {
      for (const record of [undefined, "deny"] as const) {
        const decision = authorizationDecisionSchema.parse(
          await unlogged.authorize(act, record ? { record } : undefined),
        );
        expect(decision).toMatchObject({
          outcome: "deny",
          reason_code: "error",
        });
      }
    }
  });

  test("every axis is still refused, and the refusal is kept with its ask", async () => {
    for (const act of acts) {
      const { entries, policy: using } = logged();
      const decision = await decide(act, using);
      expect(decision).toMatchObject({ outcome: "deny", reason_code: "error" });
      expect(entries).toEqual([{ request: act, decision, ordinary: false }]);
    }
  });

  test("an allow on an access axis must be kept", () => {
    const allowed: AuthorizationDecision = {
      outcome: "allow",
      reason_code: "ok",
      effective_scopes: [],
      policy_version: "m16",
      decision_id: crypto.randomUUID(),
    };
    for (const act of acts) {
      expect(mustRecord(act, allowed)).toBe(true);
    }
    expect(mustRecord(request(web), allowed)).toBe(false);
  });

  test("what a screen asks with record: false leaves no row", async () => {
    const { entries, policy: screen } = logged();
    for (const act of acts) {
      await screen.authorize(act, { record: false });
    }
    expect(entries).toEqual([]);
  });
});

describe("authorize when its store cannot be read", () => {
  const down = Object.assign(new Error("connection terminated"), {
    code: "57P01",
  });
  const isDown = (error: unknown) => error === down;
  const web = callerFor(member, { kind: "web" }, "req-1");

  test("any other failure is still a refusal with reason error", async () => {
    const broken = createAuthorizationPolicy({
      identity: {
        reread: async () => {
          throw new Error("invalid input syntax for type uuid");
        },
      },
      storageUnavailable: isDown,
    });
    expect(await broken.authorize(request(web))).toMatchObject({
      outcome: "deny",
      reason_code: "error",
    });
  });

  test("without a classifier a store failure stays a refusal", async () => {
    const unclassified = createAuthorizationPolicy({
      identity: {
        reread: async () => {
          throw down;
        },
      },
    });
    expect(await unclassified.authorize(request(web))).toMatchObject({
      outcome: "deny",
      reason_code: "error",
    });
  });

  test("an allow whose record cannot be written is undecided; a refusal stands unrecorded", async () => {
    const failingLog: DecisionLog = {
      record: async () => {
        throw down;
      },
    } as unknown as DecisionLog;
    const recording = createAuthorizationPolicy({
      decisions: failingLog,
      storageUnavailable: isDown,
    });
    const allow = await recording
      .authorize(
        request(web, {
          subject: { ...web.subject, justification: "kept on the record" },
        }),
      )
      .catch((e) => e);
    expect(allow).toBeInstanceOf(AuthorizationUndecidedError);
    expect(
      await recording.authorize(
        request(callerFor(member, { kind: "web" }, "req-2"), {
          resource: {
            kind: "session",
            id: SESSION,
            owner_scope: WORKSPACE_B,
          },
        }),
      ),
    ).toMatchObject({ outcome: "deny" });
  });
});

describe("authorize, for any caller, action and store failure", () => {
  // Written out, not read from the contract: the scopes each role holds, the
  // scope each session action needs, and who takes each management action
  // (these roles, and the agent's managers where `agentAdmin`).
  const ALL: SessionScope[] = [
    "sessions:read",
    "sessions:write",
    "sessions:approve",
    "sessions:control",
    "sessions:recover",
  ];
  const CEILING: Record<"admin" | "member", SessionScope[]> = {
    admin: ALL,
    member: [
      "sessions:read",
      "sessions:write",
      "sessions:approve",
      "sessions:control",
    ],
  };
  const NEEDS: Partial<Record<AuthorizationAction, SessionScope>> = {
    "session.read": "sessions:read",
    "session.submit": "sessions:write",
    "session.approve": "sessions:approve",
    "session.control": "sessions:control",
    "session.recover": "sessions:recover",
  };
  const MANAGES: Partial<
    Record<
      AuthorizationAction,
      { roles: ("admin" | "member")[]; agentAdmin: boolean }
    >
  > = {
    "workspace.manage": { roles: ["admin"], agentAdmin: false },
    "member.manage": { roles: ["admin"], agentAdmin: false },
    "api_key.manage_own": { roles: ["admin", "member"], agentAdmin: false },
    "agent.manage": { roles: ["admin"], agentAdmin: true },
    "binding.manage": { roles: ["admin"], agentAdmin: true },
    "binding.approve": { roles: [], agentAdmin: true },
    "routine.manage": { roles: ["admin"], agentAdmin: true },
    "routine.resume": { roles: ["admin"], agentAdmin: true },
  };
  const ON_WORKSPACE = [
    "workspace.manage",
    "member.manage",
    "api_key.manage_own",
  ];
  const AGENT = "019a0000-0000-7000-8000-00000000a0a1";
  const CARD = "toolu_card_1";
  const SOMEONE_ELSE = "019a0000-0000-7000-8000-0000000000c9";

  type Asker = {
    kind: "user" | "service_key" | "personal_key";
    // The user's role, or a personal key's creator's.
    role: "admin" | "member";
    scopes: SessionScope[];
    agentAdmin: boolean;
    // Asked for the turn whose card is answered.
    requester: boolean;
  };
  const askerArb: fc.Arbitrary<Asker> = fc.record({
    kind: fc.constantFrom("user", "service_key", "personal_key"),
    role: fc.constantFrom("admin", "member"),
    scopes: fc.subarray(ALL),
    agentAdmin: fc.boolean(),
    requester: fc.boolean(),
  });
  const actionArb = fc.constantFrom(
    ...(Object.keys(NEEDS) as AuthorizationAction[]),
    ...(Object.keys(MANAGES) as AuthorizationAction[]),
  );
  const asker = (over: Partial<Asker>): Asker => ({
    kind: "user",
    role: "member",
    scopes: CEILING.member,
    agentAdmin: false,
    requester: false,
    ...over,
  });

  function ask(a: Asker, action: AuthorizationAction): AuthorizationRequest {
    const caller =
      a.kind === "user"
        ? callerFor(
            {
              kind: "user",
              id: USER,
              workspace_id: WORKSPACE_A,
              role: a.role,
              scopes: a.scopes,
            },
            { kind: "web" },
            "req-any",
          )
        : callerFor(workspaceKey(a.scopes), { kind: "api" }, "req-any", {
            creatorId: a.kind === "personal_key" ? USER : null,
          });
    const resource: AuthorizationRequest["resource"] =
      NEEDS[action] !== undefined
        ? {
            kind: "session",
            id: SESSION,
            owner_scope: WORKSPACE_A,
            ...(action === "session.approve" && { pending_request_id: CARD }),
          }
        : ON_WORKSPACE.includes(action)
          ? { kind: "workspace", id: WORKSPACE_A, owner_scope: WORKSPACE_A }
          : { kind: "agent", id: AGENT, owner_scope: WORKSPACE_A };
    return {
      subject: caller.subject,
      action,
      resource,
      request_id: caller.requestId,
    };
  }

  // The model: what the asker holds, and whether the action is theirs.
  function judged(
    a: Asker,
    action: AuthorizationAction,
  ): { allow: boolean; held: SessionScope[] } {
    const ceiling = CEILING[a.role];
    // A user's own scopes past their role: a subject the contract refuses.
    if (a.kind === "user" && !a.scopes.every((s) => ceiling.includes(s))) {
      return { allow: false, held: [] };
    }
    const held =
      a.kind === "service_key"
        ? a.scopes
        : a.scopes.filter((s) => ceiling.includes(s));
    const need = NEEDS[action];
    if (need !== undefined) {
      if (!held.includes(need)) return { allow: false, held };
      // A card in the console: its requester, a manager or the agent's manager,
      // and only a signed-in person.
      if (action === "session.approve") {
        return {
          allow:
            a.kind === "user" &&
            (a.requester || a.role === "admin" || a.agentAdmin),
          held,
        };
      }
      return { allow: true, held };
    }
    const manages = MANAGES[action];
    return {
      allow:
        a.kind === "user" &&
        manages !== undefined &&
        (manages.roles.includes(a.role) ||
          (manages.agentAdmin && a.agentAdmin)),
      held,
    };
  }

  const unavailable = Object.assign(new Error("connection terminated"), {
    code: "57P01",
  });
  const STORES = [
    "identity",
    "agentOf",
    "isAdmin",
    "usageOf",
    "visibleTo",
    "originOf",
    "cleanedUp",
    "hiddenByAdmin",
    "requestPlace",
    "record",
  ] as const;
  type Store = (typeof STORES)[number];

  function policyFor(a: Asker, failing: Store | null, classified: boolean) {
    const touched = new Set<Store>();
    async function read<T>(store: Store, value: T): Promise<T> {
      touched.add(store);
      if (store === failing) throw unavailable;
      return value;
    }
    const at: RequestPlace = {
      workspaceId: WORKSPACE_A,
      agentId: AGENT,
      place: "console",
      requesterUserId: a.requester ? USER : SOMEONE_ELSE,
      channels: [],
    };
    const policy = createAuthorizationPolicy({
      identity: {
        reread: (subject) =>
          read<IdentityReading>(
            "identity",
            a.kind === "personal_key"
              ? {
                  status: "ok",
                  principal: subject.principal,
                  keyCreator: { userId: USER, role: a.role },
                }
              : { status: "ok", principal: subject.principal },
          ),
      },
      agents: {
        agentOf: () => read("agentOf", AGENT),
        isAdmin: () => read("isAdmin", a.agentAdmin),
        usageOf: () =>
          read("usageOf", {
            allowed: true,
            basis: "public",
            teamId: null,
          } as const),
      },
      sessions: {
        visibleTo: () => read("visibleTo", true),
        originOf: () =>
          read("originOf", {
            creatorUserId: SOMEONE_ELSE,
            creatorApiKeyId: null,
          }),
        cleanedUp: () => read("cleanedUp", null),
        hiddenByAdmin: () => read("hiddenByAdmin", false),
        requestPlace: () => read("requestPlace", at),
      },
      decisions: { record: () => read("record", undefined) },
      ...(classified && {
        storageUnavailable: (error: unknown) => error === unavailable,
      }),
    });
    return { policy, touched };
  }

  test("allows exactly what the role's ceiling, the held scopes and the action's roles all allow, and a key never answers a card", async () => {
    type Input = [
      asker: Asker,
      action: AuthorizationAction,
      // Written out for an example.
      expected: { outcome: "allow" | "deny"; reason_code: string } | undefined,
    ];
    await assertProperty(
      fc.asyncProperty(
        askerArb,
        actionArb,
        fc.constant<Input[2]>(undefined),
        async (a, action, expected) => {
          const want = judged(a, action);
          if (expected !== undefined) {
            expect(want.allow ? "allow" : "deny").toBe(expected.outcome);
          }
          const decision = await decide(
            ask(a, action),
            policyFor(a, null, true).policy,
          );
          expect(decision.outcome).toBe(want.allow ? "allow" : "deny");
          if (expected !== undefined) expect(decision).toMatchObject(expected);
          if (decision.outcome === "allow") {
            expect([...decision.effective_scopes].sort()).toEqual(
              [...want.held].sort(),
            );
          }
        },
      ),
      {
        examples: [
          // The role is a ceiling the membership's scopes cannot pass: a
          // hand-built subject the contract rejects.
          [
            asker({ scopes: ALL }),
            "session.recover",
            { outcome: "deny", reason_code: "error" },
          ],
          // A member is refused recovery for their role.
          [
            asker({}),
            "session.recover",
            { outcome: "deny", reason_code: "role" },
          ],
          [asker({}), "session.read", { outcome: "allow", reason_code: "ok" }],
          // An API key holds exactly its scopes.
          [
            asker({ kind: "service_key", scopes: ["sessions:read"] }),
            "session.read",
            { outcome: "allow", reason_code: "ok" },
          ],
          [
            asker({ kind: "service_key", scopes: ["sessions:read"] }),
            "session.submit",
            { outcome: "deny", reason_code: "role" },
          ],
          // A personal key holds no more than its creator's role.
          [
            asker({ kind: "personal_key", scopes: ALL }),
            "session.recover",
            { outcome: "deny", reason_code: "role" },
          ],
          // No key answers a card, whatever its scopes and creator.
          [
            asker({ kind: "personal_key", role: "admin", scopes: ALL }),
            "session.approve",
            { outcome: "deny", reason_code: "role" },
          ],
          [
            asker({ role: "admin", scopes: ALL }),
            "session.approve",
            { outcome: "allow", reason_code: "ok" },
          ],
          // Only the agent's managers approve a binding, a workspace owner
          // included only as one.
          [
            asker({ role: "admin", scopes: ALL }),
            "binding.approve",
            { outcome: "deny", reason_code: "role" },
          ],
          [
            asker({ agentAdmin: true }),
            "binding.approve",
            { outcome: "allow", reason_code: "ok" },
          ],
        ],
      },
    );
  });

  test("a store it cannot read never ends in an allow: with the classifier it throws undecided, without it refuses, and a store it never reached changes nothing", async () => {
    type Input = [
      asker: Asker,
      action: AuthorizationAction,
      failing: Store,
      classified: boolean,
      // Written out for an example.
      expected: "undecided" | "deny" | undefined,
    ];
    await assertProperty(
      fc.asyncProperty(
        askerArb,
        actionArb,
        fc.constantFrom(...STORES),
        fc.boolean(),
        fc.constant<Input[4]>(undefined),
        async (a, action, failing, classified, expected) => {
          const healthy = await decide(
            ask(a, action),
            policyFor(a, null, classified).policy,
          );
          const { policy: broken, touched } = policyFor(a, failing, classified);
          const got = await broken.authorize(ask(a, action)).then(
            (decision) => authorizationDecisionSchema.parse(decision),
            (error: unknown) => error,
          );
          if (!touched.has(failing)) {
            expect(expected).toBeUndefined();
            expect(got).toMatchObject({
              outcome: healthy.outcome,
              reason_code: healthy.reason_code,
              effective_scopes: healthy.effective_scopes,
            });
            return;
          }
          // A refusal stands unrecorded.
          if (failing === "record" && healthy.outcome === "deny") {
            expect(expected).not.toBe("undecided");
            expect(got).toMatchObject({
              outcome: "deny",
              reason_code: healthy.reason_code,
            });
            return;
          }
          if (classified) {
            expect(expected).not.toBe("deny");
            expect(got).toBeInstanceOf(AuthorizationUndecidedError);
            expect((got as AuthorizationUndecidedError).cause).toBe(
              unavailable,
            );
          } else {
            expect(expected).not.toBe("undecided");
            expect(got).toMatchObject({
              outcome: "deny",
              reason_code: "error",
            });
          }
        },
      ),
      {
        examples: [
          // The identity read fails: undecided, never an allow.
          [asker({}), "session.read", "identity", true, "undecided"],
          [asker({}), "session.read", "identity", false, "deny"],
          // An allow whose record cannot be written is undecided.
          [
            asker({ role: "admin", scopes: ALL }),
            "session.approve",
            "record",
            true,
            "undecided",
          ],
          [
            asker({ role: "admin", scopes: ALL }),
            "session.approve",
            "record",
            false,
            "deny",
          ],
          [
            asker({ agentAdmin: true }),
            "binding.approve",
            "isAdmin",
            true,
            "undecided",
          ],
        ],
      },
    );
  });
});

describe("callers that turned a failed check into less, when the store cannot be read", () => {
  const undecided = () => new AuthorizationUndecidedError(new Error("down"));
  const allowDecision: AuthorizationDecision = {
    outcome: "allow",
    reason_code: "ok",
    effective_scopes: [...SESSION_SCOPE_VALUES],
    policy_version: "m17",
    decision_id: "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2e",
  };

  test("the pending list passes on an undecided answer check instead of listing nothing answerable", async () => {
    const pending = createPendingRequestService({
      authorization: {
        authorize: async (_request, options) => {
          if (options?.record === false) throw undecided();
          return allowDecision;
        },
      },
      store: { listOpen: async () => [] } as never,
    });
    const error = await pending
      .listPendingRequests(testCaller(WORKSPACE_A), id)
      .catch((e) => e);
    expect(error).toBeInstanceOf(AuthorizationUndecidedError);
  });

  test("a start hidden from someone outside the agent passes on undecided before it writes", async () => {
    const actor = callerFor(member, { kind: "web" }, "req-hidden");
    const error = await services({
      usageOfRelease: async () => ({
        agentId: "019a0000-0000-7000-8000-0000000000aa",
        relation: "outside" as const,
      }),
      authorize: async () => {
        throw undecided();
      },
    })
      .sessions.createSession(actor, {
        idempotencyKey: "k",
        body: { agent_release_id: "rel-1", message: "hi" },
      })
      .catch((e) => e);
    expect(error).toBeInstanceOf(AuthorizationUndecidedError);
  });
});
