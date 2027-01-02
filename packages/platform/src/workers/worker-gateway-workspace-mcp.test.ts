import { describe, expect, test } from "bun:test";
import {
  bootstrapClaimResponseSchema,
  LEGACY_WORKER_MCP_SERVERS,
  type WorkerCapabilities,
} from "@werft-ai/contracts";
import {
  createMcpConnections,
  usedConnectionMark,
} from "../access-control/index.ts";
import {
  type SessionWorkspaceMcp,
  workspaceMcpBinding,
} from "../catalog/bindings.ts";
import type { WorkerPendingStore } from "../sessions/ports/pending-requests.ts";
import { testBinding, testCatalog } from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import { openTools } from "../testing/session-tools.ts";
import type {
  McpCallRefusalRecord,
  McpEgressStore,
  McpRefusalRecord,
} from "./ports/mcp-egress.ts";
import type {
  ClaimInput,
  ClaimResult,
  EgressAuthorization,
  EgressIssue,
  WorkerUnitOfWork,
} from "./ports/worker-unit-of-work.ts";
import type {
  WorkspaceMcpEgressStore,
  WorkspaceMcpSessionState,
} from "./ports/workspace-mcp-egress.ts";
import type { PrivateUpstreamGate } from "./private-upstream.ts";
import { createWorkerGateway, hashWorkerToken } from "./worker-gateway.ts";

const SESSION = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const DOCS_ID = "6f9a2d4e-1b3c-4d5e-8f70-123456789abc";
// A new host: the installation catalog holds no MCP server.
const catalog = testCatalog();

const docs: SessionWorkspaceMcp = {
  releaseId: "rel-1",
  serverId: DOCS_ID,
  name: "docs",
  url: "https://docs.example.test/mcp",
  tools: ["mcp__docs__search"],
};
const binding = testBinding({
  sessionId: SESSION,
  attemptId: "att_1",
  costUsd: 0,
  providerTokens: 0,
  repository: null,
  leaseEpoch: 1,
  executionGeneration: 1,
  authRevision: 0,
  leaseExpiresAt: new Date("2026-09-22T00:00:30Z"),
  leaseRemainingMs: 29_950,
  unmetered: false,
  ownerScope: "owner-a",
  restore: null,
  grants: [],
  workspaceMcp: [docs],
  githubMcp: { releaseId: "rel-1", tools: ["mcp__github__open_pull_request"] },
});

function gatewayWith(
  work: Record<string, unknown>,
  extra: Partial<Parameters<typeof createWorkerGateway>[0]> = {},
) {
  const methods: Record<string, unknown> = {
    recordLaunch: async () => {},
    ...work,
  };
  const proxied = new Proxy(methods, {
    get(target, key) {
      if (key in target) return target[key as keyof typeof target];
      return () => {
        throw new Error(`not reached: ${String(key)}`);
      };
    },
  }) as unknown as WorkerUnitOfWork;
  return createWorkerGateway({
    work: proxied,
    catalog,
    pending: {} as unknown as WorkerPendingStore,
    checkpoints: acceptAllCheckpoints,
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
    },
    ...extra,
  });
}

function claimWith(
  result: ClaimResult,
  capabilities?: WorkerCapabilities,
): { claim: Promise<unknown>; asked: ClaimInput[] } {
  const asked: ClaimInput[] = [];
  const gateway = gatewayWith({
    claimAtomic: async (input: ClaimInput) => {
      asked.push(input);
      return result;
    },
  });
  const claim = gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      ...(capabilities === undefined ? {} : { capabilities }),
      execution_id: "e",
      execution_generation: 1,
      credential: { kind: "launch_nonce", nonce: "n" },
    },
  );
  return { claim, asked };
}

type Claimed = {
  runtime_config: {
    tools: string[];
    mcp_servers?: Array<{ name: string; endpoint: string; binding: string }>;
  };
  restore_runtime_configs?: Array<{
    tools: string[];
    mcp_servers?: Array<{ name: string; binding: string }>;
  }>;
};

const bindingsInput = (
  overrides: Partial<Parameters<EgressIssue["bindingsOf"]>[0]>,
): Parameters<EgressIssue["bindingsOf"]>[0] => ({
  id: SESSION,
  connectionId: Object.keys(catalog.connections)[0] as string,
  specDigest: "sha256:spec",
  model: "m",
  repositoryMode: "none",
  repositoryId: null,
  githubPolicySource: "release",
  ...overrides,
});

describe("workspace MCP servers in the claim", () => {
  test("a worker that announced workspace_mcp gets workspace, then github entries", async () => {
    const { claim, asked } = claimWith(
      { outcome: "claimed", binding },
      { workspace_mcp: true },
    );
    const response = (await claim) as Claimed;
    expect(asked[0]?.workspaceMcp).toBe(true);
    expect(
      response.runtime_config.mcp_servers?.map((server) => [
        server.name,
        server.endpoint,
        server.binding,
      ]),
    ).toEqual([
      ["docs", docs.url, workspaceMcpBinding(docs)],
      ["github", expect.any(String), expect.any(String)],
    ]);
    expect(response.runtime_config.tools).toContain("mcp__docs__search");
    expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(true);
  });

  test("a session without workspace servers claims as before, for either kind of worker", async () => {
    for (const capabilities of [undefined, { workspace_mcp: true as const }]) {
      const { claim } = claimWith(
        { outcome: "claimed", binding: { ...binding, workspaceMcp: [] } },
        capabilities,
      );
      const response = (await claim) as Claimed;
      expect(
        response.runtime_config.mcp_servers?.map((server) => server.name),
      ).toEqual(["github"]);
      expect(
        response.restore_runtime_configs?.map((config) =>
          config.mcp_servers?.map((server) => server.name),
        ),
      ).not.toContainEqual(["github"]);
    }
  });

  test("a worker that did not announce workspace_mcp is told to wait: 503, retryable", async () => {
    const { claim, asked } = claimWith({
      outcome: "workspace_mcp_unsupported",
    });
    await expect(claim).rejects.toMatchObject({
      status: 503,
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
    expect(asked[0]?.workspaceMcp).toBeUndefined();
  });

  test("a worker that announced workspace_mcp_wide is claimed more servers than an older worker parses", async () => {
    const many = Array.from(
      { length: LEGACY_WORKER_MCP_SERVERS + 1 },
      (_, i): SessionWorkspaceMcp => ({
        ...docs,
        serverId: `6f9a2d4e-1b3c-4d5e-8f70-${String(i).padStart(12, "0")}`,
        name: `docs${i}`,
        tools: [`mcp__docs${i}__search`],
      }),
    );
    const { claim, asked } = claimWith(
      { outcome: "claimed", binding: { ...binding, workspaceMcp: many } },
      { workspace_mcp: true, workspace_mcp_wide: true, werft_mcp: true },
    );
    const response = (await claim) as Claimed;
    expect(asked[0]?.workspaceMcpWide).toBe(true);
    // With `github` and `werft`: more than an older worker's 10.
    expect(
      response.runtime_config.mcp_servers?.map((server) => server.name),
    ).toEqual([...many.map((server) => server.name), "github", "werft"]);
    expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(true);
  });

  test("a worker that did not announce workspace_mcp_wide is told to wait for one: 503, retryable", async () => {
    const { claim, asked } = claimWith(
      { outcome: "workspace_mcp_wide_unsupported" },
      { workspace_mcp: true },
    );
    await expect(claim).rejects.toMatchObject({
      status: 503,
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
    expect(asked[0]?.workspaceMcpWide).toBeUndefined();
  });

  test("a worker that announced workspace_mcp_ordered is claimed the servers left out, and no restore config names them", async () => {
    const leftOut = [
      {
        id: "6f9a2d4e-1b3c-4d5e-8f70-00000000beef",
        name: "wiki",
        tools: 3,
        reason: "session_full" as const,
      },
    ];
    const { claim, asked } = claimWith(
      {
        outcome: "claimed",
        binding: {
          ...binding,
          workspaceMcpLeftOut: leftOut,
          restore: {
            revision: 1,
            manifest_ref: "m",
            manifest_sha256: "0".repeat(64),
          },
        },
      },
      {
        workspace_mcp: true,
        workspace_mcp_wide: true,
        workspace_mcp_ordered: true,
      },
    );
    const response = (await claim) as {
      runtime_config: object;
      restore_runtime_configs?: object[];
    };
    expect(asked[0]?.workspaceMcpOrdered).toBe(true);
    expect(response.runtime_config).toHaveProperty(
      "workspace_mcp_left_out",
      leftOut,
    );
    expect(response.restore_runtime_configs?.length).toBeGreaterThan(0);
    for (const config of response.restore_runtime_configs ?? []) {
      expect(config).not.toHaveProperty("workspace_mcp_left_out");
    }
    expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(true);
    const { claim: none } = claimWith(
      { outcome: "claimed", binding },
      { workspace_mcp: true, workspace_mcp_ordered: true },
    );
    expect(
      ((await none) as { runtime_config: object }).runtime_config,
    ).not.toHaveProperty("workspace_mcp_left_out");
  });

  test("a worker that announced workspace_mcp_sign_in_again is named the servers to sign in to, and any other claims without them", async () => {
    const claimed = async (
      capabilities: Parameters<typeof claimWith>[1],
      signInAgain: string[],
    ) => {
      const { claim } = claimWith(
        {
          outcome: "claimed",
          binding: {
            ...binding,
            signInAgain,
            restore: {
              revision: 1,
              manifest_ref: "m",
              manifest_sha256: "0".repeat(64),
            },
          },
        },
        capabilities,
      );
      const response = (await claim) as {
        runtime_config: object;
        restore_runtime_configs?: object[];
      };
      expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(
        true,
      );
      expect(response.restore_runtime_configs?.length).toBeGreaterThan(0);
      for (const config of response.restore_runtime_configs ?? []) {
        expect(config).not.toHaveProperty("workspace_mcp_sign_in_again");
      }
      return response.runtime_config;
    };
    const announced = { workspace_mcp_sign_in_again: true } as const;
    expect(await claimed(announced, ["mail"])).toHaveProperty(
      "workspace_mcp_sign_in_again",
      ["mail"],
    );
    for (const untold of [
      await claimed({ workspace_mcp: true }, ["mail"]),
      await claimed(announced, []),
    ]) {
      expect(untold).not.toHaveProperty("workspace_mcp_sign_in_again");
    }
  });

  test("a worker that did not announce workspace_mcp_ordered is told to wait for one: 503, retryable", async () => {
    const { claim, asked } = claimWith(
      { outcome: "workspace_mcp_ordered_unsupported" },
      { workspace_mcp: true, workspace_mcp_wide: true },
    );
    await expect(claim).rejects.toMatchObject({
      status: 503,
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
    expect(asked[0]?.workspaceMcpOrdered).toBeUndefined();
  });

  test("a resumed session is offered its config without the workspace servers, for checkpoints of a control-host that did not claim them", async () => {
    const { claim } = claimWith(
      {
        outcome: "claimed",
        binding: {
          ...binding,
          restore: {
            revision: 1,
            manifest_ref: "m",
            manifest_sha256: "0".repeat(64),
          },
        },
      },
      { workspace_mcp: true },
    );
    const response = (await claim) as Claimed;
    expect(
      response.restore_runtime_configs?.map((config) =>
        config.mcp_servers?.map((server) => server.name),
      ),
    ).toContainEqual(["github"]);
  });

  test("a workspace server named like a retired catalog server is claimed with its own binding and tools, once per config", async () => {
    const fakeWorkspace = {
      ...docs,
      name: "fake",
      tools: ["mcp__fake__search"],
    };
    const { claim } = claimWith(
      {
        outcome: "claimed",
        binding: {
          ...binding,
          workspaceMcp: [fakeWorkspace],
          restore: {
            revision: 1,
            manifest_ref: "m",
            manifest_sha256: "0".repeat(64),
          },
        },
      },
      { workspace_mcp: true },
    );
    const response = (await claim) as Claimed;
    expect(
      response.runtime_config.mcp_servers?.map((server) => [
        server.name,
        server.binding,
      ]),
    ).toContainEqual(["fake", workspaceMcpBinding(fakeWorkspace)]);
    expect(response.runtime_config.tools).toContain("mcp__fake__search");
    const restores = response.restore_runtime_configs ?? [];
    expect(
      restores.some((config) =>
        (config.mcp_servers ?? []).some((server) => server.name === "fake"),
      ),
    ).toBe(true);
    for (const config of restores) {
      const servers = config.mcp_servers ?? [];
      const names = servers.map((server) => server.name);
      expect(new Set(names).size).toBe(names.length);
      for (const server of servers.filter((entry) => entry.name === "fake")) {
        expect(server.binding).toBe(workspaceMcpBinding(fakeWorkspace));
      }
    }
    expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(true);
  });

  test("the egress token is held to the first workspace server", async () => {
    const { claim, asked } = claimWith(
      { outcome: "claimed", binding },
      { workspace_mcp: true },
    );
    await claim;
    const bindingsOf = asked[0]?.egress.bindingsOf;
    if (bindingsOf === undefined) throw new Error("no egress issue");
    expect(bindingsOf(bindingsInput({ workspaceMcp: [docs] })).mcp).toBe(
      workspaceMcpBinding(docs),
    );
  });

  test("a workspace server named github refuses the claim inside its transaction", async () => {
    const { claim, asked } = claimWith(
      { outcome: "claimed", binding },
      { workspace_mcp: true },
    );
    await claim;
    const bindingsOf = asked[0]?.egress.bindingsOf;
    if (bindingsOf === undefined) throw new Error("no egress issue");
    expect(() =>
      bindingsOf(
        bindingsInput({
          workspaceMcp: [{ ...docs, name: "github" }],
          githubMcp: { releaseId: "rel-1", tools: [] },
        }),
      ),
    ).toThrow(expect.objectContaining({ status: 503, retryable: true }));
  });
});

describe("the MCP egress route of a workspace server", () => {
  const authorized = {
    outcome: "ok",
    sessionId: SESSION,
    attemptId: "att_1",
    binding: workspaceMcpBinding(docs),
  };
  const state: WorkspaceMcpSessionState = {
    ownerId: "owner-a",
    workspaceId: "ws-1",
    agentId: "agent-1",
    releaseId: "rel-1",
    serverId: DOCS_ID,
    available: true,
    url: docs.url,
    network: null,
    connection: { state: "active", generation: 1 },
    authKind: "bearer",
    agentConnection: null,
    personConnection: null,
    place: null,
    askedBy: null,
    askedFromOutside: null,
    tools: ["mcp__docs__search"],
    toolBlocks: {},
    turnId: null,
    requesterSlackKind: null,
    attemptRequesters: "inside",
    actor: null,
    routine: null,
    answersIn: ["web"],
  };

  function routed(
    over: Partial<WorkspaceMcpSessionState> = {},
    privateUpstream?: PrivateUpstreamGate,
    workspaceName = "docs",
  ) {
    const catalogAsked: string[] = [];
    const workspaceAsked: string[] = [];
    const refusals: (McpRefusalRecord | McpCallRefusalRecord)[] = [];
    const workspaceStore: WorkspaceMcpEgressStore = {
      async sessionState(input) {
        workspaceAsked.push(input.server);
        return input.server === workspaceName ? { ...state, ...over } : null;
      },
      async recordRefusal() {},
      async noteTools() {},
      async recordCall() {
        return "recorded" as const;
      },
    };
    const catalogStore: McpEgressStore = {
      async sessionState() {
        catalogAsked.push("fake");
        return {
          ownerId: "owner-a",
          agentId: "agent-1",
          releaseId: "rel-1",
          server: "fake",
          turnId: null,
          actor: null,
        };
      },
      async recordRefusal(record) {
        refusals.push(record);
      },
    };
    const gateway = gatewayWith(
      { authorizeEgressAtomic: async () => authorized },
      {
        mcp: catalogStore,
        ...(privateUpstream === undefined ? {} : { privateUpstream }),
        workspaceMcp: {
          store: workspaceStore,
          connections: createMcpConnections({
            facts: workspaceStore,
            tools: openTools,
            credentialFor: async () => ({
              kind: "bearer",
              token: "example-workspace-value",
            }),
          }),
        },
      },
    );
    return { gateway, catalogAsked, workspaceAsked, refusals };
  }

  const ask = (server: string, tool: string) => ({
    token: "egress-token",
    server,
    rpc: { method: "tools/call", tool },
    regrant: false,
    registeredUpstream: true,
  });

  test("a workspace server's call goes upstream with the workspace credential, not the catalog's", async () => {
    const { gateway, catalogAsked } = routed();
    const grant = await gateway.authorizeMcpEgress(ask("docs", "search"));
    expect(grant.upstream).toEqual({
      url: docs.url,
      account: expect.any(String),
      target: "/mcp",
      headers: [["authorization", "Bearer example-workspace-value"]],
      allow: "public_https",
    });
    expect(catalogAsked).toEqual([]);
  });

  test("a refusal for who asked for another turn of the attempt names its reason to the proxy", async () => {
    const { gateway } = routed({ attemptRequesters: "outside" });
    await expect(
      gateway.authorizeMcpEgress(ask("docs", "search")),
    ).rejects.toMatchObject({
      status: 403,
      code: "CREDENTIAL_UNBOUND",
      retryable: false,
      reasonCode: "attempt_outside_requester",
    });
  });

  test("the retired catalog server's call is refused for good with its catalog_moved receipt, and goes nowhere", async () => {
    const { gateway, catalogAsked, workspaceAsked, refusals } = routed();
    for (const regrant of [false, true]) {
      await expect(
        gateway.authorizeMcpEgress({ ...ask("fake", "whoami"), regrant }),
      ).rejects.toMatchObject({
        status: 403,
        code: "CREDENTIAL_UNBOUND",
        retryable: false,
      });
    }
    expect(workspaceAsked).toEqual(["fake", "fake"]);
    expect(catalogAsked).toEqual(["fake", "fake"]);
    expect(refusals.map((r) => [r.result.reason, r.status])).toEqual([
      ["catalog_moved", "failed"],
      ["catalog_moved", "unknown"],
    ]);
  });

  test("a workspace server of the retired server's name is judged on its own tools, never by the retired route", async () => {
    // The retired server's tool was mcp__fake__whoami; the workspace server
    // `fake` exposes search only.
    const { gateway, catalogAsked, refusals } = routed(
      { tools: ["mcp__fake__search"] },
      undefined,
      "fake",
    );
    await expect(
      gateway.authorizeMcpEgress(ask("fake", "whoami")),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(
      (await gateway.authorizeMcpEgress(ask("fake", "search"))).upstream.url,
    ).toBe(docs.url);
    expect(catalogAsked).toEqual([]);
    expect(refusals).toEqual([]);
  });

  test("a server registered as private goes marked with the deny list, or is 503 to ask again when the list cannot be told", async () => {
    const lan = { url: "http://mcp.lan:8080/mcp", network: "private" as const };
    const marked = {
      ...ask("docs", "search"),
      registeredPrivateUpstream: true,
    };
    const told = routed(lan, {
      deny: async () => ["api"],
    });
    expect((await told.gateway.authorizeMcpEgress(marked)).upstream).toEqual({
      url: "http://mcp.lan:8080/mcp",
      account: expect.any(String),
      target: "/mcp",
      headers: [["authorization", expect.stringMatching(/^Bearer \S+$/)]],
      allow: "private",
      deny: ["api"],
    });
    const untold = routed(lan, {
      deny: async () => null,
    });
    await expect(
      untold.gateway.authorizeMcpEgress(marked),
    ).rejects.toMatchObject({
      status: 503,
      retryable: true,
      reasonCode: "private_deny_unavailable",
    });
  });

  test("github never reads the workspace snapshot", async () => {
    const { gateway, workspaceAsked } = routed();
    await gateway
      .authorizeMcpEgress(ask("github", "open_pull_request"))
      .catch(() => undefined);
    expect(workspaceAsked).toEqual([]);
  });
});

describe("a workspace server's own refusal, reported by the egress proxy", () => {
  const OTHER = crypto.randomUUID();
  const state: WorkspaceMcpSessionState = {
    ownerId: "owner-a",
    workspaceId: "ws-1",
    agentId: "agent-1",
    releaseId: "rel-1",
    serverId: DOCS_ID,
    available: true,
    url: docs.url,
    network: null,
    connection: { state: "active", generation: 3 },
    authKind: "bearer",
    agentConnection: null,
    personConnection: null,
    place: null,
    askedBy: null,
    askedFromOutside: null,
    tools: ["mcp__docs__search"],
    toolBlocks: {},
    turnId: "7",
    requesterSlackKind: null,
    attemptRequesters: "inside",
    actor: null,
    routine: null,
    answersIn: ["web"],
  };

  // `docs` is in SESSION's snapshot only; OTHER has no workspace server.
  function reporting(byToken: Map<string, EgressAuthorization>) {
    const recorded: unknown[] = [];
    const workspaceStore: WorkspaceMcpEgressStore = {
      async sessionState(input) {
        return input.sessionId === SESSION && input.server === "docs"
          ? state
          : null;
      },
      async recordRefusal(record, cap) {
        recorded.push({ record, cap });
        return record.id;
      },
      async noteTools(input) {
        recorded.push(input);
      },
      async recordCall() {
        throw new Error("not reached");
      },
    };
    const gateway = gatewayWith(
      {
        authorizeEgressAtomic: async (input: { tokenHash: Uint8Array }) =>
          byToken.get(Buffer.from(input.tokenHash).toString("hex")) ?? {
            outcome: "invalid_token",
          },
      },
      {
        workspaceMcp: {
          store: workspaceStore,
          connections: createMcpConnections({
            facts: workspaceStore,
            tools: openTools,
            credentialFor: async () => null,
          }),
        },
      },
    );
    return { gateway, recorded };
  }
  const keyOf = (token: string) =>
    Buffer.from(hashWorkerToken(token)).toString("hex");
  const owning = (sessionId: string, attemptId: string) =>
    ({
      outcome: "ok",
      sessionId,
      attemptId,
      binding: "b",
      connectionId: null,
      model: null,
      repository: null,
      githubPolicySource: "release",
      costUsd: 0,
      providerTokens: 0,
    }) as const;
  const report = (token: string) => ({
    token,
    server: "docs",
    method: "tools/call",
    tool: "search",
    status: 401 as const,
  });

  test("is kept on the session its token stands for, with the turn, server and tool", async () => {
    const token = `wet_${crypto.randomUUID()}`;
    const { gateway, recorded } = reporting(
      new Map([[keyOf(token), owning(SESSION, "att_1")]]),
    );
    expect(await gateway.recordMcpServerRefusal(report(token))).toBe(
      "recorded",
    );
    expect(recorded).toEqual([
      {
        record: {
          id: expect.any(String),
          code: "CREDENTIAL_UNBOUND",
          ownerId: "owner-a",
          sessionId: SESSION,
          turnId: "7",
          status: "failed",
          actor: null,
          result: {
            attempt_id: "att_1",
            agent_id: "agent-1",
            release_id: "rel-1",
            server_id: "docs",
            workspace_server_id: DOCS_ID,
            connection_generation: 3,
            connection_owner: "workspace",
            connection_auth_kind: "bearer",
            method: "tools/call",
            tool: "search",
            upstream_status: 401,
            reason: "mcp_server_unauthorized",
          },
          message:
            "The MCP server did not accept the credential sent for it (HTTP 401)",
        },
        cap: undefined,
      },
    ]);
    // The token is the proxy's to prove who asks; the receipt never keeps it.
    const kept = JSON.stringify(recorded);
    expect(kept).not.toContain(token);
    expect(kept.toLowerCase()).not.toContain("token");
  });

  test("another session's token naming this session's server keeps nothing", async () => {
    const token = `wet_${crypto.randomUUID()}`;
    const { gateway, recorded } = reporting(
      new Map([[keyOf(token), owning(OTHER, "att_other")]]),
    );
    expect(await gateway.recordMcpServerRefusal(report(token))).toBe(
      "not_workspace_server",
    );
    expect(recorded).toEqual([]);
  });

  test("a token no attempt holds, or one whose attempt lost its session, is refused and keeps nothing", async () => {
    const unknown = `wet_${crypto.randomUUID()}`;
    const fenced = `wet_${crypto.randomUUID()}`;
    const expired = `wet_${crypto.randomUUID()}`;
    const { gateway, recorded } = reporting(
      new Map<string, EgressAuthorization>([
        [keyOf(fenced), { outcome: "stale_epoch" }],
        [keyOf(expired), { outcome: "lease_expired" }],
      ]),
    );
    await expect(
      gateway.recordMcpServerRefusal(report(unknown)),
    ).rejects.toMatchObject({ status: 401, code: "UNAUTHORIZED" });
    for (const token of [fenced, expired]) {
      await expect(
        gateway.recordMcpServerRefusal(report(token)),
      ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    }
    expect(recorded).toEqual([]);
  });

  test("the tools it listed are noted on the connection they came by, and on none once that one was replaced", async () => {
    const token = crypto.randomUUID();
    const { gateway, recorded } = reporting(
      new Map([[keyOf(token), owning(SESSION, "att_1")]]),
    );
    const listed = (over: { account?: string; part?: string } = {}) => ({
      token,
      server: "docs",
      account: usedConnectionMark(DOCS_ID, {
        subject: { kind: "workspace" },
        generation: 3,
      }),
      tools: [
        { name: "search", readOnly: true },
        { name: "search", readOnly: false },
        { name: "no spaces", readOnly: true },
        { name: "create", readOnly: false },
      ],
      ...over,
    });
    const before = usedConnectionMark(DOCS_ID, {
      subject: { kind: "workspace" },
      generation: 2,
    });

    expect(await gateway.recordMcpToolList(listed({ account: before }))).toBe(
      "ignored",
    );
    expect(await gateway.recordMcpToolList(listed({ part: "nowhere" }))).toBe(
      "ignored",
    );
    expect(recorded).toEqual([]);
    expect(await gateway.recordMcpToolList(listed())).toBe("noted");
    expect(recorded).toEqual([
      {
        connection: {
          serverId: DOCS_ID,
          subject: "workspace",
          generation: 3,
        },
        part: "",
        tools: [
          ["search", true],
          ["create", false],
        ],
      },
    ]);
  });
});
