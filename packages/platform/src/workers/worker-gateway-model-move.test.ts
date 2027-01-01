import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  bootstrapClaimResponseSchema,
  GITHUB_FEATURES_NONE,
  GITHUB_MCP_TOOLS,
  githubMcpToolNames,
} from "@werft-ai/contracts";
import type { CatalogConnection } from "../catalog/catalog.ts";
import {
  earlierGitHubTools,
  GITHUB_TOOL_CHANGES,
} from "../catalog/earlier-github-tools.ts";
import {
  testBinding,
  testCatalog,
  testConnection,
  testSpecSource,
} from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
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
      githubMcp: {
        releaseId: "rel-2",
        tools: ["mcp__github__open_pull_request"],
      },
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

  test("with the github tools changed, the list of the version before comes first and the ones before it fill what the cap leaves", async () => {
    const live = (await claimWith(connection).claimed).runtime_config;
    const [one, two, three] = githubMcpToolNames([
      "open_pull_request",
      "merge_pull_request",
      "list_repositories",
    ]) as [string, string, string];
    const shapesWith = async (count: number) => {
      const models = Array.from({ length: count }, (_, at) => `sonnet-4-${at}`);
      const response = await claimWith(connection, {
        legacyRuntimeConfigs: models.map((model) =>
          storableLegacyConfig({ ...live, model }),
        ),
        githubMcp: {
          releaseId: "rel-1",
          tools: [one, two, three],
          earlierTools: [[one, two], [one]],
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
    // What a session's newest checkpoint may name, made before the update by
    // what it runs now or by the config it kept last.
    const newest = (models: string[]) => [
      "sonnet-5-1 1 2",
      ...models.slice(0, 1).map((model) => `${model} 1 2`),
    ];
    // Then the running config without the server, and each kept one with it
    // and without it.
    const now = (models: string[]) => [
      "sonnet-5-1 0 0",
      ...models.flatMap((model) => [`${model} 1 3`, `${model} 0 0`]),
    ];
    const none = await shapesWith(0);
    expect(none.shapes).toEqual([...newest([]), ...now([]), "sonnet-5-1 1 1"]);
    const few = await shapesWith(3);
    expect(few.shapes).toEqual([
      ...newest(few.models),
      ...now(few.models),
      ...few.models.slice(1).map((model) => `${model} 1 2`),
      "sonnet-5-1 1 1",
      ...few.models.map((model) => `${model} 1 1`),
    ]);
    // Many kept configs overflow the cap, and never push the newest out.
    const eight = await shapesWith(8);
    expect(eight.shapes).toEqual(
      [...newest(eight.models), ...now(eight.models)].slice(0, 16),
    );
  });

  test("every change the github server's tools went through, applied in turn, gives the tools it has", () => {
    const tools = new Set<string>();
    for (const { added = [], removed = [] } of GITHUB_TOOL_CHANGES) {
      for (const tool of added) {
        expect([tool, tools.has(tool)]).toEqual([tool, false]);
        tools.add(tool);
      }
      for (const tool of removed) {
        expect([tool, tools.delete(tool)]).toEqual([tool, true]);
      }
    }
    expect([...tools].sort()).toEqual(Object.keys(GITHUB_MCP_TOOLS).sort());
  });

  test("the lists of earlier versions are those a session of these switches was given, newest first and without this version's", () => {
    const names = (lists: string[][]) =>
      lists.map((list) =>
        list.map((tool) => tool.replace(/^mcp__github__/, "")),
      );
    const every = names(earlierGitHubTools(null));
    expect(every.map((list) => list.length)).toEqual([
      12, 13, 11, 9, 16, 15, 14,
    ]);
    // What a worker of the version before was given: all but the one added.
    const now = new Set(Object.keys(GITHUB_MCP_TOOLS));
    const last = new Set(every[0]);
    expect([...now].filter((tool) => !last.has(tool))).toEqual([
      "answer_comment",
    ]);
    // Of the one before that: the one it took out is there too.
    expect(every[1]?.filter((tool) => !now.has(tool))).toEqual([
      "check_github_switches",
    ]);
    // And of the one before that: the two it could not call are missing.
    const before = new Set(every[2]);
    expect([...last].filter((tool) => !before.has(tool)).sort()).toEqual([
      "read_ci_log",
      "read_merge_status",
    ]);
    expect(every[3]).toContain("merge_pull_request");
    expect(every[4]).toContain("request_push");
    expect(every[4]).toContain("get_ci_status");
    expect(every[5]).not.toContain("get_ci_status");
    expect(every[6]).not.toContain("get_pull_request");
    // Nothing of a switch that was off: the CI reads and the workflow and
    // review tools; the addition of a CI read made no list of its own.
    const plain = names(earlierGitHubTools(GITHUB_FEATURES_NONE));
    expect(plain.map((list) => list.length)).toEqual([8, 9, 8, 6, 11, 10]);
    for (const list of plain) {
      for (const tool of [
        "get_ci_status",
        "get_workflow_run",
        "dispatch_workflow",
        "submit_review",
      ]) {
        expect(list).not.toContain(tool);
      }
    }
    const reads = names(
      earlierGitHubTools({ ...GITHUB_FEATURES_NONE, workflows: true }),
    );
    expect(reads.map((list) => list.length)).toEqual([9, 10, 8, 6, 13, 12, 11]);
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
