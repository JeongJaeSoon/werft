import { describe, expect, test } from "bun:test";
import type {
  AuthorizationAction,
  AuthorizationRequest,
  AuthorizationSubject,
  Principal,
} from "@werft-ai/contracts";
import type {
  PrivateChannelPlace,
  SessionViewer,
} from "../sessions/ports/session-share-store.ts";
import {
  type AgentAuthority,
  createAuthorizationPolicy,
  type IdentityReader,
  type SessionAccess,
} from "./policy.ts";

// A routine's run asks as its installation with the routine's id and no
// person: the routine read again is what lets its agent act, and it acts as
// that agent alone.

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const OTHER_AGENT = crypto.randomUUID();
const ROUTINE = crypto.randomUUID();
const RELEASE = crypto.randomUUID();
const OTHER_RELEASE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const OTHER_SESSION = crypto.randomUUID();
const USER = crypto.randomUUID();

const INSTALLATION: Principal = {
  kind: "installation",
  id: crypto.randomUUID(),
  owner_id: WORKSPACE,
  workspace_id: WORKSPACE,
  scopes: ["sessions:read", "sessions:write"],
};

type Surface = AuthorizationSubject["surface"];

const run = (
  surface: Partial<Surface> = {},
  named: Partial<AuthorizationSubject> = {},
): AuthorizationSubject => ({
  principal: INSTALLATION,
  surface: {
    kind: "slack",
    agent_id: AGENT,
    channel_id: "C0A1",
    routine_id: ROUTINE,
    ceiling: { actions: ["session.submit"], disclosure: "summary" },
    ...surface,
  },
  ...named,
});

const agents: AgentAuthority = {
  agentOf: async (_workspaceId, resource) =>
    resource.id === SESSION
      ? AGENT
      : resource.id === OTHER_SESSION
        ? OTHER_AGENT
        : null,
  isAdmin: async () => false,
};

/** A policy whose reader answers `reading`, and every subject it was asked. */
function policyReading(reading: Awaited<ReturnType<IdentityReader["reread"]>>) {
  const read: AuthorizationSubject[] = [];
  const policy = createAuthorizationPolicy({
    identity: {
      reread: async (subject) => {
        read.push(subject);
        return reading;
      },
    },
    agents,
    credentials: { unboundRefs: async () => [] },
  });
  return { policy, read };
}

// As the database reader answers a routine that is on and its agent's.
const on = () =>
  policyReading({ status: "ok", principal: INSTALLATION, keyAgentId: AGENT });

const start = (agentId: string, releaseId: string) => ({
  kind: "session" as const,
  id: null,
  agent_id: agentId,
  release_id: releaseId,
  owner_scope: WORKSPACE,
});
const session = (id: string) => ({
  kind: "session" as const,
  id,
  owner_scope: WORKSPACE,
});

async function reason(
  { policy }: ReturnType<typeof policyReading>,
  subject: AuthorizationSubject,
  resource: AuthorizationRequest["resource"],
  action: AuthorizationAction = "session.submit",
) {
  const decision = await policy.authorize({
    subject,
    action,
    resource,
    request_id: crypto.randomUUID(),
  });
  return decision.reason_code;
}

describe("a routine's run", () => {
  test("starts a session of its routine's agent, and adds a turn to one", async () => {
    const policy = on();
    expect(await reason(policy, run(), start(AGENT, RELEASE))).toBe("ok");
    expect(await reason(policy, run(), session(SESSION))).toBe("ok");
    expect(policy.read.map((subject) => subject.surface.routine_id)).toEqual([
      ROUTINE,
      ROUTINE,
    ]);
  });

  test("reaches no other agent's start and no other agent's session", async () => {
    const policy = on();
    expect(await reason(policy, run(), start(OTHER_AGENT, OTHER_RELEASE))).toBe(
      "agent_ceiling",
    );
    expect(await reason(policy, run(), session(OTHER_SESSION))).toBe(
      "agent_ceiling",
    );
  });

  test.each([
    ["a person", {}, { actor_user_id: USER }],
    [
      "a linked account",
      {},
      { linked_account: { id: crypto.randomUUID(), revision: 1 } },
    ],
    ["an allowed bot", { slack_bot_user_id: "U0BOT" }, {}],
    ["a person's kind to Slack", { slack_user_kind: "member" }, {}],
  ] as const)(
    "that also names %s is an error, and its routine is not read",
    async (_what, surface, named) => {
      const policy = on();
      expect(
        await reason(policy, run(surface, named), start(AGENT, RELEASE)),
      ).toBe("error");
      expect(policy.read).toEqual([]);
    },
  );

  test("with no routine and no person's kind is the error it was", async () => {
    const policy = on();
    const { routine_id: _dropped, ...surface } = run().surface;
    expect(
      await reason(
        policy,
        { principal: INSTALLATION, surface },
        start(AGENT, RELEASE),
      ),
    ).toBe("error");
    expect(policy.read).toEqual([]);
  });

  test("whose routine is not read as on and its agent's is unlinked", async () => {
    const gone = policyReading({ status: "unlinked" });
    expect(await reason(gone, run(), start(AGENT, RELEASE))).toBe("unlinked");
    expect(await reason(gone, run(), session(SESSION))).toBe("unlinked");
  });

  test("read as another agent's than the one its app speaks for is unlinked", async () => {
    const others = policyReading({
      status: "ok",
      principal: INSTALLATION,
      keyAgentId: OTHER_AGENT,
    });
    expect(await reason(others, run(), start(AGENT, RELEASE))).toBe("unlinked");
    expect(await reason(others, run(), start(OTHER_AGENT, OTHER_RELEASE))).toBe(
      "unlinked",
    );
  });

  test("is held to its channel's ceiling and its installation's scopes", async () => {
    const policy = on();
    expect(
      await reason(
        policy,
        run({ ceiling: { actions: [], disclosure: "summary" } }),
        start(AGENT, RELEASE),
      ),
    ).toBe("surface_ceiling");
    expect(
      await reason(
        policy,
        { ...run(), principal: { ...INSTALLATION, scopes: ["sessions:read"] } },
        start(AGENT, RELEASE),
      ),
    ).toBe("surface_ceiling");
  });

  test("manages nothing: no routine, no agent setting", async () => {
    const policy = on();
    const agent = { kind: "agent" as const, id: AGENT, owner_scope: WORKSPACE };
    expect(await reason(policy, run(), agent, "routine.manage")).toBe("role");
    expect(await reason(policy, run(), agent, "agent.manage")).toBe("role");
  });
});

// A private channel's session is its members'. A routine's run is no member:
// it passes the door of the channel its routine posts in, as the routine's
// agent, and no other door. The channel is the routine row's, as the reader
// read it, not what the run's subject says of itself.
describe("a routine's run at a private channel's door", () => {
  const CONVERSATION = crypto.randomUUID();
  const DOOR: PrivateChannelPlace = {
    conversationId: CONVERSATION,
    agentId: AGENT,
    channelId: "C0A1",
  };

  /** A policy over one session behind `door`, and who its door was asked for. */
  function behind(
    reading: Awaited<ReturnType<IdentityReader["reread"]>>,
    door: PrivateChannelPlace = DOOR,
  ) {
    const viewers: SessionViewer[] = [];
    const sessions: SessionAccess = {
      // As sessionVisibleTo has it: behind the door, the channel alone.
      async visibleTo(_ownerId, _sessionId, viewer) {
        viewers.push(viewer);
        return (
          viewer.apiKeyId === null &&
          (viewer.privateChannels ?? []).includes(CONVERSATION)
        );
      },
      async originOf() {
        return { creatorUserId: USER, creatorApiKeyId: null };
      },
      async privateChannels() {
        return [door];
      },
      cleanedUp: async () => null,
    };
    const policy = createAuthorizationPolicy({
      identity: { reread: async () => reading },
      agents,
      credentials: { unboundRefs: async () => [] },
      sessions,
    });
    return { policy, read: [] as AuthorizationSubject[], viewers };
  }

  const routineOf = (channelId: string) =>
    ({
      status: "ok",
      principal: INSTALLATION,
      keyAgentId: AGENT,
      routineChannelId: channelId,
    }) as const;

  test("of a routine of that channel, for that agent, passes: it adds its turn", async () => {
    const policy = behind(routineOf("C0A1"));
    expect(await reason(policy, run(), session(SESSION))).toBe("ok");
    expect(policy.viewers.map((viewer) => viewer.privateChannels)).toEqual([
      [CONVERSATION],
    ]);
  });

  test("of a routine of another channel does not pass: the session is not found", async () => {
    const policy = behind(routineOf("C0B2"));
    expect(await reason(policy, run(), session(SESSION))).toBe("not_found");
    expect(policy.viewers.map((viewer) => viewer.privateChannels)).toEqual([
      [],
    ]);
  });

  test("of a routine in that channel passes no door of another agent's conversation there", async () => {
    const policy = behind(routineOf("C0A1"), {
      ...DOOR,
      agentId: OTHER_AGENT,
    });
    expect(await reason(policy, run(), session(SESSION))).toBe("not_found");
  });

  test("the routine's row names the channel, not the run's subject: a subject that names the door's channel for a routine of another does not pass, and one that names another for a routine of that channel does", async () => {
    expect(
      await reason(
        behind(routineOf("C0B2")),
        run({ channel_id: "C0A1" }),
        session(SESSION),
      ),
    ).toBe("not_found");
    expect(
      await reason(
        behind(routineOf("C0A1")),
        run({ channel_id: "C0B2" }),
        session(SESSION),
      ),
    ).toBe("ok");
  });

  test("an allowed bot, which is no routine's run, does not pass, though it speaks in that channel for that agent", async () => {
    const { routine_id: _dropped, ...surface } = run().surface;
    const policy = behind({
      status: "ok",
      principal: INSTALLATION,
      keyAgentId: AGENT,
    });
    expect(
      await reason(
        policy,
        {
          principal: INSTALLATION,
          surface: {
            ...surface,
            slack_user_kind: "member",
            slack_bot_user_id: "U0BOT",
          },
        },
        session(SESSION),
      ),
    ).toBe("not_found");
    expect(policy.viewers.map((viewer) => viewer.privateChannels)).toEqual([
      [],
    ]);
  });

  test("a channel whose kind no binding knows is held private, and its door is passed the same way", async () => {
    const unknown = { ...DOOR, kindUnknown: true as const };
    expect(
      await reason(behind(routineOf("C0A1"), unknown), run(), session(SESSION)),
    ).toBe("ok");
    expect(
      await reason(behind(routineOf("C0B2"), unknown), run(), session(SESSION)),
    ).toBe("not_found");
  });

  test("a read across sessions passes no door: the routine's run is let in to one session at a time", async () => {
    const { policy } = behind(routineOf("C0A1"));
    expect(await policy.privateChannelsOf?.(run(), WORKSPACE)).toEqual({
      conversationIds: [],
      pending: false,
      pendingConversationIds: [],
    });
  });
});
