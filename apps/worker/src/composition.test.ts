import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BootstrapClaimRequest,
  CONVERSATION_TOOL_SERVER,
  GOOGLE_DRIVE_MCP,
  OPTIONAL_MCP_PARTS,
  runtimeConfigSchema,
} from "@werft-ai/contracts";
import { realRuntimeFor } from "@werft-ai/runtime-registry/testing";
import * as branchInstructions from "./branch-instructions.ts";
import { WORKER_CAPABILITIES } from "./capabilities.ts";
import {
  claimFingerprint,
  createWorkerHost,
  earlierSchemeFingerprints,
  instructionParts,
  OUT_DIRECTORY_PROMPT,
  runtimeProfile,
  runtimeStart,
  workerRuntimeRegistry,
} from "./composition.ts";
import type { WorkerConfig } from "./config.ts";
import { EngineProcesses } from "./engine-processes.ts";
import * as gatewayClient from "./gateway-client.ts";
import * as sessionCheckpoints from "./session-checkpoints.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { WorkerHost } from "./worker-host.ts";
import * as workspaceModule from "./workspace.ts";

const claude = realRuntimeFor("claude_agent_sdk");

const config: WorkerConfig = {
  bootstrapNonce: "wln_test",
  egressCredentialUrl: "http://egress-proxy:3129",
  executionGeneration: 1,
  executionId: "exec-1",
  gatewayUrl: "http://control-host:8080",
  objectStore: {
    bucket: "claude-sessions",
    endpoint: "http://egress-proxy:3129/object-store",
    region: "ap-northeast-1",
    scope: "sessions/00000000-0000-4000-8000-000000000001/",
  },
  runtime: {
    claudeConfigDir: "/home/worker/.claude",
    cwd: "/workspace",
    home: "/home/worker",
    providerMaxRetries: 2,
  },
  timeouts: {
    answerPollIntervalMs: 1_000,
    claimTimeoutMs: 1_000,
    drainTimeoutMs: 1_000,
    heartbeatIntervalMs: 1_000,
    idleTimeoutMs: 1_000,
    maxTurnMs: 60_000,
    nextInputRetryTimeoutMs: 60_000,
    nextInputWaitMs: 1_000,
    questionTimeoutMs: 1_000,
    requestTimeoutMs: 1_000,
    startupTimeoutMs: 60_000,
  },
};

describe("createWorkerHost", () => {
  test("builds a host from the environment the launcher provides", () => {
    expect(createWorkerHost(config)).toBeInstanceOf(WorkerHost);
  });
});

test("a worker started with no object prefix keeps to the one its claim names", async () => {
  type Options = ConstructorParameters<
    typeof sessionCheckpoints.SessionCheckpoints
  >[0];
  const Checkpoints = sessionCheckpoints.SessionCheckpoints;
  const built: Options[] = [];
  const checkpoints = spyOn(sessionCheckpoints, "SessionCheckpoints");
  checkpoints.mockImplementation(((options: Options) => {
    built.push(options);
    return new Checkpoints(options);
  }) as never);
  const gateway = new FakeWorkerGateway();
  const claim = gateway.bootstrapClaim.bind(gateway);
  gateway.bootstrapClaim = async (request) => ({
    ...(await claim(request)),
    object_prefix: "sessions/given/",
  });
  const home = await mkdtemp(join(tmpdir(), "worker-home-"));
  try {
    const host = createWorkerHost(
      {
        ...config,
        objectStore: { ...config.objectStore, scope: null },
        runtime: { ...config.runtime, home },
      },
      {
        gateway,
        workspace: {
          prepare: () => Promise.reject(new Error("no workspace here")),
          committedInstructions: () => null,
          instructionsCommit: () => null,
        },
      },
    );
    const [options] = built;
    if (options === undefined) throw new Error("no checkpoints built");
    expect(() => options.objectPrefix()).toThrow("No claim");

    await host.runLoop();

    expect(options.objectPrefix()).toBe("sessions/given/");
    await expect(options.objects.get("sessions/other/a")).rejects.toThrow(
      "outside the scope sessions/given/",
    );
  } finally {
    checkpoints.mockRestore();
    await rm(home, { force: true, recursive: true });
  }
});

describe("the claim's bound egress trace ID, as the assembled worker's own git takes it", () => {
  const PROXY_VARIABLES = [
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
  ] as const;
  const undo: Array<() => void> = [];
  afterEach(() => {
    for (const step of undo.splice(0).reverse()) step();
  });

  /**
   * `createWorkerHost` as the image runs it, its egress proxy answering every
   * bind 200, and each claim carrying the next of `reports` (none for
   * undefined). The workspace and the checkpoints are the real ones; the
   * branch fetch only keeps the token it was handed.
   */
  function assembled(reports: Array<string | undefined>) {
    const proxy = Bun.listen<undefined>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data(socket) {
          socket.end("HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n");
        },
      },
    });
    const saved = PROXY_VARIABLES.map((name) => [name, process.env[name]]);
    for (const name of PROXY_VARIABLES) delete process.env[name];
    process.env.http_proxy = `http://127.0.0.1:${proxy.port}`;
    undo.push(() => {
      proxy.stop(true);
      for (const [name = "", value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    const fake = new FakeWorkerGateway();
    const Client = gatewayClient.HttpWorkerGatewayClient;
    const clients: Array<InstanceType<typeof Client>> = [];
    const client = spyOn(gatewayClient, "HttpWorkerGatewayClient");
    client.mockImplementation(((
      options: ConstructorParameters<typeof Client>[0],
    ) => {
      const made = new Client({
        ...options,
        fetch: async (_input, init) => {
          const claim = await fake.bootstrapClaim(
            JSON.parse(String(init.body)) as BootstrapClaimRequest,
          );
          const report = reports.shift();
          return Response.json(
            report === undefined
              ? claim
              : {
                  ...claim,
                  egress_report: { kind: "egress_token", token: report },
                },
          );
        },
      });
      clients.push(made);
      return made;
    }) as never);
    undo.push(() => client.mockRestore());

    const Workspace = workspaceModule.GitWorkspace;
    const workspaceTokens: Array<() => string | undefined> = [];
    const workspace = spyOn(workspaceModule, "GitWorkspace");
    workspace.mockImplementation(((
      ...args: ConstructorParameters<typeof Workspace>
    ) => {
      workspaceTokens.push(args[4] ?? (() => undefined));
      return new Workspace(...args);
    }) as never);
    undo.push(() => workspace.mockRestore());

    const Checkpoints = sessionCheckpoints.SessionCheckpoints;
    const refreshes: Array<branchInstructions.RefreshInstructions | undefined> =
      [];
    const bases: Array<
      ConstructorParameters<typeof Checkpoints>[0]["remoteBase"]
    > = [];
    const checkpoints = spyOn(sessionCheckpoints, "SessionCheckpoints");
    checkpoints.mockImplementation(((
      options: ConstructorParameters<typeof Checkpoints>[0],
    ) => {
      refreshes.push(options.refreshInstructions);
      bases.push(options.remoteBase);
      return new Checkpoints(options);
    }) as never);
    undo.push(() => checkpoints.mockRestore());

    const fetched: Array<string | undefined> = [];
    const fetch = spyOn(branchInstructions, "fetchBranchInstructions");
    fetch.mockImplementation(async (input) => {
      fetched.push(input.egressTraceId);
      return null;
    });
    undo.push(() => fetch.mockRestore());

    createWorkerHost(config);
    expect(
      [clients, workspaceTokens, refreshes].map((made) => made.length),
    ).toEqual([1, 1, 1]);
    return {
      claim: () =>
        clients[0]?.bootstrapClaim({
          capabilities: WORKER_CAPABILITIES,
          execution_id: config.executionId,
          execution_generation: config.executionGeneration,
          credential: { kind: "launch_nonce", nonce: randomUUID() },
        }),
      workspaceToken: () => workspaceTokens[0]?.(),
      remoteBase: () => bases[0],
      refreshToken: async () => {
        await refreshes[0]?.({
          descriptor: { repository: null },
          into: "/nonexistent",
          signal: new AbortController().signal,
        });
        return fetched.at(-1);
      },
    };
  }

  test("a token the proxy bound reaches the workspace's git and the branch instructions' fetch alike", async () => {
    const report = `egr_${randomUUID()}`;
    const worker = assembled([report]);
    expect((await worker.claim())?.egress_report?.token === report).toBe(true);
    // Compared, never shown: a failure prints no token.
    expect(worker.workspaceToken() === report).toBe(true);
    expect((await worker.refreshToken()) === report).toBe(true);
  });

  test("a restore's fetch of its remote base goes through the repository relay", () => {
    expect(assembled([]).remoteBase()?.repositoryTransport).toBeFunction();
  });

  test("a later claim that carries no token leaves git none of the earlier claim's", async () => {
    const report = `egr_${randomUUID()}`;
    const worker = assembled([report, undefined]);
    await worker.claim();
    expect(worker.workspaceToken() === report).toBe(true);

    await worker.claim();
    expect(worker.workspaceToken() === undefined).toBe(true);
    expect((await worker.refreshToken()) === undefined).toBe(true);
  });
});

describe("workerRuntimeRegistry", () => {
  test("serves a session created for the engine this image ships", () => {
    const launcher = workerRuntimeRegistry(
      config,
      new EngineProcesses(),
    ).launcherFor({
      kind: "claude_agent_sdk",
      version: claude.descriptor.runtimeVersion,
      connection_id: "fake-connection",
    });

    expect(typeof launcher.start).toBe("function");
  });

  test("refuses a session that asks for another engine", () => {
    expect(() =>
      workerRuntimeRegistry(config, new EngineProcesses()).launcherFor({
        // A kind only a newer contract names.
        kind: "other_runtime" as string as "claude_agent_sdk",
        version: "1.0.0",
        connection_id: "fake-connection",
      }),
    ).toThrow("not other_runtime");
  });

  test("refuses a build of the engine this image does not ship", () => {
    // A version this image cannot provide is refused rather than
    // approximated, unless the claim names it as one the image resumes.
    expect(() =>
      workerRuntimeRegistry(config, new EngineProcesses()).launcherFor({
        kind: "claude_agent_sdk",
        version: "0.0.1",
        connection_id: "fake-connection",
      }),
    ).toThrow("this worker ships Agent SDK");
    expect(
      typeof workerRuntimeRegistry(config, new EngineProcesses()).launcherFor(
        {
          kind: "claude_agent_sdk",
          version: "0.0.1",
          connection_id: "fake-connection",
        },
        {
          restorable_runtimes: [{ sdk_version: "0.0.1", cli_version: "2.0.1" }],
        },
      ).start,
    ).toBe("function");
  });

  test("a run config that wants CLAUDE.md gets no engine when the workspace cannot vouch for one", () => {
    const launcher = workerRuntimeRegistry(
      config,
      new EngineProcesses(),
    ).launcherFor({
      kind: "claude_agent_sdk",
      version: claude.descriptor.runtimeVersion,
      connection_id: "fake-connection",
    });

    expect(() =>
      launcher.start({
        committedInstructions: () => {
          throw new Error(
            "Repository instruction file refused: a restored workspace has no freshly fetched commit behind it",
          );
        },
        correlationId: "s:a",
        maxBudgetUsd: 25,
        mode: "new",
        principal: { owner_scope: "owner-a" },
        runtimeConfig: {
          model: "m",
          tools: [],
          permission_mode: "default",
          provider: {
            kind: "anthropic",
            endpoint: "http://127.0.0.1:9",
            auth: { kind: "egress_token", token: "placeholder" },
          },
          project_settings: { claude_md: true },
        },
      }),
    ).toThrow("no freshly fetched commit");
  });
});

describe("claimFingerprint", () => {
  const claimToken = { kind: "egress_token" as const, token: "claim-token" };
  // The runtime_config the API hands out for each fixture profile, as
  // runtimeConfigOf builds it.
  const shipped = {
    "claude-coding-real": {
      model: "claude-sonnet-5",
      tools: ["Read", "Edit", "Write", "Glob", "Grep", "Bash"],
      permission_mode: "default" as const,
      provider: {
        kind: "anthropic" as const,
        endpoint: "https://api.anthropic.com",
        auth: claimToken,
      },
      project_settings: { claude_md: true },
    },
    "claude-coding-local": {
      model: "claude-sonnet-5",
      tools: [
        "Read",
        "Edit",
        "Write",
        "Glob",
        "Grep",
        "Bash",
        "AskUserQuestion",
      ],
      permission_mode: "default" as const,
      provider: {
        kind: "anthropic" as const,
        endpoint: "http://fake-messages:4010",
        auth: claimToken,
      },
      project_settings: { claude_md: true },
    },
    "local-ollama": {
      model: "gemma4:26b-mlx",
      tools: ["Read", "Edit", "Write", "Glob", "Grep", "Bash"],
      permission_mode: "default" as const,
      provider: {
        kind: "anthropic" as const,
        endpoint: "http://ollama.internal:11434",
        auth: claimToken,
      },
      project_settings: { claude_md: true },
    },
    "local-litellm": {
      model: "gemma4-local",
      tools: ["Read", "Edit", "Write", "Glob", "Grep", "Bash"],
      permission_mode: "default" as const,
      provider: {
        kind: "litellm" as const,
        endpoint: "http://litellm:4000",
        auth: claimToken,
      },
      project_settings: { claude_md: true },
    },
  };
  // Computed on main at 535745c6, before repositoryless sessions: a
  // repository session's checkpoints must keep resuming.
  const onMain: Record<keyof typeof shipped, string> = {
    "claude-coding-real":
      "11264a133b88785aea552a70fe41191476cde610102801b3af6f0c421b9908a0",
    "claude-coding-local":
      "182ab96118dab50191a75f2e059db83385fbcf8c6c6508122448a894c8eefed8",
    "local-ollama":
      "70df2e8d6b479d84e79fb3df988fdb64be95660f588e0cd573d61a61da4e6c6a",
    "local-litellm":
      "308002b17585b7fc3ff77dc05e403bac013e476ccf5b3065c6722b9945cbcf24",
  };
  const principal = { owner_scope: "owner-a" };
  // Digest scheme 1, the one main computed.
  const fingerprint = claimFingerprint(config, 1);

  test("this image still computes the scheme 1 digest of every shipped profile as an earlier-scheme alternate", () => {
    const earlier = earlierSchemeFingerprints(config);
    for (const [id, runtime_config] of Object.entries(shipped)) {
      const digests = earlier({ principal, runtime_config }).map(
        (found) => found.profileSha256,
      );
      expect(digests).toContain(onMain[id as keyof typeof shipped]);
      expect(digests).not.toContain(
        claimFingerprint(config)({ principal, runtime_config }).profileSha256,
      );
    }
  });

  test("a repository session's digest is the one main computed for every shipped profile", () => {
    const repository = {
      id: "sample-app",
      url: "https://example.invalid/team/app.git",
      branch: "main",
    };
    for (const workspace of [undefined, { repository }]) {
      const digests = Object.fromEntries(
        Object.entries(shipped).map(([id, runtime_config]) => [
          id,
          fingerprint({
            principal,
            runtime_config,
            ...(workspace === undefined ? {} : { workspace }),
          }).profileSha256,
        ]),
      );
      expect(digests).toEqual(onMain);
    }
    expect(
      runtimeProfile(
        config,
        claude,
        {
          principal,
          runtimeConfig: shipped["claude-coding-real"],
          workspace: { repository },
        },
        () => null,
      ).bundle.instructions,
    ).toEqual([]);
  });

  test("a session without a repository is told about out/, and its digest says so", () => {
    for (const [id, runtimeConfig] of Object.entries(shipped)) {
      const profile = runtimeProfile(
        config,
        claude,
        { principal, runtimeConfig, workspace: { repository: null } },
        () => null,
      );
      expect(profile.bundle.instructions).toEqual([
        { text: OUT_DIRECTORY_PROMPT },
      ]);
      const digest = fingerprint({
        principal,
        runtime_config: runtimeConfig,
        workspace: { repository: null },
      }).profileSha256;
      expect(digest).toBe(claude.fingerprint(profile, 1).profileSha256);
      expect(digest).not.toBe(onMain[id as keyof typeof shipped]);
    }
    // Word for word: checkpoints already stored were stamped with it, and a
    // session whose text differs does not resume from them.
    expect(OUT_DIRECTORY_PROMPT).toBe(
      "`out/` at the workspace root is the directory whose files a checkpoint collects as outputs.",
    );
  });

  test("which instruction file is read, and its name, stay out of the digest an older session was stamped with", () => {
    const launch = {
      principal,
      runtimeConfig: shipped["claude-coding-real"],
      workspace: {
        repository: {
          id: "sample-app",
          url: "https://example.invalid/team/app.git",
          branch: "main",
        },
      },
    };
    const only = (instructionFiles: string[]) =>
      runtimeProfile(
        config,
        { descriptor: { ...claude.descriptor, instructionFiles } },
        launch,
        () => "rules\n",
      );
    const before = only(["CLAUDE.md"]);
    const after = only(["AGENTS.md", "CLAUDE.md"]);

    expect(claude.descriptor.instructionFiles).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
    ]);
    expect(after.bundle.repoInstructions).toEqual({
      files: ["AGENTS.md", "CLAUDE.md"],
      text: "rules\n",
    });
    expect(claude.fingerprint(after, 1).profileSha256).toBe(
      claude.fingerprint(before, 1).profileSha256,
    );
    expect(claude.fingerprint(after, 1).profileSha256).toBe(
      onMain["claude-coding-real"],
    );
    expect(claude.fingerprint(after).profileSha256).toBe(
      claude.fingerprint(before).profileSha256,
    );
  });

  test("a claim's extensions reach the engine's profile as the paths the worker published, and move the digest", () => {
    const bundle = {
      name: "lint",
      digest: "ab".repeat(32),
      scope: "agent",
    } as const;
    const runtimeConfig = {
      ...shipped["claude-coding-real"],
      extensions: [bundle],
    };
    const launch = {
      principal,
      runtimeConfig,
      workspace: { repository: null },
    };
    const profile = runtimeProfile(config, claude, launch, () => null);
    expect(profile.bundle.extensions).toEqual([
      {
        name: "lint",
        digest: bundle.digest,
        path: `/home/worker/.ext/${bundle.digest}`,
      },
    ]);
    const without = runtimeProfile(
      config,
      claude,
      { ...launch, runtimeConfig: shipped["claude-coding-real"] },
      () => null,
    );
    expect(without.bundle).not.toHaveProperty("extensions");
    expect(claude.fingerprint(profile).profileSha256).not.toBe(
      claude.fingerprint(without).profileSha256,
    );
  });

  test("a session is given no server of the conversation's tools, which alone read and search channels", () => {
    for (const runtimeConfig of Object.values(shipped)) {
      const { bundle } = runtimeProfile(
        config,
        claude,
        { principal, runtimeConfig, workspace: { repository: null } },
        () => null,
      );
      expect(bundle).not.toHaveProperty("localToolServers");
      expect(bundle.mcpServers.map(({ name }) => name)).not.toContain(
        CONVERSATION_TOOL_SERVER,
      );
    }
  });

  test("the engine's instructions and the workspace's AGENTS.md come from one list", () => {
    const runtimeConfig = shipped["claude-coding-real"];
    const parts = instructionParts({ repository: null });

    expect(parts).toEqual([{ text: OUT_DIRECTORY_PROMPT }]);
    expect(
      runtimeProfile(
        config,
        claude,
        { principal, runtimeConfig, workspace: { repository: null } },
        () => null,
      ).bundle.instructions,
    ).toEqual(parts);
  });

  test("the claim carries no agent instructions, name, description or role", () => {
    const base = shipped["claude-coding-real"];
    for (const extra of [
      { agent_instructions: "x" },
      { name: "Reviewer" },
      { description: "Reviews pull requests" },
      { role: "reviewer" },
      { instructions: "card instructions" },
    ]) {
      expect(runtimeConfigSchema.safeParse({ ...base, ...extra }).success).toBe(
        false,
      );
    }
  });

  test("the built-in github server reaches the engine as a proxy route with the egress token, and no GitHub token", () => {
    const runtimeConfig = {
      ...shipped["claude-coding-local"],
      tools: ["Read", "mcp__github__open_pull_request"],
      mcp_servers: [
        {
          name: "github",
          endpoint: "https://builtin.invalid/mcp/github",
          binding: `sha256:${"0".repeat(64)}`,
          access: claimToken,
        },
      ],
    };
    const profile = runtimeProfile(
      config,
      claude,
      {
        principal,
        runtimeConfig,
        workspace: {
          repository: {
            id: "sandbox",
            url: "https://github.com/acme/sandbox.git",
            branch: "main",
          },
        },
      },
      () => null,
    );
    expect(profile.bundle.mcpServers).toEqual([
      expect.objectContaining({
        name: "github",
        url: "http://egress-proxy:3129/mcp/github",
        token: claimToken.token,
        tools: ["Read", "mcp__github__open_pull_request"],
      }),
    ]);
    expect(JSON.stringify(profile)).not.toMatch(
      /ghs_|ghp_|gho_|github_pat_|x-access-token/,
    );
  });

  test("platform, trusted and asks reach the adapter's MCP server input, and move no checkpoint fingerprint", () => {
    const tools = [
      "Read",
      "mcp__github__open_pull_request",
      "mcp__github__submit_review",
    ];
    const server = {
      name: "github",
      endpoint: "https://builtin.invalid/mcp/github",
      binding: `sha256:${"0".repeat(64)}`,
      access: claimToken,
    };
    const profileOf = (extra: object) =>
      runtimeProfile(
        config,
        claude,
        {
          principal,
          runtimeConfig: {
            ...shipped["claude-coding-local"],
            tools,
            mcp_servers: [{ ...server, ...extra }],
          },
        },
        () => null,
      );
    const marked = profileOf({
      platform: true,
      trusted: ["mcp__github__open_pull_request"],
    });
    expect(marked.bundle.mcpServers).toEqual([
      expect.objectContaining({
        name: "github",
        platform: true,
        trusted: ["mcp__github__open_pull_request"],
      }),
    ]);
    const plain = profileOf({});
    const asking = profileOf({ asks: ["mcp__github__submit_review"] });
    expect(asking.bundle.mcpServers[0]?.asks).toEqual([
      "mcp__github__submit_review",
    ]);
    for (const mark of ["trusted", "asks", "confirms"]) {
      expect(Object.keys(plain.bundle.mcpServers[0] ?? {})).not.toContain(mark);
    }
    expect(claude.fingerprint(marked)).toEqual(claude.fingerprint(plain));
    expect(claude.fingerprint(asking)).toEqual(claude.fingerprint(plain));
    // The parts come from the address registered, not from the name.
    const drive = profileOf({
      name: "files",
      endpoint: GOOGLE_DRIVE_MCP.url,
    });
    expect(drive.bundle.mcpServers).toEqual([
      expect.objectContaining({
        url: "http://egress-proxy:3129/mcp/files",
        parts: [
          { url: "http://egress-proxy:3129/mcp/files/docs" },
          { url: "http://egress-proxy:3129/mcp/files/sheets" },
          {
            url: "http://egress-proxy:3129/mcp/files/slides",
            optionalTools: OPTIONAL_MCP_PARTS.slides,
          },
        ],
        confirms: true,
        fileInstead: true,
      }),
    ]);
    const named = profileOf({ name: GOOGLE_DRIVE_MCP.name });
    expect(named.bundle.mcpServers[0]?.parts).toBeUndefined();
    expect(named.bundle.mcpServers[0]?.fileInstead).toBeUndefined();
  });
});

describe("the claim's runtime config", () => {
  const runtimeConfig = runtimeConfigSchema.parse({
    model: "claude-sonnet-5",
    tools: ["Read"],
    permission_mode: "default",
    provider: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "egress_token", token: "[REDACTED]" },
    },
  });
  const principal = { owner_scope: "owner-a" };
  const launch = () => ({
    mode: "new" as const,
    committedInstructions: () => null,
    correlationId: "corr-1",
    principal,
    runtimeConfig,
  });

  test("runtimeStart names the memory folder the host laid out, and none when there is none", () => {
    const at = "/home/worker/.memory";
    expect(
      runtimeStart(config, claude, { ...launch(), memoryDirectory: at }).config
        .memoryDirectory,
    ).toBe(at);
    expect(
      "memoryDirectory" in runtimeStart(config, claude, launch()).config,
    ).toBe(false);
  });

  test("runtimeStart gives the session a TMPDIR where what is built can run", () => {
    expect(runtimeStart(config, claude, launch()).config.tmpDir).toBe(
      join(config.runtime.home, ".cache/tmp"),
    );
  });

  test("runtimeStart passes the workspace's WebFetch host check off, and the fingerprint does not move", () => {
    const off = {
      ...launch(),
      runtimeConfig: {
        ...runtimeConfig,
        skip_web_fetch_preflight: true as const,
      },
    };
    expect(runtimeStart(config, claude, off).config.skipWebFetchPreflight).toBe(
      true,
    );
    expect(
      "skipWebFetchPreflight" in runtimeStart(config, claude, launch()).config,
    ).toBe(false);
    const fingerprint = claimFingerprint(config);
    expect(
      fingerprint({
        principal,
        runtime_config: { ...runtimeConfig, skip_web_fetch_preflight: true },
      }),
    ).toEqual(fingerprint({ principal, runtime_config: runtimeConfig }));
  });

  test("runtimeStart hands the claim's agent instructions to the runtime, and the fingerprint does not move", () => {
    const agents_md = "Review like a release manager.";
    const withInstructions = {
      ...launch(),
      runtimeConfig: { ...runtimeConfig, agents_md },
    };
    expect(
      runtimeStart(config, claude, withInstructions).config.agentInstructions,
    ).toBe(agents_md);
    expect(
      "agentInstructions" in runtimeStart(config, claude, launch()).config,
    ).toBe(false);
    const fingerprint = claimFingerprint(config);
    expect(
      fingerprint({
        principal,
        runtime_config: { ...runtimeConfig, agents_md },
      }),
    ).toEqual(fingerprint({ principal, runtime_config: runtimeConfig }));
  });

  test("runtimeStart passes on that the answer follows the person's language, and the fingerprint does not move", () => {
    const following = { ...runtimeConfig, follow_user_language: true as const };
    expect(
      runtimeStart(config, claude, { ...launch(), runtimeConfig: following })
        .config.followUserLanguage,
    ).toBe(true);
    expect(
      "followUserLanguage" in runtimeStart(config, claude, launch()).config,
    ).toBe(false);
    const fingerprint = claimFingerprint(config);
    expect(fingerprint({ principal, runtime_config: following })).toEqual(
      fingerprint({ principal, runtime_config: runtimeConfig }),
    );
  });

  test("runtimeStart hands the runtime the way to ask for attached repositories' values", () => {
    const repositoryEnvironments = async () => [];
    expect(
      runtimeStart(config, claude, { ...launch(), repositoryEnvironments })
        .repositoryEnvironments,
    ).toBe(repositoryEnvironments);
  });

  test("runtimeStart hands the runtime the owners' allow rules, the private repositories, and who is told of those with no room", () => {
    const told = {
      allowRules: async () => [],
      allowRulesLeftOut: () => {},
      privateRepositories: async () => ({ names: [], every: false }),
      privateRepositoriesLeftOut: () => {},
    };
    expect(
      runtimeStart(config, claude, { ...launch(), ...told }),
    ).toMatchObject(told);
  });

  const engineSettings = {
    permissions: { deny: ["Bash(rm:*)"] },
    autoMode: { hard_deny: ["Never touch billing."] },
  };

  test("run rules an older server still sends are not passed on", () => {
    const withSettings = {
      ...launch(),
      runtimeConfig: { ...runtimeConfig, engine_settings: engineSettings },
    };
    expect(runtimeStart(config, claude, withSettings).config).toEqual(
      runtimeStart(config, claude, launch()).config,
    );
  });

  test("the engine settings never move the fingerprint a checkpoint is stamped with", () => {
    const fingerprint = claimFingerprint(config);
    expect(
      fingerprint({
        principal,
        runtime_config: { ...runtimeConfig, engine_settings: engineSettings },
      }),
    ).toEqual(fingerprint({ principal, runtime_config: runtimeConfig }));
  });
});

describe("a transcript batch the store lost, as the assembled worker tells its host", () => {
  test.each([
    ["answered 500", { $metadata: { httpStatusCode: 500 } }, false],
    ["answered 503", { $metadata: { httpStatusCode: 503 } }, false],
    [
      "answered 502 itself",
      { $metadata: { httpStatusCode: 502 }, $response: { headers: {} } },
      false,
    ],
    [
      "was never reached, as the route's marked 502 says,",
      {
        $metadata: { httpStatusCode: 502 },
        $response: { headers: { "x-werft-upstream-unreached": "1" } },
      },
      true,
    ],
    ["gave no answer in time", { name: "TimeoutError", $metadata: {} }, true],
  ] as const)(
    "a store that %s is storage_unavailable only when it gave no answer; a failure it answered is a mirror error",
    (_label, fields, unanswered) => {
      const Checkpoints = sessionCheckpoints.SessionCheckpoints;
      let options: ConstructorParameters<typeof Checkpoints>[0] | undefined;
      const made = spyOn(sessionCheckpoints, "SessionCheckpoints");
      made.mockImplementation(((
        given: ConstructorParameters<typeof Checkpoints>[0],
      ) => {
        options = given;
        return new Checkpoints(given);
      }) as never);
      const told = spyOn(
        WorkerHost.prototype,
        "transcriptLost",
      ).mockImplementation(() => {});
      try {
        createWorkerHost(config);
        const cause = Object.assign(new Error("the store's request"), fields);
        options?.transcriptWrites?.lost?.(
          new Error("Transcript write failed", { cause }),
        );
        expect(told.mock.calls.map(([, flag]) => flag)).toEqual([unanswered]);
      } finally {
        made.mockRestore();
        told.mockRestore();
      }
    },
  );
});
