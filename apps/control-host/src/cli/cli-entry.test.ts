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
    command: "agents-without-budget",
    argv: [],
    exit: 2,
    stdout: "",
    stderr: required("agents-without-budget"),
  },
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

/** The first JSON line `command` writes, run from the repository root. */
async function firstLogLine(
  command: readonly string[],
  env: Record<string, string>,
) {
  const child = Bun.spawn([process.execPath, ...command], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      DATABASE_URL: "",
      WERFT_VERSION: "v7.7.7",
      ...env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const [first] = `${stdout}${stderr}`
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return first;
}

/** `entry` run with a line written as it exits, for one that logs none. */
const withExitLine = (entry: string, ...argv: string[]) => [
  "run",
  "--preload",
  "./apps/control-host/src/test-support/exit-line.ts",
  entry,
  ...argv,
];

describe("a command's lines name werft-cli, at the image's version", () => {
  test("one on a database of its own (runIoCommand)", async () => {
    expect(
      await firstLogLine(
        withExitLine("apps/control-host/src/cli/budget-unknown.ts", "list"),
        {},
      ),
    ).toMatchObject({
      service: "werft-cli",
      version: "v7.7.7",
      message: "process exiting",
    });
  }, 60_000);

  // The migrate container runs this one after db:migrate, with keys and
  // grants on the same path.
  test("the settings seed (runParsedDatabaseCommand)", async () => {
    expect(
      await firstLogLine(
        withExitLine(
          "apps/control-host/src/cli/settings.ts",
          "seed",
          "--document",
          "/nonexistent/settings.json",
        ),
        {},
      ),
    ).toMatchObject({
      service: "werft-cli",
      version: "v7.7.7",
      message: "process exiting",
    });
  }, 60_000);

  test("the migrate container's config carry", async () => {
    expect(
      await firstLogLine(
        withExitLine(
          "apps/control-host/src/wiring/installation-config-carry.ts",
        ),
        {},
      ),
    ).toMatchObject({
      service: "werft-cli",
      version: "v7.7.7",
      message: "process exiting",
    });
  }, 60_000);

  test("a one-shot job (exitWithJob)", async () => {
    expect(
      await firstLogLine(
        ["run", "apps/control-host/src/cli/session-archive.ts"],
        {
          CHECKPOINT_OBJECT_STORE: "disabled",
        },
      ),
    ).toMatchObject({
      service: "werft-cli",
      version: "v7.7.7",
      message: "Session archive skipped",
    });
  }, 60_000);
});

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
