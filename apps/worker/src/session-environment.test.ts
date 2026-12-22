import { expect, test } from "bun:test";
import { engineSessionEnvironment } from "./session-environment.ts";

test("a console stand-in always wins even if the repository value comes last", () => {
  const placeholder = {
    name: "TOKEN",
    value: "stand-in",
    source: "api_connection",
  } as const;
  const fromFile = {
    name: "TOKEN",
    value: "public",
    source: "repository_file",
  } as const;
  for (const entries of [
    [placeholder, fromFile],
    [fromFile, placeholder],
  ]) {
    expect(engineSessionEnvironment(entries)).toEqual({ TOKEN: "stand-in" });
  }
});

test("only public session variables reach the engine and none enter the worker process", () => {
  const name = `PUBLIC_TEST_${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`;
  const names = [
    name,
    "PATH",
    "NODE_OPTIONS",
    "HTTP_PROXY",
    "GIT_DIR",
    "CLAUDE_CONFIG_DIR",
    "WORKER_TOKEN",
    "bad-name",
    "__proto__",
  ];
  expect(
    engineSessionEnvironment(
      names.map((name) => ({ name, value: "ok", source: "repository_file" })),
    ),
  ).toEqual({ [name]: "ok" });
  expect(process.env[name]).toBeUndefined();
  expect(engineSessionEnvironment(undefined)).toBeUndefined();
  expect(
    engineSessionEnvironment([
      { name, value: "a\0b", source: "repository_file" },
    ]),
  ).toBeUndefined();
});
