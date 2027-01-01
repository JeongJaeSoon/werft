import { describe, expect, test } from "bun:test";
import { GOOGLE_DRIVE_MCP } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import {
  createMcpConnections,
  type SharedToolsRefusal,
} from "../../access-control/index.ts";
import {
  MCP_TOOL_METHODS,
  WorkspaceMcpRemoteError,
} from "../../extensions/index.ts";
import type { WorkspaceMcpCredential } from "../../extensions/ports/workspace-mcp-store.ts";
import { openTools } from "../../testing/session-tools.ts";
import type { McpRefusalCap } from "../ports/mcp-egress.ts";
import type {
  WorkspaceMcpCallRecord,
  WorkspaceMcpEgressStore,
  WorkspaceMcpRefusalRecord,
  WorkspaceMcpSessionState,
} from "../ports/workspace-mcp-egress.ts";
import type {
  PrivateUpstreamGate,
  PublicUpstreamGate,
} from "../private-upstream.ts";
import type { DocumentGate } from "./document-places.ts";
import { createWorkspaceMcpEgress } from "./workspace-mcp-egress.ts";

const SERVER_ID = "6f9a2d4e-1b3c-4d5e-8f70-123456789abc";
const state: WorkspaceMcpSessionState = {
  ownerId: "owner-a",
  workspaceId: "ws-1",
  agentId: "agent-1",
  releaseId: "rel-1",
  serverId: SERVER_ID,
  available: true,
  url: "https://docs.example.test/mcp",
  connection: { state: "active", generation: 3 },
  authKind: "bearer",
  agentConnection: null,
  personConnection: null,
  place: null,
  askedBy: null,
  askedFromOutside: null,
  network: null,
  tools: ["mcp__docs__search"],
  toolBlocks: {},
  turnId: "7",
  requesterSlackKind: null,
  attemptRequesters: "inside",
  actor: null,
  routine: null,
  answersIn: ["web"],
};
const fenced = { sessionId: "sess-1", attemptId: "att-1" };
const call = (tool: string | null, method: string | null = "tools/call") => ({
  server: "docs",
  rpc: { method, tool },
  regrant: false,
  registeredUpstream: true,
});

function egress(
  current: Partial<WorkspaceMcpSessionState> | null = {},
  options: {
    credential?: WorkspaceMcpCredential | null;
    failRecord?: boolean;
    // The connection moved before the call's receipt was written.
    moved?: boolean;
    // The attempt was fenced out before the call's receipt was written.
    fenced?: boolean;
    failCall?: boolean;
    gate?: PrivateUpstreamGate;
    publicGate?: PublicUpstreamGate;
    credentialError?: unknown;
    // The turn already holds its cap of refusal receipts.
    full?: boolean;
    // Why the session's channels keep it from connected tools.
    toolsRefused?: SharedToolsRefusal;
    documents?: DocumentGate;
  } = {},
) {
  const recorded: Parameters<WorkspaceMcpEgressStore["recordRefusal"]>[0][] =
    [];
  const caps: McpRefusalCap[] = [];
  const calls: WorkspaceMcpCallRecord[] = [];
  const asked: Array<{ server: string }> = [];
  const credentialCalls: Array<[string, string]> = [];
  const store: WorkspaceMcpEgressStore = {
    async sessionState(input) {
      asked.push({ server: input.server });
      return current === null ? null : { ...state, ...current };
    },
    async recordRefusal(record, cap) {
      if (options.failRecord) throw new Error("db down");
      if (cap !== undefined) caps.push(cap);
      if (options.full && cap !== undefined) {
        recorded.push(cap.summary);
        return cap.summary.id;
      }
      recorded.push(record);
      return record.id;
    },
    async noteTools() {},
    async recordCall(record) {
      if (options.failCall) throw new Error("db down");
      if (options.fenced) return "fenced";
      if (options.moved) return "reconnected";
      calls.push(record);
      return "recorded";
    },
  };
  const errors: unknown[] = [];
  const connections = createMcpConnections({
    facts: store,
    tools:
      options.toolsRefused === undefined
        ? openTools
        : async () => ({ refused: options.toolsRefused as SharedToolsRefusal }),
    credentialFor: async (workspaceId, serverId) => {
      credentialCalls.push([workspaceId, serverId]);
      if (options.credentialError !== undefined) throw options.credentialError;
      return options.credential === undefined
        ? { kind: "bearer", token: "example-static-value" }
        : options.credential;
    },
  });
  const decide = createWorkspaceMcpEgress({
    store,
    connections,
    ...(options.documents && { documents: options.documents }),
    ...(options.gate === undefined ? {} : { privateUpstream: options.gate }),
    ...(options.publicGate === undefined
      ? {}
      : { publicUpstream: options.publicGate }),
    onReceiptError: (error) => errors.push(error),
  });
  return {
    decide,
    recorded,
    caps,
    calls,
    asked,
    credentialCalls,
    errors,
  };
}

describe("createWorkspaceMcpEgress", () => {
  test("a route the snapshot does not name is left to the other decisions", async () => {
    const { decide, recorded, credentialCalls } = egress(null);
    expect(await decide(fenced, call("search"))).toBeNull();
    expect(recorded).toEqual([]);
    expect(credentialCalls).toEqual([]);
  });

  test("grants a stored tool and the handshake with the row's URL and the stored credential", async () => {
    const { decide, recorded, calls, credentialCalls } = egress();
    for (const request of [
      call("search"),
      call(null, "initialize"),
      call(null, "ping"),
      call(null, "tools/list"),
      call(null, "notifications/initialized"),
      call(null, null),
    ]) {
      expect(await decide(fenced, request)).toEqual({
        kind: "granted",
        upstream: {
          url: "https://docs.example.test/mcp",
          account: expect.any(String),
          target: "/mcp",
          headers: [["authorization", "Bearer example-static-value"]],
          allow: "public_https",
        },
      });
    }
    expect(recorded).toEqual([]);
    expect(credentialCalls[0]).toEqual(["ws-1", SERVER_ID]);
    // Only the tool call is a call on the server's account.
    expect(calls).toEqual([
      {
        id: expect.any(String),
        ownerId: "owner-a",
        sessionId: "sess-1",
        turnId: "7",
        actor: null,
        result: {
          attempt_id: "att-1",
          agent_id: "agent-1",
          release_id: "rel-1",
          server_id: "docs",
          workspace_server_id: SERVER_ID,
          connection_generation: 3,
          connection_owner: "workspace",
          connection_auth_kind: "bearer",
          tool: "search",
          place: ["web"],
        },
      },
    ]);
  });

  test("a call that makes a file in Google Drive goes out only where the gate lets it, and is told why not", async () => {
    const google = {
      url: GOOGLE_DRIVE_MCP.url,
      tools: ["create_file", "copy_file", "update_doc"].map(
        (tool) => `mcp__docs__${tool}`,
      ),
    };
    const asked: unknown[] = [];
    const documents = async (at: unknown, folder: string | null) => {
      asked.push([at, folder]);
      return folder === "f1" ? null : "it is not the folder";
    };
    const made = (tool: string, toolFolder?: string | null) => ({
      ...call(tool),
      ...(toolFolder === undefined ? {} : { toolFolder }),
    });
    for (const tool of ["create_file", "copy_file"]) {
      const { decide, recorded, calls, credentialCalls } = egress(google, {
        documents,
      });
      expect(await decide(fenced, made(tool, "f1"))).toMatchObject({
        kind: "granted",
      });
      expect(calls).toHaveLength(1);
      for (const folder of ["f2", null]) {
        expect(await decide(fenced, made(tool, folder))).toMatchObject({
          kind: "refused",
          code: "FORBIDDEN",
          agent: {
            code: "mcp_file_not_sent",
            message: "Werft did not send this call: it is not the folder.",
          },
        });
      }
      // One from before it says which folder is refused, and says so.
      expect(await decide(fenced, made(tool))).toMatchObject({
        kind: "refused",
      });
      expect(recorded.map(({ result }) => result.reason)).toEqual([
        "document_place",
        "document_place",
        "egress_proxy_outdated",
      ]);
      expect([calls.length, credentialCalls.length]).toEqual([1, 1]);
      expect(
        await decide(fenced, { ...made(tool, "f2"), regrant: true }),
      ).toMatchObject({ kind: "granted" });
    }
    expect(asked).toHaveLength(6);
    expect(asked[0]).toEqual([fenced, "f1"]);

    const edit = egress(google, { documents });
    expect(await edit.decide(fenced, made("update_doc"))).toMatchObject({
      kind: "granted",
    });
    const elsewhere = egress({ tools: google.tools }, { documents });
    expect(await elsewhere.decide(fenced, made("create_file"))).toMatchObject({
      kind: "granted",
    });
    expect(asked).toHaveLength(6);
    const unwired = egress(google);
    expect(
      await unwired.decide(fenced, made("create_file", "f1")),
    ).toMatchObject({ kind: "refused" });
  });

  test("a part goes to its own address on the one credential, judged there; a part the registered address has not is refused", async () => {
    const judged: string[] = [];
    const publicGate = {
      judge: async (url: string) => {
        judged.push(url);
        return "public" as const;
      },
    } as PublicUpstreamGate;
    const { decide, recorded, credentialCalls } = egress(
      { url: GOOGLE_DRIVE_MCP.url, network: "public" },
      { publicGate },
    );
    for (const [part, url] of [
      [undefined, GOOGLE_DRIVE_MCP.url],
      ...Object.entries(GOOGLE_DRIVE_MCP.parts),
    ] as const) {
      expect(await decide(fenced, { ...call("search"), part })).toMatchObject({
        kind: "granted",
        upstream: { url, target: "/mcp/v1" },
      });
    }
    expect(judged).toEqual([
      GOOGLE_DRIVE_MCP.url,
      ...Object.values(GOOGLE_DRIVE_MCP.parts),
    ]);
    expect(credentialCalls).toHaveLength(4);
    expect(
      await decide(fenced, { ...call("search"), part: "calendar" }),
    ).toMatchObject({ kind: "refused", code: "CREDENTIAL_UNBOUND" });

    const other = egress();
    expect(
      await other.decide(fenced, { ...call("search"), part: "docs" }),
    ).toMatchObject({ kind: "refused", code: "CREDENTIAL_UNBOUND" });
    expect(other.credentialCalls).toEqual([]);
    expect([...recorded, ...other.recorded].map((r) => r.result)).toEqual([
      expect.objectContaining({ reason: "workspace_server_unavailable" }),
      expect.objectContaining({ reason: "workspace_server_unavailable" }),
    ]);
  });

  test("a call asked about again is recorded again under the same exchange, an equal call under its own", async () => {
    const [lost, other] = [crypto.randomUUID(), crypto.randomUUID()];
    const { decide, calls } = egress();
    for (const exchangeId of [lost, lost, other]) {
      await decide(fenced, { ...call("search"), exchangeId });
    }
    expect(calls.map((sent) => sent.result.exchange_id)).toEqual([
      lost,
      lost,
      other,
    ]);
    expect(new Set(calls.map((sent) => sent.id)).size).toBe(3);
  });

  test("a call in a turn someone had run again names them, and where its answer goes", async () => {
    const user = crypto.randomUUID();
    const recoveredBy = {
      principal: { kind: "user" as const, id: user },
      actor_user_id: user,
      agent_id: null,
    };
    const { decide, calls } = egress({ answersIn: ["dm"], recoveredBy });
    await decide(fenced, call("search"));
    expect(calls).toEqual([
      expect.objectContaining({
        result: expect.objectContaining({
          place: ["dm"],
          recovered_by: recoveredBy,
        }),
      }),
    ]);
  });

  test("a routine's turn names its routine and run on the call and on each refusal, under the same receipt ids", async () => {
    const routine = {
      routine_id: crypto.randomUUID(),
      routine_run_id: crypto.randomUUID(),
    };
    const sent = egress({ routine });
    await sent.decide(fenced, call("search"));
    expect(sent.calls[0]?.result).toMatchObject(routine);

    // A refusal by the server's setting, then one by its tool rules.
    for (const [current, tool] of [
      [{ available: false }, "search"],
      [{}, "delete"],
    ] as const) {
      const named = egress({ ...current, routine });
      const unnamed = egress(current);
      await named.decide(fenced, call(tool));
      await unnamed.decide(fenced, call(tool));
      expect(named.recorded[0]?.result).toMatchObject(routine);
      expect(unnamed.recorded[0]?.result).not.toHaveProperty("routine_id");
      expect(named.recorded[0]?.id).toBe(unnamed.recorded[0]?.id as string);
    }

    const past = egress({ routine }, { full: true });
    await past.decide(fenced, call("delete"));
    expect(past.recorded[0]?.result).toMatchObject({
      ...routine,
      reason: "more_refusals",
    });
  });

  test("the registered path and query go upstream as they are", async () => {
    const { decide } = egress({
      url: "https://docs.example.test/mcp/?tenant=a",
    });
    const decision = await decide(fenced, call("search"));
    expect(decision?.kind === "granted" && decision.upstream.url).toBe(
      "https://docs.example.test/mcp/",
    );
    expect(decision?.kind === "granted" && decision.upstream.target).toBe(
      "/mcp/?tenant=a",
    );
  });

  test("a reconnect before the call's receipt refuses the call with credential_unavailable", async () => {
    const { decide, recorded, calls } = egress({}, { moved: true });
    const decision = await decide(fenced, call("search"));
    expect(decision?.kind === "refused" && decision.code).toBe(
      "CREDENTIAL_UNBOUND",
    );
    expect(calls).toEqual([]);
    expect(recorded.map((record) => record.result.reason)).toEqual([
      "credential_unavailable",
    ]);
  });

  test("a call whose attempt was fenced out before its receipt is refused as no longer the session's, with nothing written", async () => {
    const { decide, recorded, calls } = egress({}, { fenced: true });
    expect(await decide(fenced, call("search"))).toEqual({
      kind: "refused",
      status: 403,
      code: "FORBIDDEN",
      message: "The attempt this token belongs to no longer owns its session",
      agent: agentError("STALE_EPOCH"),
    });
    expect(calls).toEqual([]);
    expect(recorded).toEqual([]);
  });

  test("a call whose receipt cannot be written is not sent", async () => {
    const { decide } = egress({}, { failCall: true });
    await expect(decide(fenced, call("search"))).rejects.toThrow("db down");
  });

  test("an exchange under way asking again is not a second call", async () => {
    const { decide, calls } = egress();
    const decision = await decide(fenced, { ...call("search"), regrant: true });
    expect(decision?.kind).toBe("granted");
    expect(calls).toEqual([]);
  });

  test("an OAuth connection sends its access token", async () => {
    const { decide } = egress(
      {},
      {
        credential: {
          kind: "oauth",
          expiresAt: null,
          hasRefreshToken: false,
          accessToken: "example-access-value",
        },
      },
    );
    const decision = await decide(fenced, call("search"));
    expect(decision?.kind === "granted" && decision.upstream.headers).toEqual([
      ["authorization", "Bearer example-access-value"],
    ]);
  });

  test("a server that takes no credential is granted with no Authorization, its call still recorded", async () => {
    const { decide, calls } = egress({}, { credential: { kind: "none" } });
    for (const request of [call(null, "initialize"), call("search")]) {
      const decision = await decide(fenced, request);
      expect(decision?.kind === "granted" && decision.upstream).toEqual({
        url: "https://docs.example.test/mcp",
        account: expect.any(String),
        target: "/mcp",
        headers: [],
        allow: "public_https",
      });
    }
    expect(calls.map((record) => record.result.tool)).toEqual(["search"]);
  });

  test("a tool outside the current list, or a method outside the allowlist, is refused FORBIDDEN with one receipt per refusal of the turn", async () => {
    const { decide, recorded, credentialCalls } = egress();
    const requests = [
      call("delete_everything"),
      call(null),
      call(null, "resources/read"),
      call(null, "prompts/get"),
    ];
    const messages = [
      "The workspace does not allow this MCP tool",
      "The workspace does not allow this MCP tool",
      "JSON-RPC method resources/read is not routed",
      "JSON-RPC method prompts/get is not routed",
    ];
    // An agent looping on the same refused call in one turn.
    for (let round = 0; round < 3; round++) {
      for (const [i, request] of requests.entries()) {
        const decision = await decide(fenced, request);
        expect(decision?.kind === "refused" && decision).toMatchObject({
          code: "FORBIDDEN",
          message: messages[i],
          receiptId: expect.any(String),
        });
      }
    }
    expect(new Set(recorded.map((record) => record.id)).size).toBe(4);
    expect(recorded.slice(0, 4).map((record) => record.result)).toEqual([
      {
        attempt_id: "att-1",
        agent_id: "agent-1",
        release_id: "rel-1",
        server_id: "docs",
        reason: "tool_not_allowed",
        tool: "delete_everything",
      },
      ...(
        ["tool_not_allowed", "method_not_routed", "method_not_routed"] as const
      ).map((reason) => ({
        attempt_id: "att-1",
        agent_id: "agent-1",
        release_id: "rel-1",
        server_id: "docs",
        reason,
      })),
    ]);
    expect(recorded.every((record) => record.code === "FORBIDDEN")).toBe(true);
    expect(credentialCalls).toEqual([]);
  });

  test("a tool the tool rules block now is refused as tool_not_allowed, and the receipt names who blocks it", async () => {
    const { decide, recorded, credentialCalls } = egress({
      tools: ["mcp__docs__search"],
      toolBlocks: {
        mcp__docs__close_issue: "server_default",
        mcp__docs__drop: "agent",
      },
    });
    for (const tool of ["close_issue", "drop"]) {
      const decision = await decide(fenced, call(tool));
      expect(decision?.kind === "refused" && decision).toMatchObject({
        code: "FORBIDDEN",
        message: "The workspace does not allow this MCP tool",
      });
    }
    expect(recorded.map((record) => record.result)).toEqual([
      {
        attempt_id: "att-1",
        agent_id: "agent-1",
        release_id: "rel-1",
        server_id: "docs",
        reason: "tool_not_allowed",
        tool: "close_issue",
        blocked_by: "server_default",
      },
      {
        attempt_id: "att-1",
        agent_id: "agent-1",
        release_id: "rel-1",
        server_id: "docs",
        reason: "tool_not_allowed",
        tool: "drop",
        blocked_by: "agent",
      },
    ]);
    expect(credentialCalls).toEqual([]);
  });

  test("a tool of the same name on another server is not this server's", async () => {
    const { decide } = egress({ tools: ["mcp__docs_x__search"] });
    expect((await decide(fenced, call("search")))?.kind).toBe("refused");
  });

  const refusals: Array<
    [string, Partial<WorkspaceMcpSessionState>, string, number | null]
  > = [
    [
      "the server turned off",
      { available: false },
      "workspace_server_unavailable",
      3,
    ],
    [
      "the server row gone",
      { available: false, url: null, connection: null },
      "workspace_server_unavailable",
      null,
    ],
    [
      "a connection that needs reauth",
      { connection: { state: "needs_reauth", generation: 4 } },
      "oauth_needs_reauth",
      4,
    ],
    [
      "a disconnected server",
      { connection: { state: "none", generation: 5 } },
      "credential_unavailable",
      5,
    ],
  ];
  for (const [what, current, reason, generation] of refusals) {
    test(`${what} is refused with a ${reason} receipt naming the server and generation`, async () => {
      const { decide, recorded, credentialCalls } = egress(current);
      const decision = await decide(fenced, call("search"));
      expect(decision).toMatchObject({
        kind: "refused",
        status: 403,
        code: "CREDENTIAL_UNBOUND",
        // What the agent is told by; the receipt keeps its own reason.
        reasonCode:
          reason === "oauth_needs_reauth"
            ? "workspace_account_needs_reauth"
            : reason,
      });
      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.status).toBe("failed");
      expect(recorded[0]?.result).toEqual({
        attempt_id: "att-1",
        agent_id: "agent-1",
        release_id: "rel-1",
        server_id: "docs",
        workspace_server_id: SERVER_ID,
        connection_generation: generation,
        // The others are refused before a connection is chosen, or with none.
        ...(reason === "oauth_needs_reauth"
          ? {
              connection_owner: "workspace" as const,
              connection_auth_kind: "bearer" as const,
            }
          : {}),
        tool: "search",
        reason: reason as WorkspaceMcpRefusalRecord["result"]["reason"],
      });
      expect(decision?.kind === "refused" && decision.receiptId).toBe(
        recorded[0]?.id as string,
      );
      expect(credentialCalls).toEqual([]);
    });
  }

  const places: Array<
    [
      string,
      Partial<WorkspaceMcpSessionState>,
      "mcp_place_external" | "mcp_place_unconfirmed" | SharedToolsRefusal,
    ]
  > = [
    [
      "a session whose workspace has tools off in shared channels",
      {},
      "shared_tools_workspace_off",
    ],
    [
      "a session whose shared channel has tools off, between turns too",
      { turnId: null },
      "shared_tools_channel_off",
    ],
    [
      "a turn a Slack guest asked for",
      { requesterSlackKind: "guest" },
      "mcp_place_external",
    ],
    [
      "a turn a person of another organization asked for",
      { requesterSlackKind: "external" },
      "mcp_place_external",
    ],
    [
      "a session in a channel Slack never said is shared or not",
      {},
      "shared_tools_unconfirmed",
    ],
    [
      "a turn that did not keep who its Slack requester is",
      { requesterSlackKind: "unknown" },
      "mcp_place_unconfirmed",
    ],
  ];
  for (const [what, current, reason] of places) {
    test(`${what}: every exchange, the handshake and tools/list too, is refused with ${reason}, before the credential is read`, async () => {
      const { decide, recorded, calls, credentialCalls } = egress(
        current,
        reason.startsWith("shared_tools_")
          ? { toolsRefused: reason as SharedToolsRefusal }
          : {},
      );
      for (const request of [
        call("search"),
        call(null, "initialize"),
        call(null, "tools/list"),
      ]) {
        expect(await decide(fenced, request)).toMatchObject({
          kind: "refused",
          status: 403,
          code: "CREDENTIAL_UNBOUND",
        });
      }
      expect(recorded.map((record) => record.result.reason)).toEqual([
        reason,
        reason,
        reason,
      ]);
      expect(calls).toEqual([]);
      expect(credentialCalls).toEqual([]);
    });
  }

  test("a member's turn in an internal channel, a DM or the web is granted, and so is an exchange between turns", async () => {
    for (const current of [
      { requesterSlackKind: "member" as const },
      { requesterSlackKind: null, turnId: null },
    ]) {
      const { decide, recorded } = egress(current);
      expect((await decide(fenced, call("search")))?.kind).toBe("granted");
      expect(recorded).toEqual([]);
    }
  });

  test("an attempt a guest or a person not confirmed asked a turn of: every exchange is refused with a reason of its own, in a member's turn and between turns", async () => {
    for (const current of [
      { requesterSlackKind: "member" as const, turnId: "8" },
      { requesterSlackKind: null, turnId: null },
    ]) {
      const { decide, recorded, calls, credentialCalls } = egress({
        ...current,
        attemptRequesters: "outside",
      });
      for (const request of [
        call("search"),
        call(null, "initialize"),
        call(null, "tools/list"),
        call(null, null),
      ]) {
        expect(await decide(fenced, request)).toMatchObject({
          kind: "refused",
          status: 403,
          code: "CREDENTIAL_UNBOUND",
          reasonCode: "attempt_outside_requester",
        });
      }
      expect(
        recorded.map((record) => [record.result.reason, record.turnId]),
      ).toEqual(Array(4).fill(["attempt_outside_requester", current.turnId]));
      expect(calls).toEqual([]);
      expect(credentialCalls).toEqual([]);
    }
  });

  test("a turn no person started, in a session such a person took part in: refused with a reason of its own the agent is told", async () => {
    const { decide, recorded, calls, credentialCalls } = egress({
      requesterSlackKind: "member",
      attemptRequesters: "session_outside",
    });
    for (const request of [call("search"), call(null, "tools/list")]) {
      expect(await decide(fenced, request)).toMatchObject({
        kind: "refused",
        status: 403,
        code: "CREDENTIAL_UNBOUND",
        reasonCode: "session_outside_requester",
      });
    }
    expect(recorded.map((record) => record.result.reason)).toEqual(
      Array(2).fill("session_outside_requester"),
    );
    expect(calls).toEqual([]);
    expect(credentialCalls).toEqual([]);
  });

  test("a guest's own turn keeps its own reason, and no other words for the agent", async () => {
    for (const [requesterSlackKind, reason] of [
      ["guest", "mcp_place_external"],
      ["external", "mcp_place_external"],
      ["unknown", "mcp_place_unconfirmed"],
    ] as const) {
      const { decide, recorded } = egress({
        requesterSlackKind,
        attemptRequesters: "outside",
      });
      const decision = await decide(fenced, call("search"));
      expect(decision).not.toHaveProperty("reasonCode");
      expect(recorded.map((record) => record.result.reason)).toEqual([reason]);
    }
  });

  test("who the record of a refused call names", async () => {
    const person = crypto.randomUUID();
    const actor = {
      principal: { kind: "user" as const, id: person },
      actor_user_id: person,
      agent_id: state.agentId,
    };
    const routine = {
      routine_id: crypto.randomUUID(),
      routine_run_id: crypto.randomUUID(),
    };
    for (const [current, reason, named, forRequester] of [
      [
        { attemptRequesters: "outside" },
        "attempt_outside_requester",
        false,
        true,
      ],
      [
        { attemptRequesters: "session_outside" },
        "session_outside_requester",
        false,
        true,
      ],
      [
        { attemptRequesters: "outside", requesterSlackKind: "guest" },
        "mcp_place_external",
        true,
        true,
      ],
      [{ available: false }, "workspace_server_unavailable", true, false],
    ] as const) {
      const { decide, recorded } = egress({ ...current, actor, routine });
      await decide(fenced, call("search"));
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        turnId: state.turnId,
        actor: named ? actor : null,
        result: { agent_id: state.agentId, reason, ...routine },
      });
      expect("for_requester" in (recorded[0]?.result ?? {})).toBe(forRequester);
    }
  });

  test("before the first turn the engine connects and lists the tools; a tool call and any method not on the list are refused", async () => {
    const before = { attemptRequesters: "none" as const, turnId: null };
    // Written out: a method added to the route has to be judged here too.
    expect(MCP_TOOL_METHODS).toEqual([
      "initialize",
      "ping",
      "tools/list",
      "tools/call",
    ]);
    for (const method of [
      "initialize",
      "ping",
      "tools/list",
      "notifications/initialized",
      // A GET or DELETE names no method.
      null,
    ]) {
      const { decide } = egress(before);
      expect((await decide(fenced, call(null, method)))?.kind).toBe("granted");
    }
    const { decide, recorded, calls, credentialCalls } = egress(before);
    expect(await decide(fenced, call("search"))).toMatchObject({
      kind: "refused",
      code: "CREDENTIAL_UNBOUND",
    });
    for (const method of [
      "resources/list",
      "resources/read",
      "prompts/get",
      "completion/complete",
      "tools/unheard_of",
      "Tools/Call",
    ]) {
      expect(await decide(fenced, call(null, method))).toMatchObject({
        kind: "refused",
        code: "FORBIDDEN",
      });
    }
    expect(recorded.map((record) => record.result.reason)).toEqual([
      "attempt_no_turn",
      ...Array(6).fill("method_not_routed"),
    ]);
    expect(calls).toEqual([]);
    expect(credentialCalls).toEqual([]);
  });

  test("a server the agent has off is refused alike in a turn and between turns", async () => {
    for (const turnId of ["7", null]) {
      const { decide, recorded } = egress({ turnId, available: false });
      expect((await decide(fenced, call("search")))?.kind).toBe("refused");
      expect(recorded[0]?.result.reason).toBe("workspace_server_unavailable");
    }
  });

  test("a gone server in a shared channel with tools off is refused for its channel first", async () => {
    const { decide, recorded } = egress(
      { available: false, url: null, connection: null },
      { toolsRefused: "shared_tools_channel_off" },
    );
    await decide(fenced, call("search"));
    expect(recorded[0]?.result.reason).toBe("shared_tools_channel_off");
  });

  test("a refusal for who asked or for the channel comes before the method and tool decision", async () => {
    for (const [current, options, reason] of [
      [
        {},
        { toolsRefused: "shared_tools_channel_off" },
        "shared_tools_channel_off",
      ],
      [{ requesterSlackKind: "guest" }, {}, "mcp_place_external"],
    ] as const) {
      const { decide, recorded, caps } = egress(current, options);
      for (const request of [call("delete_everything"), call(null, "x/y")]) {
        expect(await decide(fenced, request)).toMatchObject({
          kind: "refused",
          code: "CREDENTIAL_UNBOUND",
        });
      }
      expect(recorded.map((record) => record.result.reason)).toEqual([
        reason,
        reason,
      ]);
      expect(caps).toEqual([]);
    }
  });

  test("past the turn's cap of refusal receipts, a refusal is named by the turn's one summary, which names no tool", async () => {
    const { decide, recorded, caps } = egress({}, { full: true });
    const first = await decide(fenced, call("delete_everything"));
    const second = await decide(fenced, call(null, "resources/read"));
    const [cap] = caps;
    expect(caps).toHaveLength(2);
    expect(cap?.limit).toBe(50);
    expect(caps[1]?.summary.id).toBe(cap?.summary.id);
    expect(first).toMatchObject({
      kind: "refused",
      code: "FORBIDDEN",
      message: "The workspace does not allow this MCP tool",
      receiptId: cap?.summary.id,
    });
    expect(second).toMatchObject({
      message: "JSON-RPC method resources/read is not routed",
      receiptId: cap?.summary.id,
    });
    expect(recorded[0]).toMatchObject({
      code: "FORBIDDEN",
      turnId: "7",
      result: {
        attempt_id: "att-1",
        agent_id: "agent-1",
        release_id: "rel-1",
        server_id: "docs",
        reason: "more_refusals",
      },
    });
    expect(Object.keys(recorded[0]?.result ?? {}).sort()).toEqual([
      "agent_id",
      "attempt_id",
      "reason",
      "release_id",
      "server_id",
    ]);
    // The next turn has a summary of its own.
    const next = egress({ turnId: "8" }, { full: true });
    await next.decide(fenced, call("delete_everything"));
    expect(next.caps[0]?.summary.id).not.toBe(cap?.summary.id);
  });

  test("no credential to send is refused with credential_unavailable", async () => {
    const { decide, recorded } = egress({}, { credential: null });
    expect((await decide(fenced, call("search")))?.kind).toBe("refused");
    expect(recorded[0]?.result.reason).toBe("credential_unavailable");
  });

  test("a cut exchange is recorded as unknown, under another receipt than a failed one", async () => {
    const { decide, recorded } = egress({ available: false });
    await decide(fenced, call("search"));
    await decide(fenced, { ...call("search"), regrant: true });
    expect(recorded.map((record) => record.status)).toEqual([
      "failed",
      "unknown",
    ]);
    expect(recorded[0]?.id).not.toBe(recorded[1]?.id as string);
  });

  test("the same refusal twice names one receipt", async () => {
    const { decide, recorded } = egress({ available: false });
    await decide(fenced, call("search"));
    await decide(fenced, call("search"));
    expect(recorded[0]?.id).toBe(recorded[1]?.id as string);
  });

  test("a receipt that cannot be written still refuses, without an id", async () => {
    const { decide, errors } = egress(
      { available: false },
      { failRecord: true },
    );
    const decision = await decide(fenced, call("search"));
    expect(decision?.kind).toBe("refused");
    expect(decision?.kind === "refused" && "receiptId" in decision).toBe(false);
    expect(errors).toHaveLength(1);
  });
});

describe("the registered-upstream mark", () => {
  const before = (tool: string | null) => ({
    ...call(tool),
    registeredUpstream: false,
  });
  const allowOf = (decision: unknown) =>
    (decision as { upstream?: { allow?: string } }).upstream?.allow ?? null;

  test("an https server from before the network column is marked for a proxy that keeps to the mark", async () => {
    const { decide } = egress({});
    expect(allowOf(await decide(fenced, call("search")))).toBe("public_https");
  });

  test("a plain http server is never marked", async () => {
    const { decide } = egress({ url: "http://docs.example.test/mcp" });
    const decision = await decide(fenced, call("search"));
    expect(decision?.kind).toBe("granted");
    expect(allowOf(decision)).toBeNull();
  });

  test("a proxy from before the mark is refused, with egress_proxy_outdated", async () => {
    const { decide, recorded, calls, credentialCalls } = egress({});
    const decision = await decide(fenced, before("search"));
    expect(decision).toMatchObject({
      kind: "refused",
      status: 403,
      code: "CREDENTIAL_UNBOUND",
      receiptId: expect.any(String),
    });
    expect(recorded.map((record) => record.result.reason)).toEqual([
      "egress_proxy_outdated",
    ]);
    // Refused before any credential is read or any call is recorded.
    expect(credentialCalls).toEqual([]);
    expect(calls).toEqual([]);
    // Absent is a proxy from before as well.
    const { registeredUpstream: _, ...unsaid } = call("search");
    expect((await decide(fenced, unsaid))?.kind).toBe("refused");
  });

  // Its own lists once held such a server; no setting fills them any more.
  test("a proxy from before is refused a server registered as public too", async () => {
    const { decide, recorded } = egress({ network: "public" });
    expect((await decide(fenced, before("search")))?.kind).toBe("refused");
    expect(recorded.map((record) => record.result.reason)).toEqual([
      "egress_proxy_outdated",
    ]);
  });

  test("a gone server is refused as gone, whatever the proxy", async () => {
    const { decide, recorded } = egress({ available: false });
    await decide(fenced, before("search"));
    expect(recorded.map((record) => record.result.reason)).toEqual([
      "workspace_server_unavailable",
    ]);
  });
});

describe("a server registered as public, judged again on every exchange", () => {
  const open = { network: "public" as const };
  const judging = (
    judged: Awaited<ReturnType<PublicUpstreamGate["judge"]>>,
  ) => {
    const asked: string[] = [];
    return {
      asked,
      gate: {
        judge: async (url: string) => {
          asked.push(url);
          return judged;
        },
      } satisfies PublicUpstreamGate,
    };
  };

  test("is granted while its name answers public addresses none of the installation's own", async () => {
    const { asked, gate } = judging("public");
    const { decide, calls } = egress(open, { publicGate: gate });
    expect(await decide(fenced, call("search"))).toMatchObject({
      kind: "granted",
    });
    expect(asked).toEqual(["https://docs.example.test/mcp"]);
    expect(calls).toHaveLength(1);
  });

  test("a stored server whose name now answers with one of the installation's own addresses is refused, before the credential is read or a call recorded", async () => {
    const { gate } = judging("address_not_allowed");
    const { decide, recorded, calls, credentialCalls } = egress(open, {
      publicGate: gate,
    });
    expect(await decide(fenced, call("search"))).toMatchObject({
      kind: "refused",
    });
    expect(recorded.map((record) => record.result.reason)).toEqual([
      "address_not_allowed",
    ]);
    expect(credentialCalls).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("while the installation's own addresses cannot be told, or the name does not resolve, it is not decided and asked again; nothing is read or recorded", async () => {
    for (const judged of [
      "installation_hosts_pending",
      "unreachable",
    ] as const) {
      const { gate } = judging(judged);
      const { decide, recorded, calls, credentialCalls } = egress(open, {
        publicGate: gate,
      });
      expect(await decide(fenced, call("search"))).toEqual({
        kind: "unavailable",
        reasonCode: judged,
        message: expect.any(String),
      });
      expect(recorded).toEqual([]);
      expect(credentialCalls).toEqual([]);
      expect(calls).toEqual([]);
    }
  });

  test("a sign-in whose refresh is held for where its token endpoint would go is refused for that reason, or held to ask again; no call is recorded", async () => {
    const { gate } = judging("public");
    const refused = egress(open, {
      publicGate: gate,
      credentialError: new WorkspaceMcpRemoteError(
        "address_not_allowed",
        "held",
      ),
    });
    expect(await refused.decide(fenced, call("search"))).toMatchObject({
      kind: "refused",
    });
    expect(refused.recorded.map((record) => record.result.reason)).toEqual([
      "address_not_allowed",
    ]);
    expect(refused.calls).toEqual([]);
    const held = egress(open, {
      publicGate: gate,
      credentialError: new WorkspaceMcpRemoteError(
        "installation_hosts_pending",
        "held",
      ),
    });
    expect(await held.decide(fenced, call("search"))).toEqual({
      kind: "unavailable",
      reasonCode: "installation_hosts_pending",
      message: expect.any(String),
    });
    expect(held.recorded).toEqual([]);
    expect(held.calls).toEqual([]);
  });

  test("a private server and one from before the network column are not asked", async () => {
    for (const current of [
      { url: "http://mcp.lan:8080/mcp", network: "private" as const },
      { network: null },
    ]) {
      const { asked, gate } = judging("address_not_allowed");
      const { decide } = egress(current, {
        publicGate: gate,
        gate: { deny: async () => ["api"] },
      });
      await decide(fenced, call("search"));
      expect(asked).toEqual([]);
    }
  });
});

describe("a server registered as private", () => {
  const lan = {
    url: "http://mcp.lan:8080/mcp",
    network: "private" as const,
  };
  const marked = { ...call("search"), registeredPrivateUpstream: true };

  test("goes marked, with the installation's own hosts to deny, to a proxy that keeps to the mark", async () => {
    let asked = 0;
    const { decide, calls } = egress(lan, {
      gate: {
        deny: async () => {
          asked += 1;
          return ["api", "postgres", "10.0.0.3"];
        },
      },
    });
    const decision = await decide(fenced, marked);
    expect(decision).toMatchObject({
      kind: "granted",
      upstream: {
        url: "http://mcp.lan:8080/mcp",
        allow: "private",
        deny: ["api", "postgres", "10.0.0.3"],
      },
    });
    expect(asked).toBe(1);
    expect(calls).toHaveLength(1);
  });

  test("a proxy that does not keep to the private mark is refused it, before the credential is read or a call recorded", async () => {
    const { decide, recorded, calls, credentialCalls } = egress(lan, {
      gate: { deny: async () => ["api"] },
    });
    // It may still keep to the public mark.
    expect(await decide(fenced, call("search"))).toMatchObject({
      kind: "refused",
      code: "CREDENTIAL_UNBOUND",
    });
    expect(recorded.map((record) => record.result.reason)).toEqual([
      "egress_proxy_outdated",
    ]);
    expect(credentialCalls).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("is not granted when the deny list cannot be told, and asks again; nothing is read or recorded", async () => {
    const { decide, recorded, calls, credentialCalls } = egress(lan, {
      gate: { deny: async () => null },
    });
    expect(await decide(fenced, marked)).toEqual({
      kind: "unavailable",
      reasonCode: "private_deny_unavailable",
      message: expect.any(String),
    });
    expect(recorded).toEqual([]);
    expect(credentialCalls).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("with no gate it is refused", async () => {
    const refused = egress(lan);
    expect(await refused.decide(fenced, marked)).toMatchObject({
      kind: "refused",
    });
    expect(refused.recorded.map((record) => record.result.reason)).toEqual([
      "egress_proxy_outdated",
    ]);
  });

  test("a public server is never marked private, whatever the proxy reads", async () => {
    const { decide } = egress(
      { network: "public" },
      { gate: { deny: async () => ["api"] } },
    );
    expect(await decide(fenced, marked)).toMatchObject({
      kind: "granted",
      upstream: { allow: "public_https" },
    });
  });

  test("an empty deny list leaves no private grant", async () => {
    const { decide, recorded, credentialCalls } = egress(lan, {
      gate: { deny: async () => [] },
    });
    expect(await decide(fenced, marked)).toMatchObject({
      kind: "unavailable",
      reasonCode: "private_deny_unavailable",
    });
    expect(recorded).toEqual([]);
    expect(credentialCalls).toEqual([]);
  });
});

describe("a server under the public rules, for a proxy that reads a deny list on it", () => {
  const OWN = ["api", "postgres", "93.184.215.30"];
  const reads = { ...call("search"), registeredPublicDeny: true };
  const hosts = (deny: readonly string[] | null) => {
    let asked = 0;
    return {
      asked: () => asked,
      gate: {
        deny: async () => {
          asked += 1;
          return deny;
        },
      } satisfies PrivateUpstreamGate,
    };
  };
  const publicGate = {
    judge: async () => "public" as const,
  } satisfies PublicUpstreamGate;

  test("a public server, judged, and one from before the network column go with the installation's own hosts, collected for each", async () => {
    for (const current of [{ network: "public" as const }, {}]) {
      const { asked, gate } = hosts(OWN);
      const { decide } = egress(current, { gate, publicGate });
      expect(await decide(fenced, reads)).toMatchObject({
        kind: "granted",
        upstream: {
          url: "https://docs.example.test/mcp",
          allow: "public_https",
          deny: OWN,
        },
      });
      expect(asked()).toBe(1);
    }
  });

  test("the hosts are asked beside the judgment, not after it", async () => {
    const { asked, gate } = hosts(OWN);
    const before: number[] = [];
    const { decide } = egress(
      { network: "public" },
      {
        gate,
        publicGate: {
          judge: async () => {
            before.push(asked());
            return "public" as const;
          },
        },
      },
    );
    expect(await decide(fenced, reads)).toMatchObject({ kind: "granted" });
    expect(before).toEqual([1]);
  });

  test("a proxy that does not read it gets the grant as before, and the hosts are not collected", async () => {
    const { asked, gate } = hosts(OWN);
    const { decide } = egress({ network: "public" }, { gate, publicGate });
    const decision = await decide(fenced, call("search"));
    expect(decision).toMatchObject({
      kind: "granted",
      upstream: { allow: "public_https" },
    });
    expect(
      decision?.kind === "granted" ? "deny" in decision.upstream : null,
    ).toBe(false);
    expect(asked()).toBe(0);
  });

  test("hosts that cannot be told leave no grant: the public wait, asked again; nothing is read or recorded", async () => {
    for (const deny of [null, []]) {
      const { gate } = hosts(deny);
      const { decide, recorded, calls, credentialCalls } = egress(
        { network: "public" },
        { gate, publicGate },
      );
      expect(await decide(fenced, reads)).toMatchObject({
        kind: "unavailable",
        reasonCode: "installation_hosts_pending",
      });
      expect(recorded).toEqual([]);
      expect(credentialCalls).toEqual([]);
      expect(calls).toEqual([]);
    }
  });

  test("a private server keeps its private mark", async () => {
    const { gate } = hosts(OWN);
    const lan = egress(
      { url: "http://mcp.lan:8080/mcp", network: "private" },
      { gate, publicGate },
    );
    expect(
      await lan.decide(fenced, { ...reads, registeredPrivateUpstream: true }),
    ).toMatchObject({
      kind: "granted",
      upstream: { allow: "private", deny: OWN },
    });
  });
});
