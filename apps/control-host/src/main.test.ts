import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  apiInstallationProfile,
  COMPOSE_DEFAULT_SECRETS,
} from "./installation-profile.ts";

// Each case spawns a bun process per role; a loaded runner needs more than
// the default 5s for several of them.
const TIMEOUT_MS = 30_000;

async function run(args: string[], env: Record<string, string> = {}) {
  const child = Bun.spawn(
    [process.execPath, "run", `${import.meta.dir}/main.ts`, ...args],
    // An otherwise empty environment: a role that got as far as reading its
    // settings would fail on them, not on the role.
    {
      env: { PATH: process.env.PATH ?? "", ...env },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stderr, stdout };
}

// A loop never ends by itself: read its output until the line has shown
// `times` times, then stop it.
async function runUntil(
  args: string[],
  env: Record<string, string>,
  needle: string,
  times = 1,
  bunFlags: string[] = [],
) {
  const child = Bun.spawn(
    [
      process.execPath,
      "run",
      ...bunFlags,
      `${import.meta.dir}/main.ts`,
      ...args,
    ],
    {
      env: {
        PATH: process.env.PATH ?? "",
        // Theirs by default is a fixed path in /tmp.
        RECONCILER_STATUS_FILE: join(tmpdir(), "reconciler-status.json"),
        SLACK_ROLE_STATUS_FILE: join(tmpdir(), "slack-status.json"),
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  let seen = "";
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) seen += decoder.decode(chunk);
  };
  const readers = [drain(child.stdout), drain(child.stderr)];
  const deadline = Date.now() + 20_000;
  while (
    seen.split(needle).length <= times &&
    child.exitCode === null &&
    Date.now() < deadline
  ) {
    await Bun.sleep(100);
  }
  child.kill();
  await Promise.all([child.exited, ...readers]);
  return seen;
}

describe("control host executable", () => {
  test(
    "refuses to guess a role or a mode",
    async () => {
      for (const args of [
        [],
        ["worker"],
        ["API"],
        ["api", "--once"],
        ["metrics", "--health"],
        ["scheduler", "--loop"],
        ["reconciler", "--once", "--health"],
        // A dry run is one reconciler pass, nothing else.
        ["reconciler", "--dry-run"],
        ["reconciler", "--health", "--dry-run"],
        ["scheduler", "--once", "--dry-run"],
        ["reconciler", "--once", "--dry-run", "--dry-run"],
      ]) {
        const { exitCode, stderr } = await run(args);
        expect(exitCode, args.join(" ")).toBe(2);
        expect(stderr).toContain(
          "usage: bun run src/main.ts <api|metrics> | <scheduler|reconciler|slack> [--once|--health|--alive|--serve]",
        );
      }
    },
    TIMEOUT_MS,
  );

  test(
    "metrics reads its own settings and stops on a missing database",
    async () => {
      const { exitCode, stderr } = await run(["metrics"]);
      expect(exitCode).not.toBe(0);
      expect(stderr).toContain("DATABASE_URL is required");
    },
    TIMEOUT_MS,
  );

  // One process at a time here and below: a burst of them takes every core
  // from the test files running beside this one.
  test.each(["scheduler", "reconciler", "slack"])(
    "%s --serve refuses to run outside the pass loop",
    async (role) => {
      const { exitCode, stderr } = await run([role, "--serve"]);
      expect(exitCode).not.toBe(0);
      expect(stderr).toContain("no IPC channel");
    },
    TIMEOUT_MS,
  );

  // Without DATABASE_URL every role refuses, each in its own words: the API
  // before any listener, the loops before any pass, a pass before it touches
  // anything.
  test.each([
    "api",
    "reconciler",
    "reconciler --once",
    "reconciler --once --dry-run",
    "scheduler",
    "scheduler --once",
    "slack",
    "slack --once",
  ])(
    "%s validates its own settings and nothing else",
    async (command) => {
      const args = command.split(" ");
      const { exitCode, stderr } = await run(args);
      expect(exitCode).not.toBe(0);
      expect(stderr).toContain(
        args[0] === "api"
          ? "DATABASE_URL is required"
          : "DATABASE_URL or QUEUE_DATABASE_URL is required",
      );
      // A pass's error is its stack alone, not the runtime's print of it
      // with the source lines around it.
      if (args.includes("--once")) {
        expect(stderr).not.toMatch(/^\s*\d+ \| /m);
      }
    },
    TIMEOUT_MS,
  );

  test(
    "slack --once passes the startup gate the loop does",
    async () => {
      const once = await run(["slack", "--once"], {
        DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
        PLATFORM_SECRET_KEY: "abc",
      });
      expect(once.exitCode).not.toBe(0);
      expect(once.stderr).toContain("PLATFORM_SECRET_KEY");
    },
    TIMEOUT_MS,
  );

  test(
    "a loop warns once at start of the removed timer settings it ignores, without their values",
    async () => {
      const seen = await runUntil(
        ["reconciler"],
        {
          DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
          HEARTBEAT_TTL_SEC: "4141",
          RECONCILER_BATCH_SIZE: "4242",
          RECONCILER_INTERVAL_SEC: "4343",
        },
        "Reconciler loop started",
      );
      expect(seen).toContain(
        "Ignored removed settings: HEARTBEAT_TTL_SEC, RECONCILER_BATCH_SIZE, RECONCILER_INTERVAL_SEC",
      );
      expect(seen).toContain("Reconciler loop started");
      expect(seen).not.toContain("4141");
      expect(seen).not.toContain("4242");
      expect(seen).not.toContain("4343");
    },
    TIMEOUT_MS,
  );

  test("the scheduler loop names a removed turn tool call count once, not once per pass", async () => {
    const dir = await mkdtemp(join(tmpdir(), "control-host-scheduler-"));
    try {
      // The loop waits 5s between two passes: skip the first such wait. Later
      // ones stay, so no third pass gets in before the loop is stopped.
      const skipWait = join(dir, "skip-first-wait.js");
      await writeFile(
        skipWait,
        `const real = globalThis.setTimeout;
        let skipped = false;
        globalThis.setTimeout = (run, ms, ...rest) => {
          if (ms !== 5000 || skipped) return real(run, ms, ...rest);
          skipped = true;
          return real(run, 0, ...rest);
        };`,
      );
      // Nothing answers on the address: every pass fails. The second pass has
      // said all it says by the time it fails.
      const seen = await runUntil(
        ["scheduler"],
        {
          AWS_REGION: "ap-northeast-1",
          DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
          EXECUTION_EGRESS_PROXY_URL: "http://egress-proxy:3128",
          EXECUTION_INSTALLATION_ID: "main-test",
          S3_BUCKET: "claude-sessions",
          SCHEDULER_STATUS_FILE: join(dir, "scheduler.json"),
          WORKER_GATEWAY_URL: "http://127.0.0.1:1",
          WORKER_IMAGE: "werft-worker:main-test",
          WORKER_MAX_TURN_TOOL_CALLS: "4646",
        },
        " pass failed",
        2,
        ["--preload", skipWait],
      );
      expect(seen.split(" pass failed").length - 1).toBe(2);
      expect(
        seen.split("Ignored removed settings: WORKER_MAX_TURN_TOOL_CALLS")
          .length - 1,
      ).toBe(1);
      expect(seen).not.toContain("4646");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  }, 45_000);

  test(
    "the api warns of the removed timer settings before its own settings, without their values",
    async () => {
      const { stdout, stderr } = await run(["api"], {
        HEARTBEAT_TTL_SEC: "4747",
        TRACE_FENCED_GRACE_SEC: "4444",
        WORKER_CLAIM_TIMEOUT_SEC: "4545",
      });
      const seen = stdout + stderr;
      expect(seen).toContain(
        "Ignored removed settings: HEARTBEAT_TTL_SEC, TRACE_FENCED_GRACE_SEC, WORKER_CLAIM_TIMEOUT_SEC",
      );
      expect(seen).not.toContain("4747");
      expect(seen).not.toContain("4444");
      expect(seen).not.toContain("4545");
    },
    TIMEOUT_MS,
  );

  test(
    "a role's lines name its werft- service and the image's version",
    async () => {
      const lineOf = (output: string, message: string) =>
        output
          .split("\n")
          .filter((line) => line.startsWith("{"))
          .map((line) => JSON.parse(line) as Record<string, unknown>)
          .find((record) => String(record.message).startsWith(message));
      const api = await run(["api"], {
        WERFT_VERSION: "v7.7.7",
        WORKER_CLAIM_TIMEOUT_SEC: "1",
      });
      const loop = await runUntil(
        ["reconciler"],
        { DATABASE_URL: "postgres://nobody@127.0.0.1:1/none" },
        "Reconciler loop started",
      );

      expect(
        lineOf(
          api.stdout,
          "Ignored removed settings: WORKER_CLAIM_TIMEOUT_SEC",
        ),
      ).toMatchObject({ service: "werft-api", version: "v7.7.7" });
      expect(lineOf(loop, "Reconciler loop started")).toMatchObject({
        service: "werft-reconciler",
        version: "0.0.0-unknown",
      });
    },
    TIMEOUT_MS,
  );

  test(
    "an operator's admin command names its lines werft-cli, at the image's version",
    async () => {
      const child = Bun.spawn(
        [
          process.execPath,
          "run",
          "--preload",
          `${import.meta.dir}/test-support/exit-line.ts`,
          `${import.meta.dir}/main.ts`,
          "admin",
        ],
        {
          env: { PATH: process.env.PATH ?? "", WERFT_VERSION: "v7.7.7" },
          stdout: "ignore",
          stderr: "pipe",
        },
      );
      const [stderr, exitCode] = await Promise.all([
        new Response(child.stderr).text(),
        child.exited,
      ]);

      expect(exitCode).toBe(2);
      const [first] = stderr
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(first).toMatchObject({
        service: "werft-cli",
        version: "v7.7.7",
        message: "process exiting",
      });
    },
    TIMEOUT_MS,
  );

  test(
    "on a test installation the slack loop warns once at start when MOCK_SLACK_API_URL is set, without the value",
    async () => {
      const seen = await runUntil(
        ["slack"],
        {
          DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
          PLATFORM_SECRET_KEY: "ab".repeat(32),
          MOCK_SLACK_API_URL: "https://slack-proxy.example/api",
          INSTALLATION_PROFILE: "test",
        },
        "Mock Slack override in use: MOCK_SLACK_API_URL",
      );
      expect(seen).toContain("Mock Slack override in use: MOCK_SLACK_API_URL");
      expect(seen).not.toContain("slack-proxy.example");
    },
    TIMEOUT_MS,
  );

  test(
    "on a production installation the slack loop refuses to start when MOCK_SLACK_API_URL is set, without the value",
    async () => {
      const loop = await run(["slack"], {
        DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
        PLATFORM_SECRET_KEY: "ab".repeat(32),
        MOCK_SLACK_API_URL: "https://slack-proxy.example/api",
      });
      expect(loop.exitCode).not.toBe(0);
      expect(loop.stderr).toContain(
        "MOCK_SLACK_API_URL is for test stacks only and this installation is production (INSTALLATION_PROFILE): remove it from its configuration",
      );
      expect(`${loop.stdout}${loop.stderr}`).not.toContain(
        "slack-proxy.example",
      );
    },
    TIMEOUT_MS,
  );

  test.each([
    ["MOCK_SLACK_API_URL", "https://slack-proxy.example/api"],
    ["MOCK_SLACK_OIDC_ISSUER", "https://slack-issuer.example"],
    ["MOCK_GITHUB_API_URL", "https://github-proxy.example/api"],
  ])(
    "on a production installation the api refuses to start on %s, before it waits for the database, without the value",
    async (name, value) => {
      // Nothing answers on the database address: a start that reached the
      // wait for it would sit there for its whole budget.
      const api = await run(["api"], {
        DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
        PLATFORM_SECRET_KEY: "ab".repeat(32),
        CHECKPOINT_OBJECT_STORE: "disabled",
        [name]: value,
      });
      expect(api.exitCode).not.toBe(0);
      expect(api.stderr).toContain(
        `${name} is for test stacks only and this installation is production (INSTALLATION_PROFILE): remove it from its configuration`,
      );
      expect(`${api.stdout}${api.stderr}`).not.toContain(
        "Waiting for the database",
      );
      expect(`${api.stdout}${api.stderr}`).not.toContain(".example");
    },
    TIMEOUT_MS,
  );

  test(
    "the slack loop listens for its wake on its own channel",
    async () => {
      // Nothing answers on the address: the listener says it reconnects.
      const seen = await runUntil(
        ["slack"],
        {
          DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
          PLATFORM_SECRET_KEY: "ab".repeat(32),
        },
        "Pass wake listener disconnected; reconnecting",
      );
      expect(seen).toContain("Pass wake listener disconnected; reconnecting");
      expect(seen).toContain("slack_wake");
    },
    TIMEOUT_MS,
  );

  test(
    "--health judges the role's own status file",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "control-host-health-"));
      try {
        const statusFile = join(dir, "status.json");
        const missing = await run(["scheduler", "--health"], {
          SCHEDULER_STATUS_FILE: statusFile,
        });
        expect(missing.exitCode).toBe(1);
        expect(missing.stderr).toContain("no status file");

        const now = new Date().toISOString();
        const status = {
          loopStartedAt: now,
          passes: 1,
          lastSuccessAt: now,
          lastFailureAt: null,
          lastFailureReason: null,
          lastSkippedAt: null,
          lastDegradedAt: null,
          lastPassDurationMs: 10,
          consecutiveFailures: 0,
          passDeadlineAt: null,
        };
        const health = async (written: Record<string, unknown>) => {
          await writeFile(
            statusFile,
            JSON.stringify({ ...status, ...written }),
          );
          return run(["scheduler", "--health"], {
            SCHEDULER_STATUS_FILE: statusFile,
          });
        };
        const healthy = await health({});
        expect(healthy.exitCode).toBe(0);
        expect(healthy.stdout).toContain("last successful pass");

        // A recent degraded pass is healthy and says it was degraded
        // an old one, a failure after it, or a pass past its
        // deadline is not.
        const old = new Date(Date.now() - 600_000).toISOString();
        const degraded = await health({
          lastSuccessAt: old,
          lastDegradedAt: now,
        });
        expect(degraded.exitCode).toBe(0);
        expect(degraded.stdout).toContain("completed degraded");
        const stale = await health({
          lastSuccessAt: null,
          lastDegradedAt: old,
        });
        expect(stale.exitCode).toBe(1);
        expect(stale.stderr).toContain("completed degraded");
        const failed = await health({
          lastDegradedAt: now,
          consecutiveFailures: 1,
          lastFailureAt: now,
          lastFailureReason: "pass exited with code 1",
        });
        expect(failed.exitCode).toBe(1);
        expect(failed.stderr).toContain("pass exited with code 1");
        const overdue = await health({
          lastDegradedAt: now,
          passDeadlineAt: old,
        });
        expect(overdue.exitCode).toBe(1);
        expect(overdue.stderr).toContain("past its deadline");

        // The reconciler reads its own file, not the scheduler's.
        const other = await run(["reconciler", "--health"], {
          RECONCILER_STATUS_FILE: join(dir, "reconciler.json"),
          SCHEDULER_STATUS_FILE: statusFile,
        });
        expect(other.exitCode).toBe(1);
      } finally {
        await rm(dir, { force: true, recursive: true });
      }
    },
    TIMEOUT_MS,
  );

  test(
    "a scheduler loop forgets the quota preflight an earlier loop noted",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "control-host-quota-"));
      try {
        const statusFile = join(dir, "status.json");
        const marker = `${statusFile}.quota-verified`;
        await writeFile(marker, "noted by an earlier loop");
        await writeFile(`${marker}.off-warned`, "noted by an earlier loop");
        // Nothing answers on either address, so no pass gets as far as its
        // own preflight: only the loop's start can have removed the marker.
        const seen = await runUntil(
          ["scheduler"],
          {
            AWS_REGION: "ap-northeast-1",
            DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
            DOCKER_HOST: `unix://${join(dir, "no-daemon.sock")}`,
            EXECUTION_EGRESS_PROXY_URL: "http://egress-proxy:3128",
            EXECUTION_INSTALLATION_ID: "quota-marker",
            EXECUTION_SLOT_LIMIT: "1",
            S3_BUCKET: "claude-sessions",
            SCHEDULER_STATUS_FILE: statusFile,
            SESSION_COST_LIMIT_USD: "25",
            STORAGE_LIMIT_BYTES: "1073741824",
            WORKER_GATEWAY_URL: "http://api:3000",
            WORKER_IMAGE: "werft-worker:dev",
          },
          "Scheduler pass failed",
        );
        expect(seen).toContain("Scheduler loop started");
        expect(seen).toContain("Scheduler pass failed");
        expect(await Bun.file(marker).exists()).toBe(false);
        expect(await Bun.file(`${marker}.off-warned`).exists()).toBe(false);
      } finally {
        await rm(dir, { force: true, recursive: true });
      }
    },
    TIMEOUT_MS,
  );
});

describe("the api on compose.core.yml's public defaults", () => {
  const { egressAuthorizerToken, appDatabasePassword } =
    COMPOSE_DEFAULT_SECRETS;
  const ownToken = randomBytes(24).toString("hex");
  const ownPassword = randomBytes(16).toString("hex");
  // Nothing answers on the database address: a start past the check waits.
  const api = (token: string, password: string) => ({
    DATABASE_URL: `postgres://werft_app:${password}@127.0.0.1:1/none`,
    PLATFORM_SECRET_KEY: "ab".repeat(32),
    CHECKPOINT_OBJECT_STORE: "disabled",
    EGRESS_AUTHORIZER_TOKEN: token,
  });
  const tokenProblem =
    "EGRESS_AUTHORIZER_TOKEN is the compose file's public default: set a random value of your own (openssl rand -hex 24) for api and egress-proxy";
  const passwordProblem =
    "the database password (DATABASE_URL or PGPASSWORD) is the compose file's public default: set POSTGRES_APP_PASSWORD to a random value of your own (openssl rand -hex 16) and start migrate again, which sets it on the apps' role";

  test("the values refused are every fallback compose.core.yml has for them", async () => {
    const core = await Bun.file(
      join(import.meta.dir, "../../../infra/compose.core.yml"),
    ).text();
    for (const [name, value] of [
      ["EGRESS_AUTHORIZER_TOKEN", egressAuthorizerToken],
      ["POSTGRES_APP_PASSWORD", appDatabasePassword],
    ] as const) {
      const fallbacks = [
        ...core.matchAll(new RegExp(`\\$\\{${name}:-([^}]*)\\}`, "g")),
      ].map((match) => match[1]);
      expect(fallbacks.length, name).toBeGreaterThan(0);
      for (const fallback of fallbacks) expect(fallback, name).toBe(value);
    }
  });

  test(
    "a .env variable reference that expands to empty leaves compose on the default app password, and the api refuses to start on that DATABASE_URL",
    async () => {
      const core = await Bun.file(
        join(import.meta.dir, "../../../infra/compose.core.yml"),
      ).text();
      const template = core.match(
        /^x-app-database-url: &app-database-url (\S+)$/m,
      )?.[1];
      expect(template).toBeDefined();
      // Compose's `${NAME:-fallback}` takes the fallback for an empty value
      // too, which is what `POSTGRES_APP_PASSWORD=${UNSET_NAME}` in .env gives.
      const expanded = (template ?? "")
        .replace(/\$\{POSTGRES_APP_PASSWORD:-([^}]*)\}/, "$1")
        .replace(/\$\{POSTGRES_DB:-([^}]*)\}/, "$1")
        .replace("@postgres:5432", "@127.0.0.1:1");
      expect(expanded).toContain(`:${appDatabasePassword}@`);
      const result = await run(["api"], {
        ...api(ownToken, ownPassword),
        DATABASE_URL: expanded,
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain(passwordProblem);
      expect(`${result.stdout}${result.stderr}`).not.toContain(
        "Waiting for the database",
      );
    },
    TIMEOUT_MS,
  );

  test(
    "a production api refuses to start on either, before it waits for the database, saying what to change and never the value",
    async () => {
      const cases = [
        [api(egressAuthorizerToken, ownPassword), [tokenProblem]],
        [api(ownToken, appDatabasePassword), [passwordProblem]],
        [
          api(egressAuthorizerToken, appDatabasePassword),
          [tokenProblem, passwordProblem],
        ],
      ] as const;
      for (const [env, problems] of cases) {
        const result = await run(["api"], env);
        const output = `${result.stdout}${result.stderr}`;
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain(
          "Refusing to start on a known default secret (a test stack sets INSTALLATION_PROFILE=test instead)",
        );
        for (const problem of problems)
          expect(result.stderr).toContain(problem);
        expect(output).not.toContain("Waiting for the database");
        expect(output).not.toContain(egressAuthorizerToken);
        expect(output).not.toContain(appDatabasePassword);
      }
    },
    TIMEOUT_MS,
  );

  test(
    "a test installation on the defaults, and a production one on values of its own, go on to the database",
    async () => {
      for (const env of [
        {
          ...api(egressAuthorizerToken, appDatabasePassword),
          INSTALLATION_PROFILE: "test",
        },
        api(ownToken, ownPassword),
      ]) {
        const seen = await runUntil(["api"], env, "Waiting for the database");
        expect(seen).toContain("Waiting for the database");
        expect(seen).not.toContain("known default secret");
      }
    },
    TIMEOUT_MS,
  );

  const query = encodeURIComponent(appDatabasePassword);
  const everyByteEncoded = Array.from(
    new TextEncoder().encode(appDatabasePassword),
    (byte) => `%${byte.toString(16).padStart(2, "0")}`,
  ).join("");
  test.each([
    [
      "a password query parameter",
      {
        DATABASE_URL: `postgres://werft_app@127.0.0.1:1/none?password=${query}`,
      },
    ],
    [
      "a URL with no host, the host in a query parameter",
      { DATABASE_URL: `postgres://werft_app:${query}@/none?host=127.0.0.1` },
    ],
    [
      "PGPASSWORD under a URL with no password",
      {
        DATABASE_URL: "postgres://werft_app@127.0.0.1:1/none",
        PGPASSWORD: appDatabasePassword,
      },
    ],
    [
      "a percent-encoded password",
      {
        DATABASE_URL: `postgres://werft_app:${everyByteEncoded}@127.0.0.1:1/none`,
      },
    ],
  ])(
    "a production api refuses the default password given as %s, read as pg reads it",
    (_, database) => {
      expect(() =>
        apiInstallationProfile({ ...api(ownToken, ownPassword), ...database }),
      ).toThrow(passwordProblem);
    },
  );
});
