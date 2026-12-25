import { expect, test } from "bun:test";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import {
  attachedEnvironments,
  sessionEnvironments,
} from "./session-environment.ts";

test("an attached repository's values are held to the claim's rules, and one left with none is still named", async () => {
  const commit = "a".repeat(40);
  expect(
    await attachedEnvironments(async () => ({
      repositories: [
        {
          repository_id: "api",
          commit,
          env: {
            STAGE: "test",
            PATH: "/elsewhere",
            GH_TOKEN: "x",
            "bad-name": "x",
            NUL: "a\0b",
            LONG: "x".repeat(4097),
          },
        },
        { repository_id: "docs", commit, env: { NODE_OPTIONS: "x" } },
      ],
    })),
  ).toEqual([
    { repositoryId: "api", commit, values: { STAGE: "test" } },
    { repositoryId: "docs", commit, values: {} },
  ]);
});

test("an API without the route sets nothing; any other failure is the caller's to tell", async () => {
  const refused = (status: number) =>
    attachedEnvironments(() =>
      Promise.reject(
        new WorkerGatewayRequestError(status, null, "refused", false),
      ),
    );
  expect(await refused(404)).toEqual([]);
  expect(refused(503)).rejects.toThrow("refused");
});

test("a console value always wins even if the repository value comes last", () => {
  const console = {
    name: "SHARED_NAME",
    value: "from the console",
    source: "api_connection",
  } as const;
  const fromFile = {
    name: "SHARED_NAME",
    value: "public",
    source: "repository_file",
  } as const;
  for (const entries of [
    [console, fromFile],
    [fromFile, console],
  ]) {
    expect(sessionEnvironments(entries)).toEqual({
      sessionEnvironment: { SHARED_NAME: "from the console" },
    });
  }
});

test("GitHub's token names are the platform's alone to set", () => {
  const value = "stand-in";
  const named = (name: string, source: "api_connection" | "repository_file") =>
    sessionEnvironments([{ name, value, source }]);
  expect(named("GH_TOKEN", "api_connection")).toEqual({
    sessionEnvironment: { GH_TOKEN: value },
  });
  expect(named("GITHUB_TOKEN", "api_connection")).toEqual({
    sessionEnvironment: { GITHUB_TOKEN: value },
  });
  expect(named("GH_TOKEN", "repository_file")).toEqual({});
  expect(named("GH_HOST", "api_connection")).toEqual({});
});

test("a repository value never reaches the engine, whatever its name", () => {
  const name = `PUBLIC_TEST_${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`;
  const names = [
    name,
    "DISABLE_SOMETHING_NEW",
    "PATH",
    "BASH_ENV",
    "NODE_OPTIONS",
    "HTTP_PROXY",
    "GIT_DIR",
    "CLAUDE_CONFIG_DIR",
    "WORKER_TOKEN",
    "bad-name",
    "__proto__",
    "IFS",
    "UID",
    "EUID",
    "PPID",
    "RANDOM",
    "SRANDOM",
    "OPTIND",
    "HISTCMD",
  ];
  expect(
    sessionEnvironments(
      names.map((name) => ({ name, value: "ok", source: "repository_file" })),
    ),
  ).toEqual({
    shellEnvironment: { [name]: "ok", DISABLE_SOMETHING_NEW: "ok" },
  });
  expect(process.env[name]).toBeUndefined();
  expect(sessionEnvironments(undefined)).toEqual({});
  expect(
    sessionEnvironments([{ name, value: "a\0b", source: "repository_file" }]),
  ).toEqual({});
});
