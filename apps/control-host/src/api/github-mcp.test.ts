import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AgentGitHub,
  GITHUB_CEILING_DEFAULT,
  GITHUB_MCP_FIXED_TOOLS,
  permissionModeOf,
  type RoutineLocalTime,
  type RoutineTimeZone,
  SESSION_SCOPE_VALUES,
  specSourceSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresAgentEmergencyStopStore,
  createPostgresAuditLogReader,
  createPostgresGitHubGateStore,
  createPostgresGitHubMcpStore,
  createPostgresLookAroundProposals,
  createPostgresMcpEgressStore,
  createPostgresMemberStore,
  createPostgresPullRequests,
  createPostgresSessionAttributionStore,
  createPostgresSessionPushes,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  turnRowPlace,
} from "@werft-ai/db";
import { createPostgresWorkTakeOver } from "@werft-ai/db/github-work";
import * as tables from "@werft-ai/db/schema";
import { answerAs } from "@werft-ai/db/testing/asking-session";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { workerOf } from "@werft-ai/db/testing/gateway";
import { launchSession } from "@werft-ai/db/testing/launches";
import { memberManageAllow } from "@werft-ai/db/testing/member-manage-allow";
import { idOf, person } from "@werft-ai/db/testing/people";
import { beforeCatalogRetired } from "@werft-ai/db/testing/retired-catalog";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
  TEST_MODEL,
} from "@werft-ai/db/testing/spec-pins";
import { createGitHubConnection } from "@werft-ai/forge-github";
import { createLogger } from "@werft-ai/observability";
import {
  createAuthorizationPolicy,
  createGitHubGate,
  createGitHubMcpServer,
  createPullRequestService,
  createWerftMcpServer,
  createWorkerGateway,
  emptyPermissionPolicy,
  GITHUB_MCP_UPSTREAM_PATH,
  githubMcpBinding,
  type PushActor,
  SecretKey,
  type SessionCatalog,
  signBuiltinMcpGrant,
  WERFT_CODE_CHANNEL_TOOL,
  WERFT_MCP_INSTRUCTIONS,
  WERFT_MCP_UPSTREAM_PATH,
  WERFT_PROPOSE_TASK_TOOL,
  type WerftMcpPart,
  werftMcpBinding,
  werftMcpToolNames,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import {
  HEAD,
  PUSHED,
  pullRequestWorld,
} from "@werft-ai/platform/testing/pull-request-world";
import { openTools } from "@werft-ai/platform/testing/session-tools";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { maskForReader, REDACTED, sanitizeText } from "@werft-ai/system";
import { type FakeGitHub, startFakeGitHub } from "@werft-ai/testkit";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { errorOf } from "../testing/api-error.ts";
import { testCatalog } from "../testing/catalog.ts";
import { authorizerError } from "../testing/listener-refusal.ts";
import { wireAgentStatus } from "../wiring/agent-status.ts";
import { wireWerftMcpStores } from "../wiring/werft-mcp.ts";
import {
  createEgressAuthorizer,
  EGRESS_AUTHORIZER_PATH,
  githubMcpGrantKeyOf,
  werftMcpGrantKeyOf,
} from "./egress/egress-authorizer.ts";
import { werftMcpParts } from "./routes/extensions/builtin/werft-mcp.ts";

const AUTHORIZER_BEARER = "authorizer-bearer-for-tests-0123456789abcdef";
const MASTER_KEY_HEX = randomBytes(32).toString("hex");
// Each call reads the master key anew, as each API replica does at its start:
// the gateway that signs and the listener that checks share no key object.
const replicaKeys = () => {
  const masterKey = SecretKey.fromHex(MASTER_KEY_HEX, "test");
  return {
    github: githubMcpGrantKeyOf(masterKey),
    werft: werftMcpGrantKeyOf(masterKey),
  };
};
const SIGNING = replicaKeys();
const CHECKING = replicaKeys();
// Keys that are not the API's own.
const OTHER_GITHUB_KEY = createHmac("sha256", AUTHORIZER_BEARER)
  .update("werft github mcp grant v1")
  .digest();
const OTHER_WERFT_KEY = createHmac("sha256", AUTHORIZER_BEARER)
  .update("werft werft mcp grant v1")
  .digest();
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
    review: false,
    ...features,
  },
  actions_allow: [],
});

const unused = async (): Promise<never> => {
  throw new Error("not used");
};
/** The services no call here reaches. */
const unusedServices = {
  githubWork: {
    dispatch: unused,
    hasBranch: unused,
    mergeStatus: unused,
    readCiLog: unused,
    rerun: unused,
    review: unused,
  },
  attachments: { list: unused, attach: unused },
  followReviews: async () => {},
  mentions: { asked: async () => false, answer: unused },
};

let client: PGlite;
let db: PgliteDatabase<typeof tables>;
let serve: (request: Request) => Promise<Response>;
let gateway: ReturnType<typeof createWorkerGateway>;
let opens: Array<{ actor: PushActor; sessionId: string }>;
/** What the GitHub gate was asked for by the repository route. */
let clones: Array<{ purpose: string }>;
let werftParts: WerftMcpPart[];
// The services a test wants in place of the recording stubs, made with the
// authorization the call's session is bound to.
let realServices:
  | Parameters<typeof createGitHubMcpServer>[0]["services"]
  | null;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables });
  opens = [];
  clones = [];
  realServices = null;
  const authorization = createAuthorizationPolicy({
    identity: schema.createDatabaseIdentityReader(db),
    agents: schema.createDatabaseAgentAuthority(db),
    sessions: schema.createPostgresSessionShareStore(db),
  });
  werftParts = werftMcpParts(
    { version: WERFT_VERSION },
    {
      ...wireWerftMcpStores(db),
      documentPlaces: { serverOf: async () => null, placeOf: async () => null },
      authorization,
      lookAroundProposals: createPostgresLookAroundProposals(db, {
        openForMs: async () => 86_400_000,
      }),
      lookAroundTargets: async () => "unchecked",
      lookAroundChanges: async () => ({ at: 0, undated: null }),
      waitReader: {
        readToArm: async () => {
          throw new Error("not used");
        },
      },
      waitEndTextOf: async () => "",
      waitTimeZoneOf: async () => null,
      timeZoneOfCall: async () => null,
      waitTimeTextOf: () => "",
      waitReadErrorOf: () => null,
      consoleOrigin: null,
      logger: { warn() {} },
      channels: {
        sharing: { sharingOf: async () => null },
      },
      webPages: {
        readsFor: async () => false,
        read: async () => ({ outcome: "unavailable" }),
      },
      ownRoutines: {
        availableTo: async () => false,
        list: async () => [],
        draft: async () => ({ outcome: "not_asked" }),
        reschedule: async () => ({ outcome: "not_asked" }),
        pause: async () => ({ outcome: "not_asked" }),
      },
    },
  ).concat(
    wireAgentStatus({
      db,
      consoleOrigin: null,
      readers: { settle: async () => {} },
      authorization,
      pendingRequests: {
        listAnswerable: async () => ({ items: [], more: false }),
      },
      version: WERFT_VERSION,
      objectStoreUrl: null,
      minReleaseAgeDays: async () => 7,
    }).parts,
  );
  const store = createPostgresGitHubMcpStore(db);
  gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    catalog,
    checkpoints: acceptAllCheckpoints,
    authorization,
    pending: createPostgresWorkerPendingStore(db),
    mcp: createPostgresMcpEgressStore(db),
    github: {
      grant: async (work: { purpose: string }) => {
        clones.push(work);
        return { gitCredential: { username: "x", password: "y" } };
      },
    } as never,
    githubMcp: { store, grantKey: SIGNING.github },
    werftMcp: {
      grantKey: SIGNING.werft,
      tools: werftMcpToolNames(werftParts),
    },
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
  serve = createEgressAuthorizer({
    gateway,
    logger: createLogger({ sinks: [] }),
    token: AUTHORIZER_BEARER,
    werftMcp: {
      grantKey: CHECKING.werft,
      handle: createWerftMcpServer({
        parts: werftParts,
        version: WERFT_VERSION,
      }),
    },
    githubMcp: {
      grantKey: CHECKING.github,
      handle: createGitHubMcpServer({
        store,
        tools: openTools,
        consoleOrigin: null,
        authorization,
        services: (bound) =>
          realServices?.(bound) ?? {
            ...unusedServices,
            pullRequests: {
              open: async (actor, sessionId) => {
                opens.push({ actor, sessionId });
                return {} as never;
              },
              update: unused,
              comment: unused,
              closeOther: unused,
              merge: unused,
            },
          },
      }),
    },
  });
});

afterEach(async () => {
  await client.close();
});

/** The session shown to its starter alone. */
const readAlone = (sessionId: string, workspaceId: string) =>
  db
    .insert(schema.sessionShares)
    .values({ sessionId, ownerId: workspaceId, workspaceId, scope: "private" })
    .onConflictDoUpdate({
      target: schema.sessionShares.sessionId,
      set: { scope: "private" },
    });

async function seeded(
  options: {
    github?: AgentGitHub | null;
    remote?: boolean;
    /** The release denies the built-in `werft` server every way a release can. */
    denyWerft?: boolean;
    /** The claiming worker announces `werft_mcp`, as this build's does. */
    werft?: boolean;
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
    .values({ workspaceId, userId, role: "owner" });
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
  // A call is judged on who asked for the running turn: give the attempt one.
  await db
    .update(schema.turns)
    .set({ status: "running", attemptId: claim.attempt_id })
    .where(eq(schema.turns.sessionId, claim.session_id));
  const worker = workerOf(claim, launch.executionId);
  return { agentId, userId, releaseId, claim, token, worker };
}

/** Its engine has no auto mode from here on, so it asks a person. */
async function asksAPerson(sessionId: string) {
  const [row] = await db
    .select({ specSource: schema.sessions.specSource })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  const source = specSourceSchema.parse(row?.specSource);
  const asks = {
    ...source,
    connection: { ...source.connection, kind: "litellm" as const },
    model: "gpt-5",
  };
  expect(permissionModeOf(asks)).toBe("default");
  await db
    .update(schema.sessions)
    .set({ specSource: asks })
    .where(eq(schema.sessions.id, sessionId));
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
      // A release pin's actions runs nothing directly (94S-2406).
      "mcp__github__open_pull_request",
      "mcp__github__update_pull_request",
      "mcp__github__comment_pull_request",
      "mcp__github__answer_comment",
      "mcp__github__close_other_pull_request",
      "mcp__github__merge_pull_request",
      "mcp__github__read_merge_status",
      "mcp__github__read_ci_log",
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

  test("a checkpoint made with the tools of an earlier version still restores", async () => {
    const { claim } = await seeded({ github: settings({ workflows: true }) });
    const current = claim.runtime_config;
    expect(current.tools.join()).not.toMatch(
      /request_push|get_|close_pull|reopen_/,
    );
    // The lists of each version since the oldest checkpoint there can be.
    const first = [
      "request_push",
      "open_pull_request",
      "get_push_request",
      "update_pull_request",
      "comment_pull_request",
      "close_pull_request",
      "reopen_pull_request",
      "merge_pull_request",
      "get_workflow_run",
      "list_repositories",
      "attach_repository",
    ];
    for (const added of [
      [],
      ["get_pull_request"],
      ["get_pull_request", "get_ci_status"],
    ]) {
      const { tools: _tools, ...unchanged } = current;
      const had = claim.restore_runtime_configs?.find(
        ({ tools }) => tools.length === 1 + first.length + added.length,
      );
      expect(had).toMatchObject(unchanged);
      expect([...(had?.tools ?? [])].sort()).toEqual(
        [
          "Read",
          ...[...first, ...added].map((tool) => `mcp__github__${tool}`),
        ].sort(),
      );
    }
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

  test("beside a retired catalog server, no config a claim offers has that server", async () => {
    const { claim } = await seeded({ remote: true });
    const offered = claim.restore_runtime_configs ?? [];
    expect(offered.length).toBeGreaterThan(1);
    for (const config of offered) {
      const github = config.tools.some((tool) =>
        tool.startsWith("mcp__github__"),
      );
      expect(config.mcp_servers?.map((server) => server.name)).toEqual(
        github ? ["github"] : undefined,
      );
    }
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
      "open_pull_request",
      "update_pull_request",
      "comment_pull_request",
      "answer_comment",
      "close_other_pull_request",
      "merge_pull_request",
      "read_merge_status",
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
      params: { name: "open_pull_request", arguments: { head: "fix/it" } },
    });
    expect(called.status).toBe(200);
    expect(opens).toHaveLength(1);
    expect(opens[0]?.sessionId).toBe(claim.session_id);
    expect(opens[0]?.actor.caller.actor).toMatchObject({
      principal: { kind: "user", id: userId },
      userId,
      agentId,
    });
  });

  // The engine asks a person for a merge, review or workflow call. A worker
  // that skips that stage and calls the server is held to the same records.
  describe("a merge in a session whose engine asks a person", () => {
    const MERGE = "mcp__github__merge_pull_request";
    /** One an allow may be kept for; a merge is allowed a call at a time. */
    const REVIEW = "mcp__github__submit_review";
    const sha = (id: string) => createHash("sha1").update(id).digest("hex");
    const args = (id: string, tool = MERGE) =>
      tool === REVIEW
        ? { number: 7, commit_id: sha(id), event: "APPROVE" }
        : {
            number: 7,
            title: "Fix",
            opened_by: "octocat",
            commit_sha: sha(id),
          };
    const called = (tool: string) => (token: unknown, id: string) =>
      relay(token, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: tool.replace("mcp__github__", ""),
          arguments: args(id, tool),
        },
      });
    const merge = called(MERGE);
    const review = called(REVIEW);
    // `approval_missing`, or what lies past the check: the services, which
    // these tests leave unwired.
    const outcome = (answer: { status: number; body: unknown }) => {
      const text = (
        answer.body as { result: { content: Array<{ text: string }> } }
      ).result.content[0]?.text;
      const body = JSON.parse(text ?? "{}") as { error?: { code: string } };
      return body.error?.code;
    };
    const asking = async () => {
      const seed = await seeded({ github: settings({ review: true }) });
      const [home] = await db
        .select({ workspaceId: schema.memberships.workspaceId })
        .from(schema.memberships)
        .where(eq(schema.memberships.userId, seed.userId));
      await db.insert(schema.githubWorkspaceSettings).values({
        workspaceId: home?.workspaceId ?? "",
        ceiling: { ...GITHUB_CEILING_DEFAULT, review: true },
      });
      await asksAPerson(seed.claim.session_id);
      const [turn] = await db
        .select({ id: schema.turns.id })
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, seed.claim.session_id));
      let ended = 0;
      let answered = 0;
      const allow = async (
        id: string,
        overrides: {
          attemptId?: string;
          tool?: string;
          /** What its digest is taken over, where that is not `args`. */
          input?: Record<string, unknown>;
          /** What its card showed, where that is not the call's input. */
          shown?: Record<string, unknown>;
          /** Kept for the session, given by this person. */
          keptBy?: string;
          decision?: "deny";
          /** Given before who allowed was recorded. */
          unrecorded?: true;
          /** What the worker said of it. */
          settled?: "cancelled" | "answered";
          /** Parked, its grant's call not yet spent. */
          parked?: true;
          /** Given by this person, who is not the session's starter. */
          by?: string;
          /** Asked on a turn long over, whose requester is this person. */
          askedBy?: string;
          /**
           * Parked on a turn and attempt long over, then carried on by the
           * running turn: its grant is the running turn's, under this attempt.
           */
          moved?: {
            toAnotherAttempt?: true;
            toAnotherTurn?: true;
            consumed?: true;
          };
        } = {},
      ) => {
        const requestId = `req-${randomUUID()}`;
        const [owner] = await db
          .select({ ownerId: schema.sessions.ownerId })
          .from(schema.sessions)
          .where(eq(schema.sessions.id, seed.claim.session_id));
        const giver = overrides.keptBy ?? overrides.by ?? seed.userId;
        const subject = {
          principal: {
            kind: "user",
            id: giver,
            workspace_id: owner?.ownerId,
            role: "owner",
            scopes: [...SESSION_SCOPE_VALUES],
          },
          actor_user_id: giver,
          surface: { kind: "web" },
        };
        let asked = turn?.id ?? 0;
        if (overrides.moved !== undefined || overrides.askedBy !== undefined) {
          const [run] = await db
            .select()
            .from(schema.turns)
            .where(eq(schema.turns.id, turn?.id ?? 0));
          if (run === undefined) throw new Error("no turn");
          ended += 1;
          const [old] = await db
            .insert(schema.turns)
            .values({
              sessionId: seed.claim.session_id,
              sequence: run.sequence + 100 + ended,
              message: "over",
              status: "completed",
              requesterKind: run.requesterKind,
              requesterId: overrides.askedBy ?? run.requesterId,
              requesterAuth: run.requesterAuth,
              channel: run.channel,
            })
            .returning({ id: schema.turns.id });
          asked = old?.id ?? 0;
        }
        const over = asked !== (turn?.id ?? 0);
        answered += 1;
        await db.insert(schema.pendingRequests).values({
          answerSequence: answered,
          answeredAt: new Date(Date.now() + answered),
          requestId,
          sessionId: seed.claim.session_id,
          turnId: asked,
          attemptId:
            overrides.attemptId ??
            (over ? `att-${randomUUID()}` : seed.claim.attempt_id),
          kind: "permission",
          payload: {
            kind: "permission",
            tool: overrides.tool ?? MERGE,
            input: overrides.shown ?? args(id, overrides.tool),
            remember_offer: [{ tool_name: overrides.tool ?? MERGE }],
          },
          inputHash: approvalInputHash(
            overrides.tool ?? MERGE,
            overrides.input ?? args(id, overrides.tool),
          ),
          tool: overrides.tool ?? MERGE,
          expiresAt: new Date(Date.now() + 60_000),
          answer: {
            request_id: requestId,
            kind: "permission",
            decision: overrides.decision ?? "allow",
            ...(overrides.keptBy === undefined ? {} : { remember: "session" }),
          },
          ...(overrides.unrecorded ? {} : { allowSubject: subject }),
          ...(overrides.settled === undefined
            ? {}
            : {
                settledAt: new Date(),
                settledOutcome: overrides.settled,
              }),
          ...(overrides.parked || overrides.moved
            ? { parkedAt: new Date() }
            : {}),
          ...(overrides.keptBy === undefined
            ? {}
            : { sessionAllowSubject: subject }),
        });
        if (overrides.parked || overrides.moved) {
          let carriedBy = seed.claim.attempt_id;
          if (overrides.moved?.toAnotherAttempt) {
            const [current] = await db
              .select()
              .from(schema.attempts)
              .where(eq(schema.attempts.id, carriedBy));
            if (current === undefined) throw new Error("no attempt");
            carriedBy = `att-${randomUUID()}`;
            await db
              .insert(schema.attempts)
              .values({ ...current, id: carriedBy });
          }
          await db.insert(schema.permissionGrants).values({
            requestId,
            sessionId: seed.claim.session_id,
            turnId: overrides.moved?.toAnotherTurn ? asked : (turn?.id ?? 0),
            ...(overrides.moved === undefined
              ? {}
              : {
                  attemptId: carriedBy,
                  ...(overrides.moved.consumed
                    ? { consumedAt: new Date() }
                    : {}),
                }),
          });
        }
        return requestId;
      };
      return { ...seed, allow };
    };

    test("with no allow on record, it is refused before the merge service", async () => {
      const { token } = await asking();
      expect(outcome(await merge(token, randomUUID()))).toBe(
        "approval_missing",
      );
    });

    test("an allow of other arguments, or of another attempt, lets nothing run", async () => {
      const { token, allow } = await asking();
      const id = randomUUID();
      await allow(randomUUID());
      await allow(id, { attemptId: `att-${randomUUID()}` });
      await allow(id, { tool: "mcp__github__submit_review" });
      expect(outcome(await merge(token, id))).toBe("approval_missing");
    });

    test("an allow given on a card that showed another input runs nothing, however often it is asked", async () => {
      const { token, allow } = await asking();
      const id = randomUUID();
      for (let asked = 0; asked < 2; asked += 1) {
        await allow(id, { shown: { ...args(id), number: 8 } });
        expect(outcome(await merge(token, id))).toBe("approval_unconfirmed");
      }
      await allow(id);
      expect(outcome(await merge(token, id))).toBe("internal_error");
    });

    describe("of a value the card masks", () => {
      const run = (token: unknown, input: Record<string, unknown>) =>
        relay(token, {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "merge_pull_request", arguments: input },
        });
      const masked = () => {
        const title = `Fix https://${randomUUID()}@example.com/`;
        const input = { ...args(randomUUID()), title };
        const shown = maskForReader(input);
        expect(shown.title === title).toBe(false);
        return { input, shown };
      };

      test("the text its card showed runs once, mask and all", async () => {
        const { token, allow } = await asking();
        const { shown } = masked();
        await allow("", { input: shown, shown });
        expect(outcome(await run(token, shown))).toBe("internal_error");
        expect(outcome(await run(token, shown))).toBe("approval_missing");
      });

      test("nothing runs when its card masked the value", async () => {
        const { token, allow } = await asking();
        const { input, shown } = masked();
        await allow("", { input, shown });
        expect(outcome(await run(token, input))).toBe("approval_field_hidden");
      });

      test("nothing runs on an allow kept under the digest of its card", async () => {
        const { token, allow } = await asking();
        const { input, shown } = masked();
        await allow("", { input: shown, shown });
        expect(outcome(await run(token, input))).toBe("approval_missing");
      });
    });

    test("a denial, or an allow from before who allowed was recorded, lets nothing run", async () => {
      const { token, allow } = await asking();
      const id = randomUUID();
      await allow(id, { decision: "deny" });
      await allow(id, { unrecorded: true });
      expect(outcome(await merge(token, id))).toBe("approval_missing");
    });

    test("an allow of a turn that ended runs nothing, once or kept for the session", async () => {
      const { token, allow, claim, userId } = await asking();
      const id = randomUUID();
      await allow(id);
      await allow(randomUUID(), { keptBy: userId, tool: REVIEW });
      await db
        .update(schema.turns)
        .set({ status: "completed" })
        .where(eq(schema.turns.sessionId, claim.session_id));
      expect(outcome(await merge(token, id))).toBe("approval_missing");
      expect(outcome(await review(token, id))).toBe("approval_missing");
    });

    test("an allow kept for the session runs no merge but the one it was given for", async () => {
      const { token, allow, userId } = await asking();
      const id = randomUUID();
      await allow(id, { keptBy: userId });
      expect(outcome(await merge(token, randomUUID()))).toBe(
        "approval_missing",
      );
      expect(outcome(await merge(token, id))).toBe("internal_error");
      expect(outcome(await merge(token, id))).toBe("approval_missing");
    });

    test("an allow kept for the session covers its own tool only, and not one the run never took or a parked one not yet spent", async () => {
      const { token, allow, userId } = await asking();
      await allow(randomUUID(), {
        keptBy: userId,
        tool: "mcp__github__dispatch_workflow",
      });
      const kept = { keptBy: userId, tool: REVIEW };
      await allow(randomUUID(), { ...kept, settled: "cancelled" });
      await allow(randomUUID(), { ...kept, parked: true });
      expect(outcome(await review(token, randomUUID()))).toBe(
        "approval_missing",
      );
    });

    test("an allow of this very call runs it once; the same call again is refused", async () => {
      const { token, allow } = await asking();
      const id = randomUUID();
      await allow(id);
      expect(outcome(await merge(token, id))).toBe("internal_error");
      expect(outcome(await merge(token, id))).toBe("approval_missing");
    });

    test("an allow kept for the session runs other calls of the tool while its giver may approve", async () => {
      const { token, allow, userId } = await asking();
      await allow(randomUUID(), { keptBy: userId, tool: REVIEW });
      expect(outcome(await review(token, randomUUID()))).toBe("internal_error");
      // The giver leaves the workspace; another owner stays.
      const [left] = await db
        .select({ workspaceId: schema.memberships.workspaceId })
        .from(schema.memberships)
        .where(eq(schema.memberships.userId, userId));
      const stays = randomUUID();
      await db.insert(schema.users).values({
        id: stays,
        email: `${stays}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "admin",
      });
      await db.insert(schema.memberships).values({
        workspaceId: left?.workspaceId ?? "",
        userId: stays,
        role: "owner",
      });
      await db
        .delete(schema.memberships)
        .where(eq(schema.memberships.userId, userId));
      expect(outcome(await review(token, randomUUID()))).toBe(
        "approval_missing",
      );
    });

    test("an allow kept for the session runs nothing once a caller limit refuses the turn's requester", async () => {
      const { token, allow, userId, agentId } = await asking();
      await allow(randomUUID(), { keptBy: userId, tool: REVIEW });
      const [member] = await db
        .select({ workspaceId: schema.memberships.workspaceId })
        .from(schema.memberships)
        .where(eq(schema.memberships.userId, userId));
      await db
        .insert(schema.agentUsage)
        .values({ agentId, workspaceId: member?.workspaceId ?? "" })
        .onConflictDoNothing();
      await db.insert(schema.agentCallerLimits).values({
        agentId,
        workspaceId: member?.workspaceId ?? "",
        toolsDeny: ["Read"],
        targetKind: "workspace",
      });
      expect(outcome(await review(token, randomUUID()))).toBe(
        "approval_missing",
      );
    });

    test("an allow of this very call runs nothing once an owner denies the turn's requester submits", async () => {
      const { token, allow, userId } = await asking();
      const id = randomUUID();
      await allow(id);
      const [member] = await db
        .select({ workspaceId: schema.memberships.workspaceId })
        .from(schema.memberships)
        .where(eq(schema.memberships.userId, userId));
      const workspaceId = member?.workspaceId ?? "";
      await db.insert(schema.workspacePermissionPolicies).values({
        workspaceId,
        revision: 1,
        changedBy: userId,
        policy: {
          ...emptyPermissionPolicy(workspaceId),
          assignments: [
            {
              target: { kind: "user", id: userId },
              roles: [],
              permissions: [{ action: "session.submit", effect: "deny" }],
            },
          ],
        },
      });
      expect(outcome(await merge(token, id))).toBe("approval_missing");
    });

    // A person answers after the turn parked: the next turn runs on a new
    // attempt, and the allow is on record as its grant.
    test("an allow given after the turn parked runs the call once, whether or not the worker has reported its grant spent", async () => {
      const { token, allow } = await asking();
      for (const consumed of [false, true]) {
        const id = randomUUID();
        await allow(id, { moved: consumed ? { consumed: true } : {} });
        expect(outcome(await merge(token, id))).toBe("internal_error");
        expect(outcome(await merge(token, id))).toBe("approval_missing");
      }
    });

    test("an allow kept for the session, given after the turn parked, runs its own call, then other calls once the worker reports it spent", async () => {
      const { token, allow, userId } = await asking();
      const id = randomUUID();
      const kept = { keptBy: userId, tool: REVIEW };
      const request = await allow(id, { ...kept, moved: {} });
      expect(outcome(await review(token, id))).toBe("internal_error");
      expect(outcome(await review(token, randomUUID()))).toBe(
        "approval_missing",
      );
      await db
        .update(schema.permissionGrants)
        .set({ consumedAt: new Date() })
        .where(eq(schema.permissionGrants.requestId, request));
      expect(outcome(await review(token, randomUUID()))).toBe("internal_error");
    });

    test("an allow whose grant went to another attempt or turn, or whose call differs, lets nothing run", async () => {
      const { token, allow } = await asking();
      const id = randomUUID();
      await allow(id, { moved: { toAnotherAttempt: true } });
      await allow(id, { moved: { toAnotherTurn: true } });
      await allow(randomUUID(), { moved: {} });
      await allow(id, { moved: {}, tool: "mcp__github__submit_review" });
      expect(outcome(await merge(token, id))).toBe("approval_missing");
    });

    // The person who allowed the call is judged again when it arrives, one
    // time or parked: what the agent is told is that the approval stands no
    // longer, and a new one runs it.
    const gone: Array<
      [string, (workspaceId: string, giver: string) => Promise<void>]
    > = [
      [
        "leaves the workspace",
        async (_workspaceId, giver) => {
          await db
            .delete(schema.memberships)
            .where(eq(schema.memberships.userId, giver));
        },
      ],
      [
        "is deactivated",
        async (_workspaceId, giver) => {
          await db
            .update(schema.users)
            .set({ disabledAt: new Date() })
            .where(eq(schema.users.id, giver));
        },
      ],
      [
        // Approving is no assignable permission to deny; the approver table
        // names owners.
        "is no longer an owner",
        async (_workspaceId, giver) => {
          await db
            .update(schema.memberships)
            .set({ role: "member" })
            .where(eq(schema.memberships.userId, giver));
        },
      ],
    ];
    const anotherGiver = async (userId: string) => {
      const [member] = await db
        .select({ workspaceId: schema.memberships.workspaceId })
        .from(schema.memberships)
        .where(eq(schema.memberships.userId, userId));
      const workspaceId = member?.workspaceId ?? "";
      const giver = randomUUID();
      await db.insert(schema.users).values({
        id: giver,
        email: `${giver}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "giver",
      });
      await db
        .insert(schema.memberships)
        .values({ workspaceId, userId: giver, role: "owner" });
      return { workspaceId, giver };
    };
    for (const [what, change] of gone) {
      // Any tool's allow: past this the call runs inside the worker.
      test(`an allow reaches the worker as a denial once its giver ${what}, a new one as given, and one it took is not recalled`, async () => {
        const { allow, claim, token, userId } = await asking();
        const { workspaceId, giver } = await anotherGiver(userId);
        const scope = {
          session_id: claim.session_id,
          turn_id: null,
          attempt_id: claim.attempt_id,
          lease_epoch: claim.lease_epoch,
          execution_generation: claim.execution_generation,
          auth_revision: claim.auth_revision,
        };
        const decisions = async (after: number) =>
          (
            await gateway.pendingControl(
              {
                kind: "session",
                attemptId: scope.attempt_id,
                sessionId: scope.session_id,
                leaseEpoch: scope.lease_epoch,
                executionGeneration: scope.execution_generation,
                authRevision: scope.auth_revision,
              },
              { ...scope, answers_after: after },
            )
          ).answers.map(({ answer }) =>
            answer.kind === "permission" ? answer.decision : answer.kind,
          );
        const id = randomUUID();
        await allow(id, { by: giver });
        expect(await decisions(0)).toEqual(["allow"]);
        await change(workspaceId, giver);
        expect(await decisions(1)).toEqual([]);
        expect(await decisions(0)).toEqual(["deny"]);
        await allow(id);
        expect(await decisions(1)).toEqual(["allow"]);
        // The withheld one is unspent on record, and the new one still counts.
        expect(outcome(await merge(token, id))).toBe("internal_error");
      });

      for (const parked of [false, true]) {
        test(`an allow ${parked ? "given after the turn parked" : "of this very call"} runs nothing once its giver ${what}, and a new one runs it`, async () => {
          const { token, allow, userId } = await asking();
          const { workspaceId, giver } = await anotherGiver(userId);
          const id = randomUUID();
          await allow(id, { by: giver, ...(parked ? { moved: {} } : {}) });
          await change(workspaceId, giver);
          expect(outcome(await merge(token, id))).toBe("approval_changed");
          await allow(id, parked ? { moved: {} } : {});
          expect(outcome(await merge(token, id))).toBe("internal_error");
        });
      }
    }

    test("an allow given after the turn parked runs nothing once a caller limit refuses the turn's requester", async () => {
      const { token, allow, userId, agentId } = await asking();
      const id = randomUUID();
      await allow(id, { moved: {} });
      const [member] = await db
        .select({ workspaceId: schema.memberships.workspaceId })
        .from(schema.memberships)
        .where(eq(schema.memberships.userId, userId));
      await db
        .insert(schema.agentUsage)
        .values({ agentId, workspaceId: member?.workspaceId ?? "" })
        .onConflictDoNothing();
      await db.insert(schema.agentCallerLimits).values({
        agentId,
        workspaceId: member?.workspaceId ?? "",
        toolsDeny: ["Read"],
        targetKind: "workspace",
      });
      expect(outcome(await merge(token, id))).toBe("approval_missing");
    });

    test("an allow kept for the session, given in a turn of another requester, lets nothing run", async () => {
      const { token, allow, claim, userId } = await asking();
      // An earlier turn of the same worker run.
      const kept = {
        keptBy: userId,
        tool: REVIEW,
        attemptId: claim.attempt_id,
      };
      await allow(randomUUID(), { ...kept, askedBy: randomUUID() });
      expect(outcome(await review(token, randomUUID()))).toBe(
        "approval_missing",
      );
      // The same allow, asked in a turn of the running turn's requester.
      await allow(randomUUID(), { ...kept, askedBy: userId });
      expect(outcome(await review(token, randomUUID()))).toBe("internal_error");
    });

    test("an allow kept for the session covers a call after the worker settled it as answered", async () => {
      const { token, allow, userId } = await asking();
      await allow(randomUUID(), {
        keptBy: userId,
        tool: REVIEW,
        settled: "answered",
      });
      expect(outcome(await review(token, randomUUID()))).toBe("internal_error");
    });

    test("an allow kept for the session, parked, covers a call once its grant is spent", async () => {
      const { token, allow, userId } = await asking();
      await allow(randomUUID(), {
        keptBy: userId,
        tool: REVIEW,
        moved: { consumed: true },
      });
      expect(outcome(await review(token, randomUUID()))).toBe("internal_error");
    });

    test("a session whose spec cannot be read needs an approval", async () => {
      const { token, claim, allow } = await asking();
      await db
        .update(schema.sessions)
        .set({ specSource: { unreadable: true } as never })
        .where(eq(schema.sessions.id, claim.session_id));
      expect(outcome(await merge(token, randomUUID()))).toBe(
        "approval_missing",
      );
      const id = randomUUID();
      await allow(id);
      expect(outcome(await merge(token, id))).toBe("internal_error");
    });

    test("in a session whose engine runs in auto mode, it runs with no allow, as before", async () => {
      const { token } = await seeded();
      expect(outcome(await merge(token, randomUUID()))).toBe("internal_error");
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

  test("a release that denies it still reaches it, and it lists what its parts serve but a look-around run's tool, which it refuses by name", async () => {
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
    ).toEqual(
      werftMcpToolNames(werftParts).filter(
        (name) =>
          name !== WERFT_PROPOSE_TASK_TOOL &&
          name !== "report_repository_commands" &&
          // This session answers in no channel's thread, and has none to move
          // from; and it lacks no connection.
          name !== "needs_own_account" &&
          name !== "needs_connection" &&
          // Nor has it Google Drive.
          name !== "document_place" &&
          name !== WERFT_CODE_CHANNEL_TOOL &&
          // The assistant's alone.
          !name.startsWith("read_web_page") &&
          !name.endsWith("_routine") &&
          name !== "list_routines",
      ),
    );
    const called = await relay(
      token,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: WERFT_PROPOSE_TASK_TOOL, arguments: {} },
      },
      "werft",
    );
    expect(called.body).toMatchObject({
      error: { code: -32602, message: "Unknown tool" },
    });
    expect(
      await db
        .select({ id: schema.taskProposals.id })
        .from(schema.taskProposals),
    ).toEqual([]);
  });

  test("the signed werft grant can report only commands delivered on its running turn", async () => {
    const { token, claim } = await seeded({ github: null, werft: true });
    const report = (args: unknown) =>
      relay(
        token,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "report_repository_commands", arguments: args },
        },
        "werft",
      );
    const args = { repository: "web", outcome: "refused" };
    expect((await report(args)).body).toMatchObject({
      error: { message: "Unknown tool" },
    });
    const [turn] = await db
      .select()
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, claim.session_id));
    if (!turn) throw new Error("missing turn");
    await db
      .update(schema.attempts)
      .set({ reportsRepositoryCommands: true })
      .where(eq(schema.attempts.id, claim.attempt_id));
    await db.insert(schema.sessionRepositoryCommands).values({
      sessionId: claim.session_id,
      turnId: turn.id,
      attemptId: claim.attempt_id,
      repositoryId: "web",
      configCommit: "abc",
      configHash: "a",
      moment: "session_start",
      canReport: true,
    });
    expect((await report({ ...args, repository: "other" })).body).toMatchObject(
      { result: { isError: true } },
    );
    expect((await report(args)).body).toMatchObject({
      result: { structuredContent: { outcome: "refused" } },
    });
  });

  test("a grant signed with any key but the API's own is refused by both servers", async () => {
    const { claim } = await seeded({ werft: true });
    for (const [path, key] of [
      [GITHUB_MCP_UPSTREAM_PATH, OTHER_GITHUB_KEY],
      [WERFT_MCP_UPSTREAM_PATH, OTHER_WERFT_KEY],
    ] as const) {
      const signed = signBuiltinMcpGrant(
        key,
        { sessionId: claim.session_id, attemptId: claim.attempt_id },
        Date.now(),
      );
      const answered = await call(path, [
        ["authorization", `Bearer ${signed}`],
      ]);
      expect({ path, status: answered.status }).toEqual({ path, status: 401 });
    }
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

  test("a grant is masked in a log line", () => {
    const signed = signBuiltinMcpGrant(
      randomBytes(32),
      { sessionId: randomUUID(), attemptId: randomUUID() },
      Date.now(),
    );
    const hidden = ["Bearer ", "got ", "grant:", "(", ""].map(
      (before) => !sanitizeText(`${before}${signed} here`).includes(signed),
    );
    expect(hidden).toEqual([true, true, true, true, true]);
    expect(sanitizeText(`got ${signed} here`) === `got ${REDACTED} here`).toBe(
      true,
    );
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
    const { agentId, claim, token } = await seeded({
      github: settings(),
      werft: true,
    });
    const [agent] = await db
      .select({ workspaceId: schema.agents.workspaceId })
      .from(schema.agents)
      .where(eq(schema.agents.id, agentId));
    if (agent === undefined) throw new Error("no agent");
    const { workspaceId } = agent;
    await readAlone(claim.session_id, workspaceId);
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
        params: { name: "get_status", arguments: { about: "connections" } },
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
      werft_version: WERFT_VERSION,
      names: "shown",
      github: {
        state: "connected",
        app: "connected",
        agent: "on",
        repositories: ["acme/app"],
      },
      slack: {
        state: "connected",
        app: "connected",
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
    await readAlone(claim.session_id, agent.workspaceId);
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
    const namesFor = async (requester: {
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
          params: { name: "get_status", arguments: { about: "connections" } },
        },
        "werft",
      );
      return (
        called.body as { result: { structuredContent: { names: string } } }
      ).result.structuredContent.names;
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
    expect(await namesFor({ kind: "user", id: starter, auth: turn.auth })).toBe(
      "shown",
    );
    expect(
      await namesFor({ kind: "user", id: outsider, auth: turn.auth }),
    ).toBe("hidden");
    // A push follow-up acts for its root's requester, not the approver.
    expect(
      await namesFor({
        kind: "user",
        id: starter,
        auth: {
          method: "push_decision",
          push_request_id: randomUUID(),
          decision: "approve",
          root: {
            requester_kind: "user",
            requester_id: outsider,
            requester_auth: { method: "web_session" },
            via: [],
          },
        },
      }),
    ).toBe("hidden");
  });
});

describe("the built-in github MCP server in a session a routine opened", () => {
  // The session's agent had no person start this session: a run of its routine
  // did, and its turn is the routine's.
  async function routineOpened(
    world: Awaited<ReturnType<typeof seeded>>,
    asked: {
      kind: "routine" | "agent" | "user";
      id?: string;
      /** A person started the session (a thread they opened), not the routine. */
      startedByPerson?: boolean;
    } = {
      kind: "routine",
    },
  ) {
    const [session] = await db
      .select({ workspaceId: schema.sessions.workspaceId })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, world.claim.session_id));
    if (session?.workspaceId == null) throw new Error("no session");
    const routineId = randomUUID();
    const runId = randomUUID();
    // The installation the routine posts in is not under test.
    await client.exec("SET session_replication_role = replica");
    await db.insert(schema.routines).values({
      id: routineId,
      workspaceId: session.workspaceId,
      agentId: world.agentId,
      name: "weekly report",
      instructions: "open the weekly report pull request",
      schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
      timeZone: "Asia/Seoul" as RoutineTimeZone,
      installationId: randomUUID(),
      channelId: "C1",
      state: "on",
    });
    await db.insert(schema.routineRuns).values({
      id: runId,
      routineId,
      scheduledAt: new Date(),
      state: "open",
      sessionId: world.claim.session_id,
      turnSequence: 1,
    });
    await client.exec("SET session_replication_role = DEFAULT");
    await db
      .update(schema.sessions)
      .set({
        createdByUserId: asked.startedByPerson === true ? world.userId : null,
        createdByApiKeyId: null,
      })
      .where(eq(schema.sessions.id, world.claim.session_id));
    await db
      .update(schema.turns)
      .set({
        requesterKind: asked.kind,
        requesterId:
          asked.kind === "routine"
            ? routineId
            : (asked.id ??
              (asked.kind === "agent" ? world.agentId : world.userId)),
      })
      .where(eq(schema.turns.sessionId, world.claim.session_id));
    return { routineId, runId, workspaceId: session.workspaceId };
  }

  /**
   * Opens a pull request over the stored rows, from a branch the session
   * pushed to a GitHub in memory.
   */
  async function openPullRequest(world: Awaited<ReturnType<typeof seeded>>) {
    const [session] = await db
      .select({ ownerId: schema.sessions.ownerId })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, world.claim.session_id));
    if (session === undefined) throw new Error("no session");
    await createPostgresSessionPushes(db).begin({
      ownerId: session.ownerId,
      sessionId: world.claim.session_id,
      turnId: "1",
      actor: {
        principal: { kind: "user", id: world.userId },
        actor_user_id: world.userId,
        agent_id: world.agentId,
      },
      requestId: randomUUID(),
      repositoryId: "app",
      policyApproval: null,
      policyFields: null,
      command: { ref: `refs/heads/${HEAD}`, previous: null, commit: PUSHED },
    });
    realServices = (bound) => ({
      ...unusedServices,
      pullRequests: pullRequestWorld({
        authorization: bound,
        store: createPostgresPullRequests(db),
      }).service,
    });
    const { status, body } = await relay(world.token, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "open_pull_request", arguments: { head: HEAD } },
    });
    expect(status).toBe(200);
    return JSON.stringify(body);
  }

  const receiptsOf = async (operation: string) =>
    (
      await db
        .select({
          result: schema.receipts.result,
          actor: schema.receipts.actor,
        })
        .from(schema.receipts)
        .where(eq(schema.receipts.operation, operation))
    ).map(({ result, actor }) => ({
      result: result as Record<string, unknown>,
      actor: actor as Record<string, unknown> | null,
    }));

  for (const startedByPerson of [false, true]) {
    test(`a pull request of a routine's turn is opened as the routine's installation, and the records name the routine${startedByPerson ? ", in a thread a person opened too" : ""}`, async () => {
      const world = await seeded();
      const { routineId, runId } = await routineOpened(world, {
        kind: "routine",
        startedByPerson,
      });
      expect(await openPullRequest(world)).toContain("pull/7");
      const [call] = await receiptsOf("call_mcp");
      expect(call?.result).toMatchObject({
        tool: "open_pull_request",
        routine_id: routineId,
        routine_run_id: runId,
      });
      const [opened] = await receiptsOf("open_pull_request");
      expect(opened?.result).toMatchObject({ verdict: "allow", number: 7 });
      expect(opened?.actor).toMatchObject({
        principal: { kind: "installation" },
        actor_user_id: null,
        agent_id: world.agentId,
      });
    });
  }

  test("a pull request another person asked for in a session someone else started is opened in that person's name", async () => {
    const world = await seeded();
    const speaker = randomUUID();
    await db
      .update(schema.turns)
      .set({ requesterKind: "user", requesterId: speaker })
      .where(eq(schema.turns.sessionId, world.claim.session_id));
    expect(await openPullRequest(world)).toContain("pull/7");
    const [opened] = await receiptsOf("open_pull_request");
    expect(opened?.actor).toMatchObject({
      principal: { kind: "user", id: speaker },
      actor_user_id: speaker,
    });
  });

  test("the agent's own turn after a routine's turn is asked where only the agent's managers answer", async () => {
    const world = await seeded();
    await routineOpened(world);
    const [own] = await db
      .insert(schema.turns)
      .values({
        sessionId: world.claim.session_id,
        sequence: 2,
        message: "the agent goes on",
        status: "queued",
        requesterKind: "agent",
        requesterId: world.agentId,
      })
      .returning({ id: schema.turns.id });
    if (own === undefined) throw new Error("no turn");
    const place = await turnRowPlace(db as never, async () => [], own.id);
    expect(place?.place).toBe("scheduled");
  });

  test("a person's turn in a routine's session, and its pull request, name no routine", async () => {
    const world = await seeded();
    await routineOpened(world, { kind: "user" });
    expect(await openPullRequest(world)).toContain("pull/7");
    const [call] = await receiptsOf("call_mcp");
    expect(call?.result).toMatchObject({ tool: "open_pull_request" });
    expect(call?.result).not.toHaveProperty("routine_id");
    expect(call?.result).not.toHaveProperty("routine_run_id");
    const [opened] = await receiptsOf("open_pull_request");
    expect(opened?.actor).toMatchObject({
      principal: { kind: "user", id: world.userId },
    });
  });

  test("the record of a call refused in its turn names the routine, and nobody as the caller", async () => {
    const world = await seeded();
    const { routineId, runId } = await routineOpened(world);
    // A guest asked for the attempt's first turn; the routine's is the next.
    const guest = {
      method: "slack_link" as const,
      installation_id: randomUUID(),
      linked_account_id: randomUUID(),
      linked_account_revision: 1,
      slack_user_kind: "guest" as const,
    };
    await db
      .update(schema.turns)
      .set({
        status: "completed",
        requesterKind: "user",
        requesterId: randomUUID(),
        requesterAuth: guest,
      })
      .where(eq(schema.turns.sessionId, world.claim.session_id));
    await db.update(schema.routineRuns).set({ turnSequence: 2 });
    await db.insert(schema.turns).values({
      sessionId: world.claim.session_id,
      sequence: 2,
      message: "weekly report",
      status: "running",
      attemptId: world.claim.attempt_id,
      requesterKind: "routine",
      requesterId: routineId,
    });
    expect(await openPullRequest(world)).toContain("guest_took_part");
    const [record] = await receiptsOf("call_mcp");
    expect(record?.actor).toBeNull();
    expect(record?.result).toMatchObject({
      agent_id: world.agentId,
      routine_id: routineId,
      routine_run_id: runId,
    });
  });
});

describe("the built-in github MCP server by who asked for the attempt's turns", () => {
  const slackLink = (kind: "guest" | "member") => ({
    method: "slack_link",
    installation_id: randomUUID(),
    linked_account_id: randomUUID(),
    linked_account_revision: 1,
    slack_user_kind: kind,
  });
  const call = (
    token: unknown,
    name: string,
    args: Record<string, unknown> = {},
  ) =>
    relay(token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
  const open = (token: unknown) =>
    call(token, "open_pull_request", { head: "fix/it" });
  const merge = (token: unknown) =>
    call(token, "merge_pull_request", {
      number: 7,
      title: "Fix",
      opened_by: "octocat",
      commit_sha: "a".repeat(40),
    });
  const answerOf = (answer: { body: unknown }) => JSON.stringify(answer.body);

  /** The first turn of the attempt is this person's, and runs. */
  async function asked(kind: "guest" | "member") {
    const world = await seeded();
    const speaker = randomUUID();
    await db
      .update(schema.turns)
      .set({
        requesterKind: "user",
        requesterId: speaker,
        requesterAuth: slackLink(kind),
      })
      .where(eq(schema.turns.sessionId, world.claim.session_id));
    return { ...world, speaker };
  }

  /** The running turn ends; `next` is the kind of the turn after it, if any. */
  async function turnEnds(
    world: Awaited<ReturnType<typeof asked>>,
    next?: "member",
  ) {
    await db
      .update(schema.turns)
      .set({ status: "completed" })
      .where(eq(schema.turns.sessionId, world.claim.session_id));
    if (next === undefined) return null;
    const speaker = randomUUID();
    await db.insert(schema.turns).values({
      sessionId: world.claim.session_id,
      sequence: 2,
      message: "go on",
      status: "running",
      attemptId: world.claim.attempt_id,
      requesterKind: "user",
      requesterId: speaker,
      requesterAuth: slackLink(next),
    });
    return speaker;
  }

  test("a pull request ina member's turn", async () => {
    const world = await asked("member");
    await open(world.token);
    expect(opens.map(({ actor }) => actor.caller.actor?.userId)).toEqual([
      world.speaker,
    ]);
  });

  test("a pull request ina guest's turn", async () => {
    const world = await asked("guest");
    const answer = await open(world.token);
    expect(opens).toEqual([]);
    expect(answerOf(answer)).toContain("guest_took_part");
  });

  test("a merge in a guest's turn", async () => {
    const world = await asked("guest");
    const answer = await merge(world.token);
    expect(answerOf(answer)).toContain("guest_took_part");
  });

  test("every tool is judged on who asked, but for the two that bring an allowed repository", async () => {
    // Every switch is on, so no tool is refused for being off.
    const on = {
      workflows: true,
      actions: true,
      checks: true,
      review: true,
    };
    const world = await asked("guest");
    const [agent] = await db
      .select({ workspaceId: schema.agents.workspaceId })
      .from(schema.agents)
      .where(eq(schema.agents.id, world.agentId));
    if (agent?.workspaceId == null) throw new Error("no workspace");
    await db.insert(schema.githubWorkspaceSettings).values({
      workspaceId: agent.workspaceId,
      ceiling: { ...on, merge: true },
    });
    await db.insert(schema.agentGitHubSettings).values({
      agentId: world.agentId,
      workspaceId: agent.workspaceId,
      repositories: ["app"],
      features: on,
      actionsAllow: [],
      updatedBy: world.userId,
    });
    await db
      .update(schema.sessions)
      .set({ githubPolicySource: "agent" })
      .where(eq(schema.sessions.id, world.claim.session_id));
    const refused: string[] = [];
    for (const tool of GITHUB_MCP_FIXED_TOOLS) {
      const answer = answerOf(await call(world.token, tool));
      if (answer.includes("guest_took_part")) refused.push(tool);
    }
    expect(
      GITHUB_MCP_FIXED_TOOLS.filter((tool) => !refused.includes(tool)).sort(),
    ).toEqual(["attach_repository", "list_repositories"]);
  });

  test("a pull request after the turn", async () => {
    const world = await asked("guest");
    await turnEnds(world);
    await open(world.token);
    expect(opens).toEqual([]);
  });

  test("a merge after the turn", async () => {
    const world = await asked("guest");
    await turnEnds(world);
    const answer = await merge(world.token);
    expect(answerOf(answer)).toContain("guest_took_part");
  });

  test("a merge in the next turn", async () => {
    const world = await asked("guest");
    await turnEnds(world, "member");
    const answer = await merge(world.token);
    expect(answerOf(answer)).toContain("guest_took_part");
  });

  test("a pull request inthe next turn", async () => {
    const world = await asked("guest");
    const member = await turnEnds(world, "member");
    const answer = await open(world.token);
    expect(opens.map(({ actor }) => actor.caller.actor?.userId)).not.toContain(
      member,
    );
    expect(answerOf(answer)).toContain("guest_took_part");
  });

  test("the record of a refused call, one per tool and turn", async () => {
    const world = await asked("guest");
    await open(world.token);
    await open(world.token);
    const member = await turnEnds(world, "member");
    await open(world.token);
    const rows = await db
      .select({
        status: schema.receipts.status,
        target: schema.receipts.targetRef,
        result: schema.receipts.result,
        actor: schema.receipts.actor,
      })
      .from(schema.receipts)
      .where(eq(schema.receipts.operation, "call_mcp"));
    expect(
      rows
        .map((row) => ({
          status: row.status,
          turn: (row.target as { turn_id: string }).turn_id,
          reason: (row.result as { reason: string }).reason,
          tool: (row.result as { tool: string }).tool,
          agent: (row.result as { agent_id: string }).agent_id,
          actor: row.actor,
        }))
        .sort((a, b) => a.turn.localeCompare(b.turn)),
    ).toEqual([
      {
        status: "failed",
        turn: "1",
        reason: "mcp_place_external",
        tool: "open_pull_request",
        agent: world.agentId,
        actor: {
          principal: { kind: "user", id: world.speaker },
          actor_user_id: world.speaker,
          agent_id: world.agentId,
        },
      },
      {
        status: "failed",
        turn: "2",
        reason: "attempt_outside_requester",
        tool: "open_pull_request",
        agent: world.agentId,
        actor: null,
      },
    ]);
    const [session] = await db
      .select({ ownerId: schema.sessions.ownerId })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, world.claim.session_id));
    if (session === undefined) throw new Error("no session");
    const listed = async (filter: Record<string, string>) => {
      const { items } = await createPostgresAuditLogReader(db as never).page(
        session.ownerId,
        { action: "call_mcp", ...filter },
        undefined,
        10,
      );
      return items.map(({ actor }) => [actor.user_id, actor.agent_id]);
    };
    const first = [world.speaker, world.agentId];
    const next = [null, world.agentId];
    expect(await listed({})).toEqual([next, first]);
    expect(await listed({ agent_id: world.agentId })).toEqual([next, first]);
    expect(await listed({ actor_user_id: world.speaker })).toEqual([first]);
    expect(await listed({ actor_user_id: member as string })).toEqual([]);
  });

  test("a pull request ina member's turn of a new attempt", async () => {
    const world = await asked("guest");
    // The guest's turn ran on an attempt that is gone.
    await db
      .update(schema.turns)
      .set({ status: "completed", attemptId: "att_before" })
      .where(eq(schema.turns.sessionId, world.claim.session_id));
    const speaker = randomUUID();
    await db.insert(schema.turns).values({
      sessionId: world.claim.session_id,
      sequence: 2,
      message: "go on",
      status: "running",
      attemptId: world.claim.attempt_id,
      requesterKind: "user",
      requesterId: speaker,
      requesterAuth: slackLink("member"),
    });
    await open(world.token);
    expect(opens.map(({ actor }) => actor.caller.actor?.userId)).toEqual([
      speaker,
    ]);
  });

  type Asker = "guest" | "external" | "unconfirmed" | "member" | "unlinked";
  /** A workspace member, by what Slack said of the account they linked. */
  async function linkedPerson(agentId: string, asker: Asker) {
    const id = randomUUID();
    const [agent] = await db
      .select({ workspaceId: schema.agents.workspaceId })
      .from(schema.agents)
      .where(eq(schema.agents.id, agentId));
    const workspaceId = agent?.workspaceId;
    if (workspaceId == null) throw new Error("no workspace");
    await db.insert(schema.users).values({
      id,
      email: `${id}@example.invalid`,
      displayName: asker,
    });
    await db
      .insert(schema.memberships)
      .values({ workspaceId, userId: id, role: "member" });
    if (asker === "unlinked") return id;
    const account = `U${id.slice(0, 8).toUpperCase()}`;
    const installationId = randomUUID();
    const appId = `A${installationId.slice(0, 8).toUpperCase()}`;
    await db.insert(schema.linkedAccounts).values({
      id: randomUUID(),
      workspaceId,
      userId: id,
      provider: "slack",
      externalTenant: "T0ASKED",
      externalUserId: account,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId,
      appId,
      teamId: "T0ASKED",
      botUserId: "U0BOT",
      status: "verified",
      verifiedAt: new Date(Date.now() - 60_000),
    });
    if (asker === "unconfirmed") {
      // A live app that has said nothing of the account.
      await db.insert(schema.agentIdentities).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        provider: "slack_bot",
        installationId,
        externalPrincipalId: "U0BOT",
        credentialRef: `slack_app:${installationId}/slack_bot_token`,
        status: "active",
      });
      return id;
    }
    await client.query(
      `INSERT INTO slack_people_kinds
         (installation_id, slack_user_id, kind, seen_at)
       VALUES ($1, $2, $3, now())`,
      [installationId, account, asker],
    );
    return id;
  }

  const WAYS: Record<string, (asker: Asker) => Record<string, unknown>> = {
    Slack: (asker) => {
      const { slack_user_kind: _, ...auth } = slackLink("member");
      return asker === "unconfirmed" || asker === "unlinked"
        ? auth
        : { ...auth, slack_user_kind: asker };
    },
    "the console": () => ({
      method: "web_session",
      web_session_id: randomUUID(),
    }),
    "a personal key": () => ({
      method: "personal_key",
      api_key_id: randomUUID(),
    }),
  };
  for (const [wayNo, [way, authOf]] of Object.entries(WAYS).entries()) {
    /** The session's running turn is this person's, asked this way. */
    const askedBy = async (
      world: Awaited<ReturnType<typeof seeded>>,
      asker: Asker,
    ) => {
      const speaker = await linkedPerson(world.agentId, asker);
      await db
        .update(schema.turns)
        .set({
          requesterKind: "user",
          requesterId: speaker,
          requesterAuth: authOf(asker) as never,
        })
        .where(eq(schema.turns.sessionId, world.claim.session_id));
      return speaker;
    };

    for (const [n, asker] of (
      ["guest", "external", "unconfirmed"] as const
    ).entries()) {
      test(`a pull request and a merge by who asked, way of asking ${wayNo + 1} (${n + 1})`, async () => {
        const world = await seeded();
        await askedBy(world, asker);
        for (const ask of [open, merge]) {
          expect(answerOf(await ask(world.token))).toContain("guest_took_part");
        }
        expect(opens).toEqual([]);
      });
    }

    test(`a pull request by who asked, way of asking ${wayNo + 1}`, async () => {
      const world = await seeded();
      // No linked account says nothing of a person who did not come by Slack.
      const askers =
        way === "Slack"
          ? ["member" as const]
          : (["member", "unlinked"] as const);
      const speakers: string[] = [];
      for (const asker of askers) {
        speakers.push(await askedBy(world, asker));
        await open(world.token);
      }
      expect(opens.map(({ actor }) => actor.caller.actor?.userId)).toEqual(
        speakers,
      );
    });
  }

  test("a tool called before the attempt's first turn", async () => {
    const world = await asked("member");
    await db
      .update(schema.turns)
      .set({ status: "queued", attemptId: null })
      .where(eq(schema.turns.sessionId, world.claim.session_id));
    for (const ask of [open, merge]) {
      expect(answerOf(await ask(world.token))).toContain("no_turn_yet");
    }
    expect(opens).toEqual([]);
  });

  test("the records of two sessions, two tools and two reasons at one turn number stay apart", async () => {
    const first = await asked("guest");
    const store = createPostgresGitHubMcpStore(db);
    const state = await store.sessionState(
      first.claim.session_id,
      first.claim.attempt_id,
    );
    if (state === null) throw new Error("no state");
    const refusal = {
      ownerId: state.ownerId,
      sessionId: first.claim.session_id,
      attemptId: first.claim.attempt_id,
      agentId: state.agentId,
      turnId: state.turnId,
      actor: state.actor,
      tool: "open_pull_request",
      reason: "mcp_place_external",
      message: "refused",
    } as const;
    for (const record of [
      refusal,
      refusal,
      { ...refusal, tool: "comment_pull_request" },
      { ...refusal, sessionId: randomUUID(), attemptId: "att_other" },
      { ...refusal, reason: "mcp_place_unconfirmed" as const },
    ]) {
      await store.recordRequesterRefusal(record);
    }
    const rows = await db
      .select({ result: schema.receipts.result })
      .from(schema.receipts)
      .where(eq(schema.receipts.operation, "call_mcp"));
    expect(
      rows
        .map(({ result }) => {
          const { attempt_id, tool, reason } = result as Record<string, string>;
          return [attempt_id, tool, reason].join(" ");
        })
        .sort(),
    ).toEqual(
      [
        `${first.claim.attempt_id} comment_pull_request mcp_place_external`,
        `${first.claim.attempt_id} open_pull_request mcp_place_external`,
        `${first.claim.attempt_id} open_pull_request mcp_place_unconfirmed`,
        "att_other open_pull_request mcp_place_external",
      ].sort(),
    );
  });

  test("a session's repository is cloned before, in and after any turn", async () => {
    const world = await asked("guest");
    const cloned = async () => {
      const granted = await authorize({
        token: world.claim.repository_access?.token,
        purpose: "repository",
      });
      return granted.status;
    };
    const setTurn = (values: Partial<typeof schema.turns.$inferInsert>) =>
      db
        .update(schema.turns)
        .set(values)
        .where(eq(schema.turns.sessionId, world.claim.session_id));
    await setTurn({ status: "queued", attemptId: null });
    expect(await cloned()).toBe(200);
    await setTurn({ status: "running", attemptId: world.claim.attempt_id });
    expect(await cloned()).toBe(200);
    await setTurn({ status: "completed" });
    expect(await cloned()).toBe(200);
    expect(clones.map(({ purpose }) => purpose)).toEqual([
      "clone",
      "clone",
      "clone",
    ]);
  });
});

describe("a session's pull requests, on stored rows and a fake GitHub", () => {
  const PLATFORM_APP = 101;
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  let github: FakeGitHub;

  beforeAll(async () => {
    github = await startFakeGitHub({
      appId: PLATFORM_APP,
      publicKey: keys.publicKey
        .export({ type: "spki", format: "pem" })
        .toString(),
      installationId: 202,
    });
    for (const name of ["app", "docs", "site"]) {
      await github.createRepository("agent", name, { "README.md": "hello\n" });
    }
  });
  afterAll(async () => {
    await github.stop();
  });

  // A session on `app` with `docs` added; `site` is allowed and not added.
  async function world() {
    const seed = await seeded({
      github: {
        ...settings(),
        repositories: ["app", "docs", "site"],
      },
    });
    await db
      .update(schema.sessions)
      .set({ attachedRepositoryIds: ["docs"] })
      .where(eq(schema.sessions.id, seed.claim.session_id));
    const [member] = await db
      .select({ workspaceId: schema.memberships.workspaceId })
      .from(schema.memberships)
      .where(eq(schema.memberships.userId, seed.userId));
    if (member === undefined) throw new Error("no member");
    await db.insert(schema.githubWorkspaceSettings).values({
      workspaceId: member.workspaceId,
      ceiling: { ...GITHUB_CEILING_DEFAULT, merge: true },
      repositoryCeiling: {
        repository_ids: ["app", "docs", "site"],
        github_app_repositories: "listed",
      },
    });
    // Merging is the agent's own switch, which no release holds.
    const features = { ...settings().features, merge: true };
    await db.insert(schema.agentGitHubSettings).values({
      agentId: seed.agentId,
      workspaceId: member.workspaceId,
      repositories: ["app", "docs", "site"],
      features,
      actionsAllow: [],
      updatedBy: seed.userId,
    });
    await db
      .update(schema.sessions)
      .set({ githubPolicySource: "agent" })
      .where(eq(schema.sessions.id, seed.claim.session_id));
    // The workspace keeps an owner when the session's starter is deactivated.
    const otherAdmin = randomUUID();
    await db.insert(schema.users).values({
      id: otherAdmin,
      email: `${otherAdmin}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "other owner",
    });
    await db.insert(schema.memberships).values({
      workspaceId: member.workspaceId,
      userId: otherAdmin,
      role: "owner",
    });
    const [app] = Object.values(catalog.repositories);
    if (app === undefined) throw new Error("no repository");
    const held: SessionCatalog = {
      ...catalog,
      repositories: Object.fromEntries(
        ["app", "docs", "site"].map((name) => [
          name,
          { ...app, url: `https://git.invalid/agent/${name}.git` },
        ]),
      ),
    };
    const connection = {
      ...createGitHubConnection({
        apiBase: github.origin,
        credentials: {
          kind: "app",
          appId: PLATFORM_APP,
          installationId: 202,
          privateKey: keys.privateKey
            .export({ type: "pkcs1", format: "pem" })
            .toString(),
        },
        retryAfterBaseMs: 1,
        paced: false,
      }),
      githubCom: true,
    };
    const store = createPostgresGitHubGateStore(db);
    const gate = createGitHubGate({
      catalog: held,
      connections: () => ({ kind: "fixed", connection }),
      store,
    });
    realServices = (bound) => ({
      ...unusedServices,
      pullRequests: createPullRequestService({
        authorization: bound,
        store: createPostgresPullRequests(db),
        catalog: held,
        gate,
        branches: store,
        work: createPostgresWorkTakeOver(db),
        redact: sanitizeText,
        checkText: async () => null,
        attribution: createPostgresSessionAttributionStore(db),
        consoleOrigin: null,
        logger: { warn() {} },
      }),
    });
    /** Puts a branch with a commit of its own on GitHub. */
    const branch = async (repositoryId: string) => {
      const name = `fix/${randomUUID()}`;
      const refs = await github.refs("agent", repositoryId);
      await github.setRef(
        "agent",
        repositoryId,
        `refs/heads/${name}`,
        refs["refs/heads/main"] ?? "",
      );
      const commit = await github.writeFiles("agent", repositoryId, name, {
        "fix.txt": name,
      });
      return { name, commit };
    };
    /** One this session pushed. */
    const pushed = async (repositoryId: string) => {
      const made = await branch(repositoryId);
      await createPostgresSessionPushes(db).begin({
        ownerId: member.workspaceId,
        sessionId: seed.claim.session_id,
        turnId: "1",
        actor: {
          principal: { kind: "user", id: seed.userId },
          actor_user_id: seed.userId,
          agent_id: seed.agentId,
        },
        requestId: randomUUID(),
        repositoryId,
        policyApproval: null,
        policyFields: null,
        command: {
          ref: `refs/heads/${made.name}`,
          previous: null,
          commit: made.commit,
        },
      });
      return made;
    };
    const before = {
      api: github.apiRequests.length,
      tokens: github.tokenRequests.length,
    };
    const call = async (name: string, args: Record<string, unknown>) => {
      const answered = await relay(seed.token, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      });
      const text = (
        answered.body as {
          result?: { content?: Array<{ text: string }> };
        } | null
      )?.result?.content?.[0]?.text;
      return {
        status: answered.status,
        body: text === undefined ? null : JSON.parse(text),
      };
    };
    return {
      ...seed,
      workspaceId: member.workspaceId,
      otherAdmin: {
        userId: otherAdmin,
        principal: {
          ownerId: member.workspaceId,
          actor: {
            principal: { kind: "user" as const, id: otherAdmin },
            userId: otherAdmin,
            workspaceId: member.workspaceId,
            apiKeyId: null,
          },
        },
      },
      call,
      branch,
      pushed,
      /** What GitHub was asked since the session was made. */
      asked: () => ({
        api: github.apiRequests.slice(before.api),
        tokens: github.tokenRequests.slice(before.tokens),
      }),
    };
  }

  for (const repository_id of ["app", "docs"]) {
    test(`from the branch it pushed to the merge, in ${repository_id === "app" ? "its own repository" : "an added one"}`, async () => {
      const w = await world();
      const { name, commit } = await w.pushed(repository_id);
      const done = async (tool: string, args: Record<string, unknown>) => {
        const { body } = await w.call(tool, { repository_id, ...args });
        if (body?.ok !== true) throw new Error(JSON.stringify(body));
        return body.result;
      };
      const { pull_request } = await done("open_pull_request", {
        head: name,
        title: "Fix it",
      });
      const { number } = pull_request;
      const there = () =>
        github
          .pullRequests("agent", repository_id)
          .find((pull) => pull.number === number);
      expect(there()).toMatchObject({
        head: name,
        base: "main",
        title: "Fix it",
        state: "open",
      });
      await done("comment_pull_request", { number, body: "Ready" });
      for (const state of ["closed", "open"]) {
        expect(await done("update_pull_request", { number, state })).toEqual(
          expect.objectContaining({ state, changed: true }),
        );
        expect(there()?.state).toBe(state as never);
      }
      expect(
        await done("merge_pull_request", {
          number,
          title: "Fix it",
          opened_by: "werft[bot]",
          commit_sha: commit,
        }),
      ).toMatchObject({ merged: true, method: "squash", head_sha: commit });
      expect(there()?.merged_at).not.toBeNull();
      const receipts = await db
        .select({
          operation: schema.receipts.operation,
          status: schema.receipts.status,
        })
        .from(schema.receipts);
      for (const operation of [
        "open_pull_request",
        "comment_pull_request",
        "update_pull_request",
        "merge_pull_request",
      ]) {
        expect(receipts).toContainEqual({ operation, status: "succeeded" });
      }
    });
  }

  describe.each([
    {
      name: "close_other_pull_request",
      operation: "close_pull_request",
      ended: { state: "closed", changed: true },
    },
    {
      name: "merge_pull_request",
      operation: "merge_pull_request",
      ended: { merged: true, changed: true },
    },
  ])("$name on one the session did not open", ({ name, operation, ended }) => {
    const TOOL = `mcp__github__${name}`;

    /** One somebody opened on GitHub, and the call on it. */
    const others = async (
      w: Awaited<ReturnType<typeof world>>,
      repository_id: string,
    ) => {
      const { name: head, commit } = await w.branch(repository_id);
      const pulls = github.pullRequests("agent", repository_id);
      const number = pulls.length + 1;
      const pull: (typeof pulls)[number] = {
        number,
        head,
        head_sha: commit,
        base: "main",
        title: "Try it",
        body: "",
        state: "open",
        created_at: new Date().toISOString(),
        merged_at: null,
        closed_at: null,
        author_app_id: 0,
        user_login: "octocat",
        html_url: `https://git.invalid/agent/${repository_id}/pull/${number}`,
      };
      pulls.push(pull);
      return {
        pull,
        args: {
          repository_id,
          number,
          title: "Try it",
          opened_by: "octocat",
          ...(name === "merge_pull_request" ? { commit_sha: commit } : {}),
        },
      };
    };
    /** The engine asks about the call, and `by` allows it. */
    const askedAndAllowed = async (
      w: Awaited<ReturnType<typeof world>>,
      args: Record<string, unknown>,
      by: Awaited<ReturnType<typeof person>>,
      remember?: "session",
    ) => {
      const requestId = `req_${randomUUID()}`;
      await gateway.registerPending(w.worker.principal, {
        ...w.worker.scope,
        turn_id: "1",
        request_id: requestId,
        input_hash: approvalInputHash(TOOL, args),
        request: {
          kind: "permission",
          tool: TOOL,
          input: args,
          remember_offer: [{ tool_name: TOOL }],
        },
        announce: { tool_use_id: `toolu_${requestId}`, tool: TOOL },
      });
      const answered = await answerAs(db as never, by, w.claim.session_id, {
        kind: "permission",
        request_id: requestId,
        decision: "allow",
        ...(remember === undefined ? {} : { remember }),
      });
      return { requestId, answered };
    };
    const reasonOf = (body: { error?: { code: string } }) => body.error?.code;

    test("where a person is asked, it takes an allow of this very pull request, for one call, and the records name who asked and who allowed", async () => {
      const w = await world();
      await asksAPerson(w.claim.session_id);
      const { pull, args } = await others(w, "app");
      const unasked = await w.call(name, args);
      expect(reasonOf(unasked.body)).toBe("approval_missing");
      expect(w.asked()).toEqual({ api: [], tokens: [] });

      const approver = await person(db as never, w.workspaceId, "owner");
      const { requestId, answered } = await askedAndAllowed(w, args, approver);
      expect(answered).toBe("ok");
      // An allow is for the pull request the person was shown.
      const { pull: another, args: anotherArgs } = await others(w, "app");
      expect(reasonOf((await w.call(name, anotherArgs)).body)).toBe(
        "approval_missing",
      );
      expect((await w.call(name, args)).body).toMatchObject({
        ok: true,
        result: ended,
      });
      expect([pull.state, another.state]).toEqual(["closed", "open"]);
      expect(reasonOf((await w.call(name, args)).body)).toBe(
        "approval_missing",
      );

      const records = await db
        .select({
          operation: schema.receipts.operation,
          status: schema.receipts.status,
          actor: schema.receipts.actor,
          target: schema.receipts.targetRef,
          result: schema.receipts.result,
        })
        .from(schema.receipts);
      const of = (made: string) =>
        records.filter((record) => record.operation === made);
      expect(of(operation)).toEqual([
        {
          operation,
          status: "succeeded",
          actor: expect.objectContaining({ actor_user_id: w.userId }),
          target: expect.objectContaining({ session_id: w.claim.session_id }),
          result: expect.objectContaining({
            repository_id: "app",
            number: pull.number,
            url: pull.html_url,
            state: "closed",
          }),
        },
      ]);
      expect(of("answer")).toMatchObject([
        {
          actor: { actor_user_id: idOf(approver) },
          target: {
            session_id: w.claim.session_id,
            request_id: requestId,
          },
        },
      ]);
      expect(idOf(approver)).not.toBe(w.userId);
    });

    test("an allow for the rest of the session is neither offered nor taken", async () => {
      const w = await world();
      await asksAPerson(w.claim.session_id);
      const { pull, args } = await others(w, "app");
      const approver = await person(db as never, w.workspaceId, "owner");
      const { requestId, answered } = await askedAndAllowed(
        w,
        args,
        approver,
        "session",
      );
      expect(answered).toStartWith("BAD_REQUEST");
      const [row] = await db
        .select({ payload: schema.pendingRequests.payload })
        .from(schema.pendingRequests)
        .where(eq(schema.pendingRequests.requestId, requestId));
      expect(row?.payload).toEqual({
        kind: "permission",
        tool: TOOL,
        input: args,
      });
      expect(reasonOf((await w.call(name, args)).body)).toBe(
        "approval_missing",
      );
      expect(pull.state).toBe("open");
    });

    test("in auto mode it runs once the engine lets it through, and one the call does not name rightly stays open", async () => {
      const w = await world();
      const { pull, args } = await others(w, "docs");
      expect(
        (
          await w.call(name, {
            ...args,
            title: "Try it again",
          })
        ).body,
      ).toMatchObject({
        error: {
          code: "pull_request_differs",
          outside_text: "title: Try it; opened by: octocat",
        },
      });
      expect(pull.state).toBe("open");
      expect((await w.call(name, args)).body).toMatchObject({
        ok: true,
        result: ended,
      });
      expect(pull.state).toBe("closed");
    });

    test("one in a repository not added stays open, and GitHub is asked nothing", async () => {
      const w = await world();
      const { pull, args } = await others(w, "site");
      const before = w.asked();
      expect(reasonOf((await w.call(name, args)).body)).toBe(
        "repository_not_allowed",
      );
      expect(w.asked()).toEqual(before);
      expect(pull.state).toBe("open");
    });
  });

  test("none is opened from a branch the session did not push", async () => {
    const w = await world();
    const { name } = await w.branch("app");
    expect(
      (await w.call("open_pull_request", { head: name })).body,
    ).toMatchObject({ error: { code: "push_not_pushed" } });
    expect(w.asked().api.filter(({ method }) => method !== "GET")).toEqual([]);
  });

  test("one in a repository not added is refused, and GitHub is asked nothing", async () => {
    const w = await world();
    // Allowed and not added.
    const { name } = await w.pushed("site");
    expect(
      (
        await w.call("open_pull_request", {
          head: name,
          repository_id: "site",
        })
      ).body,
    ).toMatchObject({ error: { code: "repository_not_allowed" } });
    expect(w.asked()).toEqual({ api: [], tokens: [] });
  });

  const stops: Array<
    [
      what: string,
      stop: (w: Awaited<ReturnType<typeof world>>) => Promise<unknown>,
      answer?: { body: unknown },
    ]
  > = [
    [
      "the agent's GitHub is off",
      (w) =>
        db
          .update(schema.agents)
          .set({ githubEnabled: false })
          .where(eq(schema.agents.id, w.agentId)),
      { body: { error: { code: "github_disabled" } } },
    ],
    [
      "the agent is stopped",
      async (w) =>
        expect(
          await createPostgresAgentEmergencyStopStore(db).stop({
            workspaceId: w.workspaceId,
            agentId: w.agentId,
            reason: "stop",
            principal: w.otherAdmin.principal,
          }),
        ).toMatchObject({ outcome: "stopped" }),
    ],
    [
      "the person who started the session is deactivated",
      async (w) =>
        expect(
          await createPostgresMemberStore(db).setAccess({
            decision: memberManageAllow({
              workspaceId: w.workspaceId,
              actorUserId: w.otherAdmin.userId,
            }),
            actor: {
              principal: w.otherAdmin.principal,
              workspaceId: w.workspaceId,
              userId: w.otherAdmin.userId,
            },
            userId: w.userId,
            scope: "membership",
            disabled: true,
            reason: null,
            receiptId: randomUUID(),
          }),
        ).toMatchObject({ outcome: "changed", effects: { turnsStopped: 1 } }),
    ],
  ];
  for (const [what, stop, answer] of stops) {
    test(`once ${what}, none is opened, and GitHub is asked nothing`, async () => {
      const w = await world();
      const { name } = await w.pushed("app");
      await stop(w);
      expect(await w.call("open_pull_request", { head: name })).toMatchObject(
        answer ?? { status: 403, body: null },
      );
      expect(w.asked()).toEqual({ api: [], tokens: [] });
    });
  }
});
