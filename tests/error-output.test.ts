import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";
import { typescriptFiles } from "./typescript-files.ts";

// What a program says of its own failure leaves it through the log's masking:
// one log line for what nothing caught, and a masked sentence for a person.

const ROOT = join(import.meta.dir, "..");

/** The programs no `import.meta.main` marks: they are run, never imported. */
const RUN_ONLY = [
  "apps/control-host/src/main.ts",
  "apps/control-host/src/wiring/skill-gate-process.ts",
  "packages/adapters/runtimes/claude/src/image-verify.ts",
];

/** Each names the process and logs what it does not catch. */
const STARTS =
  /\b(?:startProcess|startMigrateStep|logUncaught|runIoCommand|runParsedDatabaseCommand|exitWithJob)\(/;

/** Programs an installation does not run. */
const NOT_INSTALLED: Readonly<Record<string, string>> = {
  "packages/adapters/execution/kubernetes/src/docker-pod-shape.ts":
    "prints a manifest for the deploy checks",
  "packages/adapters/runtimes/claude/src/image-verify.ts":
    "looks for the engine while the worker's image is built",
};

/** The files that write to stderr themselves, and why that is masked. */
const WRITES_STDERR: Readonly<Record<string, string>> = {
  "apps/control-host/src/cli/admin.ts":
    "the audit record, masked, when the container's log cannot be written",
  "apps/egress-proxy/src/healthcheck.ts": "its verdict, through shownText",
  "apps/egress-proxy/src/logger.ts": "the proxy's log line",
  "apps/worker/src/conversation/main.ts": "the conversation runtime's log line",
  "apps/worker/src/main.ts": "the worker's log line",
  "packages/adapters/execution/kubernetes/src/docker-pod-shape.ts":
    "a fixed usage sentence",
  "packages/observability/src/index.ts": "the log line and printError",
  "packages/system/src/git-process.ts":
    "a fixed sentence, on a developer's machine alone",
};

const sources = new Map(
  (
    await Promise.all(
      [
        "apps/control-host/src",
        "apps/egress-proxy/src",
        "apps/worker/src",
        ...[
          "adapters",
          "contracts",
          "db",
          "observability",
          "platform",
          "runtime-core",
          "storage",
          "system",
        ].map((name) => `packages/${name}`),
      ].map((folder) =>
        typescriptFiles(
          join(ROOT, folder),
          (name) => !/\.test\.tsx?$/.test(name),
        ),
      ),
    )
  )
    .flat()
    .map((path) => relative(ROOT, path))
    .filter(
      (path) =>
        !/(^|\/)(node_modules|scripts|testing|test-support)\//.test(path) &&
        !/\/testing\.ts$/.test(path),
    )
    .map((path) => [path, readFileSync(join(ROOT, path), "utf8")] as const),
);

describe("every program", () => {
  const programs = [...sources].filter(
    ([path, source]) =>
      RUN_ONLY.includes(path) || /\bif \(import\.meta\.main\b/.test(source),
  );

  test("logs what it does not catch", () => {
    expect(programs.length).toBeGreaterThan(20);
    expect(
      programs
        .filter(([, source]) => !STARTS.test(source))
        .map(([path]) => path)
        .sort(),
    ).toEqual(Object.keys(NOT_INSTALLED).sort());
  });

  test("writes to stderr through the masked ways alone", () => {
    expect(
      [...sources]
        .filter(([, source]) =>
          /\bconsole\s*\.\s*(?:error|warn)\b|\bprocess\.stderr\.write\b|\bBun\.stderr\b/.test(
            source,
          ),
        )
        .map(([path]) => path)
        .sort(),
    ).toEqual(Object.keys(WRITES_STDERR).sort());
  });
});

const [fake] = fakeSecrets();
const planted = fake?.value ?? "";

async function run(command: readonly string[], env: Record<string, string>) {
  const child = Bun.spawn([process.execPath, ...command], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      LOG_FORMAT: "json",
      ...env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exit, stdout, lines: stderr.trimEnd().split("\n") };
}

describe("a program that fails as it starts leaves one masked log line", () => {
  const scheduler = ["run", "apps/control-host/src/main.ts", "scheduler"];
  test.each([
    [
      "the scheduler's loop",
      scheduler,
      { LOG_LEVEL: planted },
      "werft-scheduler",
    ],
    [
      "one pass",
      [...scheduler, "--once"],
      { WORKER_IMAGE: planted },
      "werft-scheduler",
    ],
    [
      "the egress proxy",
      ["run", "apps/egress-proxy/src/main.ts"],
      { LOG_LEVEL: planted },
      "werft-egress-proxy",
    ],
    [
      "the session worker",
      ["run", "apps/worker/src/main.ts"],
      { WORKER_GATEWAY_URL: planted },
      "werft-worker",
    ],
    [
      "the conversation runtime",
      ["run", "apps/worker/src/conversation/main.ts"],
      {},
      "werft-conversation-runtime",
    ],
    [
      "the migration",
      ["run", "packages/db/src/migrate.ts"],
      {},
      "werft-migrate",
    ],
    [
      "the apps' role",
      ["run", "packages/db/src/app-role.ts"],
      { DATABASE_URL: planted, POSTGRES_APP_PASSWORD: planted },
      "werft-migrate",
    ],
    [
      "the audit export key",
      ["run", "packages/db/src/sessions/audit-export-key.ts"],
      {},
      "werft-migrate",
    ],
    [
      "a command",
      ["run", "apps/control-host/src/cli/forget-lost-checkpoints.ts"],
      { CHECKPOINT_OBJECT_STORE: "disabled" },
      "werft-cli",
    ],
  ] as const)(
    "%s",
    async (_, command, env, service) => {
      const { exit, stdout, lines: stderr } = await run(command, env);
      expect(exit).toBe(1);
      const lines = [...stdout.split("\n"), ...stderr].filter(Boolean);
      // First, as the next ones print the lines when they fail.
      expect(lines.join("\n").includes(planted)).toBe(false);
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0] ?? "")).toMatchObject({
        level: "error",
        service,
        event: expect.stringMatching(/^process\.|\.exited$/),
        error: { kind: expect.any(String), message: expect.any(String) },
      });
    },
    60_000,
  );
});

test("the worker's hides what the process was given, which no shape tells", async () => {
  const given = `plain${crypto.randomUUID().replaceAll("-", "")}`;
  const { lines } = await run(["run", "apps/worker/src/main.ts"], {
    WORKER_GATEWAY_URL: "http://127.0.0.1:1",
    WORKER_EGRESS_CREDENTIAL_URL: given,
    WORKER_BOOTSTRAP_NONCE: given,
  });
  expect(JSON.parse(lines[0] ?? "").error.message).toBe(
    "WORKER_EGRESS_CREDENTIAL_URL [REDACTED] is not a URL",
  );
});

describe("what nothing caught ends the process with code 1, after one masked line", () => {
  const STARTED: Readonly<Record<string, string>> = {
    "a program": `(await import("@werft-ai/observability"))
      .startProcess({ service: "werft-api" });`,
    "the egress proxy": `const { logUncaught } = await import("@werft-ai/system/log-record");
      const { proxyStderrLogger } = await import("./apps/egress-proxy/src/logger.ts");
      logUncaught(proxyStderrLogger(process.env).error);`,
    "a worker that has a session": `const { startProcess } = await import("@werft-ai/observability");
      const { uncaughtLog } = await import("./apps/worker/src/main.ts");
      const { SecretScrubber } = await import("./apps/worker/src/secret-scrubber.ts");
      const { loggedAs } = await import("./apps/worker/src/message-of.ts");
      // A sentence of the worker's own is the one its last line has.
      globalThis.said = (error) => loggedAs(error, error.message);
      const secrets = new SecretScrubber([process.env.HELD]);
      startProcess({ service: "werft-worker" }, uncaughtLog(process.env, () => ({ secrets })));`,
  };
  const FAILS = {
    "process.uncaught": "setTimeout(() => { throw failure; }, 1);",
    "process.unhandled_rejection": "void Promise.reject(failure);",
  };
  const cases = Object.keys(STARTED).flatMap((who) =>
    (Object.keys(FAILS) as (keyof typeof FAILS)[]).map(
      (event) => [who, event] as const,
    ),
  );

  test.each(cases)("%s: %s", async (who, event) => {
    // Shaped like nothing: only the worker, which holds it, can tell.
    const held = `plain${crypto.randomUUID().replaceAll("-", "")}`;
    const { exit, stdout, lines } = await run(
      [
        "-e",
        `${STARTED[who]}
         const failure = new Error("refused " + (process.env.HELD ?? "Bearer abc123"));
         globalThis.said?.(failure);
         ${FAILS[event]}
         await Bun.sleep(2_000);
         console.log("went on");`,
      ],
      who.startsWith("a worker") ? { HELD: held } : {},
    );
    expect({ exit, stdout }).toEqual({ exit: 1, stdout: "" });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      level: "error",
      event,
      error: {
        message: expect.stringMatching(/^refused (Bearer )?\[REDACTED\]$/),
      },
    });
  });

  test("inside a request, on a long line, and with a name or a text that is none", async () => {
    const start = STARTED["a program"];
    const failed = async (script: string) => {
      const { exit, lines } = await run(["-e", `${start}\n${script}`], {});
      expect([exit, lines.length]).toEqual([1, 1]);
      return JSON.parse(lines[0] ?? "").error;
    };
    const [inRequest, long, unnamed, unreadable] = await Promise.all([
      failed(
        `await import(${JSON.stringify(join(import.meta.dir, "support/failing-request.ts"))});`,
      ),
      failed(`throw new Error("x ".repeat(200_000));`),
      failed(`throw Object.assign(new Error("said"), { name: undefined });`),
      failed(`throw Object.defineProperty(new Error(), "message", {
          get() { throw new Error("no"); },
        });`),
    ]);
    expect(inRequest.message).toBe("in a request");
    expect(long.message).toHaveLength(400_000);
    expect(unnamed.message).toBe("said");
    expect(unreadable.message).toBe("What was thrown cannot be read");
  });

  test("also when the line cannot be written", async () => {
    const { exit, stdout } = await run(
      [
        "-e",
        `const { logUncaught } = await import("@werft-ai/system/log-record");
         logUncaught(() => { throw new Error("closed"); });
         void Promise.reject(new Error("first"));
         await Bun.sleep(2_000);
         console.log("went on");`,
      ],
      {},
    );
    expect({ exit, stdout }).toEqual({ exit: 1, stdout: "" });
  });
});

test("a command run at a terminal's asking shows the same failure for a person to read", async () => {
  const { exit, lines } = await run(["run", "packages/db/src/migrate.ts"], {
    LOG_FORMAT: "text",
  });
  expect(exit).toBe(1);
  expect(lines[0]).toEndWith("ERROR werft-migrate process.uncaught");
  expect(lines.at(-1)).toContain("DATABASE_URL is required");
});
