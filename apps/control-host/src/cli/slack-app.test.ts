import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { SecretDecryptError, SecretKey, UsageError } from "@werft-ai/platform";
import {
  parseSlackAppCommand,
  runSlackApp,
  SLACK_APP_EXIT,
  type SlackAppIo,
} from "./slack-app.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";

function io(env: Record<string, string | undefined>) {
  const err: string[] = [];
  const opened: string[] = [];
  const value: SlackAppIo = {
    env,
    out: () => {},
    err: (line) => err.push(line),
    loadKey: async () =>
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    openDatabase: async (url) => {
      opened.push(url);
      throw new Error("not opened in this test");
    },
  };
  return { io: value, err, opened };
}

const ENV = {
  DATABASE_URL: "postgres://unused",
  CONSOLE_ORIGIN: "http://127.0.0.1:3000",
  MOCK_SLACK_API_URL: "http://127.0.0.1:9/api",
  INSTALLATION_PROFILE: "test",
};
const ARGS = ["create", "--kind", "link", "--workspace", WORKSPACE];

describe("slack-app command line", () => {
  test("exit codes stay as documented", () => {
    expect(SLACK_APP_EXIT).toEqual({
      created: 0,
      unexpected: 1,
      usage: 2,
      config_token_invalid: 3,
      workspace_not_found: 4,
      app_busy: 6,
      slack_error: 7,
      key_mismatch: 9,
    });
  });

  test("parses create --kind link with a lowercased workspace", () => {
    expect(
      parseSlackAppCommand([
        "create",
        "--kind",
        "link",
        "--workspace",
        WORKSPACE.toUpperCase(),
      ]),
    ).toEqual({ workspaceId: WORKSPACE, replaceUncertain: false });
    expect(parseSlackAppCommand([...ARGS, "--replace-uncertain"])).toEqual({
      workspaceId: WORKSPACE,
      replaceUncertain: true,
    });
  });

  test.each([
    [[]],
    [["create", "--workspace", WORKSPACE]],
    [["create", "--kind", "link"]],
    [["create", "--kind", "link", "--workspace", "nope"]],
    [["create", "--kind", "link", "--workspace"]],
    [[...ARGS, "--token", "x"]],
  ])("refuses %j as usage", (argv) => {
    expect(() => parseSlackAppCommand(argv)).toThrow(UsageError);
  });

  // A script written for an earlier release still calls these.
  test.each([
    [["create", "--workspace", WORKSPACE, "--agent", AGENT]],
    [["finalize", "--agent", AGENT]],
    [["list-bots", "--agent", AGENT]],
    [["allow-bot", "--agent", AGENT, "--bot", "U0REVIEW"]],
    [["disallow-bot", "--agent", AGENT, "--bot", "U0REVIEW"]],
  ])("%j is refused, naming the console's page", async (argv) => {
    const run = io(ENV);
    expect(await runSlackApp(argv, run.io)).toBe(SLACK_APP_EXIT.usage);
    expect(run.err.join("\n")).toContain("Slack page in the console");
    expect(run.opened).toEqual([]);
  });

  test.each([
    ["DATABASE_URL", { ...ENV, DATABASE_URL: undefined }],
    ["CONSOLE_ORIGIN", { ...ENV, CONSOLE_ORIGIN: undefined }],
    [
      "MOCK_SLACK_API_URL",
      { ...ENV, MOCK_SLACK_API_URL: "http://slack.example/api" },
    ],
  ])("a missing or unsafe %s is usage, before the database", async (_, env) => {
    const run = io(env);
    expect(await runSlackApp(ARGS, run.io)).toBe(SLACK_APP_EXIT.usage);
    expect(run.opened).toEqual([]);
    expect(run.err.join("\n")).toContain("slack-app:");
  });

  test("without a master key it stops before the database", async () => {
    const run = io(ENV);
    run.io.loadKey = async () => null;
    expect(await runSlackApp(ARGS, run.io)).toBe(SLACK_APP_EXIT.usage);
    expect(run.err.join("\n")).toContain("PLATFORM_SECRET_KEY");
    expect(run.opened).toEqual([]);
  });

  test("a stored secret the key does not open is exit 9 with master_key_mismatch", async () => {
    const run = io(ENV);
    run.io.openDatabase = async () => {
      throw new SecretDecryptError();
    };
    expect(await runSlackApp(ARGS, run.io)).toBe(SLACK_APP_EXIT.key_mismatch);
    expect(run.err).toHaveLength(1);
    expect(run.err[0]).toStartWith("slack-app: master_key_mismatch: ");
  });

  test("an unexpected failure is exit 1 and prints only the error's name", async () => {
    const run = io(ENV);
    expect(await runSlackApp(ARGS, run.io)).toBe(SLACK_APP_EXIT.unexpected);
    expect(run.err.join("\n")).toContain("unexpected error: Error");
    expect(run.err.join("\n")).not.toContain("not opened in this test");
  });
});
