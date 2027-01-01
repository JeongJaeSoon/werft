import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { BootstrapClaimResponse } from "@werft-ai/contracts";
import {
  createPostgresRoutineStore,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
  createPostgresWorkspaceMcpEgressStore,
  createProviderExchangeLedger,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { launchSession } from "@werft-ai/db/testing/launches";
import { createLogger } from "@werft-ai/observability";
import {
  admitsReservations,
  createMcpConnections,
  createWorkerGateway,
  GitHubGateError,
  type GitHubGrant,
  priceProviderUsage,
  providerExchangesOf,
  type WorkerGateway,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { openTools } from "@werft-ai/platform/testing/session-tools";
import { ClaudeSdkRuntime, runtimeEnvironment } from "@werft-ai/runtime-claude";
import { mint } from "@werft-ai/system/wire-values";
import {
  type FakeAnthropicServer,
  type RecordedRequest,
  type ReplyScript,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import { type FakeMcp, startFakeMcp } from "@werft-ai/testkit/fake-mcp";
import {
  commitAll,
  createServedRepository,
  type GitHttpServer,
  runTestGit,
  startGitHttpServer,
} from "@werft-ai/testkit/git-http";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { GRANT_BILLING_REF } from "../apps/control-host/src/api/egress/billing-ref.ts";
import {
  AUTHORIZE_DEADLINE_MS,
  createEgressAuthorizer,
  EGRESS_AUTHORIZER_PATH,
  EGRESS_FEATURES_HEADER,
} from "../apps/control-host/src/api/egress/egress-authorizer.ts";
import { routeGitPush } from "../apps/control-host/src/api/egress/git-push.ts";
import {
  releaseOnConnection,
  TEST_OWNER,
} from "../apps/control-host/src/testing/releases.ts";
import {
  addressKeys,
  addressMemory,
  type CredentialProxyServer,
  DEFAULT_AUTHORIZE_TIMEOUT_MS,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
  startCredentialProxy,
} from "../apps/egress-proxy/src/credential.ts";
import { createForwardAllow } from "../apps/egress-proxy/src/forward-allow.ts";
import { createLeafCerts } from "../apps/egress-proxy/src/leaf-certs.ts";
import { createProxyLogger } from "../apps/egress-proxy/src/logger.ts";
import type { EgressResolver } from "../apps/egress-proxy/src/policy.ts";
import { startEgressProxy } from "../apps/egress-proxy/src/proxy.ts";
import { testAuthority } from "../apps/egress-proxy/src/test-support/test-authority.ts";
import { engineProfile } from "../apps/worker/src/composition.ts";
import { CredentialRelay } from "../apps/worker/src/credential-relay.ts";
import { writeRepositoryRoutes } from "../apps/worker/src/repository-routes.ts";
import {
  claimSecrets,
  SecretScrubber,
} from "../apps/worker/src/secret-scrubber.ts";
import { GitWorkspace } from "../apps/worker/src/workspace.ts";
import { attemptReadsOnly } from "../packages/db/src/github/index.ts";
import { routineInput } from "../packages/db/src/testing/routines.ts";

/**
 * Credential routes end to end in one process: the real gateway issues a claim,
 * real authorizer answers the real credential proxy, and the real engine
 * child and the real `git` go through it. What is checked is where the
 * catalog's credentials are and are not: on the upstream's requests, and
 * nowhere in the claim, the engine's environment or the checkout.
 */

const AUTHORIZER_BEARER = `authorizer-${crypto.randomUUID()}`;
const CLAUDE_CONNECTION = "claude";
const SESSION_COST_LIMIT_USD = 1_000;
const REPOSITORY_HOST = "git.test";
const silentProxy = createProxyLogger("error", () => {});

let client: PGlite | undefined;
let messages: FakeAnthropicServer | undefined;
let repository: GitHttpServer | undefined;
let authorizer: ReturnType<typeof Bun.serve> | undefined;
let proxy: CredentialProxyServer | undefined;
let credentialRelay: CredentialRelay | undefined;
let isolated: IsolatedWorkspace | undefined;
let scratch: string | undefined;
// The repositories the gateway asked the gate for, one entry per grant.
let granted: Array<string | undefined> = [];
/** What the API's own end of a push was asked. */
let pushes: Array<{ sessionId: string; attemptId: string; what: string }> = [];
/** What the Messages server answers; absent, one text reply. */
let script: ReplyScript | undefined;

beforeEach(async () => {
  client = await migratedPGlite();
});

afterEach(async () => {
  credentialRelay?.stop();
  credentialRelay = undefined;
  proxy?.stop();
  for (const relay of relays.splice(0)) relay.stop(true);
  relayed = [];
  authorizer?.stop(true);
  messages?.stop();
  await repository?.stop();
  await isolated?.dispose();
  if (scratch !== undefined) {
    await rm(scratch, { force: true, recursive: true });
  }
  await client?.close();
  proxy = undefined;
  authorizer = undefined;
  messages = undefined;
  repository = undefined;
  isolated = undefined;
  scratch = undefined;
  granted = [];
  pushes = [];
  script = undefined;
});

/**
 * The API's end of a push, which checks and sends it (git-push.test.ts):
 * here it takes no branch, and keeps what reached it and for whom.
 */
const PUSH_REFUSED = "the API's own end of the push";
const packet = (line: string) =>
  `${(line.length + 4).toString(16).padStart(4, "0")}${line}`;
const pushEnd: Parameters<typeof routeGitPush>[0]["push"] = {
  async advertise({ sessionId, attemptId }, repositoryId) {
    pushes.push({ sessionId, attemptId, what: `${repositoryId} asked` });
    return `${packet("# service=git-receive-pack\n")}0000${packet(
      `${"0".repeat(40)} capabilities^{}\0report-status\n`,
    )}0000`;
  },
  async receive({ sessionId, attemptId }, repositoryId, pushed) {
    const body = Buffer.concat(await Array.fromAsync(pushed)).toString();
    const ref = /refs\/heads\/[\w/]+/.exec(body)?.[0];
    pushes.push({ sessionId, attemptId, what: `${repositoryId} ${ref}` });
    return `${packet("unpack ok\n")}${packet(`ng ${ref} ${PUSH_REFUSED}\n`)}0000`;
  },
};

type Topology = {
  claim: BootstrapClaimResponse;
  gateway: WorkerGateway;
  bootstrapNonce: string;
  credentialUrl: string;
  credentialRelay: CredentialRelay;
  providerValue: string;
  repositoryPassword: string;
  repositoryUrl: string;
};

type Relayed = { path: string; sent: unknown; answered: unknown };
const relays: Array<ReturnType<typeof Bun.serve>> = [];
// What the proxy and the authorizer said to each other through a relay.
let relayed: Relayed[] = [];

/**
 * A listener between the proxy and the authorizer at `port`. With the
 * features dropped the authorizer hears the proxy as one from before every
 * feature, and the proxy is answered as by an API from before them.
 */
function relayTo(port: number, features: "kept" | "dropped"): number {
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const headers = new Headers(request.headers);
      headers.delete("host");
      if (features === "dropped") headers.delete(EGRESS_FEATURES_HEADER);
      const sent = await request.text();
      const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
        method: request.method,
        headers,
        body: sent,
      });
      const answered = await response.text();
      const read = (text: string): unknown => {
        try {
          return JSON.parse(text);
        } catch {
          return text;
        }
      };
      relayed.push({
        path: pathname,
        sent: read(sent),
        answered: read(answered),
      });
      return new Response(answered, {
        status: response.status,
        headers: response.headers,
      });
    },
  });
  relays.push(relay);
  return relay.port ?? 0;
}

async function topology(
  /** Between the proxy and the authorizer; absent, they speak directly. */
  relayFeatures?: "kept" | "dropped",
  /**
   * The API's pods: all as this release ships, all granting refs as the
   * release that turns GRANT_BILLING_REF on, or that release granting while
   * one as shipped hears every report and ledger call, as in its rollout.
   */
  pods: "shipped" | "granting" | "granting, heard by shipped" = "shipped",
): Promise<Topology> {
  if (client === undefined) throw new Error("no database");
  const db = drizzle(client, { schema });
  const providerValue = `catalog-provider-${crypto.randomUUID()}`;
  const repositoryPassword = `catalog-repository-${crypto.randomUUID()}`;
  const basic = `Basic ${Buffer.from(`x-access-token:${repositoryPassword}`).toString("base64")}`;

  messages = startFakeAnthropicServer(
    script ?? textReply("through the credential route"),
  );
  repository = await startGitHttpServer({ authorization: basic });
  await createServedRepository(repository, "app", {
    "README.md": "hello\n",
  });
  // In the catalog, on the same server, and never attached to the session.
  await createServedRepository(repository, "other", {
    "README.md": "not yours\n",
  });
  const repositoryUrl = `http://${REPOSITORY_HOST}:${repository.port}/app.git`;

  const grantKey = crypto.getRandomValues(new Uint8Array(32));
  const gitPushGrantKey = async () => grantKey;
  const gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    gitPushGrantKey,
    catalog: {
      connections: {
        [CLAUDE_CONNECTION]: {
          provider: {
            kind: "anthropic",
            endpoint: messages.url,
            auth: {
              kind: "api_key",
              value: providerValue,
              ref: { stored: `connection:${CLAUDE_CONNECTION}` },
            },
          },
          models: ["claude-sonnet-4-5"],
        },
      },
      repositories: {
        app: {
          url: repositoryUrl,
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
        other: {
          url: `http://${REPOSITORY_HOST}:${repository.port}/other.git`,
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    },
    github: {
      // As the gate answers a session allowed its own repository only (an
      // empty attachment list, or a release listing no other); a null list
      // lifts only the attachment filter (github-gate.test.ts pins the gate).
      grant: async ({ repositoryId }) => {
        granted.push(repositoryId);
        if (repositoryId !== undefined) {
          throw new GitHubGateError("repository_not_allowed", null);
        }
        return {
          gitCredential: {
            username: "x-access-token",
            password: repositoryPassword,
          },
        } as GitHubGrant;
      },
    },
    checkpoints: acceptAllCheckpoints,
    options: {
      sessionBudget: { costUsd: SESSION_COST_LIMIT_USD, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
  const podOf = (grantBillingRef: boolean) =>
    createEgressAuthorizer({
      grantBillingRef,
      gateway,
      // As server.ts wires it: a billed call waits for its open.
      exchanges: providerExchangesOf({
        ledger: createProviderExchangeLedger(db, {
          admits: async () =>
            admitsReservations({
              costUsd: SESSION_COST_LIMIT_USD,
              tokens: null,
            }),
        }),
        logger: createLogger({ sinks: [] }),
      }),
      logger: createLogger({ sinks: [] }),
      token: AUTHORIZER_BEARER,
    });
  const shipped = podOf(GRANT_BILLING_REF);
  const granting = podOf(true);
  authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: routeGitPush(
      {
        push: pushEnd,
        grantKey: gitPushGrantKey,
        logger: createLogger({ sinks: [] }),
      },
      (request) =>
        pods === "shipped"
          ? shipped(request)
          : pods === "granting" ||
              new URL(request.url).pathname === EGRESS_AUTHORIZER_PATH
            ? granting(request)
            : shipped(request),
    ),
  });
  const upstreams = [
    { host: "127.0.0.1", port: Number(new URL(messages.url).port) },
    { host: REPOSITORY_HOST, port: repository.port },
  ];
  const authorizerPort =
    relayFeatures === undefined
      ? authorizer.port
      : relayTo(authorizer.port ?? 0, relayFeatures);
  proxy = startCredentialProxy({
    authorizer: {
      url: `http://127.0.0.1:${authorizerPort}`,
      token: AUTHORIZER_BEARER,
    },
    hostname: "127.0.0.1",
    logger: silentProxy,
    policy: { allow: [], allowPrivate: upstreams },
    port: 0,
    resolve: async (host) =>
      isIP(host) !== 0
        ? [host]
        : host === REPOSITORY_HOST
          ? ["127.0.0.1"]
          : host === "registry.npmjs.org"
            ? ["10.20.30.40"]
            : [],
  });

  // A release on the connection, its spec naming that connection's endpoint.
  const model = "claude-sonnet-4-5";
  const releaseId = await releaseOnConnection(db, {
    model,
    connection: {
      id: CLAUDE_CONNECTION,
      kind: "anthropic",
      endpoint: messages.url,
      billing: "per_token",
    },
    spec: { tools: [] },
  });
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: { storageLimitBytes: 1e15 },
    principal: { ownerId: TEST_OWNER },
    idempotencyKey: crypto.randomUUID(),
    payloadHash: "hash",
    agentReleaseId: releaseId,
    model,
    repository: { id: "app", url: repositoryUrl, branch: "main" },
    message: "hello",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const launch = await launchSession(db, {
    sessionId: accepted.response.session_id,
  });
  const claim = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  const credentialUrl = `http://127.0.0.1:${proxy.port}`;
  credentialRelay = new CredentialRelay(credentialUrl);
  return {
    claim,
    gateway,
    bootstrapNonce: launch.nonce,
    credentialUrl,
    credentialRelay,
    providerValue,
    repositoryPassword,
    repositoryUrl,
  };
}

/** One engine turn through the credential route, as a worker runs it. */
async function engineTurn(
  claim: BootstrapClaimResponse,
  credentialUrl: string,
  turn: { tools: string[]; maxTurns: number; message: string } = {
    tools: [],
    maxTurns: 1,
    message: "hello through the route",
  },
) {
  isolated = await createIsolatedWorkspace({ prefix: "94s-252-" });
  const profile = engineProfile(
    claim.runtime_config.provider,
    claim.principal.owner_scope,
    credentialUrl,
  );
  const config = {
    claudeConfigDir: isolated.home,
    correlationId: "94s-252",
    cwd: isolated.workspace,
    home: isolated.home,
    maxTurns: turn.maxTurns,
    mode: "new" as const,
    model: claim.runtime_config.model,
    profile,
    settingSources: [] as [],
    tools: turn.tools,
  };
  const environment = runtimeEnvironment(config, { PATH: process.env.PATH });
  const run = new ClaudeSdkRuntime({
    endpoints: [claim.runtime_config.provider.endpoint],
    models: [claim.runtime_config.model],
  }).start(config, {
    onPermission: async () =>
      turn.tools.length === 0
        ? { behavior: "deny", message: "no tools" }
        : { behavior: "allow" },
  });
  run.send({ message: turn.message, uuid: crypto.randomUUID() });
  run.finishInput();
  const results: Array<Record<string, unknown>> = [];
  for await (const frame of run) {
    const message = frame.envelope.message as Record<string, unknown>;
    if (message.type === "result") results.push(message);
  }
  return { environment, results };
}

/** The session's cost once `rows` metered calls have been recorded. */
async function meteredCost(sessionId: string, rows: number) {
  if (client === undefined) throw new Error("no database");
  const db = drizzle(client, { schema });
  const by = performance.now() + 10_000;
  for (;;) {
    const recorded = await db
      .select({ costUsd: schema.providerUsage.costUsd })
      .from(schema.providerUsage)
      .where(eq(schema.providerUsage.sessionId, sessionId));
    if (recorded.length >= rows) {
      const [session] = await db
        .select({ costUsd: schema.sessions.costUsd })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId));
      return {
        session: session?.costUsd,
        metered: recorded.reduce((sum, row) => sum + row.costUsd, 0),
      };
    }
    if (performance.now() > by) throw new Error("usage never recorded");
    await Bun.sleep(20);
  }
}

test("the proxy waits for the authorizer past the authorizer's own deadline", () => {
  // Otherwise a decision the authorizer could not reach in time never
  // arrives as its undecided 503: the proxy has hung up, and reads silence.
  expect(DEFAULT_AUTHORIZE_TIMEOUT_MS).toBeGreaterThan(AUTHORIZE_DEADLINE_MS);
});

describe("credential routes end to end", () => {
  test("AC1: the engine's Messages call gets the provider key only at the proxy", async () => {
    const { claim, credentialUrl, providerValue } = await topology();
    if (messages === undefined) throw new Error("no Messages server");
    // Nothing the worker is handed carries the key.
    expect(JSON.stringify(claim)).not.toContain(providerValue);
    expect(claim.runtime_config.provider.auth.kind).toBe("egress_token");

    const prior = process.env.WERFT_ENGINE_GUARD;
    let run: Awaited<ReturnType<typeof engineTurn>>;
    try {
      if (process.platform === "linux" && process.getuid?.() !== 0) {
        scratch = await mkdtemp(join(tmpdir(), "engine-guard-turn-"));
        const guardPath = join(scratch, "guard.so");
        const source = new URL(
          "../apps/worker/engine-guard.c",
          import.meta.url,
        );
        const compile = Bun.spawnSync([
          "cc",
          "-shared",
          "-fPIC",
          "-o",
          guardPath,
          source.pathname,
        ]);
        expect(compile.stderr.toString()).toBe("");
        expect(compile.exitCode).toBe(0);
        process.env.WERFT_ENGINE_GUARD = guardPath;
      }
      run = await engineTurn(claim, credentialUrl);
    } finally {
      if (prior === undefined) delete process.env.WERFT_ENGINE_GUARD;
      else process.env.WERFT_ENGINE_GUARD = prior;
    }
    const { environment, results } = run;
    expect(JSON.stringify(environment)).not.toContain(providerValue);
    expect(environment.ANTHROPIC_BASE_URL).toBe(`${credentialUrl}/provider`);
    expect(results).toHaveLength(1);

    // The upstream saw the catalog's key and never the attempt's token.
    expect(messages.requests.length).toBeGreaterThan(0);
    for (const request of messages.requests) {
      expect(request.headers["x-api-key"]).toBe(providerValue);
      expect(JSON.stringify(request.headers)).not.toContain(
        claim.runtime_config.provider.auth.token,
      );
    }
  }, 60_000);

  test("AC2: the repository is cloned through the route and stored without userinfo", async () => {
    const {
      claim,
      credentialUrl,
      credentialRelay,
      repositoryPassword,
      repositoryUrl,
    } = await topology();
    if (repository === undefined) throw new Error("no repository server");
    expect(JSON.stringify(claim)).not.toContain(repositoryPassword);
    const access = claim.workspace.repository?.access;
    if (access === undefined) throw new Error("no repository token");

    scratch = await mkdtemp(join(tmpdir(), "94s-252-clone-"));
    const root = join(scratch, "workspace");
    const action = await new GitWorkspace(
      root,
      ["CLAUDE.md"],
      credentialRelay.originFor,
    ).prepare({
      descriptor: claim.workspace,
      restore: null,
      signal: AbortSignal.timeout(60_000),
    });
    expect(action).toBe("clone");
    expect(await readFile(join(root, "README.md"), "utf8")).toBe("hello\n");

    const config = await readFile(join(root, ".git", "config"), "utf8");
    // The repository's own URL, no userinfo, and neither credential.
    expect(config).toContain(`url = ${repositoryUrl}`);
    expect(config).not.toContain("@");
    expect(config).not.toContain(access.token);
    expect(config).not.toContain(repositoryPassword);
    expect(config).not.toContain(credentialUrl);

    // Every request the repository answered carried the login the gate issued,
    // and only upload-pack was asked for.
    const served = repository.requests;
    expect(served.length).toBeGreaterThan(0);
    for (const request of served) {
      expect(request.authorization).toStartWith("Basic ");
      expect(request.path).toMatch(
        /^\/app\.git\/(info\/refs\?service=git-upload-pack|git-upload-pack)$/,
      );
    }
  }, 60_000);

  test("AC3: a real shell dumping the engine's environment and the remote shows no catalog value, and the scrubber takes the rest", async () => {
    const {
      claim,
      bootstrapNonce,
      credentialUrl,
      providerValue,
      credentialRelay,
      repositoryPassword,
    } = await topology();
    const token = claim.workspace.repository?.access?.token;
    if (token === undefined) throw new Error("no repository token");
    scratch = await mkdtemp(join(tmpdir(), "94s-252-dump-"));
    const root = join(scratch, "workspace");
    const home = join(scratch, "home");
    await new GitWorkspace(
      root,
      ["CLAUDE.md"],
      credentialRelay.originFor,
    ).prepare({
      descriptor: claim.workspace,
      restore: null,
      signal: AbortSignal.timeout(60_000),
    });
    expect(
      await writeRepositoryRoutes(
        home,
        credentialRelay.originFor(token),
        claim.workspace,
      ),
    ).toBe(true);
    // What a Bash tool call in the engine sees: the engine's own
    // environment, in the checkout the worker prepared.
    const environment = runtimeEnvironment(
      {
        claudeConfigDir: home,
        correlationId: "94s-252",
        cwd: root,
        home,
        maxTurns: 1,
        mode: "new",
        model: claim.runtime_config.model,
        profile: engineProfile(
          claim.runtime_config.provider,
          claim.principal.owner_scope,
          credentialUrl,
        ),
        settingSources: [],
        tools: [],
      },
      { PATH: process.env.PATH },
    );
    const dump = spawnSync(
      "sh",
      ["-c", "env; git remote -v; git config --list --show-origin"],
      { cwd: root, env: environment, encoding: "utf8" },
    );
    expect(dump.status).toBe(0);
    const printed = `${dump.stdout}${dump.stderr}`;
    expect(printed).toContain("origin");

    // The catalog's credentials are not there to print at all.
    expect(printed).not.toContain(providerValue);
    expect(printed).not.toContain(repositoryPassword);
    expect(printed.includes(token)).toBe(false);
    // Nor is the engine's own token: it goes down a descriptor the engine
    // closes. Whatever else of the attempt's a tool finds, the
    // scrubber the worker puts in front of its events removes.
    const held = claimSecrets(claim, { execution: { bootstrapNonce } });
    expect(printed).not.toContain(claim.runtime_config.provider.auth.token);
    const scrubbed = new SecretScrubber(held).scrub(printed);
    for (const value of held) {
      if (value !== undefined) expect(scrubbed.includes(value)).toBe(false);
    }
  }, 60_000);

  test("a direct call on the engine's token stops once the session has spent its limit", async () => {
    const { claim, credentialUrl } = await topology();
    if (client === undefined || messages === undefined) {
      throw new Error("no topology");
    }
    const direct = () =>
      fetch(`${credentialUrl}/provider/v1/messages`, {
        method: "POST",
        headers: {
          "x-api-key": claim.runtime_config.provider.auth.token,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: claim.runtime_config.model,
          max_tokens: 16,
          messages: [{ role: "user", content: "hi" }],
        }),
      });
    const within = await direct();
    expect(within.status).toBe(200);
    await within.text();
    const served = messages.requests.length;
    await drizzle(client, { schema })
      .update(schema.sessions)
      .set({ costUsd: 1_000 })
      .where(eq(schema.sessions.id, claim.session_id));
    const over = await direct();
    expect(over.status).toBe(403);
    await over.text();
    expect(messages.requests).toHaveLength(served);
  }, 60_000);

  test("a tool's direct call on the engine's token is metered into the session's cost", async () => {
    const { claim, credentialUrl } = await topology();
    const direct = await fetch(`${credentialUrl}/provider/v1/messages`, {
      method: "POST",
      headers: {
        "x-api-key": claim.runtime_config.provider.auth.token,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: claim.runtime_config.model,
        max_tokens: 16,
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(direct.status).toBe(200);
    await direct.text();

    // The fake answers with one input and four output tokens.
    const { costUsd } = priceProviderUsage({
      model: claim.runtime_config.model,
      inputTokens: 1,
      outputTokens: 4,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      cacheReadInputTokens: 0,
      speed: "standard",
      inferenceGeo: "global",
      webSearchRequests: 0,
      webFetchRequests: 0,
      codeExecutionRequests: 0,
      estimated: false,
    });
    expect(costUsd).toBeGreaterThan(0);
    expect(await meteredCost(claim.session_id, 1)).toEqual({
      session: costUsd,
      metered: costUsd,
    });
  }, 60_000);

  /** An engine turn's billed calls as the relay saw them asked, opened and reported. */
  async function billedTurn(
    features: "kept" | "dropped",
    pods?: Parameters<typeof topology>[1],
  ) {
    const { claim, credentialUrl } = await topology(features, pods);
    if (messages === undefined) throw new Error("no Messages server");
    await engineTurn(claim, credentialUrl);
    const calls = messages.requests.filter((request) =>
      request.path.startsWith("/v1/messages?"),
    ).length;
    const cost = await meteredCost(claim.session_id, calls);
    const on = (path: string) =>
      relayed
        .filter((said) => said.path === path)
        .map((said) => said as { sent: Record<string, unknown> } & Relayed);
    return {
      claim,
      calls,
      cost,
      grants: on("/authorize")
        .filter((said) => said.sent.purpose === "provider")
        .map((said) => said.answered as Record<string, unknown>),
      opens: on("/exchanges")
        .filter((said) => said.sent.op === "open")
        .map((said) => said.sent),
      reports: on("/usage").map((said) => said.sent),
    };
  }

  test.each([
    ["a proxy the API hears no billing-ref from", "dropped"],
    ["as this release ships, a proxy that says billing-ref", "kept"],
  ] as const)(
    "%s is granted and heard in the id fields, and the session's cost is what it metered",
    async (_, features) => {
      const { claim, calls, cost, grants, opens, reports } =
        await billedTurn(features);
      expect(calls).toBeGreaterThan(0);
      expect(cost.metered).toBeGreaterThan(0);
      expect(cost.session).toBe(cost.metered);
      const charged = {
        session_id: claim.session_id,
        attempt_id: claim.attempt_id,
      };
      expect(grants.length).toBeGreaterThan(0);
      for (const said of [...grants, ...opens, ...reports]) {
        expect(said).toMatchObject(charged);
        expect(said).not.toHaveProperty("billing_ref");
      }
      expect(opens).toHaveLength(calls);
      expect(reports).toHaveLength(calls);
    },
    60_000,
  );

  test.each([
    ["by an API that grants refs", "granting"],
    [
      "by a pod that grants refs, with its reports and ledger calls heard by a pod as this release ships",
      "granting, heard by shipped",
    ],
  ] as const)(
    "a proxy that says billing-ref, granted %s, is granted a ref and hands it back, with no id field either way, and the session's cost is what it metered",
    async (_, pods) => {
      const { claim, calls, cost, grants, opens, reports } = await billedTurn(
        "kept",
        pods,
      );
      expect(calls).toBeGreaterThan(0);
      expect(cost.metered).toBeGreaterThan(0);
      expect(cost.session).toBe(cost.metered);
      expect(grants.length).toBeGreaterThan(0);
      const [{ billing_ref: ref } = { billing_ref: undefined }] = grants;
      expect(ref).toEqual(expect.stringMatching(/^[A-Za-z0-9_-]{1,1024}$/));
      for (const grant of grants) {
        expect(grant).toMatchObject({
          billing_ref: ref,
          log_fields: {
            session_id: claim.session_id,
            attempt_id: claim.attempt_id,
          },
          ledger: true,
        });
      }
      expect(opens.map((open) => Object.keys(open).sort())).toEqual(
        Array.from({ length: calls }, () => [
          "billing_ref",
          "exchange_id",
          "op",
          "reserve",
        ]),
      );
      expect(reports.map((report) => Object.keys(report).sort())).toEqual(
        Array.from({ length: calls }, () => [
          "billing_ref",
          "exchange_id",
          "usage",
        ]),
      );
      for (const said of [...grants, ...opens, ...reports]) {
        expect(said.billing_ref).toBe(ref as string);
        expect(said).not.toHaveProperty("session_id");
        expect(said).not.toHaveProperty("attempt_id");
      }
    },
    60_000,
  );

  test("an engine turn is counted once: the session's cost is what the proxy metered, and finalize adds nothing", async () => {
    const { claim, gateway, credentialUrl } = await topology();
    if (messages === undefined) throw new Error("no Messages server");
    const principal = {
      kind: "session" as const,
      sessionId: claim.session_id,
      attemptId: claim.attempt_id,
      leaseEpoch: claim.lease_epoch,
      executionGeneration: claim.execution_generation,
      authRevision: claim.auth_revision,
    };
    const scope = (turnId: string | null) => ({
      session_id: claim.session_id,
      turn_id: turnId,
      attempt_id: claim.attempt_id,
      lease_epoch: claim.lease_epoch,
      execution_generation: claim.execution_generation,
      auth_revision: claim.auth_revision,
    });
    const next = await gateway.nextInput(principal, scope(null));
    const turnId = next.input?.turn_id ?? null;
    expect(turnId).not.toBeNull();

    const { results } = await engineTurn(claim, credentialUrl);
    const sdkCost = results[0]?.total_cost_usd;
    if (typeof sdkCost !== "number") throw new Error("no engine cost");
    const calls = messages.requests.filter((request) =>
      request.path.startsWith("/v1/messages?"),
    ).length;
    expect(calls).toBeGreaterThan(0);
    const metered = await meteredCost(claim.session_id, calls);

    await gateway.finalize(principal, {
      ...scope(turnId),
      turn_id: turnId ?? "",
      finalize_key: "fin-1",
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
        cost_usd: sdkCost,
      },
      checkpoint: null,
    });

    const settled = await meteredCost(claim.session_id, calls);
    expect(settled.session).toBe(metered.metered);
    expect(settled.metered).toBe(metered.metered);
    // The engine priced the same calls the same way.
    expect(settled.session).toBeCloseTo(sdkCost, 6);
  }, 60_000);

  test("a /v1/responses call has no route: refused before any upstream is contacted", async () => {
    const { claim, credentialUrl } = await topology();
    const refused = await fetch(`${credentialUrl}/provider/v1/responses`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${claim.runtime_config.provider.auth.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "gpt-5.5", stream: false, input: "hi" }),
    });
    expect(refused.status).toBe(404);
    await refused.text();
    expect(messages?.requests).toEqual([]);
  }, 60_000);

  test("the route refuses a token for the other purpose and one it never issued", async () => {
    const { claim, credentialUrl } = await topology();
    const providerHeld = claim.runtime_config.provider.auth.token;
    const refs = await fetch(
      `${credentialUrl}/repository/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${providerHeld}` } },
    );
    expect(refs.status).toBe(401);
    const unknown = await fetch(`${credentialUrl}/provider/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": "wep_never-issued" },
      body: "{}",
    });
    expect(unknown.status).toBe(401);
    expect(messages?.requests).toEqual([]);
    expect(repository?.requests).toEqual([]);
    // The authorizer answers only its own bearer, on its own listener.
    const direct = await fetch(
      `http://127.0.0.1:${authorizer?.port}${EGRESS_AUTHORIZER_PATH}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: providerHeld, purpose: "provider" }),
      },
    );
    expect(direct.status).toBe(401);
  }, 60_000);

  // The public registries are on no list here: the grant marks the registry
  // public, so the proxy holds it to the public rules by its own name, and a
  // name that answers a private address is refused before anything is dialled.
  test("a packages request reaches its registry only under the public rules", async () => {
    const { claim, credentialUrl } = await topology();
    const token = claim.packages?.access.token ?? "";
    expect(token.startsWith("wek_")).toBe(true);
    const metadata = await fetch(`${credentialUrl}/packages/npm/left-pad`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(metadata.status).toBe(403);
    const said = await metadata.text();
    expect(said).toContain("address_reserved");
    expect(said).not.toContain("10.20.30.40");
    const publish = await fetch(`${credentialUrl}/packages/npm/left-pad`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}` },
      body: "{}",
    });
    expect(publish.status).toBe(404);
    const other = await fetch(`${credentialUrl}/packages/npm/left-pad`, {
      headers: { authorization: `Bearer ${claim.object_store.access.token}` },
    });
    expect(other.status).toBe(401);
  }, 60_000);

  describe("the sandbox's repository token fetches the session's repository and nothing else", () => {
    // Not spawnSync: the proxy and the authorizer answer git from this process.
    async function git(
      args: string[],
      cwd: string,
      env: Record<string, string>,
    ) {
      const child = Bun.spawn(["git", ...args], {
        cwd,
        env,
        // Well inside the test's own deadline, so none outlives its scratch.
        timeout: 20_000,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, status] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      // A git the deadline killed has refused nothing.
      if (child.signalCode !== null) {
        throw new Error(`git ${args[0]} ended on ${child.signalCode}`);
      }
      return { status, stdout, stderr };
    }

    /**
     * Everything a holder of the token could try besides the fetch: a push,
     * an LFS upload, a GitHub API call, another repository, every other route
     * of the proxy and the worker gateway. Nothing reaches an upstream.
     */
    async function onlyFetches(
      topology: Topology,
      token: string,
      sandbox: { cwd: string; env: Record<string, string> },
    ) {
      const { claim, credentialUrl, gateway, credentialRelay } = topology;
      if (repository === undefined || messages === undefined) {
        throw new Error("no topology");
      }
      const bearer = { authorization: `Bearer ${token}` };
      const asked = granted.length;

      // A push from the checkout ends at the API, for this attempt alone and
      // with no credential of the repository's asked for.
      const commit = await git(
        [
          "-c",
          "user.name=sandbox",
          "-c",
          "user.email=sandbox@example.invalid",
          "commit",
          "--allow-empty",
          "-m",
          "from the sandbox",
        ],
        sandbox.cwd,
        sandbox.env,
      );
      expect(commit.status).toBe(0);
      for (const ref of ["HEAD:refs/heads/agent/sandbox", "HEAD:main"]) {
        const push = await git(
          ["push", "origin", ref],
          sandbox.cwd,
          sandbox.env,
        );
        expect(push.status).not.toBe(0);
        expect(push.stderr).toContain(PUSH_REFUSED);
      }
      expect(pushes).toEqual(
        ["asked", "refs/heads/agent/sandbox", "asked", "refs/heads/main"].map(
          (what) => ({
            sessionId: claim.session_id,
            attemptId: claim.attempt_id,
            what: `app ${what}`,
          }),
        ),
      );
      expect(granted).toHaveLength(asked);

      // The same relay goes through the gate for another catalog repository.
      const route = `${credentialRelay.originFor(token)}/repository/other/.git`;
      const other = await git(["ls-remote", route], sandbox.cwd, sandbox.env);
      expect(other.status).not.toBe(0);
      expect(other.stdout).toBe("");
      expect(granted.slice(asked)).toContain("other");

      const refused: Array<[string, RequestInit, number]> = [
        // An LFS upload batch is refused by its body before the token is
        // asked about.
        [
          "/repository/app/.git/info/lfs/objects/batch",
          {
            method: "POST",
            headers: {
              ...bearer,
              "content-type": "application/vnd.git-lfs+json",
            },
            body: JSON.stringify({
              operation: "upload",
              objects: [{ oid: "0".repeat(64), size: 1 }],
            }),
          },
          400,
        ],
        // GitHub's API has no route here, whatever path it is put under.
        [
          "/repos/acme/app/pulls",
          { method: "POST", headers: bearer, body: "{}" },
          404,
        ],
        [
          "/repository/app/.git/repos/acme/app/contents/README.md",
          { method: "PUT", headers: bearer, body: "{}" },
          404,
        ],
        // Every other route judges it a token for another route. The object
        // store takes its token as a SigV4 access key id.
        ...["GET", "PUT"].map((method): [string, RequestInit, number] => [
          "/object-store/bucket/key",
          {
            method,
            headers: {
              authorization: `AWS4-HMAC-SHA256 Credential=${token}/20261127/us-east-1/s3/aws4_request, SignedHeaders=host, Signature=${"0".repeat(64)}`,
              "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
              "x-amz-date": "20261127T000000Z",
            },
            ...(method === "PUT" ? { body: "x" } : {}),
          },
          401,
        ]),
        [
          "/provider/v1/messages",
          {
            method: "POST",
            headers: { "x-api-key": token, "content-type": "application/json" },
            body: "{}",
          },
          401,
        ],
        [
          "/provider/v1/messages",
          {
            method: "POST",
            headers: { ...bearer, "content-type": "application/json" },
            body: "{}",
          },
          401,
        ],
        [
          "/mcp/github",
          {
            method: "POST",
            headers: { ...bearer, "content-type": "application/json" },
            body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
          },
          401,
        ],
        ["/packages/npm/left-pad", { headers: bearer }, 401],
        // A judgment token is its own kind, by prefix and by store.
        [
          "/decisions/v1/decisions",
          { method: "POST", headers: bearer, body: "{}" },
          401,
        ],
      ];
      const statuses = [];
      for (const [path, init] of refused) {
        const response = await fetch(`${credentialUrl}${path}`, init);
        statuses.push([path, response.status]);
      }
      // The same SigV4 carrier with the attempt's own object store token
      // gets past the token, so the 401s above are the purpose's.
      for (const method of ["GET", "PUT"]) {
        const own = await fetch(`${credentialUrl}/object-store/bucket/key`, {
          method,
          headers: {
            authorization: `AWS4-HMAC-SHA256 Credential=${topology.claim.object_store.access.token}/20261127/us-east-1/s3/aws4_request, SignedHeaders=host, Signature=${"0".repeat(64)}`,
            "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
            "x-amz-date": "20261127T000000Z",
          },
          ...(method === "PUT" ? { body: "x" } : {}),
        });
        expect({ method, status: own.status }).toEqual({ method, status: 503 });
      }
      // The 503 is past the token: the gateway takes the attempt's own token
      // for object access and refuses this one, before any signer is asked.
      await expect(
        gateway.authorizeObjectAccess({
          token: topology.claim.object_store.access.token,
        }),
      ).resolves.toBeDefined();
      await expect(
        gateway.authorizeObjectAccess({ token }),
      ).rejects.toMatchObject({ status: 401 });
      expect(statuses).toEqual(
        refused.map(([path, , status]) => [path, status]),
      );

      // Nor is it a worker credential: the gateway's own API refuses it.
      await expect(gateway.authenticate(token)).rejects.toMatchObject({
        status: 401,
      });

      expect(messages.requests).toEqual([]);
      for (const request of repository.requests) {
        expect(request.path).toMatch(
          /^\/app\.git\/(info\/refs\?service=git-upload-pack|git-upload-pack)$/,
        );
      }
    }

    test("the engine's Git config routes to the relay without carrying the token", async () => {
      const shape = await topology();
      const { claim, credentialRelay, repositoryUrl } = shape;
      const token = claim.workspace.repository?.access?.token;
      if (token === undefined) throw new Error("no repository token");
      scratch = await mkdtemp(join(tmpdir(), "sandbox-token-"));
      const home = join(scratch, "home");
      expect(
        await writeRepositoryRoutes(
          home,
          credentialRelay.originFor(token),
          claim.workspace,
        ),
      ).toBe(true);
      expect(
        await Bun.file(join(home, ".config/git/config")).text(),
      ).not.toContain(token);
      // What a Bash tool call's git has: HOME and PATH, no system config.
      const env = {
        PATH: process.env.PATH ?? "",
        HOME: home,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
      };
      const clone = await git(
        ["clone", repositoryUrl, "checkout"],
        scratch,
        env,
      );
      expect(clone.status).toBe(0);
      const checkout = join(scratch, "checkout");
      expect(await readFile(join(checkout, "README.md"), "utf8")).toBe(
        "hello\n",
      );

      await onlyFetches(shape, token, { cwd: checkout, env });
    }, 60_000);

    test("a look-around run's git clones the attached repository and fetches what came to it since", async () => {
      const shape = await topology();
      const { claim, credentialRelay, repositoryUrl } = shape;
      const token = claim.workspace.repository?.access?.token;
      if (token === undefined || client === undefined || !repository) {
        throw new Error("no topology");
      }
      const db = drizzle(client, { schema });
      const sessionId = claim.session_id;
      const [agent] = await db
        .select({ id: schema.agentReleases.agentId })
        .from(schema.sessions)
        .innerJoin(
          schema.agentReleases,
          eq(schema.agentReleases.id, schema.sessions.agentReleaseId),
        )
        .where(eq(schema.sessions.id, sessionId));
      if (agent === undefined) throw new Error("no agent");
      // The Slack install a routine hangs from is not under test.
      await client.exec("SET session_replication_role = replica");
      const routine = routineInput(
        {
          workspaceId: TEST_OWNER,
          agentId: agent.id,
          installationId: crypto.randomUUID(),
          sessionId,
        },
        {
          kind: "look_around",
          sources: [
            { id: crypto.randomUUID(), kind: "code", repositoryId: "app" },
          ],
        },
      );
      await createPostgresRoutineStore(db).create(routine);
      await db
        .update(schema.turns)
        .set({
          status: "running",
          attemptId: claim.attempt_id,
          requesterKind: "routine",
          requesterId: routine.id,
        })
        .where(eq(schema.turns.sessionId, sessionId));
      expect(
        await attemptReadsOnly(db, {
          sessionId,
          attemptId: claim.attempt_id,
          agentId: agent.id,
        }),
      ).toBe(true);

      scratch = await mkdtemp(join(tmpdir(), "look-around-git-"));
      const home = join(scratch, "home");
      await writeRepositoryRoutes(
        home,
        credentialRelay.originFor(token),
        claim.workspace,
      );
      const env = {
        PATH: process.env.PATH ?? "",
        HOME: home,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
      };
      expect(
        (await git(["clone", repositoryUrl, "checkout"], scratch, env)).status,
      ).toBe(0);
      const checkout = join(scratch, "checkout");
      const other = join(scratch, "other");
      const served = join(repository.root, "app.git");
      await runTestGit(["clone", "-q", served, other], scratch);
      await Bun.write(join(other, "README.md"), "changed\n");
      await commitAll(other, "since the clone");
      await runTestGit(["push", "-q", "origin", "main"], other);
      expect((await git(["fetch", "origin"], checkout, env)).status).toBe(0);
      expect(
        (await git(["show", "origin/main:README.md"], checkout, env)).stdout,
      ).toBe("changed\n");
      expect(
        repository.requests.filter(({ path }) =>
          path.endsWith("/git-upload-pack"),
        ).length,
      ).toBeGreaterThan(1);
    }, 60_000);

    test("the worker's Git children use the relay without carrying an attempt token", async () => {
      const shape = await topology();
      const { claim, bootstrapNonce, credentialRelay } = shape;
      const token = claim.workspace.repository?.access?.token;
      if (token === undefined) throw new Error("no repository token");
      scratch = await mkdtemp(join(tmpdir(), "worker-git-env-"));
      const real = Bun.which("git");
      if (real === null) throw new Error("no git on PATH");
      // A git first on PATH that writes down its arguments and environment,
      // then is git. prlimit, where the worker uses it, finds git on PATH too.
      const shims = join(scratch, "bin");
      const dumps = join(scratch, "children");
      await Bun.write(join(dumps, ".keep"), "");
      await Bun.write(
        join(shims, "git"),
        [
          "#!/bin/sh",
          `d="${dumps}/$$"`,
          'printf "%s\\n" "$@" > "$d.args"',
          'env > "$d.txt"',
          `exec "${real}" "$@"`,
          "",
        ].join("\n"),
      );
      await chmod(join(shims, "git"), 0o755);
      const root = join(scratch, "workspace");
      const path = process.env.PATH;
      process.env.PATH = `${shims}:${path ?? ""}`;
      try {
        await new GitWorkspace(
          root,
          ["CLAUDE.md"],
          credentialRelay.originFor,
        ).prepare({
          descriptor: claim.workspace,
          restore: null,
          signal: AbortSignal.timeout(60_000),
        });
      } finally {
        if (path === undefined) delete process.env.PATH;
        else process.env.PATH = path;
      }

      const children = await Promise.all(
        (await readdir(dumps))
          .filter((name) => name.endsWith(".args"))
          .map(async (name) => {
            const base = join(dumps, name.slice(0, -".args".length));
            const [args, dump] = await Promise.all([
              readFile(`${base}.args`, "utf8"),
              readFile(`${base}.txt`, "utf8"),
            ]);
            const environment: Record<string, string> = {};
            for (const line of dump.split("\n")) {
              const at = line.indexOf("=");
              if (at > 0) environment[line.slice(0, at)] = line.slice(at + 1);
            }
            return { args: args.split("\n").slice(0, -1), dump, environment };
          }),
      );
      // The fixture's own `git http-backend` is not the worker's.
      const worker = children.filter(({ args }) => args[0] !== "http-backend");
      const subcommand = (args: string[]) => {
        for (let index = 0; index < args.length; index += 1) {
          const arg = args[index] ?? "";
          if (arg === "-C" || arg === "-c") index += 1;
          else if (!arg.startsWith("-")) return arg;
        }
        return undefined;
      };
      const NETWORK = new Set(["clone", "fetch", "ls-remote", "pull"]);
      const network = worker.filter(({ args }) =>
        NETWORK.has(subcommand(args) ?? ""),
      );
      expect(worker.length).toBeGreaterThan(network.length);
      for (const { args, dump } of worker) {
        for (const value of claimSecrets(claim, {
          execution: { bootstrapNonce },
        })) {
          if (value === undefined) continue;
          expect(args.join("\n")).not.toContain(value);
          expect(dump).not.toContain(value);
        }
      }

      // The worker's clone child's environment, as it was, from the
      // sandbox's side: what it fetched it fetches again, and nothing more.
      const cloned = network.find(({ args }) => subcommand(args) === "clone");
      if (cloned === undefined) throw new Error("no clone child");
      const route = `${credentialRelay.originFor(token)}/repository`;
      expect(cloned.args).toContain(route);
      expect(cloned.environment.GIT_ALLOW_PROTOCOL).toBe("http");
      const env = {
        ...cloned.environment,
        PATH: process.env.PATH ?? "",
        HOME: join(scratch, "home"),
      };
      const clone = await git(["clone", route, "checkout"], scratch, env);
      expect(clone.status).toBe(0);
      expect(
        await readFile(join(scratch, "checkout", "README.md"), "utf8"),
      ).toBe("hello\n");

      await onlyFetches(shape, token, { cwd: join(scratch, "checkout"), env });
    }, 60_000);
  });
});

describe("workspace MCP servers: the authorizer's grant through the proxy", () => {
  // Any `fms_` token is a static token the fake's /static/mcp accepts.
  const SERVER_TOKEN = `fms_${crypto.randomUUID().replaceAll("-", "")}`;
  const OUTSIDE_HOST = "mcp.outside.test";
  let mcp: FakeMcp | undefined;

  afterEach(async () => {
    await mcp?.stop();
    mcp = undefined;
  });

  /**
   * One session with two workspace servers on: `inside`, the fake registered
   * as private, and `outside`, an https name from before the network column
   * that resolves to a private address. The proxy keeps no list, as the
   * released one does. Between the proxy and the authorizer, `features` can
   * play a proxy from before the mark (`none`); `grants` keeps what the
   * authorizer granted.
   */
  // `deny`: the installation's own hosts the API tells, and grants a server
  // with to a proxy that reads them.
  async function workspaceTopology(gates: { deny?: readonly string[] } = {}) {
    if (client === undefined) throw new Error("no database");
    const db = drizzle(client, { schema });
    mcp = await startFakeMcp({ bearer: "catalog-bearer", marker: "unused" });
    const insideUrl = `http://127.0.0.1:${mcp.port}/static/mcp`;
    const endpoint = "https://api.anthropic.invalid";
    const releaseId = await releaseOnConnection(db, {
      model: "claude-sonnet-4-5",
      connection: {
        id: CLAUDE_CONNECTION,
        kind: "anthropic",
        endpoint,
        billing: "per_token",
      },
      spec: { tools: [] },
    });
    const [release] = await db
      .select({ agentId: schema.agentReleases.agentId })
      .from(schema.agentReleases)
      .where(eq(schema.agentReleases.id, releaseId));
    if (!release) throw new Error("no release");
    const adminId = crypto.randomUUID();
    await db.insert(schema.users).values({
      id: adminId,
      email: `${adminId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "admin",
    });
    const servers = {
      inside: { url: insideUrl, network: "private" as const },
      outside: { url: `https://${OUTSIDE_HOST}/mcp`, network: null },
    };
    const ids: Record<string, string> = {};
    for (const [name, { url, network }] of Object.entries(servers)) {
      const id = crypto.randomUUID();
      ids[name] = id;
      await db.insert(schema.workspaceMcpServers).values({
        id,
        workspaceId: TEST_OWNER,
        name,
        url,
        network,
        authKind: "bearer",
        toolDefault: "allow_all",
        tools: [{ name: "whoami", description: null }],
      });
      await db.insert(schema.workspaceMcpConnections).values({
        serverId: id,
        subject: "workspace",
        state: "active",
        generation: 1,
        connectedByUserId: adminId,
        connectedAt: new Date(),
      });
      await db.insert(schema.agentMcpServerSettings).values({
        agentId: release.agentId,
        workspaceId: TEST_OWNER,
        serverId: id,
        state: "on",
        stateAt: new Date(),
      });
    }

    const mcpStore = createPostgresWorkspaceMcpEgressStore(db);
    const gateway = createWorkerGateway({
      work: createPostgresWorkerUnitOfWork(db),
      catalog: {
        connections: {
          [CLAUDE_CONNECTION]: {
            provider: {
              kind: "anthropic",
              endpoint,
              auth: {
                kind: "api_key",
                value: "catalog-provider",
                ref: { stored: `connection:${CLAUDE_CONNECTION}` },
              },
            },
            models: ["claude-sonnet-4-5"],
          },
        },
        repositories: {},
      },
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: SESSION_COST_LIMIT_USD, tokens: null },
        leaseTtlMs: 60_000,
      },
      workspaceMcp: {
        store: mcpStore,
        connections: createMcpConnections({
          facts: mcpStore,
          credentialFor: async () => ({ kind: "bearer", token: SERVER_TOKEN }),
          tools: openTools,
        }),
      },
      privateUpstream: { deny: async () => gates.deny ?? ["api", "postgres"] },
    });
    const answer = createEgressAuthorizer({
      gateway,
      logger: createLogger({ sinks: [] }),
      token: AUTHORIZER_BEARER,
    });
    const relay = {
      // `before public deny`: a proxy that reads the marks but no deny
      // list on a public grant.
      features: "as sent" as "as sent" | "none" | "before public deny",
      // What the registered name answers the proxy with.
      outside: ["10.0.0.5"],
      grants: [] as Array<{ upstream: Record<string, unknown> }>,
      // The header as the proxy itself sent it, before the relay changed it.
      sent: [] as Array<string | null>,
      resolved: [] as string[],
    };
    authorizer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        relay.sent.push(request.headers.get(EGRESS_FEATURES_HEADER));
        const headers = new Headers(request.headers);
        if (relay.features === "none") headers.delete(EGRESS_FEATURES_HEADER);
        if (relay.features === "before public deny") {
          headers.set(
            EGRESS_FEATURES_HEADER,
            (headers.get(EGRESS_FEATURES_HEADER) ?? "")
              .split(",")
              .filter((feature) => feature.trim() !== "registered-public-deny")
              .join(","),
          );
        }
        const sent = await request.text();
        const response = await answer(
          new Request(request.url, {
            method: request.method,
            headers,
            body: sent,
          }),
        );
        if (response.ok) relay.grants.push(await response.clone().json());
        return response;
      },
    });
    proxy = startCredentialProxy({
      authorizer: {
        url: `http://127.0.0.1:${authorizer.port}`,
        token: AUTHORIZER_BEARER,
      },
      hostname: "127.0.0.1",
      logger: silentProxy,
      policy: { allow: [], allowPrivate: [] },
      port: 0,
      // The registered name now answers a private address: rebinding.
      resolve: async (host) => {
        relay.resolved.push(host);
        return isIP(host) !== 0
          ? [host]
          : host === OUTSIDE_HOST
            ? relay.outside
            : [];
      },
    });

    const accepted = await createPostgresSessionUnitOfWork(
      db,
    ).acceptInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal: { ownerId: TEST_OWNER },
      idempotencyKey: crypto.randomUUID(),
      payloadHash: "hash",
      agentReleaseId: releaseId,
      model: "claude-sonnet-4-5",
      repository: "none",
      message: "hello",
    });
    if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
    const sessionId = accepted.response.session_id;
    await db
      .update(schema.sessions)
      .set({ workspaceId: TEST_OWNER })
      .where(eq(schema.sessions.id, sessionId));
    const launch = await launchSession(db, { sessionId });
    const claim = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: launch.executionId,
        execution_generation: launch.generation,
        credential: { kind: "launch_nonce", nonce: launch.nonce },
        capabilities: { workspace_mcp: true },
      },
    );
    const access = claim.runtime_config.mcp_servers?.find(
      (server) => server.name === "inside",
    )?.access;
    if (access?.kind !== "egress_token") throw new Error("no MCP token");
    const call = (name: string) =>
      fetch(`http://127.0.0.1:${proxy?.port}/mcp/${name}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${access.token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        }),
      });
    const refusals = async () =>
      (
        await db
          .select({ result: schema.receipts.result })
          .from(schema.receipts)
          .where(eq(schema.receipts.operation, "call_mcp"))
      ).map((row) => (row.result as { reason?: string }).reason);
    return {
      db,
      ids,
      adminId,
      relay,
      call,
      refusals,
      workerToken: access.token,
    };
  }

  test("a server registered as private is granted with the private mark and held to the private rules by a proxy with no list; one from before the mark is refused it", async () => {
    const { relay, call, refusals } = await workspaceTopology();
    const marked = await call("inside");
    expect(marked.status).toBe(403);
    // The authorizer's own host is the installation's: the mark opens only
    // what is none of it.
    expect(await marked.text()).toContain("mcp_server_unavailable");
    expect(relay.grants.map((grant) => grant.upstream.allow)).toEqual([
      "private",
    ]);
    relay.features = "none";
    const before = await call("inside");
    expect(before.status).toBe(403);
    await before.body?.cancel();
    expect(relay.grants).toHaveLength(1);
    expect(await refusals()).toEqual(["egress_proxy_outdated"]);
    expect(mcp?.workspaceCalls().static.authorization_sha256).toEqual([]);
  }, 30_000);

  test("a proxy from before the mark is refused a server from before the network column, with egress_proxy_outdated", async () => {
    const { relay, call, refusals } = await workspaceTopology();
    relay.features = "none";
    const response = await call("outside");
    expect(response.status).toBe(403);
    await response.body?.cancel();
    expect(relay.grants).toEqual([]);
    expect(await refusals()).toEqual(["egress_proxy_outdated"]);
  }, 30_000);

  test("the proxy keeps to the mark: granted the server marked, its private answer never reaches it", async () => {
    const { relay, call, refusals } = await workspaceTopology();
    const response = await call("outside");
    expect(response.status).toBe(403);
    const refusal = await response.text();
    expect(relay.grants.map((grant) => grant.upstream.allow)).toEqual([
      "public_https",
    ]);
    expect(
      relay.sent[0]?.split(",").map((feature) => feature.trim()),
    ).toContain("registered-upstream");
    // It resolves the name and refuses the private answer, rather than its
    // lists refusing the name.
    expect(relay.resolved).toContain(OUTSIDE_HOST);
    expect(refusal).toContain("mcp_server_unavailable");
    expect(await refusals()).toEqual([]);
    expect(mcp?.workspaceCalls().static.authorization_sha256).toEqual([]);
  }, 30_000);

  test("a public server the API granted, whose name answers the proxy with an installation address, is refused at the proxy and never reached", async () => {
    // A component's NIC on a public network: the public rules let it by.
    const NIC = "93.184.215.30";
    const { relay, call, refusals } = await workspaceTopology({
      deny: ["api", "postgres", NIC],
    });
    relay.outside = [NIC];
    const response = await call("outside");
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("mcp_server_unavailable");
    expect(
      relay.sent[0]?.split(",").map((feature) => feature.trim()),
    ).toContain("registered-public-deny");
    expect(relay.grants.map((grant) => grant.upstream)).toMatchObject([
      { allow: "public_https", deny: ["api", "postgres", NIC] },
    ]);
    expect(await refusals()).toEqual([]);
    expect(mcp?.workspaceCalls().static.authorization_sha256).toEqual([]);
    // A proxy that does not read the list is granted as before, without it,
    // and holds the upstream to the public rules alone.
    relay.features = "before public deny";
    relay.outside = ["10.0.0.5"];
    const before = await call("outside");
    expect(before.status).toBe(403);
    expect(await before.text()).toContain("mcp_server_unavailable");
    expect(relay.grants[1]?.upstream).toMatchObject({ allow: "public_https" });
    expect(relay.grants[1]?.upstream).not.toHaveProperty("deny");
  }, 30_000);

  test("a server deleted is granted no more on the next request after the commit", async () => {
    const { db, ids, adminId, relay, call, refusals } =
      await workspaceTopology();
    const first = await call("inside");
    await first.body?.cancel();
    expect(relay.grants).toHaveLength(1);
    await db
      .update(schema.workspaceMcpServers)
      .set({ deletedAt: new Date(), deletedBy: adminId })
      .where(eq(schema.workspaceMcpServers.id, ids.inside ?? ""));
    const after = await call("inside");
    expect(after.status).toBe(403);
    await after.body?.cancel();
    expect(relay.grants).toHaveLength(1);
    expect(await refusals()).toEqual(["workspace_server_unavailable"]);
  }, 30_000);
});

describe("web search through the provider route", () => {
  const ADMIN_DOMAINS = ["docs.example.com", "werft.example.net"];
  const RESULT_URL = "https://docs.example.com/guide";

  /** A search the provider ran: its tool call, its results and a line of text. */
  function searchAnswer(model: string): Response {
    const id = "srvtoolu_probe";
    const events = [
      {
        type: "message_start",
        message: {
          id: `msg_${crypto.randomUUID()}`,
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "server_tool_use",
          id,
          name: "web_search",
          input: {},
        },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "input_json_delta",
          partial_json: JSON.stringify({ query: "werft guide" }),
        },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: {
          type: "web_search_tool_result",
          tool_use_id: id,
          content: [
            {
              type: "web_search_result",
              url: RESULT_URL,
              title: "Guide",
              encrypted_content: "opaque",
              page_age: null,
            },
          ],
        },
      },
      { type: "content_block_stop", index: 1 },
      {
        type: "content_block_start",
        index: 2,
        content_block: { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "text_delta", text: "The guide is there." },
      },
      { type: "content_block_stop", index: 2 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: {
          output_tokens: 8,
          server_tool_use: { web_search_requests: 1 },
        },
      },
      { type: "message_stop" },
    ];
    return new Response(
      events
        .map(
          (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
        )
        .join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  }

  const searchTool = (request: RecordedRequest) =>
    (request.body.tools ?? []).find((tool) =>
      String((tool as { type?: unknown }).type).startsWith("web_search_"),
    ) as Record<string, unknown> | undefined;

  function toolResultText(request: RecordedRequest): string | undefined {
    for (const message of (request.body.messages ?? []) as Array<{
      content?: unknown;
    }>) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content as Array<Record<string, unknown>>) {
        if (block.type === "tool_result") return JSON.stringify(block.content);
      }
    }
    return undefined;
  }

  test("the proxy narrows the engine's search to the owner's allow list, and the turn runs to its end", async () => {
    if (client === undefined) throw new Error("no database");
    await client.query(
      "INSERT INTO workspaces (id, slug, name, settings) VALUES ($1, $2, 'test', $3)",
      [
        TEST_OWNER,
        `ws-${TEST_OWNER}`,
        JSON.stringify({
          web_search: true,
          web_search_domains: { kind: "allow", domains: ADMIN_DOMAINS },
        }),
      ],
    );
    const searches: Array<Record<string, unknown>> = [];
    const carried: string[] = [];
    script = (request) => {
      const tool = searchTool(request);
      if (tool !== undefined) {
        searches.push(tool);
        return searchAnswer(String(request.body.model));
      }
      const first = JSON.stringify(
        (request.body.messages as Array<{ content?: unknown }>)?.[0]?.content ??
          "",
      );
      if (!first.includes("SEARCH_PROBE")) return textReply("auxiliary");
      const result = toolResultText(request);
      if (result === undefined) {
        // The model's own list: one domain on the owner's, one not.
        return toolReply(
          "WebSearch",
          {
            query: "werft guide",
            allowed_domains: ["docs.example.com", "news.example.org"],
          },
          "toolu_search_probe",
        );
      }
      carried.push(result);
      return textReply("searched");
    };
    const { claim, credentialUrl } = await topology();
    // A session started by a member is the workspace's; each grant reads it.
    await client.query("UPDATE sessions SET workspace_id = $1 WHERE id = $2", [
      TEST_OWNER,
      claim.session_id,
    ]);
    const { results } = await engineTurn(claim, credentialUrl, {
      tools: ["WebSearch"],
      maxTurns: 3,
      message: "SEARCH_PROBE: search once",
    });

    // One search reached the provider, narrowed to where both lists meet.
    expect(searches).toHaveLength(1);
    expect(searches[0]?.allowed_domains).toEqual(["docs.example.com"]);
    expect(searches[0]).not.toHaveProperty("blocked_domains");
    // Its result, inside the list, went back to the model, and the turn ended.
    expect(carried).toHaveLength(1);
    expect(carried[0]).toContain(RESULT_URL);
    expect(results).toHaveLength(1);
    expect(results[0]?.subtype).toBe("success");
  }, 90_000);
});

describe("WebFetch on an address the proxy reads request by request", () => {
  const PAGE = "https://docs.example.com/guide";
  const READ_ONLY = {
    kind: "allow",
    methods: ["GET", "HEAD", "OPTIONS"],
    path_patterns: [],
  };

  test("[보안] the engine trusts the egress authority: its WebFetch reads the page, and a POST to the same address is refused inside the TLS", async () => {
    const egressAuthority = testAuthority("test egress authority");
    const roots = testAuthority("test public root");
    const site = roots.server("docs.example.com");
    const marker = `page-${crypto.randomUUID()}`;
    const reached: string[] = [];
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      tls: { key: site.key, cert: site.cert },
      fetch(request) {
        reached.push(`${request.method} ${new URL(request.url).pathname}`);
        return new Response(
          `<html><body><p>The guide says ${marker}.</p></body></html>`,
          { headers: { "content-type": "text/html" } },
        );
      },
    });
    const forwardAsked: string[] = [];
    authorizer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        const body = (await request.json().catch(() => null)) as {
          host?: string;
          public_key?: string;
        } | null;
        const host = body?.host ?? "";
        if (path === "/leaf") {
          const leaf = egressAuthority.sign(
            host,
            Buffer.from(body?.public_key ?? "", "base64"),
          );
          return Response.json({
            certificate: leaf.toString("base64"),
            not_after: new X509Certificate(leaf).validToDate.toISOString(),
          });
        }
        if (path === "/forward") {
          forwardAsked.push(host);
          return host === "docs.example.com"
            ? Response.json({
                decision: "allow",
                network: "public",
                // The API always names itself; an empty list is not an answer.
                deny: ["authorizer.internal"],
                credential_hosts: [],
                rules: [READ_ONLY],
              })
            : Response.json({ decision: "deny", reason: "not_listed" });
        }
        return new Response(null, { status: 204 });
      },
    });
    const resolve: EgressResolver = async (host) =>
      isIP(host) !== 0
        ? [host]
        : host === "docs.example.com"
          ? ["93.184.216.34"]
          : [];
    const forward = await startEgressProxy({
      hostname: "127.0.0.1",
      selfAddresses: () => [],
      logger: silentProxy,
      policy: { allow: [], allowPrivate: [] },
      port: 0,
      resolve,
      // The public address stands for the upstream on loopback; the root its
      // certificate chains to is one the proxy's own dial trusts.
      connect: (options) =>
        Bun.connect({
          hostname: "127.0.0.1",
          port: upstream.port ?? 0,
          socket: options.socket,
          ...(options.tls === undefined
            ? {}
            : { tls: { ...options.tls, ca: roots.pem } }),
        }),
      leaves: createLeafCerts({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
        token: crypto.randomUUID(),
        logger: silentProxy,
      }),
      forwardAllow: createForwardAllow({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
        token: crypto.randomUUID(),
        logger: silentProxy,
        resolve,
        refusalMemoryMs: 0,
        recheckIntervalMs: 60_000,
        recheckGraceMs: 60_000,
        rules: {
          addressKeys,
          addressMemory,
          denyOf,
          installationHosts,
          installationRefusal,
          privateRefusal,
        },
      }),
    });

    const fetchSummaries: string[] = [];
    const results = new Map<string, string>();
    messages = startFakeAnthropicServer((request) => {
      const whole = JSON.stringify(request.body.messages ?? []);
      // WebFetch hands the page to a model of its own to answer from.
      if (whole.includes(marker) && !whole.includes("FETCH_PROBE")) {
        fetchSummaries.push(String(request.body.model));
        return textReply(`The page says ${marker}.`);
      }
      if (!whole.includes("FETCH_PROBE")) return textReply("auxiliary");
      for (const message of (request.body.messages ?? []) as Array<{
        content?: unknown;
      }>) {
        if (!Array.isArray(message.content)) continue;
        for (const block of message.content as Array<Record<string, unknown>>) {
          if (block.type === "tool_result") {
            results.set(
              String(block.tool_use_id),
              JSON.stringify(block.content),
            );
          }
        }
      }
      if (!results.has("toolu_fetch")) {
        return toolReply(
          "WebFetch",
          { url: PAGE, prompt: "What does the guide say?" },
          "toolu_fetch",
        );
      }
      if (!results.has("toolu_post")) {
        return toolReply(
          "Bash",
          {
            command: `curl -sS -o /dev/null -w 'status=%{http_code}' -X POST --data x ${PAGE}`,
            description: "post to the read only address",
          },
          "toolu_post",
        );
      }
      return textReply("done");
    });

    isolated = await createIsolatedWorkspace({ prefix: "94s-3502-" });
    const authorities = join(isolated.home, "egress-authorities.pem");
    await Bun.write(authorities, egressAuthority.pem);
    // As the worker hands the engine its proxy: the host's variables, which
    // the runtime's environment copies, on a copy of the process's own.
    const hostEnv = process.env;
    const proxyUrl = `http://127.0.0.1:${forward.port}`;
    const { NODE_EXTRA_CA_CERTS: _hostBundle, ...withoutBundle } = hostEnv;
    process.env = {
      ...withoutBundle,
      HTTP_PROXY: proxyUrl,
      HTTPS_PROXY: proxyUrl,
      NO_PROXY: "127.0.0.1,localhost",
      http_proxy: proxyUrl,
      https_proxy: proxyUrl,
      no_proxy: "127.0.0.1,localhost",
    };
    const turnResults: Array<Record<string, unknown>> = [];
    try {
      const run = new ClaudeSdkRuntime({
        endpoints: [messages.url],
        models: ["claude-sonnet-4-5"],
      }).start(
        {
          claudeConfigDir: isolated.home,
          correlationId: "94s-3502",
          cwd: isolated.workspace,
          home: isolated.home,
          maxTurns: 5,
          mode: "new",
          model: "claude-sonnet-4-5",
          profile: {
            kind: "anthropic",
            endpoint: messages.url,
            auth: { kind: "api_key", value: "placeholder-local" },
            principal: { ownerScope: "owner-a" },
          },
          settingSources: [],
          tools: ["WebFetch", "Bash"],
          // The proxy asks about an address only for a call with a trace ID.
          egressTraceId: mint("egressTraceId"),
          trustedCaBundle: authorities,
          combinedCaBundle: authorities,
          skipWebFetchPreflight: true,
        },
        { onPermission: async () => ({ behavior: "allow" }) },
      );
      run.send({
        message: "FETCH_PROBE: read the guide",
        uuid: crypto.randomUUID(),
      });
      run.finishInput();
      for await (const frame of run) {
        const message = frame.envelope.message as Record<string, unknown>;
        if (message.type === "result") turnResults.push(message);
      }
    } finally {
      process.env = hostEnv;
      forward.stop();
      upstream.stop(true);
    }

    // The page came through the proxy's reading, under a leaf the engine
    // trusted only by the bundle it was given.
    expect(forwardAsked).toContain("docs.example.com");
    // WebFetch's own model call asks for the session's model, so the
    // provider route must answer it for that name too.
    expect(fetchSummaries).toEqual(["claude-sonnet-4-5"]);
    expect(results.get("toolu_fetch")).toContain(marker);
    // The POST was answered by the proxy inside the TLS and reached nothing.
    expect(results.get("toolu_post")).toContain("status=403");
    expect(reached).toEqual(["GET /guide"]);
    expect(turnResults).toHaveLength(1);
    expect(turnResults[0]?.subtype).toBe("success");
  }, 90_000);
});
