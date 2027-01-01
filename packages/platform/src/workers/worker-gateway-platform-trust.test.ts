import { describe, expect, test } from "bun:test";
import {
  ANSWER_COMMENT_TOOL,
  bootstrapClaimResponseSchema,
  runtimeMcpServerSchema,
} from "@werft-ai/contracts";
import { trustedGitHubTools } from "../catalog/bindings.ts";
import type { GitHubGate } from "../github/ports/github-gate.ts";
import type { WorkerPendingStore } from "../sessions/ports/pending-requests.ts";
import {
  testBinding,
  testCatalog,
  testSpecSource,
} from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import type {
  WorkerBinding,
  WorkerUnitOfWork,
} from "./ports/worker-unit-of-work.ts";
import { createWorkerGateway } from "./worker-gateway.ts";

const SESSION = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const catalog = testCatalog();

const RELEASE_TOOLS = [
  "mcp__github__open_pull_request",
  "mcp__github__update_pull_request",
  "mcp__github__comment_pull_request",
  "mcp__github__list_repositories",
  "mcp__github__attach_repository",
  "mcp__github__submit_review",
  "mcp__github__dispatch_workflow",
];

// The schema of a worker image from before `platform` and `trusted`: the
// server entry is strict, so a key it does not know refuses the whole claim.
const oldServer = runtimeMcpServerSchema.omit({
  platform: true,
  trusted: true,
});

function claimWith(
  capabilities?: { platform_tool_trust: true; werft_mcp?: true },
  extra: Partial<WorkerBinding> = {},
  privateRepositories: GitHubGate["privateRepositories"] = async () => ({
    names: [],
    every: true,
  }),
) {
  const binding = testBinding({
    githubMcp: { releaseId: "rel-1", tools: RELEASE_TOOLS },
    ...extra,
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
  });
  const work = new Proxy(
    {
      claimAtomic: async () => ({ outcome: "claimed", binding }),
      recordLaunch: async () => {},
    },
    {
      get(target, key) {
        if (key in target) return target[key as keyof typeof target];
        return () => {
          throw new Error(`not reached: ${String(key)}`);
        };
      },
    },
  ) as unknown as WorkerUnitOfWork;
  const gateway = createWorkerGateway({
    work,
    catalog,
    pending: {} as unknown as WorkerPendingStore,
    checkpoints: acceptAllCheckpoints,
    github: { privateRepositories } as GitHubGate,
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
    },
  });
  return gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      ...(capabilities === undefined ? {} : { capabilities }),
      execution_id: "e",
      execution_generation: 1,
      credential: { kind: "launch_nonce", nonce: "n" },
    },
  );
}

describe("pull request and repository tools, across worker versions", () => {
  test("the trusted tools are the pull request and repository classes, never running a workflow", () => {
    expect(trustedGitHubTools(RELEASE_TOOLS)).toEqual([
      "mcp__github__open_pull_request",
      "mcp__github__update_pull_request",
      "mcp__github__comment_pull_request",
      "mcp__github__list_repositories",
      "mcp__github__attach_repository",
    ]);
    // Not a workflow or a merge, not another server's tool of the same tool
    // name, and not one an earlier version had.
    expect(
      trustedGitHubTools([
        "mcp__github__dispatch_workflow",
        "mcp__github__rerun_workflow",
        "mcp__github__merge_pull_request",
        "mcp__other__open_pull_request",
        "mcp__github__request_push",
      ]),
    ).toEqual([]);
  });

  test("a worker that announced platform_tool_trust gets the marks on the built-in server", async () => {
    const claim = await claimWith({ platform_tool_trust: true });
    const server = claim.runtime_config.mcp_servers?.[0];
    expect(server).toMatchObject({ name: "github", platform: true });
    expect(server?.trusted).toEqual(trustedGitHubTools(RELEASE_TOOLS));
    expect(server?.trusted).not.toContain("mcp__github__submit_review");
    expect(server?.trusted).not.toContain("mcp__github__dispatch_workflow");
    // What a requester's change runs through with no card.
    expect(server?.trusted).toContain("mcp__github__open_pull_request");
    expect(bootstrapClaimResponseSchema.safeParse(claim).success).toBe(true);
  });

  test("[보안] a session attached to a thread has every GitHub tool judged by the engine, and any other session has them as before", async () => {
    const writes = [
      "mcp__github__open_pull_request",
      "mcp__github__update_pull_request",
      "mcp__github__comment_pull_request",
    ];
    const announced = { platform_tool_trust: true, werft_mcp: true } as const;
    const configOf = async (extra: Partial<WorkerBinding>) =>
      (await claimWith(announced, extra)).runtime_config;
    const githubOf = (config: Awaited<ReturnType<typeof configOf>>) =>
      config.mcp_servers?.find(({ name }) => name === "github");
    const attached = await configOf({ threadAttached: true });
    const ordinary = await configOf({});
    expect(githubOf(ordinary)?.trusted).toEqual(expect.arrayContaining(writes));
    expect(githubOf(attached)).toBeDefined();
    expect(githubOf(attached)).not.toHaveProperty("trusted");
    expect(attached.tools).toEqual(expect.arrayContaining(writes));

    // Only the marks differ, which no checkpoint fingerprint reads.
    const unmarked = (config: typeof attached) => ({
      ...githubOf(config),
      platform: undefined,
      trusted: undefined,
      access: undefined,
    });
    expect(unmarked(attached)).toEqual(unmarked(ordinary));

    // The built-in `werft` server's own tools stay trusted.
    const werftOf = (config: typeof attached) =>
      config.mcp_servers?.find(({ name }) => name === "werft")?.platform;
    expect([werftOf(attached), werftOf(ordinary)]).toEqual([true, true]);
  });

  test("[보안] in auto the engine judges every GitHub tool of a session that may write to a repository not confirmed private", async () => {
    const { connection } = testSpecSource();
    const trustOf = async (
      model: string,
      answer: GitHubGate["privateRepositories"],
    ) => {
      const { runtime_config: config } = await claimWith(
        { platform_tool_trust: true },
        {
          spec: testSpecSource({
            model,
            connection: { ...connection, kind: "litellm" },
          }),
        },
        answer,
      );
      return [
        config.permission_mode,
        config.mcp_servers?.[0]?.trusted !== undefined,
      ];
    };
    const names = ["github.com/acme/app"];
    const claude = "claude-sonnet-5";
    expect(await trustOf(claude, async () => ({ names, every: true }))).toEqual(
      ["auto", true],
    );
    expect(
      await trustOf(claude, async () => ({ names, every: false })),
    ).toEqual(["auto", false]);
    // One it may still attach is not.
    expect(
      await trustOf(claude, async (_session, options) => ({
        names,
        every: options?.toAttach !== true,
      })),
    ).toEqual(["auto", false]);
    // Outside auto a person would be asked about each of them instead.
    expect(
      await trustOf("another-model", () => {
        throw new Error("GitHub is not asked");
      }),
    ).toEqual(["default", true]);
  });

  test("[보안] in auto the engine judges every GitHub tool of a worker claimed for a comment there, and of no other", async () => {
    const { connection } = testSpecSource();
    const trustedOf = async (model: string, extra: Partial<WorkerBinding>) => {
      const { runtime_config: config } = await claimWith(
        { platform_tool_trust: true },
        {
          ...extra,
          spec: testSpecSource({
            model,
            connection: { ...connection, kind: "litellm" },
          }),
        },
      );
      expect(config.tools).toContain("mcp__github__open_pull_request");
      return [
        config.permission_mode,
        config.mcp_servers?.[0]?.trusted !== undefined,
      ];
    };
    const claude = "claude-sonnet-5";
    const asked = { askedOnGitHub: true };
    expect(await trustedOf(claude, asked)).toEqual(["auto", false]);
    expect(await trustedOf(claude, {})).toEqual(["auto", true]);
    expect(await trustedOf("another-model", asked)).toEqual(["default", true]);
  });

  test("in auto the engine judges each answer to a comment on GitHub, and outside auto it goes as any comment does", async () => {
    const { connection } = testSpecSource();
    const trustedOf = async (model: string) => {
      const { runtime_config: config } = await claimWith(
        { platform_tool_trust: true },
        {
          githubMcp: {
            releaseId: "rel-1",
            tools: [...RELEASE_TOOLS, ANSWER_COMMENT_TOOL],
          },
          spec: testSpecSource({
            model,
            connection: { ...connection, kind: "litellm" },
          }),
        },
      );
      expect(config.tools).toContain(ANSWER_COMMENT_TOOL);
      const trusted = config.mcp_servers?.[0]?.trusted ?? [];
      expect(trusted).toContain("mcp__github__comment_pull_request");
      return [config.permission_mode, trusted.includes(ANSWER_COMMENT_TOOL)];
    };
    expect(await trustedOf("claude-sonnet-5")).toEqual(["auto", false]);
    expect(await trustedOf("another-model")).toEqual(["default", true]);
  });

  test("a worker without the capability gets a claim with neither key, and its old strict schema parses it", async () => {
    const claim = await claimWith();
    const servers = claim.runtime_config.mcp_servers ?? [];
    expect(servers).toHaveLength(1);
    for (const server of servers) {
      expect(Object.keys(server)).not.toContain("platform");
      expect(Object.keys(server)).not.toContain("trusted");
      expect(oldServer.safeParse(server).success).toBe(true);
    }
    // The old schema is what makes this test mean something: it refuses the
    // marks.
    expect(
      oldServer.safeParse({
        ...servers[0],
        platform: true,
        trusted: ["mcp__github__open_pull_request"],
      }).success,
    ).toBe(false);
  });
});
