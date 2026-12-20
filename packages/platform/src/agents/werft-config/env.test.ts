import { describe, expect, test } from "bun:test";
import { usableEnv } from "./env.ts";

const none = new Set<string>();

describe("which lines of env a session may take", () => {
  test("a line that is fine passes, and the others are left out one by one", () => {
    const result = usableEnv(
      {
        NODE_ENV: "test",
        lower_case: "a",
        "1ST": "a",
        PATH: "/tmp",
        GIT_DIR: "/tmp",
        SLACK_API_KEY: "a",
        PORT: "3000",
      },
      { connectionNames: new Set(["SLACK_API_KEY"]) },
    );
    expect(result).toEqual({
      env: { NODE_ENV: "test", PORT: "3000" },
      skipped: [
        { name: "lower_case", reason: "invalid_name" },
        { name: "1ST", reason: "invalid_name" },
        { name: "PATH", reason: "reserved" },
        { name: "GIT_DIR", reason: "reserved" },
        { name: "SLACK_API_KEY", reason: "secret_name" },
      ],
    });
  });

  test("every name the platform sets is refused, by name and by prefix", () => {
    const names = [
      "HTTPS_PROXY",
      "NODE_OPTIONS",
      "LD_PRELOAD",
      "ANTHROPIC_API_KEY",
      "WORKER_TOKEN",
    ];
    const result = usableEnv(
      Object.fromEntries(names.map((name) => [name, "a"])),
      { connectionNames: none },
    );
    expect(result.env).toEqual({});
    expect(result.skipped.map((skipped) => skipped.reason)).toEqual(
      names.map(() => "reserved"),
    );
  });

  test("a name that looks like an API connection's only counts when the workspace has that connection", () => {
    expect(
      usableEnv({ SLACK_API_KEY: "a" }, { connectionNames: none }),
    ).toEqual({ env: { SLACK_API_KEY: "a" }, skipped: [] });
  });

  test("what comes back never holds a value", () => {
    const value = `v${crypto.randomUUID()}`;
    const result = usableEnv(
      { lower: value, PATH: value, SLACK_API_KEY: value },
      { connectionNames: new Set(["SLACK_API_KEY"]) },
    );
    expect(JSON.stringify(result)).not.toContain(value);
  });
});
