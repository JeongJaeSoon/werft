import { describe, expect, test } from "bun:test";
import { join } from "node:path";

// What an operator sees when a command's arguments are fine but it has no
// database to open: the exit code, stdout and stderr byte for byte. Each
// command runs as its own process with an environment of its own, so no
// setting of the shell that runs the tests reaches it.

const ROOT = join(import.meta.dir, "../../../..");

type Case = {
  command: string;
  argv: readonly string[];
  env?: Record<string, string>;
  exit: number;
  stdout: string;
  stderr: string;
};

const uuid = () => crypto.randomUUID();
const required = (name: string) => `${name}: DATABASE_URL is required\n`;

const CASES: readonly Case[] = [
  {
    command: "budget-unknown",
    argv: ["list"],
    exit: 2,
    stdout: "",
    stderr: required("budget-unknown"),
  },
  {
    command: "conversation-records",
    argv: ["delete", "--conversation", uuid(), "--by", "admin@example.com"],
    exit: 2,
    stdout: "",
    stderr: required("conversation-records"),
  },
  {
    command: "login-recovery",
    argv: ["status"],
    exit: 2,
    stdout: "",
    stderr: required("login-recovery"),
  },
  {
    command: "slack-notice",
    argv: ["show", "--agent", uuid()],
    exit: 2,
    stdout: "",
    stderr: required("slack-notice"),
  },
  {
    command: "slack-inbound-payloads",
    argv: [],
    exit: 2,
    stdout: "",
    stderr: required("slack-inbound-payloads"),
  },
  {
    command: "slack-install",
    argv: ["register", "--workspace", uuid(), "--app-id", "A0TEST"],
    env: { SLACK_BOT_TOKEN: "not-a-token" },
    exit: 2,
    stdout: "",
    stderr: required("slack-install"),
  },
  {
    command: "private-channel-sessions",
    argv: ["plan"],
    exit: 2,
    stdout: "",
    stderr: required("private-channel-sessions"),
  },
  {
    command: "slack-app",
    argv: ["list-bots", "--agent", uuid()],
    exit: 2,
    stdout: "",
    stderr: required("slack-app"),
  },
  {
    command: "grants",
    argv: ["revoke", uuid(), "--reason", "test"],
    exit: 1,
    stdout: "",
    stderr: "DATABASE_URL is required\n",
  },
  {
    command: "keys",
    argv: ["revoke", uuid()],
    exit: 1,
    stdout: "",
    stderr: "DATABASE_URL is required\n",
  },
  {
    command: "settings",
    argv: ["export"],
    exit: 1,
    stdout: "",
    stderr: "DATABASE_URL is required\n",
  },
  {
    command: "upgrade-check",
    argv: [],
    exit: 1,
    stdout: `${JSON.stringify({
      verdict: "check_failed",
      deployedWorker: null,
      targetWorker: null,
      targetPreviousWorker: null,
      affected: [],
      approved: [],
      reason: "DATABASE_URL is not set",
    })}\n`,
    stderr: "",
  },
];

async function run({ command, argv, env }: Case) {
  const child = Bun.spawn(
    [
      process.execPath,
      "run",
      `apps/control-host/src/cli/${command}.ts`,
      ...argv,
    ],
    {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        DATABASE_URL: "",
        ...env,
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exit, stdout, stderr };
}

describe("a command run without a database, as an operator sees it", () => {
  for (const entry of CASES) {
    test(entry.command, async () => {
      expect(await run(entry)).toEqual({
        exit: entry.exit,
        stdout: entry.stdout,
        stderr: entry.stderr,
      });
    }, 60_000);
  }
});
