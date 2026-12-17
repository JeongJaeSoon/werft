import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentGitHub } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresGitHubMcpStore,
  createPostgresMcpEgressStore,
  createPostgresSessionUnitOfWork,
  createPostgresWerftStatusStore,
  createPostgresWorkerUnitOfWork,
  sessionResponseLanguage,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { launchSession } from "@werft-ai/db/testing/launches";
import { beforeCatalogRetired } from "@werft-ai/db/testing/retired-catalog";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
  TEST_MODEL,
} from "@werft-ai/db/testing/spec-pins";
import { createLogger } from "@werft-ai/observability";
import {
  createAuthorizationPolicy,
  createGitHubMcpServer,
  createWerftMcpServer,
  createWorkerGateway,
  GITHUB_MCP_UPSTREAM_PATH,
  githubMcpBinding,
  type PushActor,
  type SessionCatalog,
  WERFT_MCP_INSTRUCTIONS,
  WERFT_MCP_UPSTREAM_PATH,
  type WerftMcpPart,
  werftMcpBinding,
  werftMcpJudgedToolNames,
  werftMcpToolNames,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { errorOf } from "../testing/api-error.ts";
import { testCatalog } from "../testing/catalog.ts";
import { authorizerError } from "../testing/listener-refusal.ts";
import {
  createEgressAuthorizer,
  EGRESS_AUTHORIZER_PATH,
  githubMcpGrantKeyOf,
  werftMcpGrantKeyOf,
} from "./egress/egress-authorizer.ts";
import {
  threadAttachments,
  werftMcpParts,
} from "./routes/extensions/builtin/werft-mcp.ts";

const AUTHORIZER_BEARER = "authorizer-bearer-for-tests-0123456789abcdef";
const GRANT_KEY = githubMcpGrantKeyOf({
  hostname: "127.0.0.1",
  port: 1,
  token: AUTHORIZER_BEARER,
});

const WERFT_GRANT_KEY = werftMcpGrantKeyOf({
  hostname: "127.0.0.1",
  port: 1,
  token: AUTHORIZER_BEARER,
});
const WERFT_VERSION = "v9.9.9-test";

const catalog: SessionCatalog = testCatalog({
  provider: {
    kind: "anthropic",
    endpoint: "https://api.anthropic.invalid",
    auth: {
      kind: "api_key",
      value: "catalog-provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  repositories: {
    app: {
      url: "https://git.invalid/agent/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true } as const,
    },
  },
});

const settings = (
  features: Partial<AgentGitHub["features"]> = {},
): AgentGitHub => ({
  repositories: ["app"],
  features: {
    workflows: false,
    actions: false,
    checks: false,
    issues: false,
    review: false,
    ...features,
  },
  actions_allow: [],
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let serve: (request: Request) => Promise<Response>;
let gateway: ReturnType<typeof createWorkerGateway>;
let pushes: Array<{ actor: PushActor; sessionId: string }>;
let werftParts: WerftMcpPart[];

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  pushes = [];
  werftParts = werftMcpParts(
    { version: WERFT_VERSION },
    {
      statusStore: createPostgresWerftStatusStore(db),
      responseLanguageOf: (sessionId) => sessionResponseLanguage(db, sessionId),
      authorization: createAuthorizationPolicy({
        identity: schema.createDatabaseIdentityReader(db),
        agents: schema.createDatabaseAgentAuthority(db),
        sessions: schema.createPostgresSessionShareStore(db),
      }),
      threadPosts: {
        posts: schema.createPostgresThreadPostStore(db),
        sharing: { sharingOf: async () => null },
      },
    },
  );
  const store = createPostgresGitHubMcpStore(db);
  gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    catalog,
    checkpoints: acceptAllCheckpoints,
    mcp: createPostgresMcpEgressStore(db),
    githubMcp: { store, grantKey: GRANT_KEY },
    werftMcp: {
      grantKey: WERFT_GRANT_KEY,
      tools: werftMcpToolNames(werftParts),
      judged: {
        tools: werftMcpJudgedToolNames(werftParts),
        attached: threadAttachments(
          schema.createPostgresThreadPersonalSessionStore(db),
        ),
      },
    },
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
  const unused = async (): Promise<never> => {
    throw new Error("not used");
  };
  serve = createEgressAuthorizer({
    gateway,
    logger: createLogger({ sinks: [] }),
    token: AUTHORIZER_BEARER,
    werftMcp: {
      grantKey: WERFT_GRANT_KEY,
      handle: createWerftMcpServer({
        parts: werftParts,
        version: WERFT_VERSION,
      }),
    },
    githubMcp: {
      grantKey: GRANT_KEY,
      handle: createGitHubMcpServer({
        store,
        services: () => ({
          pushRequests: {
            create: unused,
            get: unused,
            snapshot: unused,
            requestIntent: async (actor, sessionId) => {
              pushes.push({ actor, sessionId });
              return { status: "unavailable" } as never;
            },
          },
          pullRequests: {
            schedule: unused,
            open: unused,
            read: unused,
            update: unused,
            comment: unused,
            setState: unused,
            merge: unused,
          },
          githubWork: {
            dispatch: unused,
            getRun: unused,
            ciStatus: unused,
            rerun: unused,
            review: unused,
          },
          attachments: { list: unused, attach: unused },
        }),
      }),
    },
  });
});

afterEach(async () => {
  await client.close();
});

async function seeded(
  options: {
    github?: AgentGitHub | null;
    remote?: boolean;
    /** The release denies the built-in `werft` server every way a release can. */
    denyWerft?: boolean;
    /** The claiming worker announces `werft_mcp`, as this build's does. */
    werft?: boolean;
    /** The session is its creator's personal one, attached to a Slack thread. */
    attached?: boolean;
  } = {},
) {
  const github = options.github === undefined ? settings() : options.github;
  const workspaceId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "default", name: "default" });
  const userId = randomUUID();
  await db.insert(schema.users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "owner",
  });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId, role: "admin" });
  const agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: "gh-agent",
    name: "gh agent",
  });
  const releaseId = `rel-${randomUUID()}`;
  const write = async () => {
    const versionId = randomUUID();
    await db.insert(schema.agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: {
        role: "r",
        instructions: "i",
        model: "claude-sonnet-5",
        capabilities: {
          tools: null,
          mcp: options.remote ? [{ server: "fake" }] : null,
          forbidden: [],
          credential_refs: options.remote ? ["mcp/fake"] : [],
        },
      },
      contentSha256: "0".repeat(64),
    });
    await db.insert(schema.agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "0".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns({ tools: ["Read"] }),
      runtimeConfigSnapshot: {
        tools: ["Read"],
        ...(options.denyWerft
          ? { mcp_deny: ["mcp__werft__*", "mcp__werft__anything"] }
          : {}),
      },
      effectiveTools: { tools: ["Read"], mcp: [] },
      policyPins: {
        tools: {
          per_tool: {
            Read: "allow",
            ...(options.remote ? { mcp__fake__whoami: "allow" } : {}),
            ...(options.denyWerft ? { mcp__werft__anything: "deny" } : {}),
          },
        },
        ...(github === null ? {} : { github }),
      },
    });
  };
  // A remote release was made before migration 0304 retired the catalog.
  await (options.remote
    ? beforeCatalogRetired(
        db,
        {
          name: "fake",
          url: "http://fake-mcp:4020/mcp",
          credentialRef: "mcp/fake",
        },
        write,
      )
    : write());
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: { storageLimitBytes: 1e15 },
    principal: {
      ownerId: workspaceId,
      actor: {
        principal: { kind: "user", id: userId },
        userId,
        workspaceId,
        apiKeyId: null,
      },
    },
    idempotencyKey: randomUUID(),
    payloadHash: "hash",
    model: TEST_MODEL,
    repository: {
      id: "app",
      url: "https://git.invalid/agent/app.git",
      branch: "main",
    },
    agentReleaseId: releaseId,
    message: "hello",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  if (options.attached) {
    // The thread's channel, as Slack just said it is not shared.
    const appId = `A${agentId.slice(0, 8).toUpperCase()}`;
    const installationId = randomUUID();
    await db.insert(schema.slackApps).values({
      id: randomUUID(),
      workspaceId,
      kind: "agent",
      agentId,
      state: "created",
      appId,
      clientId: `1.${agentId.slice(0, 8)}`,
      redirectUrl: "https://example.invalid/slack/callback",
      eventsState: "verified",
    });
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId,
      appId,
      teamId: "T1",
      status: "verified",
      botUserId: "UBOT",
      verifiedAt: new Date(),
    });
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: "C1",
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
      externalSharedAt: new Date(),
    });
    await db.insert(schema.threadPersonalSessions).values({
      sessionId: accepted.response.session_id,
      workspaceId,
      agentId,
      installationId,
      channelId: "C1",
      threadTs: "100.1",
      requesterUserId: userId,
      postMode: "allow",
    });
  }
  const launch = await launchSession(db, {
    sessionId: accepted.response.session_id,
  });
  const claim = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      ...(options.werft
        ? { capabilities: { platform_tool_trust: true, werft_mcp: true } }
        : {}),
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  const token = claim.runtime_config.mcp_servers?.[0]?.access.token;
  // request_push is an intent of the running turn: give the attempt one.
  await db
    .update(schema.turns)
    .set({ status: "running", attemptId: claim.attempt_id })
    .where(eq(schema.turns.sessionId, claim.session_id));
  return { agentId, userId, releaseId, claim, token };
}

function authorize(body: unknown) {
  return serve(
    new Request(`http://authorizer.invalid${EGRESS_AUTHORIZER_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${AUTHORIZER_BEARER}`,
      },
      body: JSON.stringify(body),
    }),
  );
}

// What the proxy does with a grant: the path on the authorizer, the
// grant's headers in place of the worker's.
async function relay(
  token: unknown,
  message: Record<string, unknown>,
  server: "github" | "werft" = "github",
) {
  const granted = await authorize({
    token,
    purpose: "mcp",
    server,
    rpc: {
      method: message.method ?? null,
      tool:
        message.method === "tools/call"
          ? ((message.params as { name: string }).name ?? null)
          : null,
    },
  });
  if (granted.status !== 200) return { status: granted.status, body: null };
  const grant = (await granted.json()) as {
    upstream: { url: string; headers: Array<[string, string]> };
  };
  const answered = await serve(
    new Request(`http://authorizer.invalid${grant.upstream.url}`, {
      method: "POST",
      headers: [
        ["content-type", "application/json"],
        ...grant.upstream.headers,
      ],
      body: JSON.stringify(message),
    }),
  );
  return {
    status: answered.status,
    body: answered.status === 200 ? ((await answered.json()) as unknown) : null,
  };
}

const GITHUB_TOKEN_SHAPES = /ghs_|ghp_|gho_|github_pat_|x-access-token/;

describe("the built-in github MCP server on stored rows", () => {
  test("the claim attaches it with the release's tools, and carries no GitHub token", async () => {
    const { releaseId, claim } = await seeded({
      github: settings({ workflows: true, checks: true, actions: true }),
    });
    expect(claim.runtime_config.mcp_servers).toEqual([
      expect.objectContaining({
        name: "github",
        binding: githubMcpBinding(releaseId),
        access: { kind: "egress_token", token: expect.any(String) },
      }),
    ]);
    expect(claim.runtime_config.tools).toEqual([
      "Read",
      "mcp__github__request_push",
      "mcp__github__open_pull_request",
      "mcp__github__get_push_request",
      "mcp__github__get_pull_request",
      "mcp__github__update_pull_request",
      "mcp__github__comment_pull_request",
      "mcp__github__close_pull_request",
      "mcp__github__reopen_pull_request",
      "mcp__github__merge_pull_request",
      // A release pin's actions runs nothing directly (94S-2406).
      "mcp__github__get_workflow_run",
      "mcp__github__get_ci_status",
      "mcp__github__list_repositories",
      "mcp__github__attach_repository",
    ]);
    expect(JSON.stringify(claim)).not.toMatch(GITHUB_TOKEN_SHAPES);
  });

  test("beside a retired catalog server it is claimed alone, and the token reaches no other", async () => {
    const { claim } = await seeded({ remote: true });
    const servers = claim.runtime_config.mcp_servers ?? [];
    expect(servers.map((server) => server.name)).toEqual(["github"]);
    const token = servers[0]?.access.token;
    const remote = await authorize({
      token,
      purpose: "mcp",
      server: "fake",
      rpc: { method: "tools/call", tool: "whoami" },
    });
    expect(remote.status).toBe(403);
    // Refused as the retired server the session's release named, with its
    // receipt, and not as a name the session has no route for.
    const refusals = (
      await db.select({ result: schema.receipts.result }).from(schema.receipts)
    )
      .map(({ result }) => result as { reason?: string; server_id?: string })
      .filter((result) => result?.reason !== undefined);
    expect(refusals).toEqual([
      expect.objectContaining({ reason: "catalog_moved", server_id: "fake" }),
    ]);
    const builtin = await relay(token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(builtin.status).toBe(200);
  });

  test("a checkpoint made before the server was attached still restores", async () => {
    const { claim } = await seeded({ github: settings({ actions: true }) });
    const { mcp_servers: _servers, ...unattached } = claim.runtime_config;
    expect(claim.restore_runtime_configs).toContainEqual({
      ...unattached,
      tools: ["Read"],
    });
  });

  test("a checkpoint made before get_pull_request was added still restores", async () => {
    const { claim } = await seeded({ github: settings({ actions: true }) });
    const current = claim.runtime_config;
    expect(claim.restore_runtime_configs?.[0]).toMatchObject({
      tools: ["Read"],
    });
    // Nor any tool added after it.
    expect(claim.restore_runtime_configs).toContainEqual({
      ...current,
      tools: current.tools.filter(
        (tool) =>
          tool !== "mcp__github__get_pull_request" &&
          tool !== "mcp__github__get_ci_status",
      ),
    });
  });

  test("a checkpoint made before get_ci_status was added still restores (94S-2398)", async () => {
    const { claim } = await seeded({ github: settings({ actions: true }) });
    const current = claim.runtime_config;
    expect(current.tools).toContain("mcp__github__get_ci_status");
    expect(claim.restore_runtime_configs).toContainEqual({
      ...current,
      tools: current.tools.filter(
        (tool) => tool !== "mcp__github__get_ci_status",
      ),
    });
  });

  test("a checkpoint made while an old pin's actions still ran workflows restores (94S-2406)", async () => {
    const { claim } = await seeded({ github: settings({ actions: true }) });
    const current = claim.runtime_config;
    expect(current.tools).not.toContain("mcp__github__dispatch_workflow");
    const before = claim.restore_runtime_configs?.find((config) =>
      config.tools.includes("mcp__github__dispatch_workflow"),
    );
    expect(before?.tools).toContain("mcp__github__rerun_workflow");
    expect(before?.mcp_servers).toEqual(current.mcp_servers);
  });

  test("beside a retired catalog server, the configs a claim offers are today's only, none with that server", async () => {
    const { claim } = await seeded({ remote: true });
    expect(
      claim.restore_runtime_configs?.map((config) => [
        config.mcp_servers?.map((server) => server.name),
        config.tools.includes("mcp__github__get_pull_request"),
        config.tools.some((tool) => tool.startsWith("mcp__github__")),
      ]),
    ).toEqual([
      [undefined, false, false],
      [["github"], false, true],
    ]);
  });

  test("a release without GitHub settings attaches no server", async () => {
    const { claim } = await seeded({ github: null });
    expect(claim.runtime_config.mcp_servers).toBeUndefined();
    expect(claim.runtime_config.tools).toEqual(["Read"]);
  });

  test("a call reaches the server for the token's session, as its creator and agent", async () => {
    const { claim, token, agentId, userId } = await seeded();
    expect(
      await authorize({
        token,
        purpose: "mcp",
        server: "github",
        rpc: { method: "initialize", tool: null },
      }).then((response) => response.json()),
    ).toMatchObject({
      session_id: claim.session_id,
      upstream: { url: GITHUB_MCP_UPSTREAM_PATH },
    });
    const listed = await relay(token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(
      (
        listed.body as { result: { tools: Array<{ name: string }> } }
      ).result.tools.map((tool) => tool.name),
    ).toEqual([
      "request_push",
      "open_pull_request",
      "get_push_request",
      "get_pull_request",
      "update_pull_request",
      "comment_pull_request",
      "close_pull_request",
      "reopen_pull_request",
      "merge_pull_request",
      "list_repositories",
      "attach_repository",
    ]);
    // What the model reads over the wire says how to read an attach.
    const attach = (
      listed.body as {
        result: { tools: Array<{ name: string; description: string }> };
      }
    ).result.tools.find((tool) => tool.name === "attach_repository");
    expect(attach?.description).toContain(
      "git ls-tree -r <repository_id>/<branch>",
    );
    const called = await relay(token, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "request_push", arguments: {} },
    });
    expect(called.status).toBe(200);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.sessionId).toBe(claim.session_id);
    expect(pushes[0]?.actor.caller.actor).toMatchObject({
      principal: { kind: "user", id: userId },
      userId,
      agentId,
    });
  });

  test("a tool of a feature the release turned off is refused at the proxy's question", async () => {
    const { token } = await seeded();
    const refused = await relay(token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "dispatch_workflow",
        arguments: { workflow: "ci.yml", ref: "main" },
      },
    });
    expect(refused.status).toBe(403);
  });

  test("switching GitHub off refuses the next exchange", async () => {
    const { token, agentId } = await seeded();
    await db
      .update(schema.agents)
      .set({ githubEnabled: false })
      .where(eq(schema.agents.id, agentId));
    const refused = await relay(token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(refused.status).toBe(403);
  });

  test("the server's route takes only a signed grant and one POSTed message", async () => {
    const { token } = await seeded();
    const unsigned = await serve(
      new Request(`http://authorizer.invalid${GITHUB_MCP_UPSTREAM_PATH}`, {
        method: "POST",
        headers: { authorization: `Bearer ${AUTHORIZER_BEARER}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(unsigned.status).toBe(401);
    // The engine's MCP client reads only the status; the body is the
    // authorizer's `/v1` shape, as each of its other answers.
    expect(await errorOf(unsigned)).toEqual(
      authorizerError({
        code: "UNAUTHORIZED",
        message: "A GitHub MCP grant is required",
      }),
    );
    const granted = (await (
      await authorize({
        token,
        purpose: "mcp",
        server: "github",
        rpc: { method: null, tool: null },
      })
    ).json()) as { upstream: { headers: Array<[string, string]> } };
    const headers = granted.upstream.headers;
    expect(
      (
        await serve(
          new Request(`http://authorizer.invalid${GITHUB_MCP_UPSTREAM_PATH}`, {
            method: "GET",
            headers,
          }),
        )
      ).status,
    ).toBe(405);
    expect(
      (
        await serve(
          new Request(`http://authorizer.invalid${GITHUB_MCP_UPSTREAM_PATH}`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              jsonrpc: "2.0",
              method: "notifications/initialized",
            }),
          }),
        )
      ).status,
    ).toBe(202);
  });
});

describe("the built-in werft MCP server on stored rows", () => {
  const grantFor = async (token: unknown, server: "github" | "werft") =>
    (
      (await (
        await authorize({
          token,
          purpose: "mcp",
          server,
          rpc: { method: "tools/list", tool: null },
        })
      ).json()) as {
        upstream: { url: string; headers: Array<[string, string]> };
      }
    ).upstream;
  const call = (path: string, headers: Array<[string, string]>) =>
    serve(
      new Request(`http://authorizer.invalid${path}`, {
        method: "POST",
        headers: [["content-type", "application/json"], ...headers],
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );

  // Every session has it, last, whatever its release says of GitHub, MCP
  // tools or their policy.
  const releases: Array<[string, Parameters<typeof seeded>[0]]> = [
    ["has no GitHub settings", { github: null }],
    ["has GitHub settings", { github: settings() }],
    ["named a retired catalog server", { remote: true }],
    [
      "denies its tools by name, by server and by policy",
      { github: null, denyWerft: true },
    ],
  ];
  for (const [what, release] of releases) {
    test(`a session whose release ${what} has it`, async () => {
      const { claim } = await seeded({ ...release, werft: true });
      expect(claim.runtime_config.mcp_servers?.at(-1)).toEqual(
        expect.objectContaining({ name: "werft", binding: werftMcpBinding() }),
      );
      // None of its tools is in the list a checkpoint is stamped with.
      expect(
        claim.runtime_config.tools.filter((tool) =>
          tool.startsWith("mcp__werft__"),
        ),
      ).toEqual([]);
    });
  }

  test("its handshake reaches the session through the authorizer, with the instructions and the build's version", async () => {
    const { token } = await seeded({ github: null, werft: true });
    const answered = await relay(
      token,
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      "werft",
    );
    expect(answered.status).toBe(200);
    expect(answered.body).toMatchObject({
      result: {
        serverInfo: { name: "werft", version: WERFT_VERSION },
        instructions: WERFT_MCP_INSTRUCTIONS,
      },
    });
  });

  test("a release that denies it still reaches it, and it lists what its parts serve", async () => {
    const { token } = await seeded({
      github: null,
      denyWerft: true,
      werft: true,
    });
    const listed = await relay(
      token,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "werft",
    );
    expect(listed.status).toBe(200);
    expect(
      (
        listed.body as { result: { tools: Array<{ name: string }> } }
      ).result.tools.map((tool) => tool.name),
    ).toEqual([...werftMcpToolNames(werftParts), "post_to_thread"]);
  });

  // [Security] The post tool, on stored rows, from the claim to the outbox.
  const POST = {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "post_to_thread", arguments: { text: "The summary." } },
  };
  const posts = () =>
    db
      .select({
        kind: schema.slackOutbox.kind,
        channelId: schema.slackOutbox.channelId,
        threadTs: schema.slackOutbox.threadTs,
        sessionId: schema.slackOutbox.sessionId,
        sessionLinkId: schema.slackOutbox.sessionLinkId,
        body: schema.slackOutbox.body,
      })
      .from(schema.slackOutbox);

  test("a session attached to no thread is not claimed the post tool, and its call of it is refused and posts nothing", async () => {
    const { claim, token } = await seeded({ github: null, werft: true });
    expect(JSON.stringify(claim.runtime_config)).not.toContain(
      "post_to_thread",
    );
    // What the worker was claimed is not what is trusted: the call itself.
    const refused = await relay(token, POST, "werft");
    expect(refused.status).toBe(403);
    expect(await posts()).toEqual([]);
    // Every other tool of the server stays open to it.
    const read = await relay(
      token,
      { ...POST, params: { name: "get_status", arguments: {} } },
      "werft",
    );
    expect(read.status).toBe(200);
  });

  test("a session attached to a thread is claimed it untrusted, and its call posts once to that thread under its requester's name", async () => {
    const { claim, token } = await seeded({
      github: null,
      werft: true,
      attached: true,
    });
    expect(
      claim.runtime_config.tools.filter((tool) =>
        tool.startsWith("mcp__werft__"),
      ),
    ).toEqual(["mcp__werft__post_to_thread"]);
    expect(claim.runtime_config.mcp_servers?.at(-1)?.trusted).toEqual(
      werftMcpToolNames(werftParts).map((tool) => `mcp__werft__${tool}`),
    );
    const said = (answered: Awaited<ReturnType<typeof relay>>) =>
      (answered.body as { result: { content: { text: string }[] } }).result
        .content[0]?.text;
    expect(said(await relay(token, POST, "werft"))).toBe(
      "Posted to the thread.",
    );
    expect(said(await relay(token, POST, "werft"))).toBe(
      "This text was already posted to the thread. It was not posted again.",
    );
    expect(await posts()).toEqual([
      {
        kind: "thread_post",
        channelId: "C1",
        threadTs: "100.1",
        sessionId: claim.session_id,
        sessionLinkId: null,
        body: { text: "The summary.", posted_by: "owner" },
      },
    ]);
    // A thread or a channel in the arguments is refused, not followed.
    const aimed = await relay(
      token,
      {
        ...POST,
        params: {
          name: "post_to_thread",
          arguments: { text: "Elsewhere.", channel: "C9", thread_ts: "9.9" },
        },
      },
      "werft",
    );
    expect(said(aimed)).toStartWith("Invalid arguments:");
    expect(await posts()).toHaveLength(1);
  });

  test("a grant for one built-in server does not open the other", async () => {
    const { token } = await seeded({ werft: true });
    const werft = await grantFor(token, "werft");
    const github = await grantFor(token, "github");
    expect(werft.url).toBe(WERFT_MCP_UPSTREAM_PATH);
    expect(github.url).toBe(GITHUB_MCP_UPSTREAM_PATH);
    expect((await call(werft.url, werft.headers)).status).toBe(200);
    expect((await call(github.url, github.headers)).status).toBe(200);
    expect((await call(werft.url, github.headers)).status).toBe(401);
    expect((await call(github.url, werft.headers)).status).toBe(401);
    // Nor does the authorizer's own bearer.
    expect(
      (
        await call(werft.url, [
          ["authorization", `Bearer ${AUTHORIZER_BEARER}`],
        ])
      ).status,
    ).toBe(401);
  });

  test("it answers no secret: neither a grant nor a token is in what it returns", async () => {
    const { token } = await seeded({ github: null, werft: true });
    for (const method of ["initialize", "tools/list"]) {
      const answered = await relay(
        token,
        { jsonrpc: "2.0", id: 1, method, params: {} },
        "werft",
      );
      const text = JSON.stringify(answered.body);
      expect(text).not.toContain(String(token));
      expect(text).not.toMatch(GITHUB_TOKEN_SHAPES);
    }
  });

  test("its status tool reads the session's own rows, names them to the workspace's owner, and returns no secret", async () => {
    const { agentId, token } = await seeded({
      github: settings(),
      werft: true,
    });
    const [agent] = await db
      .select({ workspaceId: schema.agents.workspaceId })
      .from(schema.agents)
      .where(eq(schema.agents.id, agentId));
    if (agent === undefined) throw new Error("no agent");
    const { workspaceId } = agent;
    // Secret-shaped values in every column next to what the tool reads.
    const secret = (what: string) =>
      `werft-test-secret-${what}-${randomUUID()}`;
    const secrets = {
      repository: secret("repository"),
      signing: secret("signing"),
      client: secret("client"),
      bot: secret("bot"),
      identity: secret("identity"),
    };
    await db
      .insert(schema.catalogRepositories)
      .values({
        id: "app",
        owner: "acme",
        name: "app",
        url: "https://git.invalid/agent/app.git",
        branch: "main",
        authKind: "bearer",
        auth: { kind: "bearer", stored: secrets.repository },
        credentialSource: "stored",
        source: "import",
      })
      .onConflictDoUpdate({
        target: schema.catalogRepositories.id,
        set: {
          owner: "acme",
          name: "app",
          authKind: "bearer",
          auth: { kind: "bearer", stored: secrets.repository },
          credentialSource: "stored",
        },
      });
    const appRow = randomUUID();
    await db.insert(schema.githubApps).values({
      id: appRow,
      workspaceId,
      appId: 77,
      slug: "werft-test",
      name: "werft test",
      htmlUrl: "https://github.invalid/apps/werft-test",
      apiBase: "https://api.github.invalid",
    });
    await db.insert(schema.githubInstallationSnapshots).values({
      connectionId: appRow,
      appId: 77,
      installations: [{ id: 1, suspendedAt: null }],
      readAt: new Date(),
    });
    await db.insert(schema.slackApps).values({
      id: randomUUID(),
      workspaceId,
      kind: "agent",
      agentId,
      state: "created",
      appId: "A0TEST",
      clientId: "1.2",
      redirectUrl: "https://werft.invalid/slack/callback",
      signingSecretRef: secrets.signing,
      clientSecretRef: secrets.client,
      botTokenRef: secrets.bot,
    });
    const installationId = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId,
      appId: "A0TEST",
      teamId: "T0TEST",
      botUserId: "U0BOT",
      status: "verified",
      verifiedAt: new Date(),
    });
    await db.insert(schema.agentIdentities).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      provider: "slack_bot",
      installationId,
      externalPrincipalId: "U0BOT",
      credentialRef: secrets.identity,
    });
    for (const [channelId, kind, name] of [
      ["C0PUBLIC", "public_channel", "general"],
      ["C0PRIVATE", "private_channel", "launch-plans"],
    ] as const) {
      await db
        .insert(schema.channelContexts)
        .values({ id: randomUUID(), workspaceId, teamId: "T0TEST", channelId });
      await db.insert(schema.conversations).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        kind: "channel",
        teamId: "T0TEST",
        channelId,
        channelName: name,
      });
      await db.insert(schema.surfaceBindings).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: channelId,
        surfaceKind: kind,
        mode: "on",
        ceilingActions: [],
        ceilingDisclosure: "full",
      });
    }

    // Codex review: another agent's binding calls a channel private that
    // this agent's binding still calls public, and another Slack team has a
    // conversation under the same channel id. Neither name may come out.
    const otherAgent = randomUUID();
    await fixtureAgent(db, {
      id: otherAgent,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "other-agent",
      name: "other agent",
    });
    await db.insert(schema.channelContexts).values({
      id: randomUUID(),
      workspaceId,
      teamId: "T0TEST",
      channelId: "C0FLIP",
    });
    await db.insert(schema.conversations).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      kind: "channel",
      teamId: "T0TEST",
      channelId: "C0FLIP",
      channelName: "flipped-secret",
    });
    // The other agent's own app, installed in the same Slack team.
    const otherInstallation = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: otherInstallation,
      workspaceId,
      appId: "A0SECOND",
      teamId: "T0TEST",
      botUserId: "U0SECONDBOT",
      status: "verified",
      verifiedAt: new Date(),
    });
    for (const [owner, kind, installedAs] of [
      [agentId, "public_channel", installationId],
      [otherAgent, "private_channel", otherInstallation],
    ] as const) {
      await db.insert(schema.surfaceBindings).values({
        id: randomUUID(),
        workspaceId,
        agentId: owner,
        surface: "slack",
        installationId: installedAs,
        externalSurfaceId: "C0FLIP",
        surfaceKind: kind,
        mode: "on",
        ceilingActions: [],
        ceilingDisclosure: "full",
      });
    }
    // Another Slack team where the other agent hears a public C0PUBLIC.
    const otherTeamInstallation = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: otherTeamInstallation,
      workspaceId,
      appId: "A0OTHER",
      teamId: "T0OTHER",
      botUserId: "U0OTHERBOT",
      status: "verified",
      verifiedAt: new Date(),
    });
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId: otherAgent,
      surface: "slack",
      installationId: otherTeamInstallation,
      externalSurfaceId: "C0PUBLIC",
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "full",
    });
    await db.insert(schema.channelContexts).values({
      id: randomUUID(),
      workspaceId,
      teamId: "T0OTHER",
      channelId: "C0PUBLIC",
    });
    await db.insert(schema.conversations).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      kind: "channel",
      teamId: "T0OTHER",
      channelId: "C0PUBLIC",
      channelName: "other-team-secret",
    });

    const called = await relay(
      token,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_status", arguments: {} },
      },
      "werft",
    );
    expect(called.status).toBe(200);
    const result = (
      called.body as {
        result: {
          isError?: boolean;
          structuredContent: Record<string, unknown>;
        };
      }
    ).result;
    expect(result.isError).toBeUndefined();
    // The session's starter owns the workspace: every name but the private
    // channel's, which only a member of it sees once a session came from it.
    expect(result.structuredContent).toMatchObject({
      werft: { version: WERFT_VERSION },
      details: "shown",
      github: {
        state: "connected",
        app: "connected",
        agent: "on",
        repositories: ["acme/app"],
      },
      slack: {
        state: "connected",
        app: "connected",
        identity: "connected",
        channels: [
          { id: "C0PUBLIC", name: "general", private: false, listen: "free" },
        ],
      },
      tools: { tools: ["Read"] },
    });
    const text = JSON.stringify(called.body);
    for (const value of Object.values(secrets)) {
      expect(text).not.toContain(value);
    }
    for (const name of [
      "launch-plans",
      "flipped-secret",
      "other-team-secret",
    ]) {
      expect(text).not.toContain(name);
    }
  });

  test("its status tool names nothing when the running turn's requester, not the starter, is outside the agent", async () => {
    const { agentId, claim, token } = await seeded({ werft: true });
    const [agent] = await db
      .select({ workspaceId: schema.agents.workspaceId })
      .from(schema.agents)
      .where(eq(schema.agents.id, agentId));
    if (agent === undefined) throw new Error("no agent");
    const outsider = randomUUID();
    await db.insert(schema.users).values({
      id: outsider,
      email: `${outsider}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "outsider",
    });
    await db.insert(schema.memberships).values({
      workspaceId: agent.workspaceId,
      userId: outsider,
      role: "member",
    });
    const detailsFor = async (requester: {
      kind: string;
      id: string;
      auth: unknown;
    }) => {
      await db
        .update(schema.turns)
        .set({
          requesterKind: requester.kind,
          requesterId: requester.id,
          requesterAuth: requester.auth,
        })
        .where(eq(schema.turns.sessionId, claim.session_id));
      const called = await relay(
        token,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_status", arguments: {} },
        },
        "werft",
      );
      return (
        called.body as { result: { structuredContent: { details: string } } }
      ).result.structuredContent.details;
    };
    const [turn] = await db
      .select({
        id: schema.turns.requesterId,
        auth: schema.turns.requesterAuth,
      })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, claim.session_id));
    if (turn?.id == null) throw new Error("no turn");
    const starter = turn.id;
    expect(
      await detailsFor({ kind: "user", id: starter, auth: turn.auth }),
    ).toBe("shown");
    expect(
      await detailsFor({ kind: "user", id: outsider, auth: turn.auth }),
    ).toBe("hidden");
    // A push follow-up acts for its root's requester, not the approver.
    expect(
      await detailsFor({
        kind: "user",
        id: starter,
        auth: {
          method: "push_decision",
          root: { requester_kind: "user", requester_id: outsider },
        },
      }),
    ).toBe("hidden");
  });
});
