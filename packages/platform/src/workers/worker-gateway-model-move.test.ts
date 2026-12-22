import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  bootstrapClaimResponseSchema,
  GITHUB_MCP_TOOLS,
  githubMcpToolNames,
} from "@werft-ai/contracts";
import type { CatalogConnection } from "../catalog/catalog.ts";
import {
  testBinding,
  testCatalog,
  testConnection,
  testSpecSource,
} from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import {
  earlierGitHubServers,
  GITHUB_TOOL_ADDITIONS,
} from "./github-tool-additions.ts";
import {
  LEGACY_CONFIG_TOKEN,
  storableLegacyConfig,
} from "./legacy-runtime-configs.ts";
import type {
  ClaimInput,
  WorkerBinding,
  WorkerUnitOfWork,
} from "./ports/worker-unit-of-work.ts";
import { createWorkerGateway } from "./worker-gateway.ts";

const connection: CatalogConnection = testConnection({
  models: ["sonnet-5-1", "opus-5-0"],
});

/** Every unit-of-work call these tests do not expect throws. */
function work(overrides: Partial<WorkerUnitOfWork>): WorkerUnitOfWork {
  const methods: Partial<WorkerUnitOfWork> = {
    recordLaunch: async () => {},
    ...overrides,
  };
  return new Proxy(methods, {
    get(target, key) {
      if (key in target) return target[key as keyof WorkerUnitOfWork];
      return () => {
        throw new Error(`not reached: ${String(key)}`);
      };
    },
  }) as WorkerUnitOfWork;
}

function claimWith(
  over: CatalogConnection,
  bound: Partial<
    Pick<WorkerBinding, "legacyRuntimeConfigs" | "githubMcp">
  > = {},
  accepted?: { kind: string; engine: string; version: string }[],
  engine?: string,
) {
  const seen: ClaimInput[] = [];
  const spec = testSpecSource({ model: "sonnet-5-1" });
  const gateway = createWorkerGateway({
    work: work({
      claimAtomic: async (input) => {
        seen.push(input);
        return {
          outcome: "claimed",
          binding: testBinding({ spec, ...bound }),
        };
      },
    }),
    catalog: testCatalog({
      connections: { "conn-1": over },
      ...(accepted === undefined ? {} : { runtime_versions: { accepted } }),
    }),
    checkpoints: acceptAllCheckpoints,
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
    },
  });
  const claimed = gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: "e",
      execution_generation: 1,
      credential: { kind: "launch_nonce", nonce: "n" },
      ...(engine === undefined
        ? {}
        : {
            image_runtime: {
              engine,
              sdk_version: "0.3.270",
              cli_version: "2.1.270",
              profile_digest_scheme: 1,
            },
          }),
    },
  );
  return { claimed, seen };
}

describe("run configs kept on the session row, at claim", () => {
  const kept = async () => {
    const live = (await claimWith(connection).claimed).runtime_config;
    // What a model move stores: the earlier model, no credential.
    return storableLegacyConfig({
      ...live,
      model: "sonnet-5-0",
      permission_mode: "bypassPermissions",
    });
  };

  test("are offered as restore configs with this claim's token and their original mode", async () => {
    const stored = await kept();
    expect(JSON.stringify(stored)).toContain(LEGACY_CONFIG_TOKEN);
    const response = await claimWith(connection, {
      legacyRuntimeConfigs: [stored],
    }).claimed;
    const [offered] = response.restore_runtime_configs ?? [];
    expect(offered).toMatchObject({
      model: "sonnet-5-0",
      permission_mode: "bypassPermissions",
      provider: { auth: response.runtime_config.provider.auth },
    });
    expect(JSON.stringify(response)).not.toContain(LEGACY_CONFIG_TOKEN);
    expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(true);
  });

  test("a config kept with its MCP servers is offered with those and not this claim's: under this claim's token, without a row's token or mark, and the run names only what the claim binds", async () => {
    const stored = await kept();
    const rowToken = `row-${randomUUID()}`;
    const server = {
      name: "wiki",
      endpoint: "https://wiki.example.test/mcp",
      binding: `sha256:${"1".repeat(64)}`,
    };
    const held = {
      ...stored,
      tools: [...stored.tools, "mcp__wiki__read"],
      mcp_servers: [
        {
          ...server,
          access: { kind: "egress_token", token: rowToken },
          platform: true,
          trusted: ["mcp__wiki__read"],
        },
      ],
    };
    const response = await claimWith(connection, {
      legacyRuntimeConfigs: [held],
      githubMcp: { releaseId: "rel-2", tools: ["mcp__github__request_push"] },
    }).claimed;
    const [github] = response.runtime_config.mcp_servers ?? [];
    if (github === undefined) throw new Error("no server claimed");
    expect(response.runtime_config.mcp_servers).toHaveLength(1);
    expect(github.name).toBe("github");
    // Once, as kept: neither the claim's server nor its tool is put on it.
    expect(
      response.restore_runtime_configs?.filter(
        (config) => config.model === "sonnet-5-0",
      ),
    ).toEqual([
      {
        ...stored,
        tools: held.tools,
        provider: response.runtime_config.provider,
        mcp_servers: [{ ...server, access: github.access }],
      },
    ]);
    expect(JSON.stringify(response)).not.toContain(rowToken);
    expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(true);
  });

  test("the same config kept twice is offered once", async () => {
    const stored = await kept();
    const response = await claimWith(connection, {
      legacyRuntimeConfigs: [stored, stored],
    }).claimed;
    expect(
      response.restore_runtime_configs?.map(
        (c) => `${c.model}/${c.permission_mode}`,
      ),
    ).toEqual(["sonnet-5-0/bypassPermissions"]);
  });

  test("with github tools added, the configs offered before keep their places and the earlier lists fill what the cap leaves", async () => {
    const live = (await claimWith(connection).claimed).runtime_config;
    const shapesWith = async (count: number) => {
      const models = Array.from({ length: count }, (_, at) => `sonnet-4-${at}`);
      const response = await claimWith(connection, {
        legacyRuntimeConfigs: models.map((model) =>
          storableLegacyConfig({ ...live, model }),
        ),
        githubMcp: {
          releaseId: "rel-1",
          tools: [
            "mcp__github__request_push",
            "mcp__github__merge_pull_request",
            "mcp__github__get_pull_request",
          ],
        },
      }).claimed;
      return {
        models,
        shapes: (response.restore_runtime_configs ?? []).map(
          (config) =>
            `${config.model} ${(config.mcp_servers ?? []).length} ${config.tools.filter((tool) => tool.startsWith("mcp__github__")).length}`,
        ),
      };
    };
    // What the claim offered before any earlier list: the running config
    // without the server, then each kept one with it and without it.
    const before = (models: string[]) => [
      "sonnet-5-1 0 0",
      ...models.flatMap((model) => [`${model} 1 3`, `${model} 0 0`]),
    ];
    // The running config before get_pull_request, then each kept one the
    // same way, to the cap.
    const five = await shapesWith(5);
    expect(five.shapes).toEqual([
      ...before(five.models),
      "sonnet-5-1 1 2",
      ...five.models.slice(0, 4).map((model) => `${model} 1 2`),
    ]);
    const seven = await shapesWith(7);
    expect(seven.shapes).toEqual([...before(seven.models), "sonnet-5-1 1 2"]);
    // Eight kept configs already overflowed the cap: the same 16 as before.
    const eight = await shapesWith(8);
    expect(eight.shapes).toEqual(before(eight.models).slice(0, 16));
  });

  test("every github tool has its place in the order the server gained them", () => {
    const listed: string[] = GITHUB_TOOL_ADDITIONS.flat();
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(Object.keys(GITHUB_MCP_TOOLS).sort());
  });

  test("each earlier list leaves out its addition and every later one, newest first, and a list the server never held is not offered", () => {
    const server = {
      name: "github",
      endpoint: "http://egress/mcp/github",
      binding: "rel-1",
      tools: githubMcpToolNames([
        "request_push",
        "merge_pull_request",
        "get_pull_request",
      ]),
      trusted: githubMcpToolNames(["request_push", "get_pull_request"]),
    };
    const lists = earlierGitHubServers(server, [
      ["request_push"],
      ["merge_pull_request"],
      ["dispatch_workflow"],
      ["get_pull_request"],
    ]).map(({ tools, trusted }) => ({ tools, trusted }));
    expect(lists).toEqual([
      {
        tools: githubMcpToolNames(["request_push", "merge_pull_request"]),
        trusted: githubMcpToolNames(["request_push"]),
      },
      {
        tools: githubMcpToolNames(["request_push"]),
        trusted: githubMcpToolNames(["request_push"]),
      },
    ]);
  });

  test("an entry that no longer parses, or no entry, offers nothing", async () => {
    for (const legacyRuntimeConfigs of [null, undefined, {}, [{ model: 1 }]]) {
      const response = await claimWith(connection, { legacyRuntimeConfigs })
        .claimed;
      expect(response.restore_runtime_configs).toBeUndefined();
    }
  });
});

describe("what a claim asks the store to match", () => {
  test("each connection with the models it offers, and the runtime versions it accepts", async () => {
    const accepted = [
      { kind: "claude_agent_sdk", engine: "claude", version: "0.3.270" },
      { kind: "codex_app_server", engine: "codex", version: "0.3.250" },
    ];
    const { claimed, seen } = claimWith(connection, {}, accepted);
    await claimed;
    expect(seen[0]?.runnable.connections).toEqual([
      { id: "conn-1", models: ["sonnet-5-1", "opus-5-0"] },
    ]);
    expect(seen[0]?.runnable.runtimeVersions).toEqual(accepted);
    expect([...(seen[0]?.unsettledConnectionIds ?? [])]).toEqual([]);
  });

  test("each pair with its engine and the worker's own runtime, for the store to narrow by", async () => {
    const accepted = [
      { kind: "claude_agent_sdk", engine: "claude", version: "0.3.270" },
      { kind: "codex_app_server", engine: "codex", version: "0.3.270" },
    ];
    const { claimed, seen } = claimWith(connection, {}, accepted, "codex");
    await claimed;
    expect(seen[0]?.runnable.runtimeVersions).toEqual(accepted);
    expect(seen[0]?.imageRuntime?.engine).toBe("codex");
  });

  test("no accepted list leaves the runtime version open", async () => {
    const { claimed, seen } = claimWith(connection);
    await claimed;
    expect(seen[0]?.runnable.runtimeVersions).toBeNull();
  });
});

describe("a session whose model moved before moves were removed", () => {
  test("runs the model it was moved to and still restores the checkpoint it made on the earlier one", async () => {
    const before = (await claimWith(connection).claimed).runtime_config;
    const response = await claimWith(connection, {
      legacyRuntimeConfigs: [
        storableLegacyConfig({ ...before, model: "sonnet-5-0" }),
      ],
    }).claimed;
    expect(response.runtime_config.model).toBe("sonnet-5-1");
    expect(response.restore_runtime_configs?.map((c) => c.model)).toEqual([
      "sonnet-5-0",
    ]);
    expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(true);
  });
});
