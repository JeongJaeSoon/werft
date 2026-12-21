import { describe, expect, test } from "bun:test";
import type { WerftConfig } from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { mergeWerftConfigs, type RepositoryConfig } from "./merge.ts";

const none = { connectionNames: new Set<string>() };
const both = ["session_start", "resume"] as const;

function config(parts: Partial<WerftConfig> = {}): WerftConfig {
  return {
    version: 1,
    tools: {},
    docker: false,
    env: {},
    setup: [],
    start: [],
    ...parts,
  };
}

const repo = (
  repositoryId: string,
  parts: Partial<WerftConfig> = {},
): RepositoryConfig => ({ repositoryId, config: config(parts) });

describe("merging the repositories of a session", () => {
  test("no repository is an empty result", () => {
    expect(mergeWerftConfigs([], none)).toEqual({
      tools: {},
      conflicts: [],
      docker: { enabled: false, repositoryIds: [] },
      env: {},
      envOverrides: {},
      skippedEnv: [],
      commands: [],
    });
  });

  test("one repository comes through as it is", () => {
    const web = config({
      tools: { node: "22" },
      env: { NODE_ENV: "test" },
      setup: [{ run: "npm ci", when: both }],
    });
    const merged = mergeWerftConfigs(
      [{ repositoryId: "web", config: web }],
      none,
    );
    expect(merged.tools).toEqual({ node: "22" });
    expect(merged.env).toEqual({ NODE_ENV: "test" });
    expect(merged.commands).toEqual([
      { repositoryId: "web", setup: web.setup, start: [] },
    ]);
    expect(merged.conflicts).toEqual([]);
  });

  test("tools merge by name; a different version of one tool goes to the earlier repository and the other side is a conflict", () => {
    const merged = mergeWerftConfigs(
      [
        repo("web", { tools: { node: "22", postgres: "16" } }),
        repo("pay", { tools: { node: "20", redis: "7" } }),
      ],
      none,
    );
    expect(merged.tools).toEqual({ node: "22", postgres: "16", redis: "7" });
    expect(merged.conflicts).toEqual([
      {
        tool: "node",
        kept: { repositoryId: "web", version: "22" },
        lost: { repositoryId: "pay", version: "20" },
      },
    ]);
  });

  test("the same version of a tool is not a conflict", () => {
    const merged = mergeWerftConfigs(
      [
        repo("web", { tools: { node: "22" } }),
        repo("pay", { tools: { node: "22" } }),
      ],
      none,
    );
    expect(merged.tools).toEqual({ node: "22" });
    expect(merged.conflicts).toEqual([]);
  });

  test("docker is on when any repository turns it on, and says which ones did", () => {
    const docker = (...flags: boolean[]) =>
      mergeWerftConfigs(
        flags.map((flag, index) => repo(`r${index}`, { docker: flag })),
        none,
      ).docker;
    expect(docker(false, true, false, true)).toEqual({
      enabled: true,
      repositoryIds: ["r1", "r3"],
    });
    expect(docker(false, false)).toEqual({ enabled: false, repositoryIds: [] });
  });

  test("env merges by name; a different value goes to the earlier repository and the later one's value is kept for it as text", () => {
    const merged = mergeWerftConfigs(
      [
        repo("web", { env: { DATABASE_URL: "web-db", NODE_ENV: "test" } }),
        repo("pay", { env: { DATABASE_URL: "pay-db", REDIS_URL: "redis" } }),
        repo("docs", { env: { DATABASE_URL: "docs-db", NODE_ENV: "test" } }),
      ],
      none,
    );
    expect(merged.env).toEqual({
      DATABASE_URL: "web-db",
      NODE_ENV: "test",
      REDIS_URL: "redis",
    });
    expect(merged.envOverrides).toEqual({
      pay: { DATABASE_URL: "pay-db" },
      docs: { DATABASE_URL: "docs-db" },
    });
  });

  test("the same value under the same name is not a conflict", () => {
    const merged = mergeWerftConfigs(
      [
        repo("web", { env: { NODE_ENV: "test" } }),
        repo("pay", { env: { NODE_ENV: "test" } }),
      ],
      none,
    );
    expect(merged.envOverrides).toEqual({});
  });

  test("setup and start are not merged: each repository keeps its own", () => {
    const web = [{ run: "npm ci", when: both }];
    const pay = [{ run: "pnpm install", when: both }];
    const run = [{ run: "npm run dev", when: "on_request" as const }];
    const merged = mergeWerftConfigs(
      [repo("web", { setup: web, start: run }), repo("pay", { setup: pay })],
      none,
    );
    expect(merged.commands).toEqual([
      { repositoryId: "web", setup: web, start: run },
      { repositoryId: "pay", setup: pay, start: [] },
    ]);
  });

  test("lines a repository may not set are left out before merging and named with its id", () => {
    const merged = mergeWerftConfigs(
      [
        repo("web", { env: { PATH: "/tmp", lower: "a", SLACK_API_KEY: "a" } }),
        repo("pay", { env: { PATH: "/usr", NODE_ENV: "test" } }),
      ],
      { connectionNames: new Set(["SLACK_API_KEY"]) },
    );
    expect(merged.env).toEqual({ NODE_ENV: "test" });
    expect(merged.envOverrides).toEqual({});
    expect(merged.skippedEnv).toEqual([
      { repositoryId: "web", name: "PATH", reason: "reserved" },
      { repositoryId: "web", name: "lower", reason: "invalid_name" },
      { repositoryId: "web", name: "SLACK_API_KEY", reason: "secret_name" },
      { repositoryId: "pay", name: "PATH", reason: "reserved" },
    ]);
  });

  test("a line left out of an earlier repository does not hide a usable line of a later one", () => {
    const secretLooking = `ghp_${crypto.randomUUID().replaceAll("-", "")}`;
    const merged = mergeWerftConfigs(
      [
        repo("web", { env: { API_URL: secretLooking } }),
        repo("pay", { env: { API_URL: "https://pay.example.com" } }),
      ],
      none,
    );
    expect(merged.env).toEqual({ API_URL: "https://pay.example.com" });
    expect(merged.envOverrides).toEqual({});
    expect(merged.skippedEnv).toEqual([
      { repositoryId: "web", name: "API_URL", reason: "looks_secret" },
    ]);
  });
});

describe("attaching one more repository never changes what was already decided", () => {
  const toolName = fc.constantFrom("node", "python", "go", "postgres");
  const version = fc.constantFrom("20", "22", "3.10", "16");
  const envName = fc.constantFrom("A", "B", "DATABASE_URL", "NODE_ENV");
  const envValue = fc.constantFrom("x", "y", "z");
  const repositoryConfig = fc.record({
    tools: fc.dictionary(toolName, version),
    docker: fc.boolean(),
    env: fc.dictionary(envName, envValue),
  });
  const repositories = fc
    .array(repositoryConfig, { maxLength: 5 })
    .map((configs) => configs.map((parts, index) => repo(`r${index}`, parts)));

  test("the version of a tool and the value of a variable stay; docker never goes from on to off", () => {
    assertProperty(
      fc.property(repositories, repositoryConfig, (before, extra) => {
        const first = mergeWerftConfigs(before, none);
        const after = mergeWerftConfigs(
          [...before, repo("extra", extra)],
          none,
        );
        for (const [tool, version] of Object.entries(first.tools)) {
          expect(after.tools[tool]).toBe(version);
        }
        for (const [name, value] of Object.entries(first.env)) {
          expect(after.env[name]).toBe(value);
        }
        if (first.docker.enabled) expect(after.docker.enabled).toBe(true);
      }),
    );
  });

  test("every tool and variable of every repository ends up in the result", () => {
    assertProperty(
      fc.property(repositories, (list) => {
        const merged = mergeWerftConfigs(list, none);
        for (const { config } of list) {
          for (const tool of Object.keys(config.tools)) {
            expect(merged.tools).toHaveProperty(tool);
          }
          for (const name of Object.keys(config.env)) {
            expect(merged.env).toHaveProperty(name);
          }
        }
      }),
    );
  });
});
