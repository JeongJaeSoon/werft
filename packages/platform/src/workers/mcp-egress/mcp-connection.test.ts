import { describe, expect, test } from "bun:test";
import { parseUserId } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import {
  createMcpConnections,
  type SessionToolsGate,
} from "../../access-control/index.ts";
import type {
  McpPlace,
  McpPlaceChannel,
} from "../../access-control/ports/mcp-connection-facts.ts";
import type { WorkspaceMcpSubject } from "../../extensions/index.ts";
import { openTools } from "../../testing/session-tools.ts";
import type {
  WorkspaceMcpCallRecord,
  WorkspaceMcpEgressStore,
  WorkspaceMcpSessionState,
} from "../ports/workspace-mcp-egress.ts";
import type { McpEgressRequest } from "./mcp-egress.ts";
import { recordWorkspaceMcpServerRefusal } from "./mcp-server-refusal.ts";
import { createWorkspaceMcpEgress } from "./workspace-mcp-egress.ts";

// Whose connection a session's MCP calls go out on: the agent's own where its
// answers stay with those it may be used for, else the workspace's.

const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const fenced = { sessionId: "sess-1", attemptId: "att-1" };
const search = {
  server: "docs",
  rpc: { method: "tools/call", tool: "search" },
  regrant: false,
  registeredUpstream: true,
};

const channel = (over: Partial<McpPlaceChannel> = {}): McpPlaceChannel => ({
  installationId: INSTALL,
  channelId: "C0ON",
  agentAccount: "on",
  ...over,
});
const inChannels = (...channels: McpPlaceChannel[]): McpPlace => ({
  kind: "channels",
  channels,
});

const state: WorkspaceMcpSessionState = {
  ownerId: "owner-a",
  workspaceId: "ws-1",
  agentId: AGENT,
  releaseId: "rel-1",
  serverId: crypto.randomUUID(),
  available: true,
  url: "https://docs.example.test/mcp",
  connection: { state: "active", generation: 3 },
  authKind: "oauth",
  agentConnection: {
    state: "active",
    generation: 8,
    authKind: "bearer",
    tools: ["mcp__docs__search"],
    toolBlocks: {},
  },
  personConnection: null,
  place: inChannels(channel()),
  askedBy: "user",
  network: null,
  tools: ["mcp__docs__search"],
  toolBlocks: {},
  turnId: "7",
  requesterSlackKind: null,
  attemptRequesters: "inside",
  actor: null,
  routine: null,
  answersIn: ["public_channel"],
};

type Guests = "absent" | "present" | "unknown";

function world(
  over: Partial<WorkspaceMcpSessionState> = {},
  guests: Record<string, Guests> | null = { C0ON: "absent" },
  pauseFails = false,
  tools: SessionToolsGate = openTools,
) {
  const now = { ...state, ...over };
  const calls: WorkspaceMcpCallRecord[] = [];
  const refusals: Parameters<WorkspaceMcpEgressStore["recordRefusal"]>[0][] =
    [];
  const asked: string[] = [];
  const paused: Array<{ installationId: string; channelId: string }> = [];
  const pauseErrors: unknown[] = [];
  const subjects: WorkspaceMcpSubject[] = [];
  const store: WorkspaceMcpEgressStore = {
    sessionState: async () => ({ ...now }),
    async recordRefusal(record) {
      refusals.push(record);
      return record.id;
    },
    async noteTools() {},
    async recordCall(record) {
      calls.push(record);
      return "recorded";
    },
  };
  const connections = createMcpConnections({
    facts: store,
    tools,
    ...(guests === null
      ? {}
      : {
          agentAccount: {
            async guestsIn(_ws: string, _agent: string, channelId: string) {
              asked.push(channelId);
              return guests[channelId] ?? "unknown";
            },
            async pause(of: { installationId: string; channelId: string }) {
              if (pauseFails) throw new Error("db down");
              paused.push(of);
            },
          },
        }),
    onPauseError: (error: unknown) => pauseErrors.push(error),
    credentialFor: async (_ws, _server, subject) => {
      subjects.push(subject);
      return { kind: "bearer", token: `sent-for-${subject.kind}` };
    },
  });
  const decide = createWorkspaceMcpEgress({ store, connections });
  /** The account the exchange goes out on, or why it was refused. */
  const goesOutOn = async (request: typeof search = search) => {
    const decision = await decide(fenced, request);
    if (decision?.kind !== "granted") {
      return decision?.kind === "refused" ? decision.code : decision;
    }
    return decision.upstream.headers[0]?.[1]?.replace("Bearer sent-for-", "");
  };
  return {
    now,
    store,
    connections,
    calls,
    refusals,
    asked,
    paused,
    pauseErrors,
    subjects,
    decide,
    goesOutOn,
  };
}

describe("whose connection a workspace MCP call goes out on", () => {
  test("a channel that is on uses the agent's own, whoever asked, and the receipt names it and how it signs in", async () => {
    const askers: Array<Partial<WorkspaceMcpSessionState>> = [
      // A person in the managing team, one outside it, a key, a routine.
      { requesterSlackKind: "member" },
      {
        actor: {
          principal: { kind: "user", id: "outside-the-team" },
          actor_user_id: "outside-the-team",
          agent_id: AGENT,
        },
      },
      { requesterSlackKind: null },
      { askedBy: "routine" },
    ];
    for (const asker of askers) {
      const at = world(asker);
      expect(await at.goesOutOn()).toBe("agent");
      expect(at.subjects).toEqual([{ kind: "agent", agentId: AGENT as never }]);
      expect(at.calls[0]?.result).toMatchObject({
        connection_owner: "agent",
        connection_auth_kind: "bearer",
        connection_generation: 8,
      });
    }
  });

  test("a channel that is off uses the workspace's, asks about no guest, and says so in the receipt", async () => {
    const at = world({
      place: inChannels(channel({ agentAccount: "off" })),
    });
    expect(await at.goesOutOn()).toBe("workspace");
    expect(at.asked).toEqual([]);
    expect(at.calls[0]?.result).toMatchObject({
      connection_owner: "workspace",
      connection_auth_kind: "oauth",
      connection_generation: 3,
    });
  });

  test("a channel another organization shares uses the workspace's, never the agent's own or the asker's", async () => {
    const personConnection = {
      userId: parseUserId(crypto.randomUUID()),
      generation: 8,
      authKind: "bearer",
      tools: ["mcp__docs__search"],
      toolBlocks: {},
    } as const;
    const place = { kind: "personal", insideAgent: true } as const;
    for (const over of [{}, { personConnection, place }]) {
      const at = world(over as never, undefined, false, async () => ({
        refused: null,
        shared: true,
      }));
      expect(await at.goesOutOn()).toBe("workspace");
      expect(at.calls[0]?.result.connection_owner).toBe("workspace");
    }
  });

  test("a switch turned off changes the very next call", async () => {
    const at = world();
    expect(await at.goesOutOn()).toBe("agent");
    at.now.place = inChannels(channel({ agentAccount: "off" }));
    expect(await at.goesOutOn()).toBe("workspace");
    at.now.place = inChannels(channel());
    expect(await at.goesOutOn()).toBe("agent");
  });

  test("a switch turned off refuses the very next call where only the agent is connected", async () => {
    const at = world({ connection: { state: "none", generation: 0 } });
    expect(await at.goesOutOn()).toBe("agent");
    at.now.place = inChannels(channel({ agentAccount: "off" }));
    expect(await at.goesOutOn()).toBe("CREDENTIAL_UNBOUND");
    expect(at.calls).toHaveLength(1);
  });

  test("a session answering in several channels uses the agent's own only when each is on", async () => {
    const both = (agentAccount: "on" | "off") =>
      inChannels(channel(), channel({ channelId: "C0TWO", agentAccount }));
    const guests = { C0ON: "absent", C0TWO: "absent" } as const;
    expect(await world({ place: both("on") }, guests).goesOutOn()).toBe(
      "agent",
    );
    expect(await world({ place: both("off") }, guests).goesOutOn()).toBe(
      "workspace",
    );
    expect(
      await world(
        { place: both("on") },
        { ...guests, C0TWO: "present" },
      ).goesOutOn(),
    ).toBe("workspace");
    expect(await world({ place: inChannels() }).goesOutOn()).toBe("workspace");
  });

  test("a guest in the channel moves the call to the workspace's and pauses the channel, the event that told of the guest lost or not", async () => {
    const at = world({}, { C0ON: "present" });
    expect(await at.goesOutOn()).toBe("workspace");
    expect(at.paused).toEqual([{ installationId: INSTALL, channelId: "C0ON" }]);
    expect(at.calls[0]?.result.connection_owner).toBe("workspace");
  });

  test("a pause that cannot be written still leaves the agent's own unused", async () => {
    const at = world({}, { C0ON: "present" }, true);
    expect(await at.goesOutOn()).toBe("workspace");
    expect(at.pauseErrors).toHaveLength(1);
  });

  test("guests that are not known, or cannot be asked about, use the workspace's and pause nothing", async () => {
    const unknown = world({}, { C0ON: "unknown" });
    expect(await unknown.goesOutOn()).toBe("workspace");
    expect(unknown.paused).toEqual([]);
    expect(await world({}, null).goesOutOn()).toBe("workspace");
  });

  test("a paused channel uses the workspace's though its guests have left", async () => {
    const at = world({
      place: inChannels(channel({ agentAccount: "paused" })),
    });
    expect(await at.goesOutOn()).toBe("workspace");
  });

  test("outside a channel: the team's web sessions and a person's own use the agent's, wider ones the workspace's", async () => {
    for (const [place, account] of [
      [{ kind: "team_web", insideAgent: true }, "agent"],
      [{ kind: "team_web", insideAgent: false }, "workspace"],
      [{ kind: "personal", insideAgent: true }, "agent"],
      [{ kind: "personal", insideAgent: false }, "workspace"],
      [{ kind: "wide_web" }, "workspace"],
    ] as const) {
      const at = world({ place });
      expect([place, await at.goesOutOn()]).toEqual([place, account]);
      expect(at.asked).toEqual([]);
    }
  });

  test("the person's own goes first where only they see the answer, needs no other's, and is the receipt's", async () => {
    const userId = parseUserId(crypto.randomUUID());
    const personConnection = {
      userId,
      generation: 5,
      authKind: "oauth" as const,
      tools: state.tools,
      toolBlocks: {},
    };
    for (const over of [
      {},
      { agentConnection: null },
      {
        agentConnection: null,
        connection: { state: "none" as const, generation: 0 },
      },
    ]) {
      const place = { kind: "personal", insideAgent: false } as const;
      const at = world({ personConnection, place, ...over });
      expect(await at.goesOutOn()).toBe("user");
      expect(at.subjects).toEqual([{ kind: "user", userId }]);
      expect(at.calls[0]?.result).toMatchObject({
        connection_owner: "user",
        connection_user_id: userId,
        connection_auth_kind: "oauth",
        connection_generation: 5,
      });
    }
    const personal = { kind: "personal", insideAgent: true } as const;
    for (const [place, askedBy, account] of [
      [inChannels(channel()), "user", "agent"],
      [{ kind: "team_web", insideAgent: true }, "user", "agent"],
      [{ kind: "wide_web" }, "user", "workspace"],
      [inChannels(channel()), "routine", "agent"],
      [personal, "routine", "agent"],
      [personal, "api_key", "agent"],
    ] as const) {
      const at = world({ personConnection, place, askedBy });
      expect(await at.goesOutOn()).toBe(account);
      expect(at.calls[0]?.result.connection_user_id).toBeUndefined();
    }
  });

  test("the receipt keeps that the person's own was not used: always while it is to be signed in to, and with none connected only for a write on the agent's", async () => {
    const place = { kind: "personal", insideAgent: true } as const;
    const kept = async (
      ownAccountUnused: NonNullable<
        WorkspaceMcpSessionState["ownAccountUnused"]
      > | null,
      over: Partial<WorkspaceMcpSessionState> = {},
    ) => {
      const at = world({ place, ownAccountUnused, ...over });
      await at.goesOutOn();
      return at.calls[0]?.result.own_account_unused;
    };
    const writes = state.tools.map((tool) => tool.split("__").at(-1) ?? "");
    const none = (tools: string[]) => ({
      reason: "not_connected" as const,
      writes: tools,
    });
    const onWorkspace = { agentConnection: null };
    expect([
      await kept({ reason: "sign_in_again" }),
      await kept({ reason: "sign_in_again" }, onWorkspace),
      await kept(none(writes)),
      await kept(none(writes), onWorkspace),
      await kept(none([])),
      await kept(null),
    ]).toEqual([
      "sign_in_again",
      "sign_in_again",
      "not_connected",
      undefined,
      undefined,
      undefined,
    ]);
  });

  test("a tool is judged on the list of the account the call uses, and one that account is not listed is refused with that said", async () => {
    const own = { ...state.agentConnection, tools: [], unlisted: state.tools };
    const agentLacks = { agentConnection: own as never };
    const at = world(agentLacks);
    expect(await at.goesOutOn()).toBe("FORBIDDEN");
    expect(at.subjects).toEqual([]);
    expect(at.refusals[0]).toMatchObject({
      message: expect.stringContaining("to the account this call uses"),
      result: { reason: "tool_not_allowed", tool: "search" },
    });
    // Off, the channel's calls are the workspace's, which is listed it.
    const place = inChannels(channel({ agentAccount: "off" }));
    expect(await world({ ...agentLacks, place }).goesOutOn()).toBe("workspace");
    const workspaceLacks = { tools: [], unlisted: state.tools };
    expect(await world(workspaceLacks).goesOutOn()).toBe("agent");
    expect(await world({ ...workspaceLacks, place }).goesOutOn()).toBe(
      "FORBIDDEN",
    );
  });

  test("an agent with no connection of its own uses the workspace's, and with neither the call is refused", async () => {
    const none = { agentConnection: null };
    const at = world(none);
    expect(await at.goesOutOn()).toBe("workspace");
    expect(at.asked).toEqual([]);
    const neither = world({
      ...none,
      connection: { state: "none", generation: 0 },
    });
    expect(await neither.goesOutOn()).toBe("CREDENTIAL_UNBOUND");
    expect(neither.refusals[0]?.result.reason).toBe("credential_unavailable");
    // The agent's own needs none of the workspace's.
    expect(
      await world({ connection: { state: "none", generation: 0 } }).goesOutOn(),
    ).toBe("agent");
  });

  test("an agent's connection to sign in again refuses the call, never moves it to the workspace's", async () => {
    const at = world({
      agentConnection: {
        state: "needs_reauth",
        generation: 9,
        authKind: "oauth",
        tools: state.tools,
        toolBlocks: {},
      },
    });
    expect(await at.decide(fenced, search)).toMatchObject({
      code: "CREDENTIAL_UNBOUND",
      reasonCode: "agent_account_needs_reauth",
    });
    expect(at.subjects).toEqual([]);
    expect(at.refusals[0]).toMatchObject({
      message: expect.stringContaining("by a manager of the agent"),
      result: {
        reason: "oauth_needs_reauth",
        connection_owner: "agent",
        connection_auth_kind: "oauth",
        connection_generation: 9,
      },
    });
  });

  test("the person's own gone in the middle of a turn, with no other to use, is refused without a word of whose it was", async () => {
    const at = world({
      place: { kind: "personal", insideAgent: false },
      personConnection: {
        userId: parseUserId(crypto.randomUUID()),
        generation: 5,
        authKind: "oauth",
        tools: state.tools,
        toolBlocks: {},
      },
      agentConnection: null,
      connection: { state: "none", generation: 0 },
    });
    expect(await at.goesOutOn()).toBe("user");

    at.now.personConnection = null;
    const refused = await at.decide(fenced, search);

    expect(refused).toMatchObject({
      kind: "refused",
      reasonCode: "credential_unavailable",
    });
    // The agent is told what it is told whenever no account can be used.
    const { agent, receiptId, ...said } = refused as Extract<
      typeof refused,
      { kind: "refused" }
    >;
    expect(agent).toEqual(
      agentError("MCP_ACCOUNT_UNAVAILABLE", { id: receiptId }),
    );
    expect(JSON.stringify(said)).not.toMatch(/person|user|own/i);
    expect(at.calls).toHaveLength(1);
  });

  test("work refused for who asked or for its channel reaches no server on either account", async () => {
    for (const [over, tools] of [
      [{ requesterSlackKind: "guest" }],
      [{ requesterSlackKind: "member", attemptRequesters: "outside" }],
      [{ attemptRequesters: "none" }],
      [{}, async () => ({ refused: "shared_tools_channel_off" })],
    ] as Array<[Partial<WorkspaceMcpSessionState>, SessionToolsGate?]>) {
      const at = world(over, undefined, false, tools);
      expect(await at.goesOutOn()).toBe("CREDENTIAL_UNBOUND");
      expect(at.subjects).toEqual([]);
      expect(at.asked).toEqual([]);
    }
  });

  test("a server's session begun on one account is refused on another's, unrecorded, until one is begun on that", async () => {
    const at = world({ connection: { state: "active", generation: 8 } });
    const ask = (over: Partial<McpEgressRequest> = {}) =>
      at.decide(fenced, { ...search, ...over });
    const begun = async () => {
      const decision = await ask({
        rpc: { method: "initialize", tool: null },
      });
      if (decision?.kind !== "granted") throw new Error("not granted");
      return decision.upstream.account ?? "";
    };
    const moved = { kind: "refused", reasonCode: "mcp_session_moved" };
    const agents = await begun();
    expect(agents).toMatch(/^[0-9a-f]{16}$/);
    const own = {
      userId: parseUserId(crypto.randomUUID()),
      generation: 8,
      authKind: "bearer",
      tools: ["mcp__docs__search"],
      toolBlocks: {},
    } as const;
    const agentConnection = at.now.agentConnection;
    const personal = { kind: "personal", insideAgent: true } as const;
    let before = agents;
    for (const change of [
      { place: inChannels(channel({ agentAccount: "off" })) },
      { place: personal, personConnection: own },
      {
        personConnection: { ...own, userId: parseUserId(crypto.randomUUID()) },
      },
      // The same person's, signed in to again.
      { personConnection: { ...own, generation: 9 } },
      { place: inChannels(channel()), personConnection: null },
      {
        agentConnection: agentConnection && {
          ...agentConnection,
          generation: 9,
        },
      },
    ] satisfies Array<Partial<WorkspaceMcpSessionState>>) {
      Object.assign(at.now, change);
      const recorded = at.calls.length;
      expect(await ask({ sessionAccount: before })).toMatchObject(moved);
      // What only listens on the old account's session is cut, too; a call
      // already under way there ends on it.
      const listening = {
        sessionAccount: before,
        regrant: true,
        rpc: { method: null, tool: null },
      };
      expect(await ask(listening)).toMatchObject(moved);
      expect(
        await ask({ sessionAccount: before, regrant: true }),
      ).toMatchObject({ kind: "granted" });
      expect([at.calls.length, at.refusals]).toEqual([recorded, []]);

      const now = await begun();
      expect(now).not.toBe(before);
      expect(await ask({ sessionAccount: now })).toMatchObject({
        kind: "granted",
        upstream: { account: now },
      });
      expect(at.calls).toHaveLength(recorded + 1);
      before = now;
    }
    // One from before the mark is of no known account.
    expect(await ask({ sessionAccount: "none" })).toMatchObject(moved);
  });

  test("a server's own 401 or 403 is a receipt on the agent's connection, and the next call goes on the same one", async () => {
    for (const status of [401, 403] as const) {
      const at = world();
      expect(await at.goesOutOn()).toBe("agent");
      await recordWorkspaceMcpServerRefusal(at, fenced, {
        server: "docs",
        method: "tools/call",
        tool: "search",
        status,
      });
      expect(at.refusals[0]?.result).toMatchObject({
        upstream_status: status,
        connection_owner: "agent",
        connection_auth_kind: "bearer",
        connection_generation: 8,
      });
      expect(await at.goesOutOn()).toBe("agent");
      expect(at.calls.map((call) => call.result.connection_owner)).toEqual([
        "agent",
        "agent",
      ]);
    }
  });
});
