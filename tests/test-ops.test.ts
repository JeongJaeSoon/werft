import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PutBucketEncryptionCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { COMPOSE_DEFAULT_OWNER_PASSWORD } from "@werft-ai/db/migrate";
import {
  MIGRATIONS_FOLDER,
  type MigrationEntry,
  readBaseline,
  readMigrations,
} from "@werft-ai/db/migration-journal";
import { manifestRefFor } from "@werft-ai/platform";
import {
  CLAUDE_RUNTIME_FINGERPRINT,
  ClaudeSessionStore,
  claudeCheckpointCodec,
} from "@werft-ai/runtime-claude";
import type { CheckpointManifest, ObjectRef } from "@werft-ai/runtime-core";
import {
  bucketHoldsObjectVersion,
  createCheckpointObjectStore,
} from "@werft-ai/storage";
import {
  createMemoryCheckpointObjectStore,
  localstackEnabled,
  testDatabaseUrl,
  withLocalstackBucket,
  withTempDatabase,
} from "@werft-ai/testkit";
import { createGitBundle } from "@werft-ai/testkit/git-bundle";
import { Pool } from "pg";
import { checkpointStorageConfigFromEnv } from "../apps/control-host/src/api/checkpoints.ts";
import { refsOf } from "../scripts/lib/checkpoint-pins.ts";
import { databaseTakesPassword } from "../scripts/lib/database-login.ts";
import {
  checkRender,
  fetchReleaseManifest,
  type ObjectStoreMode,
  probeRoundTrip,
  probeStore,
  type RenderedModel,
  releaseRuntime,
  renderRefusal,
  settingsDigest,
} from "../scripts/lib/test-ops.ts";
import {
  COMPOSE_RENDER_TIMEOUT_MS,
  layeredServices,
  servicesOf,
  TEST_OPS_LAYERS,
  TEST_OPS_STORE_LAYERS,
} from "./compose-layers.ts";

/**
 * scripts/test-ops.sh without a daemon: its argument and settings
 * refusals, and the checks of scripts/lib/test-ops.ts it runs against files
 * and services — the rendered installation and the bucket round trip. The
 * pure decisions (release manifest, upgrade gate, upgrade impact) are
 * tests/test-ops.decisions.test.ts's. Deploying, upgrading, backing up and
 * reseeding a running installation need a host with Docker.
 */

// A case runs up to four commands of the script, over a second each on a busy
// machine. CI gives every test this long; here it covers a local run too.
setDefaultTimeout(15_000);

const repoRoot = join(import.meta.dir, "..");
const script = join(repoRoot, "scripts/test-ops.sh");
const EXAMPLE_MANIFEST = join(repoRoot, "infra/test-ops.release.example.json");
const BASELINE = readBaseline(MIGRATIONS_FOLDER);
// The database's record as psql prints it.
const appliedRows = (migrations: readonly MigrationEntry[]) =>
  migrations.map(({ hash, when }) => `${hash} ${when}\n`).join("");

async function run(args: string[], env: Record<string, string>) {
  const handle = Bun.spawn(["bash", script, ...args], {
    cwd: repoRoot,
    env: { ...process.env, ...env },
    stderr: "pipe",
    stdout: "pipe",
  });
  const [exitCode, stderr, stdout] = await Promise.all([
    handle.exited,
    new Response(handle.stderr).text(),
    new Response(handle.stdout).text(),
  ]);
  return { exitCode, stderr, stdout };
}

// A folder for one case: the stub directory, the settings and the state.
async function sandbox() {
  const dir = await mkdtemp(join(tmpdir(), "test-ops-"));
  const calls = join(dir, "docker-calls");
  await mkdir(join(dir, "bin"));
  // Any docker call is recorded and fails: none of these cases may reach it.
  await writeFile(
    join(dir, "bin", "docker"),
    `#!/bin/sh\necho "$*" >> "${calls}"\nexit 1\n`,
    { mode: 0o755 },
  );
  await writeFile(join(dir, "settings"), "EXECUTION_INSTALLATION_ID=t\n", {
    mode: 0o600,
  });
  const env: Record<string, string> = {
    PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`,
    TEST_OPS_ENV_FILE: join(dir, "settings"),
    TEST_OPS_STATE_DIR: join(dir, "state"),
  };
  return { dir, env, calls };
}

/** What migrate's log holds after the seed took the document, or did not. */
const SEEDED =
  "seeded from the settings document /settings/installation.json (SETTINGS_DOCUMENT); from here on settings are changed in the console";
const NOT_SEEDED =
  "note: the settings document /settings/installation.json (SETTINGS_DOCUMENT) not imported: the installation already holds settings";

describe("scripts/test-ops.sh", () => {
  let dir: string;
  let env: Record<string, string>;
  let calls: string;

  beforeEach(async () => {
    ({ dir, env, calls } = await sandbox());
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  const dockerCalls = () => readFile(calls, "utf8").catch(() => "");

  test("the side-by-side cases use no matcher that runs the event loop", async () => {
    const source = await readFile(import.meta.path, "utf8");
    const block = source
      .split("\n  describe.concurrent(")[1]
      ?.split("\n  });\n")[0];
    expect(block).toContain("run again after a stop");
    expect(block).not.toMatch(/\)\s*\.(rejects|resolves)\b/);
  });

  test("parses as bash", () => {
    expect(Bun.spawnSync(["bash", "-n", script]).exitCode).toBe(0);
  });

  test.each([
    [[]],
    [["launch"]],
    [["deploy"]],
    [["deploy", "a.json", "b.json"]],
    [["upgrade"]],
    [["upgrade", "a.json", "--approve"]],
    [["upgrade", "a.json", "--approve-sessions"]],
    [["status", "extra"]],
    [["start", "release.json"]],
    [["stop", "-v"]],
    [["backup", "--now"]],
    [["backup", "--stop", "--now"]],
    [["backup", "--before-rollback"]],
    [["setup-link"]],
    [["setup-link", "--email", "owner@example.com"]],
    [["setup-link", "--out", "owner-link.json"]],
    [["setup-link", "--email", "owner@example.com", "--out"]],
    [["setup-link", "--email", "owner@example.com", "--out", "f", "x"]],
    [["reseed"]],
    [["reseed", "backups/b", "backups/c"]],
    [["repin-moved-calls", "backups/b", "backups/c"]],
    [["upgrade", "a.json", "--approve-lost-files"]],
    [["reset"]],
    [["reset", "--force"]],
    [["restore-drill", "--bucket", "drill"]],
    [["restore-drill", "backups/b", "--bucket", "drill", "--port-base", "x"]],
    [["restore-drill", "backups/b", "backups/c", "--bucket", "drill"]],
    [["init-config"]],
    [["init-config", "--console-origin"]],
    [["init-config", "--api-port", "3100"]],
    [
      [
        "init-config",
        "--console-origin",
        "https://werft.example.com",
        "--force",
        "x",
      ],
    ],
  ])("refuses %j with usage, touching nothing", async (args) => {
    const result = await run(args, env);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("scripts/test-ops.sh preflight");
    expect(await dockerCalls()).toBe("");
  });

  describe("init-config", () => {
    const ORIGIN = "https://werft.example.com";
    const SECRETS = [
      "POSTGRES_PASSWORD",
      "POSTGRES_APP_PASSWORD",
      "EGRESS_AUTHORIZER_TOKEN",
      "PLATFORM_SECRET_KEY",
    ] as const;
    const target = () => join(dir, "init");
    const initEnv = (extra: Record<string, string> = {}) => ({
      ...env,
      TEST_OPS_ENV_FILE: target(),
      AWS_ACCESS_KEY_ID: "",
      AWS_SECRET_ACCESS_KEY: "",
      ...extra,
    });
    const settingsOf = async (file: string) =>
      Object.fromEntries(
        (await readFile(file, "utf8"))
          .split("\n")
          .filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line))
          .map((line) => [
            line.slice(0, line.indexOf("=")),
            line.slice(line.indexOf("=") + 1),
          ]),
      ) as Record<string, string | undefined>;
    const exists = (file: string) =>
      stat(file).then(
        () => true,
        () => false,
      );

    test("writes a new 0600 file with random secrets and prints none", async () => {
      const result = await run(
        [
          "init-config",
          "--console-origin",
          ORIGIN,
          "--api-port",
          "3100",
          "--postgres-port",
          "15432",
          "--localstack-port",
          "14566",
        ],
        initEnv(),
      );
      expect(result.exitCode).toBe(0);
      expect((await stat(target())).mode & 0o777).toBe(0o600);
      const settings = await settingsOf(target());
      expect(settings.POSTGRES_PASSWORD).toMatch(/^[0-9a-f]{32}$/);
      expect(settings.POSTGRES_APP_PASSWORD).toMatch(/^[0-9a-f]{32}$/);
      expect(settings.POSTGRES_APP_PASSWORD).not.toBe(
        settings.POSTGRES_PASSWORD,
      );
      expect(settings.EGRESS_AUTHORIZER_TOKEN).toMatch(/^[0-9a-f]{48}$/);
      expect(settings.PLATFORM_SECRET_KEY).toMatch(/^[0-9a-f]{64}$/);
      for (const name of SECRETS) {
        expect(result.stderr).not.toContain(settings[name] ?? "-");
        expect(result.stdout).not.toContain(settings[name] ?? "-");
      }
      expect(settings).toMatchObject({
        CONSOLE_ORIGIN: ORIGIN,
        EXECUTION_INSTALLATION_ID: "test-ops",
        PLATFORM_SETTINGS_DOCUMENT: "/etc/werft/settings.json",
        TEST_OPS_API_PORT: "3100",
        TEST_OPS_LOCALSTACK_PORT: "14566",
        TEST_OPS_POSTGRES_PORT: "15432",
      });
      expect(settings.AWS_ACCESS_KEY_ID).toBeUndefined();
      expect(settings.BOOTSTRAP_TOKEN).toBeUndefined();
      // The proxy is handed no list: its routes open by their grants.
      expect(settings.EGRESS_CREDENTIAL_ALLOWLIST).toBeUndefined();
      expect(settings.EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST).toBeUndefined();
      // No temporary file is left beside it.
      expect(
        (await readdir(dir)).filter((name) => name.startsWith(".")),
      ).toEqual([]);

      const second = join(dir, "init-second");
      expect(
        (
          await run(
            ["init-config", "--console-origin", ORIGIN],
            initEnv({ TEST_OPS_ENV_FILE: second }),
          )
        ).exitCode,
      ).toBe(0);
      const other = await settingsOf(second);
      for (const name of SECRETS) expect(other[name]).not.toBe(settings[name]);
      expect(other.TEST_OPS_API_PORT).toBeUndefined();
      expect(await dockerCalls()).toBe("");
    });

    test("never replaces a file that is there", async () => {
      const result = await run(
        ["init-config", "--console-origin", ORIGIN],
        initEnv({ TEST_OPS_ENV_FILE: join(dir, "settings") }),
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("is never replaced");
      expect(await readFile(join(dir, "settings"), "utf8")).toBe(
        "EXECUTION_INSTALLATION_ID=t\n",
      );
    });

    test("refuses a directory it cannot write, naming the command that fixes it", async () => {
      // root writes anywhere.
      if (process.getuid?.() === 0) return;
      await mkdir(join(dir, "closed"), { mode: 0o500 });
      const result = await run(
        ["init-config", "--console-origin", ORIGIN],
        initEnv({ TEST_OPS_ENV_FILE: join(dir, "closed", "settings") }),
      );
      await chmod(join(dir, "closed"), 0o700);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('sudo install -d -m 755 -o "$USER"');
      expect(await exists(join(dir, "closed", "settings"))).toBe(false);
    });

    test("leaves nothing inside a directory that appears at the path meanwhile", async () => {
      // ln finds a directory where init-config found nothing.
      await writeFile(
        join(dir, "bin", "ln"),
        `#!/bin/sh\nmkdir "$2"\nexec /bin/ln "$@"\n`,
        { mode: 0o755 },
      );
      const result = await run(
        ["init-config", "--console-origin", ORIGIN],
        initEnv(),
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("appeared meanwhile");
      expect(await readdir(target())).toEqual([]);
      expect(
        (await readdir(dir)).filter((name) => name.startsWith(".")),
      ).toEqual([]);
    });

    /** init-config's temporary files, by size. */
    const temporary = async () =>
      Promise.all(
        (await readdir(dir))
          .filter((name) => name.startsWith(".test-ops-init"))
          .map(async (name) => (await stat(join(dir, name))).size),
      );
    /** Sends SIGTERM once the temporary files are as `ready` asks. */
    const stopWhen = async (ready: (sizes: number[]) => boolean) => {
      const handle = Bun.spawn(
        ["bash", script, "init-config", "--console-origin", ORIGIN],
        { cwd: repoRoot, env: { ...process.env, ...initEnv() } },
      );
      for (let i = 0; i < 1_000 && !ready(await temporary()); i++)
        await Bun.sleep(5);
      expect(ready(await temporary())).toBe(true);
      handle.kill("SIGTERM");
      return handle.exited;
    };

    test("leaves no file when it is stopped while mktemp makes it", async () => {
      await writeFile(
        join(dir, "bin", "mktemp"),
        '#!/bin/sh\n/usr/bin/mktemp "$@"\nsleep 1\n',
        { mode: 0o755 },
      );
      expect(await stopWhen((sizes) => sizes.length === 1)).toBe(143);
      expect(await temporary()).toEqual([]);
      expect(await exists(target())).toBe(false);
    });

    test("removes its copy of the secrets when it is stopped", async () => {
      // awk writes the secrets and is still at it when the signal comes;
      // bash takes the trap once it returns.
      await writeFile(
        join(dir, "bin", "awk"),
        "#!/bin/sh\necho POSTGRES_PASSWORD=x\nsleep 2\n",
        { mode: 0o755 },
      );
      expect(await stopWhen(([size = 0]) => size > 0)).toBe(143);
      expect(await temporary()).toEqual([]);
      expect(await exists(target())).toBe(false);
    });

    test.each([
      "http://127.0.0.1:8443",
      "http://localhost:8443",
      "http://[::1]:8443",
      "https://console.example.com:8443",
    ])("takes %s as the console origin", async (origin) => {
      const result = await run(
        ["init-config", "--console-origin", origin],
        initEnv(),
      );
      expect(result.exitCode).toBe(0);
      expect((await settingsOf(target())).CONSOLE_ORIGIN).toBe(origin);
    });

    test.each([
      [["--console-origin", "http://werft.example.com"]],
      [["--console-origin", "https://werft.example.com/"]],
      [["--console-origin", "https://werft.example.com/console"]],
      [["--console-origin", "werft.example.com"]],
      [["--console-origin", "https://werft.example.com:0"]],
      [["--console-origin", "https://werft.example.com:65536"]],
      [["--console-origin", ORIGIN, "--api-port", "0"]],
      [["--console-origin", ORIGIN, "--postgres-port", "05432"]],
      [["--console-origin", ORIGIN, "--installation-id", "local"]],
      [["--console-origin", ORIGIN, "--installation-id", "a b"]],
      [["--console-origin", ORIGIN, "--settings-document", "settings.json"]],
      [["--console-origin", ORIGIN, "--s3-bucket", "ops-bucket"]],
    ])("refuses %j, writing nothing", async (args) => {
      const result = await run(["init-config", ...args], initEnv());
      expect(result.exitCode).toBe(1);
      expect(await exists(target())).toBe(false);
      expect(await readdir(dir)).not.toContain("init");
    });

    describe("on s3", () => {
      const S3 = [
        "init-config",
        "--console-origin",
        ORIGIN,
        "--aws-region",
        "ap-northeast-1",
        "--s3-bucket",
      ];
      // Placeholders, not keys.
      const keyId = "IDPLACEHOLDER0000000";
      const key = "placeholder/secret+value=".repeat(2);

      test("takes the API's key from the environment alone", async () => {
        const refused = await run(
          [...S3, "ops-bucket"],
          initEnv({ TEST_OPS_OBJECT_STORE: "s3" }),
        );
        expect(refused.exitCode).toBe(1);
        expect(refused.stderr).toContain(
          "AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY",
        );
        expect(await exists(target())).toBe(false);

        const result = await run(
          [...S3, "ops-bucket"],
          initEnv({
            AWS_ACCESS_KEY_ID: keyId,
            AWS_SECRET_ACCESS_KEY: key,
            TEST_OPS_OBJECT_STORE: "s3",
          }),
        );
        expect(result.exitCode).toBe(0);
        expect(result.stderr).not.toContain(key);
        expect(result.stderr).not.toContain(keyId);
        expect(await settingsOf(target())).toMatchObject({
          AWS_ACCESS_KEY_ID: keyId,
          AWS_REGION: "ap-northeast-1",
          AWS_SECRET_ACCESS_KEY: key,
          S3_BUCKET: "ops-bucket",
        });
      });

      test("writes a dotted bucket as given, and no list for the proxy", async () => {
        const result = await run(
          [...S3, "ops.bucket"],
          initEnv({
            AWS_ACCESS_KEY_ID: keyId,
            AWS_SECRET_ACCESS_KEY: key,
            TEST_OPS_OBJECT_STORE: "s3",
          }),
        );
        expect(result.exitCode).toBe(0);
        const settings = await settingsOf(target());
        expect(settings.S3_BUCKET).toBe("ops.bucket");
        expect(settings.EGRESS_CREDENTIAL_ALLOWLIST).toBeUndefined();
        expect(settings.EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST).toBeUndefined();
      });

      test("refuses a key with characters an AWS key has not", async () => {
        const result = await run(
          [...S3, "ops-bucket"],
          initEnv({
            AWS_ACCESS_KEY_ID: keyId,
            AWS_SECRET_ACCESS_KEY: "has space$",
            TEST_OPS_OBJECT_STORE: "s3",
          }),
        );
        expect(result.exitCode).toBe(1);
        expect(result.stderr).not.toContain("has space");
        expect(await exists(target())).toBe(false);
      });
    });
  });

  test("setup-link never replaces a file the operator has, touching nothing", async () => {
    const out = join(dir, "owner-link.json");
    await writeFile(out, "keep");
    const result = await run(
      ["setup-link", "--email", "owner@example.com", "--out", out],
      env,
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`setup-link: ${out} exists`);
    expect(await readFile(out, "utf8")).toBe("keep");
    expect(await dockerCalls()).toBe("");
  });

  test("refuses the local stack's project name", async () => {
    const result = await run(["status"], {
      ...env,
      TEST_OPS_PROJECT: "werft",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("is the local stack's project");
    expect(await dockerCalls()).toBe("");
  });

  test("needs its env file", async () => {
    const result = await run(["status"], {
      ...env,
      TEST_OPS_ENV_FILE: join(dir, "missing"),
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      `env file ${join(dir, "missing")} not found`,
    );
    expect(await dockerCalls()).toBe("");
  });

  test.each([0o640, 0o604, 0o620])(
    "refuses an env file with mode %o",
    async (mode) => {
      await chmod(join(dir, "settings"), mode);
      const result = await run(["status"], env);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("open to group or others; chmod 600 it");
      expect(await dockerCalls()).toBe("");
    },
  );

  test("hands the env file to compose and never sources it", async () => {
    const source = await readFile(script, "utf8");
    expect(source).toContain('--env-file "$ENV_FILE"');
    expect(source).not.toMatch(/^\s*(source|\.)\s+"?\$\{?ENV_FILE/m);
  });

  test("refuses a manifest naming an image by tag", async () => {
    const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
    manifest.images.worker = "ghcr.io/jeongjaesoon/werft-worker:v1";
    await writeFile(join(dir, "release.json"), JSON.stringify(manifest));
    const result = await run(["preflight", join(dir, "release.json")], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "images.worker must be <name>@sha256:<64 hex>",
    );
    expect(await dockerCalls()).toBe("");
  });

  test("preflight refuses a checkout that is not the manifest's source commit", async () => {
    const result = await run(["preflight", EXAMPLE_MANIFEST], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "the manifest's source_commit is 0123456789abcdef0123456789abcdef01234567; check that commit out first",
    );
    expect(await dockerCalls()).toBe("");
  });

  test("preflight refuses a Docker Engine older than 28", async () => {
    const head = Bun.spawnSync(["git", "-C", repoRoot, "rev-parse", "HEAD"])
      .stdout.toString()
      .trim();
    const dirty = Bun.spawnSync([
      "git",
      "-C",
      repoRoot,
      "status",
      "--porcelain",
      "--untracked-files=no",
    ]).stdout.toString();
    // The checkout check comes first; a working tree with edits stops there.
    if (dirty !== "") return;
    const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
    manifest.source_commit = head;
    await writeFile(join(dir, "release.json"), JSON.stringify(manifest));
    await writeFile(
      join(dir, "bin", "docker"),
      `#!/bin/sh\necho "$*" >> "${calls}"\n[ "$1" = version ] && { echo 27.5.1; exit 0; }\nexit 1\n`,
      { mode: 0o755 },
    );
    const result = await run(["preflight", join(dir, "release.json")], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Docker Engine 27.5.1 is too old");
  });

  describe("preflight and the modes of what the containers mount", () => {
    // The checkout check comes first; a working tree with edits stops there.
    const dirty =
      Bun.spawnSync([
        "git",
        "-C",
        repoRoot,
        "status",
        "--porcelain",
        "--untracked-files=no",
      ]).stdout.toString() !== "";
    const me = process.getuid?.() ?? 0;
    const cleanTest = test.skipIf(dirty);
    // root walks any directory.
    const unprivilegedTest = test.skipIf(dirty || me === 0);
    // A uid that owns nothing here and is none of the ones the script knows.
    const other = me + 1;
    const refusal = "path(s) the containers mount cannot be read by the user";

    async function file(name: string, mode: number) {
      const path = join(dir, name);
      await writeFile(path, "x\n");
      await chmod(path, mode);
      return path;
    }

    async function directory(name: string, mode: number) {
      const path = join(dir, name);
      await mkdir(path);
      await chmod(path, mode);
      return path;
    }

    // A daemon new enough, and a render of these services and bind sources.
    // `volume` is the daemon's answer to the quota probe's volume calls.
    async function preflightWith(
      services: Record<
        string,
        {
          binds: string[];
          environment?: Record<string, string>;
          groupAdd?: number[];
          image?: string;
          user?: string;
        }
      >,
      volume = "exit 0",
    ) {
      const head = Bun.spawnSync(["git", "-C", repoRoot, "rev-parse", "HEAD"])
        .stdout.toString()
        .trim();
      const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
      manifest.source_commit = head;
      await writeFile(join(dir, "release.json"), JSON.stringify(manifest));
      const rendered = Object.fromEntries(
        Object.entries(services).map(
          ([name, { binds, environment, groupAdd, image, user }]) => [
            name,
            {
              ...(environment ? { environment } : {}),
              ...(groupAdd ? { group_add: groupAdd } : {}),
              ...(image ? { image } : {}),
              ...(user ? { user } : {}),
              volumes: [
                { source: "data", target: "/data", type: "volume" },
                ...binds.map((source, i) => ({
                  source,
                  target: `/mount/${i}`,
                  type: "bind",
                })),
              ],
            },
          ],
        ),
      );
      await writeFile(
        join(dir, "render.json"),
        JSON.stringify({ services: rendered }),
      );
      await writeFile(
        join(dir, "bin", "docker"),
        [
          "#!/bin/sh",
          `echo "$*" >> "${calls}"`,
          '[ "$1" = version ] && { echo 29.0.0; exit 0; }',
          '[ "$1 $2" = "compose version" ] && { echo 2.30.0; exit 0; }',
          `[ "$1" = volume ] && { ${volume}; }`,
          `case " $* " in *" config --format json "*) cat "${join(dir, "render.json")}"; exit 0;; esac`,
          "exit 1",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      return run(["preflight", join(dir, "release.json")], env);
    }

    // Past this check, preflight asks the daemon about LocalStack, which the
    // fake docker refuses.
    const passed = "cannot tell whether LocalStack runs";

    cleanTest(
      "refuses what a checkout made under umask 077 holds",
      async () => {
        const sql = await file("0000_m0.sql", 0o600);
        const settings = await file("installation.json", 0o600);
        const unknown = await file("other.conf", 0o640);
        // In the file's group, so its group bits decide, not the others'.
        const grouped = await file("grouped.conf", 0o604);
        const { gid } = await stat(grouped);
        const result = await preflightWith({
          migrate: { binds: [settings], user: `${other}:${other}` },
          postgres: { binds: [sql], image: "postgres:16" },
          slack: {
            binds: [grouped],
            groupAdd: [gid],
            user: `${other}:${other}`,
          },
          tool: { binds: [unknown], image: "example/tool:1" },
        });
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(`  ${sql} (postgres, uid 999)\n`);
        expect(result.stderr).toContain(
          `  ${settings} (migrate, uid ${other})\n`,
        );
        expect(result.stderr).toContain(`  ${grouped} (slack, uid ${other})\n`);
        expect(result.stderr).toContain(`  ${unknown} (tool, uid unknown)\n`);
        expect(result.stderr).toContain(`4 ${refusal}`);
        expect(result.stderr).not.toContain(passed);
      },
    );

    cleanTest(
      "passes a file its reader owns or shares a group with",
      async () => {
        const owned = await file("installation.json", 0o600);
        const shared = await file("shared.conf", 0o640);
        const added = await file("added.conf", 0o640);
        // A new file's group is its directory's on BSD, the creator's on Linux.
        const { gid } = await stat(shared);
        const result = await preflightWith({
          api: { binds: [shared], user: `${other}:${gid}` },
          migrate: { binds: [owned], user: `${me}:${other}` },
          slack: {
            binds: [added],
            groupAdd: [gid],
            user: `${other}:${other}`,
          },
        });
        expect(result.stderr).not.toContain(refusal);
        expect(result.stderr).toContain(passed);
      },
    );

    cleanTest("passes root readers", async () => {
      const script = await file("10-create-resources.sh", 0o700);
      const owned = await file("only-root.conf", 0o600);
      const result = await preflightWith({
        localstack: {
          binds: [script],
          image: "localstack/localstack:3",
        },
        scheduler: { binds: [owned], user: "0:0" },
      });
      expect(result.stderr).not.toContain(refusal);
      expect(result.stderr).toContain(passed);
    });

    // The legacy import skipped dot entries, so the check once did too.
    cleanTest("checks dot entries like any other", async () => {
      const mounted = await directory("mounted", 0o755);
      const hidden = await file(join("mounted", ".hidden"), 0o600);
      const result = await preflightWith({
        migrate: { binds: [mounted], user: `${other}:${other}` },
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`  ${hidden} (migrate, uid ${other})\n`);
      expect(result.stderr).toContain(`1 ${refusal}`);
    });

    cleanTest("refuses a directory its reader cannot search", async () => {
      const mounted = await directory("mounted", 0o700);
      const result = await preflightWith({
        migrate: { binds: [mounted], user: `${other}:${other}` },
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`  ${mounted} (migrate, uid ${other})\n`);
      expect(result.stderr).toContain(`1 ${refusal}`);
    });

    cleanTest("keeps a source with a newline in its name whole", async () => {
      const odd = await file("settings\nnext.json", 0o600);
      const result = await preflightWith({
        migrate: { binds: [odd], user: `${other}:${other}` },
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`  ${odd} (migrate, uid ${other})\n`);
      expect(result.stderr).toContain(`1 ${refusal}`);
    });

    unprivilegedTest("stops when it cannot walk a source", async () => {
      const mounted = await directory("mounted", 0o755);
      await mkdir(join(mounted, "closed"), { mode: 0o000 });
      const result = await preflightWith({
        migrate: { binds: [mounted], user: `${other}:${other}` },
      });
      await chmod(join(mounted, "closed"), 0o755);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        `cannot check the modes under ${mounted}`,
      );
      expect(result.stderr).not.toContain(passed);
    });

    cleanTest(
      "probes the workspace quota with a sized volume and removes it",
      async () => {
        const result = await preflightWith({});
        expect(result.stderr).toContain(passed);
        const volumeCalls = (await dockerCalls())
          .split("\n")
          .filter((line) => line.startsWith("volume "));
        expect(volumeCalls).toHaveLength(2);
        const [create, remove] = volumeCalls;
        const probe = create?.match(
          /^volume create --driver local --opt size=64m (werft-test-ops-quota-probe-\S+)$/,
        )?.[1];
        expect(probe).toBeDefined();
        expect(remove).toBe(`volume rm ${probe}`);
      },
    );

    cleanTest(
      "skips the quota probe for the test mode without a workspace quota",
      async () => {
        const result = await preflightWith(
          {
            scheduler: {
              binds: [],
              environment: { EXECUTION_WORKSPACE_QUOTA: "off" },
            },
          },
          'echo "Error response from daemon: quota size requested but no quota support" >&2; exit 1',
        );
        expect(result.stderr).toContain(passed);
        expect(result.stderr).not.toContain("quota probe failed");
        expect(
          (await dockerCalls())
            .split("\n")
            .filter((line) => line.startsWith("volume ")),
        ).toEqual([]);
      },
    );

    cleanTest(
      "stops at the quota probe when the data-root has no prjquota",
      async () => {
        const result = await preflightWith(
          {},
          'echo "Error response from daemon: quota size requested but no quota support" >&2; exit 1',
        );
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("no quota support");
        expect(result.stderr).toContain(
          "the workspace quota probe failed (above): Docker's data-root must be on XFS mounted with prjquota",
        );
        expect(result.stderr).toContain(
          "https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/prepare-storage/",
        );
        // The render comes first: it says whether the quota is on at all.
        expect(await dockerCalls()).toContain("config --format json");
        expect(await dockerCalls()).not.toContain("volume rm");
      },
    );

    cleanTest("passes sources made under umask 022", async () => {
      const sql = await file("0000_m0.sql", 0o644);
      const settings = await file("installation.json", 0o644);
      const unknown = await file("other.conf", 0o644);
      const mounted = await directory("mounted", 0o755);
      const result = await preflightWith({
        migrate: { binds: [settings, mounted], user: `${other}:${other}` },
        postgres: { binds: [sql], image: "postgres:16" },
        tool: {
          binds: [unknown, join(dir, "missing")],
          image: "example/tool:1",
        },
      });
      expect(result.stderr).not.toContain(refusal);
      expect(result.stderr).toContain(passed);
    });
  });

  test("refuses an object store it does not know", async () => {
    const result = await run(["status"], {
      ...env,
      TEST_OPS_OBJECT_STORE: "gcs",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "TEST_OPS_OBJECT_STORE must be localstack or s3, not 'gcs'",
    );
    expect(await dockerCalls()).toBe("");
  });

  test("keeps the object store deploy recorded", async () => {
    await mkdir(join(dir, "state"));
    await writeFile(
      join(dir, "state", "installation"),
      "project=werft-test-ops\ninstallation=test-ops\nobject_store=localstack",
    );
    const result = await run(["status"], {
      ...env,
      TEST_OPS_OBJECT_STORE: "s3",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "the installation was deployed on localstack; moving it to s3 is a reset and a new deploy",
    );
    expect(await dockerCalls()).toBe("");
  });

  test.each([
    ["localstack", ["--bucket", "drill"], "drop --bucket"],
    ["s3", [], "restore-drill on s3 needs --bucket"],
  ])("restore-drill on %s refuses %j", async (store, extra, message) => {
    const result = await run(["restore-drill", "backups/b", ...extra], {
      ...env,
      TEST_OPS_OBJECT_STORE: store,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(message);
    expect(await dockerCalls()).toBe("");
  });

  test("status needs a deployed release", async () => {
    const result = await run(["status"], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("no release is deployed");
  });

  // An empty value counts as unset in the script's defaults.
  const noOverrides = {
    TEST_OPS_ENV_FILE: "",
    TEST_OPS_STATE_DIR: "",
    TEST_OPS_PROJECT: "",
  };

  test("defaults the settings file to /etc/werft/test-ops.env", async () => {
    const result = await run(["status"], { ...env, ...noOverrides });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "env file /etc/werft/test-ops.env not found",
    );
    expect(await dockerCalls()).toBe("");
  });

  test("defaults the state directory to /var/lib/werft/test-ops", async () => {
    const result = await run(["status"], {
      ...env,
      ...noOverrides,
      TEST_OPS_ENV_FILE: join(dir, "settings"),
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "no release is deployed (/var/lib/werft/test-ops/current.json)",
    );
  });

  // A host whose state directory holds no release, but whose project already
  // has data (the state moved or was never written), must not get a second,
  // empty installation started over it.
  test("deploy stops without starting anything when the default project already has data", async () => {
    await writeFile(
      join(dir, "bin", "docker"),
      `#!/bin/sh
echo "$*" >> "${calls}"
case "$*" in
  "volume ls -q --filter label=com.docker.compose.project=werft-test-ops") echo werft-test-ops_postgres-data ;;
esac
exit 0
`,
      { mode: 0o755 },
    );
    const result = await run(["deploy", EXAMPLE_MANIFEST], {
      ...env,
      TEST_OPS_PROJECT: "",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("project 'werft-test-ops' already has");
    expect(result.stderr).toContain("TEST_OPS_PROJECT, TEST_OPS_STATE_DIR");
    const issued = (await dockerCalls()).trim().split("\n");
    expect(issued.some((call) => call.startsWith("compose"))).toBe(false);
    expect(issued).toContain(
      "volume ls -q --filter label=com.docker.compose.project=werft-test-ops",
    );
    await expect(
      readFile(join(dir, "state", "current.json")),
    ).rejects.toThrow();
  });

  // A provider key rotation: the deployed release again,
  // worker unchanged, so nothing is approved ( found it dying under
  // `set -u` and leaving pending.json behind).
  // Each `upgrade` run costs about a second under CI load, so the three cases
  // live in separate tests: one test running all three sat at the 5 s bun limit.
  async function deployedSameWorker(
    box = { dir, calls },
    migrateEnvironment: Record<string, string> = {},
  ) {
    const { dir, calls } = box;
    const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
    await mkdir(join(dir, "state"));
    await writeFile(
      join(dir, "state", "current.json"),
      JSON.stringify(manifest),
    );
    await writeFile(join(dir, "release.json"), JSON.stringify(manifest));
    await writeFile(
      join(dir, "state", "installation"),
      "project=werft-test-ops\ninstallation=t\nobject_store=localstack",
    );
    const render = JSON.stringify({
      services: {
        migrate: { environment: migrateEnvironment },
        postgres: {
          environment: { POSTGRES_DB: "sessions", POSTGRES_USER: "postgres" },
        },
        scheduler: { environment: { EXECUTION_INSTALLATION_ID: "t" } },
      },
    });
    await writeFile(join(dir, "applied"), appliedRows(BASELINE.migrations));
    const stubs: Record<string, string> = {
      // No uncollected checkpoint; every compose call but config succeeds.
      docker: `#!/bin/sh
echo "$*" >> "${calls}"
case "$*" in
  version*) echo 28.0.4 ;;
  "compose version --short") echo 2.38.2 ;;
  *" config --format json") echo '${render}' ;;
  *" logs --no-color --no-log-prefix migrate") echo '${SEEDED}' ;;
  *" FROM drizzle.__drizzle_migrations "*) cat "${join(dir, "applied")}" || exit 1 ;;
esac
exit 0
`,
      git: `#!/bin/sh\ncase "$*" in *rev-parse*) echo ${manifest.source_commit} ;; esac\nexit 0\n`,
      curl: `#!/bin/sh\necho '{"status":"ready"}'\n`,
      // check-render needs the whole installation; the rest is the real helper.
      // It reads the render first: leaving it unread breaks the script's pipe
      // on a busy machine, which pipefail turns into a refusal.
      bun: `#!/bin/sh\ncase "$*" in *check-render*) cat >/dev/null; exit 0 ;; esac\nexec "${process.execPath}" "$@"\n`,
    };
    for (const [name, body] of Object.entries(stubs))
      await writeFile(join(dir, "bin", name), body, { mode: 0o755 });
    return stubs.docker as string;
  }

  test("upgrade to the same worker image needs no approval", async () => {
    await deployedSameWorker();
    const result = await run(["upgrade", join(dir, "release.json")], env);
    expect(result.stderr).not.toContain("unbound variable");
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("upgrade: done");
    expect(await dockerCalls()).toContain("up -d --wait");
    expect(
      await readFile(join(dir, "state", "pending.json"), "utf8").catch(
        () => null,
      ),
    ).toBeNull();
  });

  // migrate runs with the writers stopped and pending.json written, so what it
  // would refuse is refused before either, on a changed worker image too.
  describe("an upgrade whose migrate would refuse the database", () => {
    const upgradeOn = async (applied: string | null, pending?: string) => {
      await deployedSameWorker();
      const target = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
      target.images.worker = target.images.worker.replace(
        /2{64}/,
        "6".repeat(64),
      );
      await writeFile(join(dir, "release.json"), JSON.stringify(target));
      if (applied === null) await rm(join(dir, "applied"));
      else await writeFile(join(dir, "applied"), applied);
      const left = join(dir, "state", "pending.json");
      if (pending !== undefined) await writeFile(left, JSON.stringify(target));
      const result = await run(["upgrade", join(dir, "release.json")], env);
      expect(await dockerCalls()).not.toMatch(/ (stop|up|down|rm) /);
      return { ...result, pending: await Bun.file(left).exists() };
    };
    const last = BASELINE.migrations.at(-1);

    test("stops nothing on a database before the baseline's release, and names it", async () => {
      const result = await upgradeOn(
        appliedRows(BASELINE.migrations.slice(0, -1)),
      );
      expect(result.stderr).toContain(
        `upgrade refused: the database is missing migration ${last?.tag}, which ${BASELINE.release} has; upgrade it to ${BASELINE.release} first, then to this version`,
      );
      expect(result.stderr).toContain(
        "the installation still runs the release it had",
      );
      expect(result.exitCode).toBe(3);
      expect(result.pending).toBe(false);
    });

    test("stops nothing on a database with an empty record", async () => {
      const result = await upgradeOn("");
      expect(result.stderr).toContain("no record of a migration");
      expect(result.exitCode).toBe(3);
      expect(result.pending).toBe(false);
    });

    test("stops nothing when the record cannot be read", async () => {
      const result = await upgradeOn(null);
      expect(result.stderr).toContain(
        "could not read which migrations the database has",
      );
      expect(result.exitCode).toBe(1);
      expect(result.pending).toBe(false);
    });

    test("names the way out where an earlier run left pending.json", async () => {
      const result = await upgradeOn(
        appliedRows(BASELINE.migrations.slice(0, -1)),
        "left",
      );
      expect(result.stderr).toContain(
        `copy its release file over ${join(dir, "state", "pending.json")}`,
      );
      expect(result.exitCode).toBe(3);
    });
  });

  describe("an upgrade whose migrate would refuse the database owner's password", () => {
    const upgradeWith = async (
      ownerPassword: string,
      more: Record<string, string> = {},
    ) => {
      await rm(join(dir, "state"), { force: true, recursive: true });
      await rm(calls, { force: true });
      const appPassword = randomBytes(16).toString("hex");
      await deployedSameWorker(undefined, {
        DATABASE_URL: `postgresql://postgres:${ownerPassword}@postgres:5432/sessions`,
        POSTGRES_APP_PASSWORD: appPassword,
        ...more,
      });
      const result = await run(["upgrade", join(dir, "release.json")], env);
      const said = result.stdout + result.stderr;
      expect(said).not.toContain("postgresql://");
      expect(said).not.toContain(appPassword);
      return {
        ...result,
        issued: await dockerCalls(),
        pending: await Bun.file(join(dir, "state", "pending.json")).exists(),
      };
    };

    test.each([
      ["blank", ""],
      ["the public default", COMPOSE_DEFAULT_OWNER_PASSWORD],
    ])(
      "%s: stops nothing, leaves nothing behind and says how to change it",
      async (_, password) => {
        const result = await upgradeWith(password);
        expect(result.exitCode).toBe(3);
        expect(result.issued).not.toMatch(/ (stop|up|down|rm) /);
        expect(result.pending).toBe(false);
        expect(result.stderr).toContain(
          "the installation still runs the release it had",
        );
        const order = [
          "upgrade refused: the database owner's password (POSTGRES_PASSWORD)",
          "openssl rand -hex 16",
          String.raw`-c "\password"`,
          "set POSTGRES_PASSWORD to the same value",
        ].map((step) => result.stderr.indexOf(step));
        expect(order).not.toContain(-1);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(result.stderr).not.toMatch(
          new RegExp(`\\b${COMPOSE_DEFAULT_OWNER_PASSWORD}\\b`),
        );
      },
    );

    test("the same upgrade goes through once the password is changed", async () => {
      expect((await upgradeWith(COMPOSE_DEFAULT_OWNER_PASSWORD)).exitCode).toBe(
        3,
      );
      const own = randomBytes(16).toString("hex");
      const result = await upgradeWith(own);
      expect(result.stderr).toContain("upgrade: done");
      expect(result.stdout + result.stderr).not.toContain(own);
      expect(result.exitCode).toBe(0);
      expect(result.pending).toBe(false);
    });

    test.each([
      ["a test stack", { INSTALLATION_PROFILE: "test" }],
      [
        "an outside database",
        { APP_DATABASE_URL: "postgresql://werft_app@db.example.invalid/w" },
      ],
    ])("%s is not asked", async (_, more) => {
      const result = await upgradeWith(COMPOSE_DEFAULT_OWNER_PASSWORD, more);
      expect(result.stderr).toContain("upgrade: done");
      expect(result.exitCode).toBe(0);
    });
  });

  // upgrade on LocalStack while the database names checkpoints. LocalStack
  // keeps S3 in memory, so whatever recreates its container empties the
  // bucket; the files of `world` are what docker, bun and df answer with.
  // Side by side: every case takes all it touches from its own installation().
  describe.concurrent("upgrade and the LocalStack bucket", () => {
    const BUCKET = "claude-sessions";
    // These share the runner's CPU, so one case can last as long as the whole
    // block (about a minute in CI). This only bounds a hang.
    const SHARED_MS = 120_000;
    // No `.rejects` or `.resolves` in this block: Bun 1.4.5 runs the event loop
    // inside them, and a pipe another case is reading can lose its wake-up for
    // good (oven-sh/bun#50427).
    const exists = (path: string) =>
      stat(path).then(
        () => true,
        () => false,
      );
    const folders: string[] = [];
    afterAll(async () => {
      for (const folder of folders)
        await rm(folder, { force: true, recursive: true });
    });

    // The login of a PostgreSQL that takes `password`, and nothing after it.
    function database(password: string) {
      const db = { password, port: 0, stop: () => server.stop(true) };
      const answer = (type: string, body: Buffer) => {
        const head = Buffer.alloc(5);
        head.write(type);
        head.writeInt32BE(body.length + 4, 1);
        return Buffer.concat([head, body]);
      };
      const server = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          data(socket, data) {
            if (data[0] === 0)
              socket.write(answer("R", Buffer.from([0, 0, 0, 3])));
            else if (data[0] === 0x70)
              socket.write(
                data.subarray(5, -1).toString() === db.password
                  ? Buffer.concat([
                      answer("R", Buffer.alloc(4)),
                      answer("Z", Buffer.from("I")),
                    ])
                  : answer(
                      "E",
                      Buffer.from(
                        "SFATAL\0C28P01\0Mpassword authentication failed\0\0",
                      ),
                    ),
              );
            else socket.end();
          },
        },
      });
      db.port = server.port;
      databases.push(db);
      return db;
    }
    const databases: { stop: () => void }[] = [];
    afterAll(() => {
      for (const { stop } of databases) stop();
    });

    async function installation(
      answers: Record<string, string>,
      bucket = BUCKET,
      settings: Record<string, string> = {},
    ) {
      const { dir, env, calls } = await sandbox();
      folders.push(dir);
      const docker = await deployedSameWorker({ dir, calls });
      const world = join(dir, "world");
      const carry = join(dir, "state", "upgrade-objects");
      await mkdir(world);
      // These cases are about the bucket: no runtime among their steps.
      await writeFile(join(dir, "state", "no-conversation-runtime"), "");
      const all: Record<string, string> = {
        count: "2",
        "df-kb": "1000",
        "inspect-env":
          "AWS_DEFAULT_REGION=r\nAWS_ACCESS_KEY_ID=k\nAWS_SECRET_ACCESS_KEY=s",
        "localstack-addr": "127.0.0.1:4566",
        "manifest-refs": "sessions/s1/manifest.json",
        "postgres-addr": "127.0.0.1:5432",
        "hash-release": "new",
        "hash-running": "new",
        folder: "/srv/werft/infra",
        localstack: "ls1",
        sessions: "s1",
        up: "api",
        versions: "2 300",
        "workers-up": "",
        running: "",
        // Empty: the release is from before the table.
        "moved-files": "0",
        "moved-records": "0",
        "lost-files": "",
        ...answers,
      };
      for (const [name, value] of Object.entries(all))
        await writeFile(join(world, name), value === "" ? "" : `${value}\n`);
      const set = (postgres: Record<string, string>) =>
        writeFile(
          join(world, "render"),
          JSON.stringify({
            services: {
              api: { environment: { S3_BUCKET: bucket } },
              localstack: { environment: { AWS_DEFAULT_REGION: "r" } },
              postgres: {
                environment: {
                  POSTGRES_DB: "sessions",
                  POSTGRES_USER: "postgres",
                  ...postgres,
                },
              },
              scheduler: { environment: { EXECUTION_INSTALLATION_ID: "t" } },
            },
          }),
        );
      await set(settings);
      await writeFile(
        join(dir, "bin", "docker"),
        docker
          .replace(/echo '\{"services".*' ;;/, `cat "${world}/render" ;;`)
          .replace(
            "esac\nexit 0",
            `esac
down() { for s; do grep -vx "$s" "${world}/up" > "${world}/up.new"; mv "${world}/up.new" "${world}/up"; done; }
case "$*" in
  *"SELECT DISTINCT session_id"*) cat "${world}/sessions" ;;
  *" ps --services --status running --status restarting") tr ' ' '\\n' < "${world}/running" ;;
  *" exec -T postgres pg_dump "*) echo "-- PostgreSQL database dump complete" ;;
  *"SELECT DISTINCT manifest_ref"*) cat "${world}/manifest-refs" ;;
  *"SELECT to_regclass('session_event_archives')"*) echo t ;;
  *"SELECT to_regclass('model_call_archives')"*) [ -s "${world}/moved-files" ] && echo t || echo f ;;
  *"SELECT count(*) FROM session_event_archives"*) cat "${world}/moved-records" ;;
  *"SELECT count(*) FROM model_call_archives"*)
    [ -s "${world}/moved-files" ] || { echo 'relation "model_call_archives" does not exist' >&2; exit 1; }
    cat "${world}/moved-files" ;;
  *"SELECT json_agg("*) echo '[{"hash":"h","when":1}]' ;;
  *"SELECT count(*) FROM checkpoints WHERE collected_at > "*) echo 0 ;;
  *" ps -q localstack") cat "${world}/localstack" ;;
  *" ps -aq localstack") echo ls1 ;;
  *" ps -aq postgres") echo pg1 ;;
  *" restart --no-deps api") : > "${world}/sessions" ;;
  "ps -a --filter status=running --filter status=restarting --filter status=paused "*"label=werft.installation=t "*) cat "${world}/workers-up" ;;
  "ps -a --filter status=running --filter status=restarting --filter status=paused "*"label=com.docker.compose.project=werft-test-ops "*) [ ! -e "${world}/ps-fails" ] || exit 1; cat "${world}/up" ;;
  *" exec -T postgres psql -v ON_ERROR_STOP=1 -X -q -U postgres -d sessions")
    cat > "${world}/forgotten"
    [ ! -e "${world}/forget-fails" ] || { echo "the database has another connection" >&2; exit 3; } ;;
  "ps -q --filter label=com.docker.compose.project=werft-test-ops --filter label=com.docker.compose.service=conversation-runtime")
    ! grep -qx conversation-runtime "${world}/up" || echo runtime1 ;;
  "ps -q --filter label=werft.installation=t") [ ! -s "${world}/workers-up" ] || echo worker1 ;;
  "stop runtime1") down conversation-runtime ;;
  "stop worker1") : > "${world}/workers-up" ;;
  *" stop api slack scheduler reconciler maintenance") down api slack scheduler reconciler maintenance ;;
  *" stop egress-proxy") down egress-proxy ;;
  *" ps -q --status running "*) echo up1 ;;
  *" exec -T postgres sh -c "*)
    for n in POSTGRES_USER POSTGRES_DB POSTGRES_PASSWORD; do
      case "$*" in *"$n"*) sed -n "s/^$n=//p" "${world}/inspect-env" | tr -d '\\n' ;; esac
    done ;;
  *" config --hash localstack") echo "localstack $(cat "${world}/hash-release")" ;;
  "inspect --format"*working_dir*) cat "${world}/folder" ;;
  "inspect --format"*) cat "${world}/hash-running" ;;
  "inspect -f {{.Config.Image}} "*|"inspect -f {{.Image}} "*) echo image1 ;;
  "inspect -f"*) cat "${world}/inspect-env" ;;
  *" port localstack 4566") cat "${world}/localstack-addr" ;;
  *" port postgres 5432") cat "${world}/postgres-addr" ;;
  *" --force-recreate localstack") echo "0 0" > "${world}/versions"; cp "${world}/hash-release" "${world}/hash-running"
    [ ! -e "${world}/on-recreate" ] || sh "${world}/on-recreate" || exit 1 ;;
  *" postgres localstack") [ ! -e "${world}/recreated-anyway" ] || echo "0 0" > "${world}/versions" ;;
esac
exit 0`,
          ),
        { mode: 0o755 },
      );
      await writeFile(
        join(dir, "bin", "bun"),
        `#!/bin/sh
for last; do :; done
case "$*" in
  *check-render*) cat >/dev/null; exit 0 ;;
  *object-store-cli.ts*|*checkpoint-pins-cli.ts*) echo "bun $2 $3 $4 $5" >> "${calls}" ;;
esac
case "$*" in
  *checkpoint-pins-cli.ts*)
    if [ -e "${world}/takes" ]; then
      case "$DATABASE_URL" in
        *":$(cat "${world}/takes")@"*) ;;
        *) echo 'password authentication failed for user "postgres"' >&2; exit 1 ;;
      esac
    fi ;;
esac
case "$*" in
  *"checkpoint-pins-cli.ts plans "*|*"object-store-cli.ts create-only-check"|*"object-store-cli.ts check-target") exit 0 ;;
  *"checkpoint-pins-cli.ts lost-files") cat "${world}/lost-files"; exit 0 ;;
  *"checkpoint-pins-cli.ts give-up-lost-files "*)
    echo "$last" > "${world}/gave-up"
    : > "${world}/lost-files"
    [ "$(cat "${world}/versions")" != "0 0" ] || { echo 0 > "${world}/moved-files"; echo 0 > "${world}/moved-records"; }
    exit 0 ;;
  *"checkpoint-pins-cli.ts repin-moved-calls"*)
    [ ! -e "${world}/repin-fails" ] || { echo "problem: calls-1 is missing" >&2; exit 1; }
    echo "bucket $S3_BUCKET"; exit 0 ;;
  *"object-store-cli.ts versions") cat "${world}/versions"; exit 0 ;;
  *"object-store-cli.ts download "*)
    mkdir -p "$last/sessions/s1"
    echo bundle > "$last/sessions/s1/workspace.bundle"
    echo manifest > "$last/sessions/s1/manifest.json"
    echo 2; exit 0 ;;
  *"checkpoint-pins-cli.ts capture "*) [ ! -e "${world}/capture-fails" ] || exit 1; echo '{}'; exit 0 ;;
  *"object-store-cli.ts upload "*) echo "2 300" > "${world}/versions"; echo 1; exit 0 ;;
  *"checkpoint-pins-cli.ts repin "*) [ ! -e "${world}/repin-fails" ] || { echo "problem: an object differs from the manifest" >&2; exit 1; }; echo '{}'; exit 0 ;;
  *"object-store-cli.ts count") cat "${world}/count"; exit 0 ;;
esac
exec "${process.execPath}" "$@"
`,
        { mode: 0o755 },
      );
      await writeFile(
        join(dir, "bin", "df"),
        `#!/bin/sh\necho "Filesystem 1024-blocks Used Available Capacity Mounted on"\necho "/dev/x 9 9 $(cat "${world}/df-kb") 9% /"\n`,
        { mode: 0o755 },
      );

      const dockerCalls = () => readFile(calls, "utf8").catch(() => "");
      const upgrade = (...options: string[]) =>
        run(["upgrade", join(dir, "release.json"), ...options], env);
      // The steps that matter, in the order they ran.
      const steps = async () =>
        (await dockerCalls()).split("\n").flatMap((call) => {
          const cli = /^bun .*\/([a-z-]+)-cli\.ts (\S+)/.exec(call);
          if (cli !== null) return [`${cli[1]} ${cli[2]}`];
          if (call === "stop runtime1") return ["stop conversation runtime"];
          if (call.includes(" stop api ")) return ["stop writers"];
          if (call === "stop worker1") return ["stop workers"];
          if (call.endsWith(" stop egress-proxy")) return ["stop egress-proxy"];
          if (
            call.endsWith(
              " psql -v ON_ERROR_STOP=1 -X -q -U postgres -d sessions",
            )
          )
            return ["forget addresses"];
          if (call.endsWith(" restart --no-deps api")) return ["restart api"];
          const up = / up -d --wait --wait-timeout 600 (.*)$/.exec(call);
          return up === null ? [] : [`up ${up[1]}`];
        });
      const pending = () =>
        readFile(join(dir, "state", "pending.json"), "utf8").then(
          () => true,
          () => false,
        );
      return {
        dir,
        calls,
        world,
        carry,
        dockerCalls,
        env,
        set,
        upgrade,
        steps,
        pending,
      };
    }

    const APPS = "up api scheduler reconciler slack maintenance";
    /** Everything up, a worker in its turn among it. */
    const ALL_UP = {
      up: "api\nslack\nscheduler\nreconciler\nmaintenance\nconversation-runtime\negress-proxy\npostgres\nlocalstack",
      "workers-up": "worker",
    };
    const ALL_DOWN = [
      "stop conversation runtime",
      "stop writers",
      "stop workers",
      "stop egress-proxy",
    ];

    test.each([
      [
        "one app off",
        "postgres localstack egress-proxy slack scheduler reconciler maintenance",
        ["up --no-recreate --no-deps slack scheduler reconciler maintenance"],
      ],
      ["every app off", "postgres localstack egress-proxy", []],
    ])(
      "a backup with %s starts only what it stopped",
      async (_, running, started) => {
        const { env, steps } = await installation({ running });
        const result = await run(["backup"], env);
        expect(result.stderr).toContain("backup: done");
        expect(result.exitCode).toBe(0);
        expect(
          (await steps()).filter((step) => step.startsWith("up ")),
        ).toEqual(started);
      },
      SHARED_MS,
    );

    test.each([
      ["localstack", "2", false],
      ["localstack", "0", true],
      ["s3", "2", true],
    ])(
      "a backup before a rollback on %s with %s file(s) of moved model calls goes ahead: %s",
      async (store, moved, goes) => {
        const { dir, env, steps } = await installation({
          ...ALL_UP,
          "moved-files": moved,
        });
        const identity = join(dir, "state", "installation");
        await writeFile(
          identity,
          (await readFile(identity, "utf8")).replace("localstack", store),
        );
        const result = await run(
          ["backup", "--stop", "--before-rollback"],
          env,
        );
        expect(result.stderr.includes("model calls were moved")).toBe(!goes);
        // The earlier release's upgrade then starts on cleared addresses.
        expect(
          (await steps()).filter((step) => /^(stop|up|forget) /.test(step)),
        ).toEqual(
          goes
            ? [
                ...ALL_DOWN,
                // backup.sh has no S3 to read here, so that run ends at it.
                ...(store === "s3" ? [] : ["up postgres", "forget addresses"]),
              ]
            : [],
        );
        if (!goes) {
          expect(result.stderr).toContain("nothing was stopped");
          expect(result.exitCode).toBe(1);
        }
      },
      SHARED_MS,
    );

    test.each([
      ["localstack", {}, 0, "nothing was stopped", true],
      [
        "localstack",
        { "repin-fails": "1" },
        1,
        "the database was not changed",
        true,
      ],
      ["s3", {}, 0, "nothing to put right", false],
    ] as const)(
      "repin-moved-calls on %s, given %j, exits %d on the installation's own project and bucket and stops nothing",
      async (store, answers, exitCode, said, asked) => {
        const { dir, env, steps, dockerCalls } = await installation(
          answers,
          "acme-sessions",
        );
        const identity = join(dir, "state", "installation");
        await writeFile(
          identity,
          (await readFile(identity, "utf8"))
            .replace("werft-test-ops", "acme")
            .replace("localstack", store),
        );
        const result = await run(["repin-moved-calls"], {
          ...env,
          TEST_OPS_PROJECT: "acme",
        });
        expect(result.stderr).toContain(said);
        expect(result.exitCode).toBe(exitCode);
        expect(await steps()).toEqual(
          asked ? ["checkpoint-pins repin-moved-calls"] : [],
        );
        if (asked && exitCode === 0)
          expect(result.stdout).toContain("bucket acme-sessions");
        const made = await dockerCalls();
        expect(made).toContain("--project-name acme ");
        expect(made).not.toContain("werft-test-ops ");
      },
      SHARED_MS,
    );

    test(
      "a recreate carries the bucket over and starts on cleared addresses: all but the stores stop first, and the addresses are cleared before any of them starts",
      async () => {
        const { carry, upgrade, steps, pending } = await installation({
          "hash-running": "old",
          ...ALL_UP,
        });
        const result = await upgrade();
        expect(result.stderr).toContain(
          `upgrade: carrying 2 object(s) of ${BUCKET} over the LocalStack recreate; the writers are stopped`,
        );
        expect(result.stderr).toContain(
          `upgrade: 2 object(s) back in ${BUCKET}`,
        );
        expect(result.stderr).toContain("upgrade: done");
        expect(result.exitCode).toBe(0);
        expect(await steps()).toEqual([
          "checkpoint-pins lost-files",
          "object-store versions",
          ...ALL_DOWN,
          "object-store versions",
          "object-store download",
          "checkpoint-pins capture",
          "up postgres",
          "up --force-recreate localstack",
          "object-store upload",
          "checkpoint-pins repin",
          "object-store count",
          "object-store versions",
          "up postgres",
          "forget addresses",
          APPS,
        ]);
        expect(await exists(carry)).toBe(false);
        expect(await pending()).toBe(false);
      },
      SHARED_MS,
    );

    test.each([
      ["moved session records", true, { "moved-records": "1" }],
      [
        "moved session records from before the table of moved model calls",
        true,
        { "moved-files": "", "moved-records": "1" },
      ],
      ["moved model calls", true, { "moved-files": "1" }],
      ["no moved file", false, {}],
    ])(
      "a recreate with no checkpoint but %s carries the bucket over: %s",
      async (_, carried, moved) => {
        const { upgrade, steps } = await installation({
          "hash-running": "old",
          sessions: "",
          ...ALL_UP,
          ...moved,
        });
        const result = await upgrade();
        expect(result.stderr).toContain("upgrade: done");
        expect(result.exitCode).toBe(0);
        const ran = await steps();
        for (const step of [
          "object-store download",
          "checkpoint-pins capture",
          "object-store upload",
          "checkpoint-pins repin",
        ])
          expect(ran.includes(step)).toBe(carried);
        expect(ran.filter((step) => step.startsWith("stop "))).toEqual(
          ALL_DOWN,
        );
        expect(ran.slice(-3)).toEqual([
          "up postgres",
          "forget addresses",
          APPS,
        ]);
      },
      SHARED_MS,
    );

    // What `upgrade` says of the loss names the list it wrote.
    const listOf = (stderr: string) =>
      /--approve-lost-files (\S+\.lost):/.exec(stderr)?.[1] ?? "no list named";
    const EVENTS =
      "session-archive/s1/events-1-900.jsonl.gz 2026-01-04 900 events";
    const CALLS =
      "model-call-archive/w/2026-01-02/1.jsonl.gz 2026-01-02 40 calls";
    // On an emptied bucket, in the order they are told.
    const WAYS_BACK = [
      "scripts/test-ops.sh reseed <backup-dir>\n",
      "From any other backup taken after the files were moved",
      "scripts/test-ops.sh stop\n",
      "scripts/test-ops.sh start\n",
      "scripts/test-ops.sh repin-moved-calls <backup-dir>\n",
    ];

    test.each([
      [
        "every file and checkpoint",
        { versions: "0 0", "lost-files": `${EVENTS}\n${CALLS}` },
        "2 moved file(s) with 900 event(s) of session records and 40 model call(s), of these days (UTC): 2026-01-02 2026-01-04; and checkpoints of 1 session(s). No writer was started.",
        WAYS_BACK,
        [EVENTS, CALLS, "checkpoints-of s1"],
        ["restart api", "up --no-recreate --no-deps api", APPS],
      ],
      [
        "every file, with no checkpoint to lose",
        { sessions: "", versions: "0 0", "lost-files": CALLS },
        "1 moved file(s) with 0 event(s) of session records and 40 model call(s), of these days (UTC): 2026-01-02. No writer was started.",
        WAYS_BACK,
        [CALLS],
        [APPS],
      ],
      [
        "one file of several",
        { "lost-files": CALLS },
        "1 moved file(s) with 0 event(s) of session records and 40 model call(s), of these days (UTC): 2026-01-02. No writer was started.",
        ["scripts/test-ops.sh repin-moved-calls <backup-dir>\n"],
        [CALLS],
        ["up postgres localstack", APPS],
      ],
    ] as const)(
      "a LocalStack that lost %s stops the upgrade with what was lost, and goes on once that list is approved",
      async (_, answers, said, back, lost, after) => {
        const { dir, upgrade, steps, pending, world } = await installation({
          "moved-files": "2",
          "moved-records": "1",
          ...answers,
        });
        const notable = async () =>
          (await steps()).filter(
            (step) =>
              step !== "object-store versions" &&
              step !== "checkpoint-pins lost-files",
          );
        const refused = await upgrade();
        expect(refused.stderr).toContain(
          `upgrade: LocalStack's bucket ${BUCKET} lost what the database names: ${said}`,
        );
        // The backup comes before the way on without the files.
        const ways = [
          ...back,
          "Only when no backup holds them can they not be brought back",
          "--approve-lost-files",
        ].map((words) => refused.stderr.indexOf(words));
        expect(ways).toEqual([...ways].sort((a, b) => a - b));
        expect(ways[0]).toBeGreaterThan(0);
        expect(refused.stderr.includes("reseed")).toBe(back === WAYS_BACK);
        expect(refused.stderr).toContain(
          "upgrade: reading the 3 moved file(s) in LocalStack, before anything stops",
        );
        expect(refused.exitCode).toBe(1);
        expect(await notable()).toEqual([]);
        expect(await pending()).toBe(false);
        const list = listOf(refused.stderr);
        expect((await readFile(list, "utf8")).trim().split("\n")).toEqual([
          ...lost,
        ]);

        // One line short is not the list of what is lost now.
        const short = join(dir, "short");
        await writeFile(short, lost.slice(1).join("\n"));
        const again = await upgrade("--approve-lost-files", short);
        expect(again.stderr).toContain("does not name all that is lost now");
        expect(again.exitCode).toBe(1);
        expect(await notable()).toEqual([]);

        // Nor is what cannot be compared with it, whatever grep makes of it.
        const blank = join(dir, "blank");
        await writeFile(blank, "\n");
        const crlf = join(dir, "crlf");
        await writeFile(crlf, lost.map((line) => `${line}\r\n`).join(""));
        const empty = join(dir, "empty");
        await writeFile(empty, "");
        for (const file of [
          join(dir, "state"),
          "/dev/null",
          empty,
          blank,
          crlf,
        ]) {
          const kept = await upgrade("--approve-lost-files", file);
          expect([file, kept.exitCode, await notable()]).toEqual([file, 1, []]);
          expect(
            kept.stderr.includes(`${file} is not a file that can be read`),
          ).toBe(![empty, blank, crlf].includes(file));
        }
        expect((await upgrade("--approve-lost-files", "")).exitCode).toBe(2);
        expect(await notable()).toEqual([]);

        // Under a name no list of the upgrade has: what is given up is what
        // the operator approved, not the list made in this run.
        const own = join(dir, "approved");
        await writeFile(own, await readFile(list, "utf8"));
        const approved = await upgrade("--approve-lost-files", own);
        expect(await readFile(join(world, "gave-up"), "utf8")).toBe(`${own}\n`);
        expect(approved.stderr).toContain("upgrade: done");
        expect(approved.exitCode).toBe(0);
        expect(await notable()).toEqual([
          "checkpoint-pins give-up-lost-files",
          ...after,
        ]);
        const approvals = join(dir, "state", "approvals");
        const [record] = await readdir(approvals);
        expect(
          JSON.parse(await readFile(join(approvals, record ?? ""), "utf8")),
        ).toMatchObject({ approval_file: own, lost });
      },
      SHARED_MS,
    );

    test.each([
      [
        "from another folder names the one it runs from",
        { "hash-running": "old" },
        "this installation runs from /srv/werft, not from ",
      ],
      [
        "with AWS_REGION changed says to put it back",
        {
          "hash-running": "old",
          folder: `${repoRoot}/infra`,
          "inspect-env": "AWS_DEFAULT_REGION=before",
        },
        "LocalStack runs with before. ",
      ],
      [
        "with the definition changed otherwise says to back up first",
        { "hash-running": "old", folder: `${repoRoot}/infra` },
        "To keep the objects, take a backup first: ",
      ],
    ])(
      "a start that would recreate LocalStack is refused before it changes anything: %s",
      async (_, answers, message) => {
        const { env, steps } = await installation(answers);
        const result = await run(["start"], env);
        expect(result.stderr).toContain(message);
        expect(result.stderr).toContain("nothing was changed");
        expect(result.exitCode).toBe(1);
        expect(await steps()).toEqual([]);
      },
      SHARED_MS,
    );

    test(
      "a start that leaves LocalStack as it is goes up",
      async () => {
        const { env, steps } = await installation({});
        const result = await run(["start"], env);
        expect(result.stderr).toContain("start: done");
        expect(result.exitCode).toBe(0);
        expect(await steps()).toEqual([APPS]);
      },
      SHARED_MS,
    );

    test.each([
      ["every container is down", { up: "" }, "BEGIN;"],
      ["only its stores are up", { up: "postgres\nlocalstack" }, "BEGIN;"],
      ["a component is up", { up: "localstack\negress-proxy" }, null],
      ["a worker is up", { "workers-up": "worker" }, null],
      ["docker does not say what is up", { "ps-fails": "1" }, null],
    ])(
      "a start where %s clears the earlier containers' addresses only with nothing left that holds one",
      async (_, answers, sql) => {
        const { env, steps, world } = await installation({
          up: "",
          ...answers,
        });
        const result = await run(["start"], env);
        expect(result.stderr).toContain("start: done");
        expect(result.stderr).not.toContain("were not cleared");
        expect(result.exitCode).toBe(0);
        const asked = await readFile(join(world, "forgotten"), "utf8").catch(
          () => null,
        );
        expect(asked?.split("\n")[0] ?? null).toBe(sql);
        // Alone, so that no component is up when its addresses are cleared.
        expect(await steps()).toEqual(
          sql === null ? [APPS] : ["up postgres", "forget addresses", APPS],
        );
      },
      SHARED_MS,
    );

    test(
      "a start that cannot clear the addresses says so and goes up",
      async () => {
        const { env, steps } = await installation({
          "forget-fails": "1",
          up: "",
        });
        const result = await run(["start"], env);
        expect(result.stderr).toContain(
          "the addresses of the earlier containers were not cleared (the database has another connection); a private connection to one of them can be refused for up to 5 minutes",
        );
        expect(result.stderr).toContain("start: done");
        expect(result.exitCode).toBe(0);
        expect((await steps()).at(-1)).toBe(APPS);
      },
      SHARED_MS,
    );

    /** A `backup --stop` of this installation, as far as reseed reads one. */
    async function backupOf(dir: string) {
      const backup = join(dir, "backup");
      const file = "objects/sessions/s1/workspace.bundle";
      await mkdir(join(backup, "objects/sessions/s1"), { recursive: true });
      await writeFile(join(backup, file), "bundle\n");
      await writeFile(
        join(backup, "manifest.json"),
        JSON.stringify({
          objects: { bucket: BUCKET, count: 2 },
          schema: {
            applied: readMigrations(MIGRATIONS_FOLDER).map(
              ({ hash, when }) => ({ hash, when }),
            ),
            head_tag: "head",
          },
          source: { project: "werft-test-ops" },
          version: 1,
        }),
      );
      const sums = [];
      for (const name of ["manifest.json", file]) {
        const bytes = await readFile(join(backup, name));
        const sum = createHash("sha256").update(bytes).digest("hex");
        sums.push(`${sum}  ${name}\n`);
      }
      await writeFile(join(backup, "SHA256SUMS"), sums.join(""));
      return backup;
    }

    test(
      "a reseed from another folder is refused before it stops anything while LocalStack holds objects",
      async () => {
        const { dir, env, steps } = await installation({
          "hash-running": "old",
        });
        const result = await run(["reseed", await backupOf(dir)], env);
        expect(result.stderr).toContain(
          "reseed: this installation runs from /srv/werft, not from ",
        );
        expect(result.stderr).toContain("nothing was changed");
        expect(result.exitCode).toBe(1);
        expect(await steps()).toEqual(["object-store versions"]);
      },
      SHARED_MS,
    );

    test.each([
      ["an emptied one", { "hash-running": "old", versions: "0 0" }],
      ["none", { localstack: "" }],
    ])(
      "a reseed goes on with %s, whatever folder it runs from, and clears the addresses before the apps",
      async (_, answers) => {
        const { dir, env, steps, world } = await installation({
          up: "",
          ...answers,
        });
        const result = await run(["reseed", await backupOf(dir)], env);
        expect(result.stderr).toContain("reseed: 2 objects back in ");
        expect(result.exitCode).toBe(0);
        const ran = await steps();
        expect(ran).toContain("stop writers");
        expect(ran.slice(-3)).toEqual([
          "up postgres",
          "forget addresses",
          APPS,
        ]);
        expect(await exists(join(world, "forgotten"))).toBe(true);
      },
      SHARED_MS,
    );

    test(
      "a LocalStack that stays is not copied, nothing is stopped for it, and the addresses of what still runs are kept",
      async () => {
        const { upgrade, steps } = await installation(ALL_UP);
        const result = await upgrade();
        expect(result.exitCode).toBe(0);
        expect(await steps()).toEqual([
          "checkpoint-pins lost-files",
          "object-store versions",
          "up postgres localstack",
          "object-store versions",
          APPS,
        ]);
      },
      SHARED_MS,
    );

    test(
      "run again after a stop between LocalStack's recreate and the apps, the upgrade clears the addresses before they start",
      async () => {
        const { upgrade, steps } = await installation({
          up: "postgres\nlocalstack",
        });
        const result = await upgrade();
        expect(result.exitCode).toBe(0);
        expect((await steps()).slice(-3)).toEqual([
          "up postgres",
          "forget addresses",
          APPS,
        ]);
      },
      SHARED_MS,
    );

    test(
      "an empty bucket with no checkpoint in the database is a new installation and goes up",
      async () => {
        const { upgrade, steps } = await installation({
          sessions: "",
          versions: "0 0",
        });
        const result = await upgrade();
        expect(result.stderr).toContain("upgrade: done");
        expect(result.exitCode).toBe(0);
        expect(await steps()).toEqual([APPS]);
      },
      SHARED_MS,
    );

    test(
      "a LocalStack not running while the database names checkpoints starts no writer and tells the ways back",
      async () => {
        const { upgrade, steps, pending } = await installation({
          localstack: "",
        });
        const result = await upgrade();
        expect(result.stderr).toContain(
          `upgrade: LocalStack does not run, so its bucket ${BUCKET} is gone while the database names checkpoints or moved files in it; no writer was started.\n`,
        );
        const ways = [
          ...WAYS_BACK,
          "With no backup, run stop and start of these alone",
        ].map((words) => result.stderr.indexOf(words));
        expect(ways).toEqual([...ways].sort((a, b) => a - b));
        expect(ways[0]).toBeGreaterThan(0);
        expect(result.stderr).not.toContain("--approve-lost-files");
        expect(result.exitCode).toBe(1);
        expect(await steps()).toEqual([]);
        expect(await pending()).toBe(false);
      },
      SHARED_MS,
    );

    test(
      "a LocalStack compose recreated after all starts no writer either, and leaves reseed open",
      async () => {
        const { upgrade, steps, pending } = await installation({
          "recreated-anyway": "1",
        });
        const result = await upgrade();
        expect(result.stderr).toContain(
          `upgrade: LocalStack's bucket ${BUCKET} lost what the database names: checkpoints of 1 session(s). No writer was started.`,
        );
        expect(result.exitCode).toBe(1);
        expect(await steps()).toEqual([
          "checkpoint-pins lost-files",
          "object-store versions",
          "up postgres localstack",
          "object-store versions",
          "stop writers",
          // What the refusal says of the loss.
          "checkpoint-pins lost-files",
          "object-store versions",
          "object-store versions",
        ]);
        expect(await pending()).toBe(false);
      },
      SHARED_MS,
    );

    test.each([
      [
        "does not fit in the state directory",
        { "df-kb": "1000", "hash-running": "old", versions: "2 1024001" },
        "(1024001 bytes) does not fit in",
        [
          "checkpoint-pins lost-files",
          "object-store versions",
          ...ALL_DOWN,
          "object-store versions",
        ],
      ],
      [
        "cannot be made",
        { "capture-fails": "1", "hash-running": "old" },
        `upgrade: the objects of bucket ${BUCKET} could not be copied out`,
        [
          "checkpoint-pins lost-files",
          "object-store versions",
          ...ALL_DOWN,
          "object-store versions",
          "object-store download",
          "checkpoint-pins capture",
        ],
      ],
    ])(
      "a copy that %s recreates nothing and reopens the deployed release",
      async (_, answers, message, before) => {
        const { carry, upgrade, steps, pending } = await installation({
          ...ALL_UP,
          ...answers,
        });
        const result = await upgrade();
        expect(result.stderr).toContain(message);
        expect(result.stderr).toContain(
          "LocalStack was not recreated and the deployed release is open again",
        );
        expect(result.exitCode).toBe(1);
        expect(await steps()).toEqual([
          ...before,
          "up --no-recreate postgres egress-proxy localstack",
          `up --no-recreate --no-deps ${APPS.slice(3)}`,
        ]);
        expect(await exists(carry)).toBe(false);
        expect(await exists(`${carry}.new`)).toBe(false);
        expect(await pending()).toBe(false);
      },
      SHARED_MS,
    );

    test(
      "the copy stays, the owner's alone, until the bucket counts what it holds; the same upgrade then starts from it",
      async () => {
        const { calls, world, carry, dockerCalls, upgrade, steps, pending } =
          await installation({ count: "1", "hash-running": "old" });
        const stopped = await upgrade();
        expect(stopped.stderr).toContain(
          `1 objects in ${BUCKET} after the re-pin, the copy has 2; the installation stays stopped and the copy stays in ${carry}`,
        );
        expect(stopped.exitCode).toBe(1);
        expect((await steps()).includes(APPS)).toBe(false);
        expect(await pending()).toBe(true);
        const copied = join(carry, "objects", "sessions", "s1");
        expect((await readdir(copied)).sort()).toEqual([
          "manifest.json",
          "workspace.bundle",
        ]);
        expect((await stat(carry)).mode & 0o777).toBe(0o700);
        expect(
          (await stat(join(copied, "workspace.bundle"))).mode & 0o777,
        ).toBe(0o600);

        // The bucket the first run filled was whole: it stays, and only the
        // re-pin runs again on it.
        await writeFile(calls, "");
        await writeFile(join(world, "count"), "2\n");
        const again = await upgrade();
        expect(again.stderr).toContain(
          `upgrade: ${BUCKET} already holds the 2 object(s) of the copy; LocalStack is not recreated`,
        );
        expect(again.stderr).toContain(
          `upgrade: 2 object(s) back in ${BUCKET}`,
        );
        expect(again.exitCode).toBe(0);
        expect(await steps()).toEqual([
          "up --no-recreate postgres",
          "stop writers",
          "stop egress-proxy",
          "up postgres",
          "object-store count",
          "checkpoint-pins repin",
          "object-store count",
          "up postgres localstack",
          "object-store versions",
          "up postgres",
          "forget addresses",
          APPS,
        ]);
        expect(await dockerCalls()).toContain(
          `checkpoint-pins-cli.ts repin ${carry}/objects ${carry}/repinned`,
        );
        expect(await exists(carry)).toBe(false);
        expect(await pending()).toBe(false);
      },
      SHARED_MS,
    );

    test.each([
      ["holds fewer objects than the copy", { count: "1" }],
      ["is not this release's", { "hash-running": "old" }],
    ])(
      "run again on a LocalStack that %s, the upgrade recreates it and fills it from the copy",
      async (_, rerun) => {
        const { calls, world, upgrade, steps } = await installation({
          count: "1",
          "hash-running": "old",
        });
        expect((await upgrade()).exitCode).toBe(1);
        await writeFile(calls, "");
        for (const [name, value] of Object.entries({ count: "2", ...rerun }))
          await writeFile(join(world, name), `${value}\n`);
        const again = await upgrade();
        expect(again.stderr).not.toContain("LocalStack is not recreated");
        expect((await steps()).slice(0, 7)).toEqual(
          [
            "up --no-recreate postgres",
            "stop writers",
            "stop egress-proxy",
            "up postgres",
            ...("count" in rerun ? ["object-store count"] : []),
            "up --force-recreate localstack",
            "object-store upload",
            "checkpoint-pins repin",
          ].slice(0, 7),
        );
      },
      SHARED_MS,
    );

    test(
      "a re-pin that refuses points at the problems above instead of naming a cause, and a bucket that differs from the copy has a way out",
      async () => {
        const { calls, world, carry, upgrade, steps, pending } =
          await installation({ "hash-running": "old", "repin-fails": "1" });
        const refilled = await upgrade();
        expect(refilled.exitCode).toBe(1);
        expect(refilled.stderr).toContain(
          "error: the re-pin refused for the problems listed above; the installation stays stopped",
        );
        expect(refilled.stderr).not.toContain("most likely");

        // The bucket now holds as many objects as the copy: only the re-pin
        // runs again, refuses again, and names the way out.
        const kept = await upgrade();
        expect(kept.stderr).toContain(
          "already holds the 2 object(s) of the copy",
        );
        expect(kept.stderr).toContain(
          "error: the re-pin refused for the problems listed above. If one is an object in bucket",
        );
        expect(kept.stderr).toContain("restart the LocalStack container first");
        expect(kept.stderr).not.toContain("most likely");
        expect(kept.exitCode).toBe(1);
        expect(await pending()).toBe(true);

        // The restart leaves LocalStack empty; the same upgrade fills it from the copy.
        await rm(join(world, "repin-fails"));
        await writeFile(join(world, "count"), "0\n");
        await writeFile(
          join(world, "on-recreate"),
          `echo 2 > "${join(world, "count")}"\n`,
        );
        await writeFile(calls, "");
        const again = await upgrade();
        expect(again.stderr).toContain("upgrade: done");
        expect(again.exitCode).toBe(0);
        expect(await steps()).toContain("up --force-recreate localstack");
        expect(await exists(carry)).toBe(false);
        expect(await pending()).toBe(false);
      },
      SHARED_MS,
    );

    // The owner's password changed as migrate and the upgrade page say: in the
    // database, then in the setting. The container keeps the one it was made
    // with until compose makes it again.
    describe("once the database owner's password was changed", () => {
      const secret = () => randomBytes(16).toString("hex");
      async function changed(
        passwords: { container: string; database: string; setting: string },
        answers: Record<string, string> = {},
      ) {
        const db = database(passwords.database);
        const box = await installation(
          {
            "hash-running": "old",
            "inspect-env": [
              "AWS_DEFAULT_REGION=r",
              "AWS_ACCESS_KEY_ID=k",
              "AWS_SECRET_ACCESS_KEY=s",
              "POSTGRES_USER=postgres",
              "POSTGRES_DB=sessions",
              `POSTGRES_PASSWORD=${passwords.container}`,
            ].join("\n"),
            "postgres-addr": `127.0.0.1:${db.port}`,
            takes: passwords.database,
            ...answers,
          },
          BUCKET,
          { POSTGRES_PASSWORD: passwords.setting },
        );
        // A new worker image, so the gate asks for the restore plans.
        const target = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
        target.images.worker = target.images.worker.replace(
          /2{64}/,
          "6".repeat(64),
        );
        await writeFile(join(box.dir, "release.json"), JSON.stringify(target));
        const shown = async (result: { stderr: string; stdout: string }) => {
          const said =
            result.stdout + result.stderr + (await box.dockerCalls());
          for (const value of Object.values(passwords))
            expect(said).not.toMatch(new RegExp(`\\b${value}\\b`));
        };
        const listed = async () =>
          (await readdir(join(box.dir, "state"))).filter((name) =>
            name.endsWith(".sessions"),
          );
        return { ...box, db, listed, shown };
      }

      test(
        "an installation with sessions goes up with no approval, its bucket carried over",
        async () => {
          const own = secret();
          const { shown, steps, upgrade } = await changed({
            container: secret(),
            database: own,
            setting: own,
          });
          const result = await upgrade();
          expect(result.stderr).not.toContain("password authentication failed");
          expect(result.stderr).not.toContain("fail-closed");
          expect(result.stderr).toContain("upgrade: done");
          expect(result.exitCode).toBe(0);
          const asked = (await steps()).filter((step) =>
            step.startsWith("checkpoint-pins"),
          );
          expect(asked).toEqual([
            "checkpoint-pins lost-files",
            "checkpoint-pins plans",
            "checkpoint-pins plans",
            "checkpoint-pins capture",
            "checkpoint-pins repin",
          ]);
          await shown(result);
        },
        SHARED_MS,
      );

      test.each([
        [
          "the database alone",
          "the setting is left: set POSTGRES_PASSWORD to the value you typed into the database",
          () => {
            const old = secret();
            return { container: old, database: secret(), setting: old };
          },
        ],
        [
          "the database alone, the setting at the public default",
          "the database is already changed and the setting is left",
          () => ({
            container: COMPOSE_DEFAULT_OWNER_PASSWORD,
            database: secret(),
            setting: COMPOSE_DEFAULT_OWNER_PASSWORD,
          }),
        ],
        [
          "the setting alone",
          "the database is left: type the setting's value at the prompt of: docker exec -it",
          () => {
            const old = secret();
            return { container: old, database: old, setting: secret() };
          },
        ],
      ])(
        "changed in %s, it stops nothing and says what is left; the same upgrade goes through after that",
        async (_, left, passwords) => {
          const was = passwords();
          const { db, listed, pending, set, shown, steps, upgrade, world } =
            await changed(was);
          const result = await upgrade();
          expect(result.stderr).toContain(
            "upgrade refused: the database does not take the owner's password in the setting (POSTGRES_PASSWORD)",
          );
          expect(result.stderr).toContain(left);
          expect(result.stderr).toContain(
            "the installation still runs the release it had",
          );
          expect(result.stderr.match(/upgrade refused/g)).toHaveLength(1);
          // Not a session the new image cannot restore: none is listed.
          expect(result.stderr).not.toContain("--approve-sessions");
          expect(await listed()).toEqual([]);
          expect(result.exitCode).toBe(3);
          expect(await steps()).toEqual([]);
          expect(await pending()).toBe(false);
          await shown(result);

          if (left.startsWith("the database is left")) {
            db.password = was.setting;
            await writeFile(join(world, "takes"), was.setting);
          } else await set({ POSTGRES_PASSWORD: was.database });
          const again = await upgrade();
          expect(again.stderr).toContain("upgrade: done");
          expect(again.exitCode).toBe(0);
          await shown(again);
        },
        SHARED_MS,
      );

      test(
        "a database that cannot be asked is not called a wrong password, and nothing stops",
        async () => {
          const own = secret();
          const { db, pending, shown, steps, upgrade } = await changed({
            container: own,
            database: own,
            setting: own,
          });
          db.stop();
          const result = await upgrade();
          expect(result.stderr).toContain(
            `could not log in to the database on port ${db.port}`,
          );
          expect(result.stderr).not.toContain("upgrade refused");
          expect(result.exitCode).toBe(1);
          expect(await steps()).toEqual([]);
          expect(await pending()).toBe(false);
          await shown(result);
        },
        SHARED_MS,
      );

      test(
        "a run that left the copy of the bucket is refused before it is touched",
        async () => {
          const own = secret();
          const { calls, carry, db, steps, upgrade } = await changed(
            { container: own, database: own, setting: own },
            { count: "1" },
          );
          expect((await upgrade()).exitCode).toBe(1);
          expect(await exists(carry)).toBe(true);
          await writeFile(calls, "");
          db.password = secret();
          const result = await upgrade();
          expect(result.stderr).toContain("the setting is left");
          expect(result.stderr).toContain("may be stopped");
          expect(result.exitCode).toBe(3);
          expect(await steps()).toEqual(["up --no-recreate postgres"]);
          expect(await exists(carry)).toBe(true);
        },
        SHARED_MS,
      );

      test.each([
        ["both", true],
        ["the setting alone", false],
      ])(
        "a backup with %s changed reads the checkpoints with the password the database takes",
        async (_, inDatabase) => {
          const [old, own] = [secret(), secret()];
          const { env, shown, steps } = await changed({
            container: old,
            database: inDatabase ? own : old,
            setting: own,
          });
          const result = await run(["backup"], env);
          expect(result.stderr).not.toContain("password authentication failed");
          expect(result.stderr).toContain("backup: done");
          expect(result.exitCode).toBe(0);
          expect(await steps()).toContain("checkpoint-pins capture");
          await shown(result);
        },
        SHARED_MS,
      );
    });

    // The same fake compose, with the real bun scripts on a real LocalStack
    // bucket and a real PostgreSQL: an upgrade stopped at each point of the
    // refill, then run again. Off rather than skipped without them, as above.
    (localstackEnabled() && testDatabaseUrl() !== undefined
      ? describe
      : describe.skip)(
      "run again after a stop, on LocalStack and PostgreSQL",
      () => {
        const bun = process.execPath;

        // One committed checkpoint, as a locked finalize leaves it.
        async function seedCheckpoint(
          objects: ReturnType<typeof createCheckpointObjectStore>,
          pool: Pool,
        ) {
          const sessionId = randomUUID();
          const mirror = new ClaudeSessionStore({
            generation: 1,
            objects,
            prefix: `sessions/${sessionId}/mirror`,
          });
          const engineSession = `sdk-${sessionId.slice(0, 8)}`;
          await mirror.append(
            { projectKey: "-workspace", sessionId: engineSession },
            [{ type: "user", uuid: randomUUID(), message: { content: "hi" } }],
          );
          const captured = await mirror.captureTranscripts(engineSession);
          if (captured === null) throw new Error("not captured");
          const pin = async <T extends ObjectRef>(ref: T): Promise<T> => ({
            ...ref,
            version: (await objects.head(ref.key))?.version,
          });
          const manifestRef = manifestRefFor(
            sessionId,
            0,
            "attempt-1",
            randomUUID().replaceAll("-", ""),
          );
          const prefix = manifestRef.slice(0, manifestRef.lastIndexOf("/") + 1);
          const bundle = await createGitBundle({ message: sessionId });
          const bundleKey = `${prefix}workspace.bundle`;
          await objects.putImmutable(bundleKey, bundle.bytes);
          const manifest: CheckpointManifest = {
            createdAt: new Date(0).toISOString(),
            cwd: "/workspace",
            engine: "claude",
            resume: engineSession,
            revision: 0,
            runtime: {
              ...CLAUDE_RUNTIME_FINGERPRINT,
              profileSha256: "0".repeat(64),
            },
            sessionId,
            transcripts: {
              root: {
                ...captured.root,
                parts: await Promise.all(captured.root.parts.map(pin)),
              },
              subagents: {},
            },
            version: 2,
            workspace: {
              bundle: await pin({
                bytes: bundle.bytes.byteLength,
                key: bundleKey,
                sha256: bundle.sha256,
              }),
              gitCommit: bundle.commit,
              untracked: [],
            },
          };
          const sealed = claudeCheckpointCodec.encode(manifest);
          const put = await objects.putImmutable(manifestRef, sealed.bytes);
          if (put.outcome !== "created")
            throw new Error("manifest not created");
          await pool.query(
            `INSERT INTO sessions (id, owner_id, repo_url, branch, status, admission_state, checkpoint_revision)
           VALUES ($1, 'owner-carry', 'https://example.invalid/app.git', 'main', 'stopped', 'stopped', 0)`,
            [sessionId],
          );
          await pool.query(
            `INSERT INTO checkpoints (session_id, revision, manifest_ref, manifest_sha256, manifest_version, versions_held)
           VALUES ($1, 0, $2, $3, $4, true)`,
            [sessionId, manifestRef, sealed.sha256, put.version],
          );
          return {
            keys: [manifestRef, ...refsOf(manifest).map((ref) => ref.key)],
            manifestRef,
            manifestSha256: sealed.sha256,
            sessionId,
          };
        }

        // One stop per way the bucket is found again (kept, recreated, lost,
        // differs), and the re-pin whose manifests could not be kept: only
        // the real checkpoint-pins-cli.ts shows the row stays as it was. A
        // count off after the re-pin, and a re-pin that refuses, are the
        // fake compose scenes' of "upgrade and the LocalStack bucket".
        test.each([
          ["a stop right after the upload", "stop-after-upload", "recreated"],
          [
            "a stop after the count, before the copy went",
            "stop-after-count",
            "kept",
          ],
          [
            "a stop after the count, then LocalStack recreated",
            "stop-after-count",
            "lost",
          ],
          [
            "a re-pin that could not keep its manifests",
            "record-blocked",
            "recreated",
          ],
          [
            "a bucket with as many objects as the copy, one of other bytes",
            "stop-after-count",
            "differs",
          ],
        ] as const)(
          "after %s, the same upgrade comes back with the checkpoint restorable",
          async (_, stop, bucketThen) => {
            // Bun only says that a scene timed out: one still running late
            // prints where it is and what it runs.
            const started = Date.now();
            const reached: string[] = [];
            const at = (stage: string) =>
              reached.push(
                `+${Math.round((Date.now() - started) / 1000)}s ${stage}`,
              );
            let dockerLog = "";
            const watchdog = setTimeout(async () => {
              const ps = Bun.spawn(["ps", "-eo", "pid,ppid,stat,etime,args"], {
                stdout: "pipe",
              });
              const running = (await new Response(ps.stdout).text())
                .split("\n")
                .filter((line) =>
                  /test-ops|-cli\.ts|localstack-recreated/.test(line),
                );
              const docker = await readFile(dockerLog, "utf8").catch(() => "");
              console.error(
                [
                  `still running: ${stop}, bucket ${bucketThen}`,
                  ...reached,
                  "last docker and bun calls:",
                  ...docker.trimEnd().split("\n").slice(-8),
                  "processes:",
                  ...running,
                ].join("\n"),
              );
            }, 150_000);
            at("database and bucket");
            await withTempDatabase(async (database) => {
              await withLocalstackBucket(
                async (bucket) => {
                  await bucket.s3.send(
                    new PutBucketEncryptionCommand({
                      Bucket: bucket.bucket,
                      ServerSideEncryptionConfiguration: {
                        Rules: [
                          {
                            ApplyServerSideEncryptionByDefault: {
                              SSEAlgorithm: "AES256",
                            },
                          },
                        ],
                      },
                    }),
                  );
                  const objects = createCheckpointObjectStore({
                    bucket: bucket.bucket,
                    client: bucket.s3,
                  });
                  const pool = new Pool({ connectionString: database.url });
                  try {
                    at("seed");
                    const seeded = await seedCheckpoint(objects, pool);
                    const pg = new URL(database.url);
                    const settings = {
                      POSTGRES_DB: database.name,
                      POSTGRES_PASSWORD: decodeURIComponent(pg.password),
                      POSTGRES_USER: decodeURIComponent(pg.username),
                    };
                    // The real server's refusal is told from a failed login.
                    expect(
                      await databaseTakesPassword(
                        {
                          services: {
                            postgres: {
                              environment: {
                                ...settings,
                                POSTGRES_PASSWORD:
                                  randomBytes(16).toString("hex"),
                              },
                            },
                          },
                        },
                        Number(pg.port || "5432"),
                      ),
                    ).toBe(false);
                    const ls = new URL(bucket.env.endpoint);
                    const {
                      dir,
                      calls,
                      world,
                      carry,
                      upgrade,
                      steps,
                      pending,
                    } = await installation(
                      {
                        "df-kb": "1000000",
                        "hash-running": "old",
                        "inspect-env": [
                          `AWS_DEFAULT_REGION=${bucket.env.region}`,
                          `AWS_ACCESS_KEY_ID=${bucket.env.accessKeyId}`,
                          `AWS_SECRET_ACCESS_KEY=${bucket.env.secretAccessKey}`,
                          `POSTGRES_USER=${decodeURIComponent(pg.username)}`,
                          // Changed since: the setting below has the one
                          // the database takes.
                          `POSTGRES_PASSWORD=${randomBytes(16).toString("hex")}`,
                          `POSTGRES_DB=${database.name}`,
                        ].join("\n"),
                        "localstack-addr": `127.0.0.1:${ls.port || "4566"}`,
                        "manifest-refs": seeded.manifestRef,
                        // test-ops.sh hands compose no AWS_* of its own.
                        "on-recreate": [
                          `AWS_ENDPOINT_URL='${bucket.env.endpoint}'`,
                          `AWS_REGION='${bucket.env.region}'`,
                          `AWS_ACCESS_KEY_ID='${bucket.env.accessKeyId}'`,
                          `AWS_SECRET_ACCESS_KEY='${bucket.env.secretAccessKey}'`,
                          `"${bun}" "${join(repoRoot, "tests/fixtures/localstack-recreated.ts")}" "${bucket.bucket}"`,
                        ].join(" "),
                        "postgres-addr": `127.0.0.1:${pg.port || "5432"}`,
                        sessions: seeded.sessionId,
                        [stop]: "1",
                      },
                      bucket.bucket,
                      settings,
                    );
                    // The real scripts; each stop happens once, where a run
                    // interrupted there would have stopped.
                    await writeFile(
                      join(dir, "bin", "bun"),
                      `#!/bin/sh
case "$*" in *check-render*) cat >/dev/null; exit 0 ;; esac
case "$*" in *object-store-cli.ts*|*checkpoint-pins-cli.ts*) echo "bun $2 $3 $4 $5" >> "${calls}" ;; esac
once() { [ -e "${world}/$1" ] && rm "${world}/$1"; }
case "$*" in
  *"object-store-cli.ts count")
    if once stop-after-count; then "${bun}" "$@" >/dev/null; exit 130; fi ;;
  *"object-store-cli.ts upload "*)
    if once stop-after-upload; then "${bun}" "$@" >/dev/null || exit 1; exit 130; fi ;;
  *"checkpoint-pins-cli.ts repin "*)
    if once record-blocked; then : > "${carry}/repinned"; fi ;;
esac
exec "${bun}" "$@"
`,
                      { mode: 0o755 },
                    );
                    dockerLog = calls;
                    at("upgrade that stops");
                    const stopped = await upgrade();
                    at("after the stop");
                    expect(stopped.exitCode).toBe(1);
                    // Where it stopped, and no earlier.
                    expect(stopped.stderr).toContain(
                      {
                        "record-blocked": "error: the re-pin refused",
                        "stop-after-count":
                          "error: could not count the objects in",
                        "stop-after-upload": "error: the upload stopped;",
                      }[stop],
                    );
                    expect(stopped.stderr).not.toContain(
                      "already holds an object",
                    );
                    expect(stopped.stderr).toContain(
                      `the copy stays in ${carry} — run the same upgrade again`,
                    );
                    expect(await pending()).toBe(true);
                    if (stop === "record-blocked") {
                      // A row is renamed only once the manifests it names are
                      // kept: with the keeping refused, the row stays as it was,
                      // and no manifest was written, so the bucket is short of
                      // the copy and the same upgrade fills it again.
                      const named = await pool.query<{
                        manifest_sha256: string;
                      }>(
                        "SELECT manifest_sha256 FROM checkpoints WHERE session_id = $1",
                        [seeded.sessionId],
                      );
                      expect(named.rows[0]?.manifest_sha256).toBe(
                        seeded.manifestSha256,
                      );
                      await rm(join(carry, "repinned"));
                    }
                    if (bucketThen === "differs") {
                      const key = seeded.keys[1] ?? "";
                      await bucket.deletePrefix(key);
                      await bucket.s3.send(
                        new PutObjectCommand({
                          Body: "other bytes",
                          Bucket: bucket.bucket,
                          Key: key,
                        }),
                      );
                      at("upgrade that refuses");
                      const refused = await upgrade();
                      expect(refused.exitCode).toBe(1);
                      expect(refused.stderr).toContain("already holds the");
                      expect(refused.stderr).toContain(
                        "does not match the manifest",
                      );
                      expect(refused.stderr).toContain(
                        "restart the LocalStack container first",
                      );
                      expect(refused.stderr).not.toContain("most likely");
                      // The restart the message names leaves the bucket empty.
                      await bucket.deletePrefix("");
                    }
                    if (bucketThen === "lost") await bucket.deletePrefix("");
                    const versions = async () =>
                      Promise.all(
                        seeded.keys.map(
                          async (key) => (await objects.head(key))?.version,
                        ),
                      );
                    const before = await versions();

                    await writeFile(calls, "");
                    at("upgrade again");
                    const again = await upgrade();
                    at("after the second upgrade");
                    expect(again.stderr).toContain("upgrade: done");
                    expect(again.exitCode).toBe(0);
                    const recreated = (await steps()).includes(
                      "up --force-recreate localstack",
                    );
                    expect(recreated).toBe(bucketThen !== "kept");
                    // A bucket the stopped run left whole is the one that stays.
                    if (bucketThen === "kept")
                      expect(await versions()).toEqual(before);
                    expect(await exists(carry)).toBe(false);
                    expect(await pending()).toBe(false);

                    at("restore plans");
                    // Not spawnSync: it blocks the loop the other scenes,
                    // side by side in this process, run on.
                    const plans = Bun.spawn(
                      [
                        bun,
                        "run",
                        join(repoRoot, "scripts/lib/checkpoint-pins-cli.ts"),
                        "plans",
                      ],
                      {
                        cwd: repoRoot,
                        env: {
                          ...process.env,
                          AWS_ACCESS_KEY_ID: bucket.env.accessKeyId,
                          AWS_ENDPOINT_URL: bucket.env.endpoint,
                          AWS_REGION: bucket.env.region,
                          AWS_SECRET_ACCESS_KEY: bucket.env.secretAccessKey,
                          DATABASE_URL: database.url,
                          S3_BUCKET: bucket.bucket,
                        },
                        stdout: "pipe",
                      },
                    );
                    const out = await new Response(plans.stdout).text();
                    expect(out).toContain(
                      `PASS ${seeded.sessionId}@0 plan: ready under locked`,
                    );
                    expect(await plans.exited).toBe(0);
                  } finally {
                    at("closing the pool");
                    await pool.end();
                    at("emptying the bucket and dropping the database");
                  }
                },
                { objectLock: true, prefix: "test-ops-carry" },
              );
            }).finally(() => clearTimeout(watchdog));
          },
          180_000,
        );
      },
    );
  });

  // A stack a compose down or a host restart left down. deploy refuses it (a
  // release is recorded) and upgrade needs a running postgres; start is the one
  // way back, on the volumes that stayed.
  test.each(["start", "stop"])(
    "%s needs a deployed release and touches no container without one",
    async (verb) => {
      const result = await run([verb], env);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toMatch(/no release is deployed/);
      expect(await dockerCalls()).toBe("");
      expect(
        await readFile(join(dir, "state", "history.log"), "utf8").catch(
          () => null,
        ),
      ).toBeNull();
    },
  );

  // A full disk fails the quota probe too; the scheduler that start and
  // upgrade bring up is what reclaims finished workspaces then.
  test.each(["start", "upgrade"])(
    "%s does not run the quota probe",
    async (verb) => {
      const docker = await deployedSameWorker();
      await writeFile(
        join(dir, "bin", "docker"),
        docker.replace(
          "esac\nexit 0",
          'esac\ncase "$*" in "volume create"*) exit 1 ;; esac\nexit 0',
        ),
        { mode: 0o755 },
      );
      const args =
        verb === "start" ? [verb] : [verb, join(dir, "release.json")];
      const result = await run(args, env);
      expect(result.exitCode).toBe(0);
      expect(await dockerCalls()).not.toContain("volume create");
    },
  );

  test("deploy still refuses a host with a recorded release", async () => {
    await deployedSameWorker();
    const result = await run(["deploy", join(dir, "release.json")], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("a release is already deployed");
  });

  test("start brings the deployed release up again on the kept volumes", async () => {
    await deployedSameWorker();
    const result = await run(["start"], env);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("start: done");
    const called = await dockerCalls();
    expect(called).toContain("up -d --wait");
    expect(called).not.toContain(" down");
    expect(called).not.toMatch(/ rm( .*)? -v/);
    expect(await readFile(join(dir, "state", "history.log"), "utf8")).toContain(
      " start by ",
    );
    expect(
      await readFile(join(dir, "state", "pending.json"), "utf8").catch(
        () => null,
      ),
    ).toBeNull();
  });

  test("a start that fails names a cleanup that needs neither current.json nor a compose file", async () => {
    const docker = await deployedSameWorker();
    await writeFile(
      join(dir, "bin", "docker"),
      docker.replace(
        "esac\nexit 0",
        'esac\ncase "$*" in *" up -d"*) exit 1 ;; esac\nexit 0',
      ),
      { mode: 0o755 },
    );
    const result = await run(["start"], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      `echo '{"services":{"x":{"image":"alpine:3","networks":["default","postgres"]}},"networks":{"default":{},"postgres":{}}}' | docker compose --project-name werft-test-ops -f - down --remove-orphans`,
    );
    expect(result.stderr).not.toMatch(/ -v( |$)|--volumes/);
  });

  test("start refuses while an upgrade has not finished", async () => {
    await deployedSameWorker();
    await writeFile(join(dir, "state", "pending.json"), "{}");
    const result = await run(["start"], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("an upgrade to");
    expect(await dockerCalls()).not.toContain(" up ");
  });

  test("start refuses an installation deploy never recorded", async () => {
    await deployedSameWorker();
    await rm(join(dir, "state", "installation"));
    const result = await run(["start"], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("installation is missing");
    expect(await dockerCalls()).not.toContain(" up ");
  });

  test("start refuses compose files that are not the release's", async () => {
    await deployedSameWorker();
    const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
    // HEAD is not the source commit, and infra/ differs between the two.
    await writeFile(
      join(dir, "bin", "git"),
      `#!/bin/sh\ncase "$*" in *rev-parse*) echo not-${manifest.source_commit} ;; *diff*) exit 1 ;; esac\nexit 0\n`,
      { mode: 0o755 },
    );
    const result = await run(["start"], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("its infra/ differs");
    expect(await dockerCalls()).not.toContain(" up ");
  });

  test("start accepts another commit whose infra/ is the release's", async () => {
    await deployedSameWorker();
    const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
    await writeFile(
      join(dir, "bin", "git"),
      `#!/bin/sh\ncase "$*" in *rev-parse*) echo not-${manifest.source_commit} ;; esac\nexit 0\n`,
      { mode: 0o755 },
    );
    const result = await run(["start"], env);
    expect(result.exitCode).toBe(0);
    expect(await dockerCalls()).toContain("up -d --wait");
  });

  // A CONSOLE_ORIGIN or port changed in the env file after deploy: start on
  // the running release hands compose that file with no --no-recreate, so
  // compose recreates what the change touches. The bundle refuses upgrade.
  test("start reapplies a changed env file to the running release", async () => {
    const docker = await deployedSameWorker();
    const render = JSON.stringify({
      "x-test-ops-api-url": "http://127.0.0.1:13100",
      services: {
        postgres: {
          environment: { POSTGRES_DB: "sessions", POSTGRES_USER: "postgres" },
        },
        scheduler: { environment: { EXECUTION_INSTALLATION_ID: "t" } },
      },
    });
    const requests = join(dir, "curl-calls");
    await writeFile(
      join(dir, "bin", "docker"),
      docker
        .replace(/echo '\{"services".*' ;;/, `echo '${render}' ;;`)
        .replace(
          "esac\nexit 0",
          'esac\ncase "$*" in *" ps -q localstack") echo running ;; *" port localstack 4566") echo 127.0.0.1:4566 ;; *" config --hash localstack") echo "localstack same" ;; *config-hash*) echo same ;; "ps -a --filter status="*) echo api ;; esac\nexit 0',
        ),
      { mode: 0o755 },
    );
    await writeFile(
      join(dir, "bin", "curl"),
      `#!/bin/sh\necho "$*" >> "${requests}"\necho '{"status":"ready"}'\n`,
      { mode: 0o755 },
    );
    const result = await run(["start"], env);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("start: done");
    const up = (await dockerCalls())
      .split("\n")
      .filter((line) => line.includes(" up -d"));
    expect(up).toEqual([
      expect.stringContaining(
        `--env-file ${env.TEST_OPS_ENV_FILE} --profile apps`,
      ),
      expect.stringMatching(/--no-recreate conversation-runtime$/),
    ]);
    // slack reads CONSOLE_ORIGIN too, and maintenance runs nowhere else:
    // compose starts only the services named and their dependencies.
    expect(up[0]).toEndWith(
      "up -d --wait --wait-timeout 600 api scheduler reconciler slack maintenance",
    );
    expect(up[0]).not.toContain("--no-recreate");
    expect(await dockerCalls()).not.toMatch(/ (down|stop)( |$)/m);
    expect(await readFile(requests, "utf8")).toContain(
      "http://127.0.0.1:13100/readyz",
    );
  });

  // An upgrade that stops the writers and then cannot list the sessions
  // reopens the recorded release. compose creates any service with no
  // container yet (slack and maintenance on an installation an older start
  // made), so the reopen must hand compose the recorded images.
  test.each([[[]], [["--no-conversation-runtime"]]])(
    "an upgrade that stops short reopens on the recorded release's images, told %j",
    async (told) => {
      const docker = await deployedSameWorker();
      const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
      const target = {
        ...manifest,
        images: {
          ...manifest.images,
          control_host: manifest.images.control_host.replace(
            /1{64}/,
            "5".repeat(64),
          ),
          worker: manifest.images.worker.replace(/2{64}/, "6".repeat(64)),
        },
      };
      await writeFile(join(dir, "release.json"), JSON.stringify(target));
      const listed = join(dir, "listed");
      await writeFile(
        join(dir, "bin", "docker"),
        docker
          .replace('echo "$*" >> ', 'echo "API_IMAGE=$API_IMAGE $*" >> ')
          .replace(
            "esac\nexit 0",
            // And a runtime container of another definition is running.
            `esac\ncase "$*" in *"SELECT DISTINCT session_id"*) echo x >> "${listed}"; [ "$(grep -c . "${listed}")" -lt 3 ] || exit 1 ;; *" config --hash conversation-runtime") echo "conversation-runtime new" ;; *" ps -aq conversation-runtime") echo old1 ;; "ps -aq --filter label=com.docker.compose.project="*"service=conversation-runtime") echo old1 ;; "inspect --format"*) echo old ;; esac\nexit 0`,
          ),
        { mode: 0o755 },
      );
      const result = await run(
        ["upgrade", join(dir, "release.json"), ...told],
        env,
      );
      expect(result.stderr).toContain("could not list the sessions");
      // What the refused upgrade was told is not kept.
      expect(
        await Bun.file(join(dir, "state", "no-conversation-runtime")).exists(),
      ).toBe(false);
      expect(result.exitCode).toBe(1);
      const up = (await dockerCalls())
        .split("\n")
        .filter((line) => line.includes(" up -d"));
      // migrate is not run again: what stopped needs nothing of it.
      expect(up).toEqual([
        expect.stringMatching(
          /--no-recreate postgres egress-proxy localstack$/,
        ),
        expect.stringContaining("--no-recreate --no-deps api "),
        expect.stringMatching(/--no-recreate --no-deps conversation-runtime$/),
      ]);
      for (const line of up)
        expect(line).toStartWith(`API_IMAGE=${manifest.images.control_host} `);
      // Reopening replaces nothing: the runtime that was answering stays.
      expect(await dockerCalls()).not.toMatch(/ (stop|rm -v) old1$/m);
      expect(
        await readFile(join(dir, "state", "pending.json"), "utf8").catch(
          () => null,
        ),
      ).toBeNull();
    },
  );

  test("stop takes the containers down and never the volumes", async () => {
    await deployedSameWorker();
    const result = await run(["stop"], env);
    expect(result.exitCode).toBe(0);
    const called = await dockerCalls();
    expect(called).toMatch(
      / stop api slack scheduler reconciler maintenance$/m,
    );
    expect(called).toContain("down --remove-orphans");
    expect(called).not.toMatch(/(^| )-v( |$)|--volumes/m);
    expect(await readFile(join(dir, "state", "history.log"), "utf8")).toContain(
      " stop by ",
    );
  });

  // A host with nothing deployed, on the same stubs.
  async function freshHost(migrateSaid = SEEDED) {
    const docker = await deployedSameWorker();
    await rm(join(dir, "state"), { recursive: true });
    await writeFile(
      join(dir, "bin", "docker"),
      docker.replace(SEEDED, migrateSaid),
      { mode: 0o755 },
    );
  }

  test("deploy refuses when the database lacks the settings document", async () => {
    await freshHost(NOT_SEEDED);
    const missing = await run(["deploy", join(dir, "release.json")], env);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain(
      "the database does not hold the settings document",
    );
  });

  test("deploy stops at the quota probe before anything starts", async () => {
    await freshHost();
    const docker = await readFile(join(dir, "bin", "docker"), "utf8");
    await writeFile(
      join(dir, "bin", "docker"),
      docker.replace(
        "esac\nexit 0",
        'esac\ncase "$*" in "volume create"*) exit 1 ;; esac\nexit 0',
      ),
      { mode: 0o755 },
    );
    const result = await run(["deploy", join(dir, "release.json")], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("the workspace quota probe failed");
    expect(await dockerCalls()).not.toContain(" up ");
  });

  test("deploy with the document in the database records the release", async () => {
    await freshHost();
    const result = await run(["deploy", join(dir, "release.json")], env);
    expect(result.stderr).toContain("deploy: done");
    expect(result.exitCode).toBe(0);
    expect(await dockerCalls()).toContain("logs --no-color --no-log-prefix");
  });

  const OVERLAY = `-f ${repoRoot}/infra/compose.conversation-runtime.yml`;
  const started = async () =>
    (await dockerCalls())
      .split("\n")
      .filter((line) => line.includes(" up ") && !line.endsWith(" postgres"));

  test("deploy lays the overlay and starts the runtime unasked, and the upgrade after it does too", async () => {
    await freshHost();
    const release = join(dir, "release.json");
    const deployed = await run(["deploy", release], env);
    expect(deployed.exitCode).toBe(0);
    await writeFile(calls, "");
    expect((await run(["upgrade", release], env)).exitCode).toBe(0);
    const [apps, runtime] = await started();
    expect(apps).toContain(OVERLAY);
    expect(apps).toEndWith("slack maintenance");
    expect(runtime).toContain(OVERLAY);
    expect(runtime).toEndWith("--no-recreate conversation-runtime");
  });

  test("deploy --no-conversation-runtime starts no runtime, and the upgrade after it starts none", async () => {
    await freshHost();
    const release = join(dir, "release.json");
    const deployed = await run(
      ["deploy", release, "--no-conversation-runtime"],
      env,
    );
    expect(deployed.exitCode).toBe(0);
    expect((await run(["upgrade", release], env)).exitCode).toBe(0);
    for (const line of await started()) {
      expect(line).not.toContain(OVERLAY);
      expect(line).not.toEndWith("conversation-runtime");
    }
  });

  // A runtime container found as compose labels it, its overlay left out.
  const runtimeLeft = (docker: string) =>
    writeFile(
      join(dir, "bin", "docker"),
      docker.replace(
        "esac\nexit 0",
        'esac\ncase "$*" in "ps -aq --filter label=com.docker.compose.project="*"service=conversation-runtime") echo old1 ;; esac\nexit 0',
      ),
      { mode: 0o755 },
    );
  const removals = async () =>
    (await dockerCalls())
      .split("\n")
      .filter((line) => /^(stop|rm) /.test(line));

  test("start --no-conversation-runtime removes the running runtime, and the installation keeps that", async () => {
    await runtimeLeft(await deployedSameWorker());
    const off = await run(["start", "--no-conversation-runtime"], env);
    expect(off.exitCode).toBe(0);
    expect(await removals()).toEqual(["stop old1", "rm -v old1"]);
    await writeFile(calls, "");
    expect((await run(["start"], env)).exitCode).toBe(0);
    expect(await started()).toHaveLength(1);
  });

  test("upgrade --no-conversation-runtime removes the running runtime, starts none, and the installation keeps that", async () => {
    await runtimeLeft(await deployedSameWorker());
    const release = join(dir, "release.json");
    const off = await run(
      ["upgrade", release, "--no-conversation-runtime"],
      env,
    );
    expect(off.exitCode).toBe(0);
    expect(await removals()).toEqual(["stop old1", "rm -v old1"]);
    expect((await started()).join("\n")).not.toContain("conversation-runtime");
    await writeFile(calls, "");
    expect((await run(["upgrade", release], env)).exitCode).toBe(0);
    expect(await started()).toHaveLength(1);
  });

  test("an upgrade that stopped on the runtime is run again with --no-conversation-runtime and finishes", async () => {
    const release = join(dir, "release.json");
    const docker = await deployedSameWorker();
    await runtimeLeft(
      docker.replace(
        "esac\nexit 0",
        'esac\ncase "$*" in *" up -d"*" conversation-runtime") exit 1 ;; esac\nexit 0',
      ),
    );
    const stopped = await run(["upgrade", release], env);
    expect(stopped.exitCode).toBe(1);
    expect(stopped.stderr).toContain("start failed");
    expect((await run(["start"], env)).stderr).toContain("did not finish");

    const off = await run(
      ["upgrade", release, "--no-conversation-runtime"],
      env,
    );
    expect(off.stderr).toContain("upgrade: done");
    expect(off.exitCode).toBe(0);
    expect((await run(["start"], env)).exitCode).toBe(0);
  });

  test("reset takes the runtime's volume and network down too, turned off or not", async () => {
    await deployedSameWorker();
    expect(
      (await run(["start", "--no-conversation-runtime"], env)).exitCode,
    ).toBe(0);
    await writeFile(calls, "");
    expect((await run(["reset", "--yes"], env)).exitCode).toBe(0);
    const [down] = (await dockerCalls())
      .split("\n")
      .filter((line) => line.includes(" down "));
    expect(down).toContain(OVERLAY);
  });

  test("upgrade --conversation-runtime turns it back on", async () => {
    await deployedSameWorker();
    const release = join(dir, "release.json");
    expect(
      (await run(["start", "--no-conversation-runtime"], env)).exitCode,
    ).toBe(0);
    await writeFile(calls, "");
    expect(
      (await run(["upgrade", release, "--conversation-runtime"], env)).exitCode,
    ).toBe(0);
    const [, runtime] = await started();
    expect(runtime).toContain(OVERLAY);
    await writeFile(calls, "");
    expect((await run(["start"], env)).exitCode).toBe(0);
    expect(await started()).toHaveLength(2);
  });

  test("start --conversation-runtime turns it back on, and the installation keeps that", async () => {
    await deployedSameWorker();
    expect(
      (await run(["start", "--no-conversation-runtime"], env)).exitCode,
    ).toBe(0);
    expect((await run(["start", "--conversation-runtime"], env)).exitCode).toBe(
      0,
    );
    await writeFile(calls, "");
    expect((await run(["start"], env)).exitCode).toBe(0);
    const [, runtime] = await started();
    expect(runtime).toContain(OVERLAY);
    expect(runtime).toEndWith("--no-recreate conversation-runtime");
  });

  test("start replaces the runtime containers of an older definition one at a time, and no other", async () => {
    const docker = await deployedSameWorker();
    await writeFile(
      join(dir, "bin", "docker"),
      docker.replace(
        "esac\nexit 0",
        `esac
case "$*" in
  *" config --hash conversation-runtime") echo "conversation-runtime new" ;;
  *" ps -aq conversation-runtime") echo old1; echo current; echo old2 ;;
  "inspect --format"*" current") echo new ;;
  "inspect --format"*) echo old ;;
esac
exit 0`,
      ),
      { mode: 0o755 },
    );
    expect((await run(["start", "--conversation-runtime"], env)).exitCode).toBe(
      0,
    );
    const changes = (await dockerCalls())
      .split("\n")
      .flatMap((line) =>
        line.endsWith("--no-recreate conversation-runtime")
          ? ["up"]
          : /^(stop|rm) /.test(line)
            ? [line]
            : [],
      );
    expect(changes).toEqual([
      "stop old1",
      "rm -v old1",
      "up",
      "stop old2",
      "rm -v old2",
      "up",
      "up",
    ]);
  });

  test("a worker image that is not a Claude one leaves only the runtime out, and says why", async () => {
    await freshHost();
    const docker = await readFile(join(dir, "bin", "docker"), "utf8");
    await writeFile(
      join(dir, "bin", "docker"),
      docker.replace(
        "esac\nexit 0",
        `esac\ncase "$*" in *image-runtime.ts) echo '{"engine":"codex"}' ;; esac\nexit 0`,
      ),
      { mode: 0o755 },
    );
    const result = await run(["deploy", join(dir, "release.json")], env);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("is not a Claude one");
    expect((await started()).join("\n")).not.toContain("conversation-runtime");
  });

  test.each([
    ["8589934592", 1, "takes 2560 MiB of this daemon's 8192 MiB", false],
    ["4294967296", 2, "takes 5120 MiB of this daemon's 4096 MiB", true],
    ["", 1, "takes 2560 MiB; this daemon's memory could not be read", false],
  ])(
    "preflight shows the daemon memory %j against %d runtime(s) and refuses nothing",
    async (total, replicas, line, warns) => {
      const docker = await deployedSameWorker();
      const render = JSON.stringify({
        services: {
          postgres: {
            environment: { POSTGRES_DB: "sessions", POSTGRES_USER: "postgres" },
          },
          scheduler: { environment: { EXECUTION_INSTALLATION_ID: "t" } },
          "conversation-runtime": { deploy: { replicas } },
        },
      });
      await writeFile(
        join(dir, "bin", "docker"),
        docker
          .replace(/echo '\{"services".*' ;;/, `echo '${render}' ;;`)
          .replace(
            "esac\nexit 0",
            `esac\ncase "$*" in "info --format"*) echo '${total}' ;; esac\nexit 0`,
          ),
        { mode: 0o755 },
      );
      const result = await run(["preflight"], env);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain(line);
      expect(result.stderr.includes("WARNING")).toBe(warns);
    },
  );

  test("preflight refuses a runtime count of 0 and names the option that leaves the runtime out", async () => {
    const docker = await deployedSameWorker();
    const render = JSON.stringify({
      services: {
        postgres: {
          environment: { POSTGRES_DB: "sessions", POSTGRES_USER: "postgres" },
        },
        scheduler: { environment: { EXECUTION_INSTALLATION_ID: "t" } },
        "conversation-runtime": { deploy: { replicas: 0 } },
      },
    });
    await writeFile(
      join(dir, "bin", "docker"),
      docker.replace(/echo '\{"services".*' ;;/, `echo '${render}' ;;`),
      { mode: 0o755 },
    );
    const result = await run(["preflight"], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("--no-conversation-runtime");
  });

  test("a deploy or start that fails to start the apps still records the runtime choice", async () => {
    const off = join(dir, "state", "no-conversation-runtime");
    const failUp = async () => {
      const path = join(dir, "bin", "docker");
      await writeFile(
        path,
        (await readFile(path, "utf8")).replace(
          "esac\nexit 0",
          'esac\ncase "$*" in *" up -d"*" api scheduler "*) exit 1 ;; esac\nexit 0',
        ),
      );
    };
    await freshHost();
    await failUp();
    const deployed = await run(
      ["deploy", join(dir, "release.json"), "--no-conversation-runtime"],
      env,
    );
    expect(deployed.exitCode).toBe(1);
    expect(deployed.stderr).toContain("start failed");
    expect(await Bun.file(off).exists()).toBe(true);

    await rm(join(dir, "state"), { recursive: true });
    await deployedSameWorker();
    await failUp();
    const restarted = await run(["start", "--no-conversation-runtime"], env);
    expect(restarted.stderr).toContain("start failed");
    expect(await Bun.file(off).exists()).toBe(true);
  });

  // The console keeps the settings after deploy: what the document says
  // no longer has to be in the database, and a changed one is not imported.
  test("upgrade neither compares the database with the document nor imports a changed one", async () => {
    const docker = await deployedSameWorker();
    await writeFile(
      join(dir, "bin", "docker"),
      docker.replace(SEEDED, NOT_SEEDED),
      { mode: 0o755 },
    );
    const manifest = JSON.parse(
      await readFile(join(dir, "release.json"), "utf8"),
    );
    await writeFile(
      join(dir, "release.json"),
      JSON.stringify({
        ...manifest,
        settings_digest: `sha256:${"b".repeat(64)}`,
      }),
    );
    const result = await run(["upgrade", join(dir, "release.json")], env);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "the settings document changed; it is not imported into a deployed installation",
    );
    const called = await dockerCalls();
    expect(called).not.toContain("logs --no-color --no-log-prefix migrate");
    expect(called).not.toContain("run --rm --no-deps -T migrate");
  });

  // A settings document the render check refuses (a repository with no GitHub
  // App) stops deploy and upgrade in preflight: no container starts, no
  // pending.json, and the recorded release stays.
  test.each(["deploy", "upgrade"])(
    "%s refuses a settings document the render check rejects before starting anything",
    async (verb) => {
      const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
      await mkdir(join(dir, "state"));
      await writeFile(join(dir, "release.json"), JSON.stringify(manifest));
      await writeFile(
        join(dir, "state", "installation"),
        "project=werft-test-ops\ninstallation=t\nobject_store=localstack",
      );
      if (verb === "upgrade") {
        await writeFile(
          join(dir, "state", "current.json"),
          JSON.stringify(manifest),
        );
        await writeFile(join(dir, "state", "identity"), "installation=t\n");
      }
      const render = JSON.stringify({
        services: {
          postgres: { environment: { POSTGRES_DB: "s", POSTGRES_USER: "p" } },
          scheduler: { environment: { EXECUTION_INSTALLATION_ID: "t" } },
        },
      });
      const stubs: Record<string, string> = {
        docker: `#!/bin/sh
echo "$*" >> "${calls}"
case "$*" in
  version*) echo 28.0.4 ;;
  "compose version --short") echo 2.38.2 ;;
  *" config --format json") echo '${render}' ;;
esac
exit 0
`,
        git: `#!/bin/sh\ncase "$*" in *rev-parse*) echo ${manifest.source_commit} ;; esac\nexit 0\n`,
        curl: `#!/bin/sh\nexit 0\n`,
        bun: `#!/bin/sh\ncase "$*" in *check-render*) echo 'repository sample names no GitHub App' >&2; exit 1 ;; esac\nexec "${process.execPath}" "$@"\n`,
      };
      for (const [name, body] of Object.entries(stubs))
        await writeFile(join(dir, "bin", name), body, { mode: 0o755 });

      const result = await run([verb, join(dir, "release.json")], env);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("repository sample names no GitHub App");
      const called = await dockerCalls();
      expect(called).not.toContain(" up ");
      expect(called).not.toContain(" migrate");
      expect(called).not.toContain(" stop");
      expect(
        await readFile(join(dir, "state", "pending.json"), "utf8").catch(
          () => null,
        ),
      ).toBeNull();
      expect(
        await readFile(join(dir, "state", "current.json"), "utf8").catch(
          () => null,
        ),
      ).toBe(verb === "upgrade" ? JSON.stringify(manifest) : null);
    },
  );

  test("a port compose refuses reaches the operator without its value", async () => {
    await writeFile(
      join(dir, "bin", "docker"),
      `#!/bin/sh\necho 'invalid hostPort: bad-port-marker' >&2\nexit 1\n`,
      { mode: 0o755 },
    );
    const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
    await mkdir(join(dir, "state"));
    await writeFile(
      join(dir, "state", "current.json"),
      JSON.stringify(manifest),
    );
    await writeFile(
      join(dir, "state", "installation"),
      "project=werft-test-ops\ninstallation=t\nobject_store=localstack",
    );
    const result = await run(["status"], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("one port from 1 to 65535");
    expect(result.stderr).toContain("compose refused the installation");
    expect(result.stderr).not.toContain("bad-port-marker");
  });

  test("reseed checks the render before it stops anything", async () => {
    const source = await readFile(script, "utf8");
    const reseed = source.slice(source.indexOf("\nreseed() {"));
    expect(reseed.indexOf("check_render")).toBeGreaterThan(-1);
    expect(reseed.indexOf("check_render")).toBeLessThan(
      reseed.indexOf("stop_writers"),
    );
  });

  test("checks /readyz at the URL the render names", async () => {
    const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
    await mkdir(join(dir, "state"));
    await writeFile(
      join(dir, "state", "current.json"),
      JSON.stringify(manifest),
    );
    await writeFile(
      join(dir, "state", "installation"),
      "project=werft-test-ops\ninstallation=t\nobject_store=localstack",
    );
    const render = JSON.stringify({
      "x-test-ops-api-url": "http://127.0.0.1:13000",
      services: {
        scheduler: { environment: { EXECUTION_INSTALLATION_ID: "t" } },
      },
    });
    const requests = join(dir, "curl-calls");
    await writeFile(
      join(dir, "bin", "docker"),
      `#!/bin/sh\ncase "$*" in *" config --format json") echo '${render}' ;; esac\nexit 0\n`,
      { mode: 0o755 },
    );
    await writeFile(
      join(dir, "bin", "curl"),
      `#!/bin/sh\necho "$*" >> "${requests}"\necho '{"status":"ready"}'\n`,
      { mode: 0o755 },
    );
    const result = await run(["status"], env);
    expect(result.stdout).toContain('readyz: {"status":"ready"}');
    expect(await readFile(requests, "utf8")).toContain(
      "http://127.0.0.1:13000/readyz",
    );
  });

  // The earlier builds a release names (restorableRuntimes) travel from its
  // manifest into the worker image's cached runtime, and from there into the
  // upgrade gate's restore plans. The stubs answer docker (including the
  // bundle's helper image, which runs the real helper on the host), git, curl
  // and bun; every plan the gate asks for lands in `plans`.
  describe("the earlier builds a release names", () => {
    const own = {
      engine: "claude",
      sdkVersion: "0.3.334",
      cliVersion: "2.1.334",
      profileDigestScheme: 2,
    };
    const previousOwn = {
      ...own,
      sdkVersion: "0.3.319",
      cliVersion: "2.1.319",
    };
    const earlier = { sdkVersion: "0.3.319", cliVersion: "2.1.319" };
    const previousEarlier = { sdkVersion: "0.3.300", cliVersion: "2.1.300" };
    const stale = { sdkVersion: "0.3.250", cliVersion: "2.1.250" };
    const imageOf = (digit: string) =>
      `ghcr.io/jeongjaesoon/werft-worker@sha256:${digit.repeat(64)}`;
    const OLD = imageOf("2");
    const NEW = imageOf("6");
    let world: string;

    const testOpsManifest = async (digit: string) => {
      const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
      return {
        ...manifest,
        images: { ...manifest.images, worker: imageOf(digit) },
      };
    };
    const releaseManifest = (
      manifest: Awaited<ReturnType<typeof testOpsManifest>>,
      workerRuntime: object,
    ) => {
      const pinned = (ref: string) => ({
        image: ref.split("@")[0],
        digest: ref.split("@")[1],
      });
      return {
        schema: 1,
        tag: "v0.7.0",
        commit: manifest.source_commit,
        images: {
          "control-host": pinned(manifest.images.control_host),
          worker: pinned(manifest.images.worker),
          "egress-proxy": pinned(manifest.images.egress_proxy),
        },
        workerRuntime,
      };
    };
    const cacheOf = (image: string) =>
      join(dir, "state", "worker-runtimes", `${image.split("@")[1]}.json`);
    const cached = async (image: string) =>
      JSON.parse(await readFile(cacheOf(image), "utf8"));
    const plansAsked = async () =>
      (await readFile(join(world, "plans"), "utf8"))
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => {
          const [, image, restorable] =
            /^plans image=(\S+) restorable=(.*)$/.exec(line) ?? [];
          return [
            image,
            restorable === "none" ? null : JSON.parse(restorable as string),
          ];
        });

    async function stubs(store: "localstack" | "s3") {
      world = join(dir, "world");
      await mkdir(world);
      await mkdir(join(dir, "state", "worker-runtimes"), { recursive: true });
      await writeFile(
        join(world, "render"),
        JSON.stringify({
          services: {
            api: {
              environment: {
                S3_BUCKET: "claude-sessions",
                AWS_REGION: "r",
                AWS_ACCESS_KEY_ID: "k",
                AWS_SECRET_ACCESS_KEY: "s",
              },
            },
            postgres: {
              environment: {
                POSTGRES_DB: "sessions",
                POSTGRES_USER: "postgres",
              },
            },
            scheduler: {
              environment: {
                EXECUTION_INSTALLATION_ID: "t",
                EXECUTION_WORKSPACE_QUOTA: "off",
              },
            },
          },
        }),
      );
      await writeFile(
        join(world, "runtime-6"),
        JSON.stringify({ ...own, profiles: {} }),
      );
      await writeFile(
        join(world, "runtime-2"),
        JSON.stringify({ ...previousOwn, profiles: {} }),
      );
      await writeFile(
        join(world, "release-manifest.json"),
        JSON.stringify(
          releaseManifest(await testOpsManifest("6"), {
            ...own,
            restorableRuntimes: [earlier],
          }),
        ),
      );
      const helper = join(repoRoot, "scripts/lib/test-ops.ts");
      const stubFiles: Record<string, string> = {
        docker: `#!/bin/bash
echo "$*" >> "${calls}"
echo "\${CONTROL_HOST_VERSION-none} \${EGRESS_PROXY_VERSION-none} $*" >> "${world}/told"
args=("$@")
for i in "\${!args[@]}"; do
  case "\${args[i]}" in
    apps/worker/src/image-runtime.ts)
      digest="\${args[i-2]##*@sha256:}"
      cat "${world}/runtime-\${digest:0:1}"
      exit 0 ;;
    /app/scripts/lib/test-ops.ts)
      case "\${args[i+1]}" in
        check-render | probe-store) cat > /dev/null; exit 0 ;;
        release-runtime) [ ! -e "${world}/helper-fails" ] || { echo "the helper image did not run" >&2; exit 1; } ;;
      esac
      exec "${process.execPath}" run "${helper}" "\${args[@]:i+1}" ;;
  esac
done
case "$*" in
  version*) echo 28.0.4 ;;
  "compose version --short") echo 2.38.2 ;;
  *" config --format json") cat "${world}/render" ;;
  *" logs --no-color --no-log-prefix migrate") echo '${SEEDED}' ;;
  *" FROM drizzle.__drizzle_migrations "*) cat "${world}/applied" ;;
  *" port localstack 4566") echo 127.0.0.1:4566 ;;
  *" port postgres 5432") echo 127.0.0.1:5432 ;;
  *" ps -aq localstack") echo ls1 ;;
  "inspect -f"*) printf 'AWS_DEFAULT_REGION=r\\nAWS_ACCESS_KEY_ID=k\\nAWS_SECRET_ACCESS_KEY=s\\n' ;;
  *" exec -T postgres sh -c "*) printf x ;;
esac
exit 0
`,
        git: `#!/bin/sh\ncase "$*" in *rev-parse*) echo ${(await testOpsManifest("6")).source_commit} ;; *"tag --points-at"*) echo v0.7.0 ;; esac\nexit 0\n`,
        curl: `#!/bin/sh\necho '{"status":"ready"}'\n`,
        // The helper and every check but the plans run for real; a tag's
        // manifest comes from the file the host has instead of GitHub.
        bun: `#!/bin/bash
case "$*" in
  *check-render* | *probe-store*) cat > /dev/null; exit 0 ;;
  *checkpoint-pins-cli.ts*)
    image=none restorable=none previous=""
    for arg in "$@"; do
      case "$previous" in
        --image) image="$arg" ;;
        --restorable-runtimes) restorable="$(cat "$arg")" ;;
      esac
      previous="$arg"
    done
    echo "plans image=$image restorable=$restorable" >> "${world}/plans"
    [ ! -e "${world}/plans-fail" ] || { cat "${world}/plans-fail"; exit 5; }
    exit 0 ;;
  *object-store-cli.ts*) exit 0 ;;
esac
args=()
while [ $# -gt 0 ]; do
  if [ "$1" = --tag ]; then
    echo "tag $2" >> "${world}/tags"
    args+=(--file "${world}/release-manifest.json")
    shift 2
  else
    args+=("$1")
    shift
  fi
done
exec "${process.execPath}" "\${args[@]}"
`,
      };
      for (const [name, body] of Object.entries(stubFiles))
        await writeFile(join(dir, "bin", name), body, { mode: 0o755 });
      await writeFile(join(world, "plans"), "");
      await writeFile(join(world, "applied"), appliedRows(BASELINE.migrations));
      await writeFile(
        join(dir, "state", "installation"),
        `project=werft-test-ops\ninstallation=t\nobject_store=${store}`,
      );
    }

    // A deployed release on the old worker image, the old image's runtime
    // cached with a list of its own, and a release.json that names NEW.
    async function deployedOnOld(store: "localstack" | "s3") {
      await stubs(store);
      await writeFile(
        join(dir, "state", "current.json"),
        JSON.stringify(await testOpsManifest("2")),
      );
      await writeFile(
        cacheOf(OLD),
        JSON.stringify({
          ...previousOwn,
          restorableRuntimes: [previousEarlier],
        }),
      );
      await writeFile(
        join(dir, "release.json"),
        JSON.stringify(await testOpsManifest("6")),
      );
    }

    const upgrade = () => run(["upgrade", join(dir, "release.json")], env);

    test.each(["localstack", "s3"] as const)(
      "upgrade on %s caches the release's builds for the new worker image and asks each image's plans with its own list",
      async (store) => {
        await deployedOnOld(store);
        const result = await upgrade();
        expect(result.stderr).toContain("upgrade: done");
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toContain(
          "upgrade: the worker image also resumes checkpoints of SDK 0.3.319 CLI 2.1.319, as its release names",
        );
        expect(await cached(NEW)).toEqual({
          engine: "claude",
          sdkVersion: "0.3.334",
          cliVersion: "2.1.334",
          profileDigestScheme: 2,
          restorableRuntimes: [
            { sdkVersion: "0.3.319", cliVersion: "2.1.319" },
          ],
        });
        // For its version, and for its earlier builds.
        expect(await readFile(join(world, "tags"), "utf8")).toBe(
          "tag v0.7.0\ntag v0.7.0\n",
        );
        // The gate asks twice (writers up, then stopped); each time the
        // target image with its own list, then the replaced image with its.
        const target = [
          NEW,
          [{ sdkVersion: "0.3.319", cliVersion: "2.1.319" }],
        ];
        const previous = [
          OLD,
          [{ sdkVersion: "0.3.300", cliVersion: "2.1.300" }],
        ];
        expect(await plansAsked()).toEqual([
          target,
          previous,
          target,
          previous,
        ]);
      },
      30_000,
    );

    describe("the version the release gives its images", () => {
      const VERSIONS = () => join(dir, "state", "release-versions.json");
      const digest = (digit: string) => `sha256:${digit.repeat(64)}`;
      const CONTROL_HOST = digest("1");
      const EGRESS_PROXY = digest("3");
      // What the last `up` of the apps was given: each image's version and
      // the overlay that hands it on, "none" without either.
      const told = async () => {
        const line = (await readFile(join(world, "told"), "utf8"))
          .split("\n")
          .filter((call) => / up .* api /.test(call))
          .at(-1);
        const [controlHost, egressProxy] = line?.split(" ") ?? [];
        for (const [version, app] of [
          [controlHost, "control-host"],
          [egressProxy, "egress-proxy"],
        ]) {
          const overlay = `-f ${repoRoot}/infra/compose.version.${app}.yml`;
          expect(line?.includes(overlay)).toBe(version !== "none");
        }
        return [controlHost, egressProxy];
      };
      const start = async () => {
        await writeFile(join(world, "told"), "");
        const result = await run(["start"], env);
        expect(result.stderr).toContain("start: done");
        expect(result.exitCode).toBe(0);
        return told();
      };

      test("is kept beside the manifest, which an earlier release's script still reads, and reaches the two images", async () => {
        await deployedOnOld("s3");
        expect((await upgrade()).stderr).toContain("upgrade: done");
        expect(await told()).toEqual(["v0.7.0", "v0.7.0"]);
        expect(JSON.parse(await readFile(VERSIONS(), "utf8"))).toEqual({
          [CONTROL_HOST]: "v0.7.0",
          [EGRESS_PROXY]: "v0.7.0",
        });
        // Every release so far refuses a manifest with any other field.
        const fields = ["images", "settings_digest", "source_commit"];
        const current = await readFile(
          join(dir, "state", "current.json"),
          "utf8",
        );
        expect(Object.keys(JSON.parse(current)).sort()).toEqual(fields);
        const made = await run(
          [
            "manifest",
            join(world, "release-manifest.json"),
            join(world, "release-manifest.json"),
          ],
          env,
        );
        expect(Object.keys(JSON.parse(made.stdout)).sort()).toEqual(fields);
      }, 30_000);

      test("an upgrade that stops half way leaves a manifest of the same fields, and the version is there when it is run again", async () => {
        await deployedOnOld("s3");
        const docker = join(dir, "bin", "docker");
        const whole = await readFile(docker, "utf8");
        await writeFile(
          docker,
          whole.replace(
            'case "$*" in\n  version*)',
            'case "$*" in\n  *" up "*" api "*) exit 1 ;;\n  version*)',
          ),
        );
        expect((await upgrade()).exitCode).toBe(1);
        expect(await readFile(join(dir, "state", "pending.json"), "utf8")).toBe(
          await readFile(join(dir, "release.json"), "utf8"),
        );
        await writeFile(docker, whole);
        expect((await upgrade()).stderr).toContain("upgrade: done");
        expect(await told()).toEqual(["v0.7.0", "v0.7.0"]);
      }, 30_000);

      test.each<[string, string | null, string[]]>([
        ["no file", null, ["none", "none"]],
        ["a file cut short", '{"sha256:1', ["none", "none"]],
        ["a file that is no object", "[]", ["none", "none"]],
        [
          "a version that is no name",
          JSON.stringify({ [CONTROL_HOST]: "", [EGRESS_PROXY]: "v1 x" }),
          ["none", "none"],
        ],
        [
          "the versions of other digests",
          JSON.stringify({ [digest("8")]: "v0.7.0", [digest("9")]: "v0.7.0" }),
          ["none", "none"],
        ],
        [
          "one image of the release beside another",
          JSON.stringify({ [CONTROL_HOST]: "v0.7.0" }),
          ["v0.7.0", "none"],
        ],
      ])(
        "%s stops nothing, and an image without one is told none, not an empty one",
        async (_name, file, versions) => {
          await deployedOnOld("s3");
          if (file !== null) await writeFile(VERSIONS(), file);
          expect(await start()).toEqual(versions);
        },
        30_000,
      );

      test.each([
        ["cannot be read", "{"],
        ["is of another commit", JSON.stringify({ commit: "0" })],
      ])(
        "a release whose manifest %s is upgraded to without one",
        async (_why, manifest) => {
          await deployedOnOld("s3");
          await writeFile(join(world, "release-manifest.json"), manifest);
          const result = await upgrade();
          expect(result.stderr).toContain("upgrade: done");
          expect(result.stderr).toContain(
            "upgrade: the release's version could not be read (above); the images say the commit they were built from",
          );
          expect(await told()).toEqual(["none", "none"]);
        },
        30_000,
      );

      test("a damaged file does not keep the next release's version out", async () => {
        await deployedOnOld("s3");
        await writeFile(VERSIONS(), "{");
        expect((await upgrade()).stderr).toContain("upgrade: done");
        expect(await told()).toEqual(["v0.7.0", "v0.7.0"]);
      }, 30_000);

      test("the overlays name the services on the two images and nothing else", () => {
        const services = layeredServices<{ image?: string }>(TEST_OPS_LAYERS);
        for (const [app, variable, version] of [
          ["control-host", "API_IMAGE", "CONTROL_HOST_VERSION"],
          ["egress-proxy", "EGRESS_PROXY_IMAGE", "EGRESS_PROXY_VERSION"],
        ] as const) {
          const named = servicesOf(`infra/compose.version.${app}.yml`);
          expect(Object.keys(named).sort()).toEqual(
            Object.keys(services)
              .filter((name) =>
                services[name]?.image?.startsWith(`\${${variable}:?`),
              )
              .sort(),
          );
          for (const service of Object.values(named)) {
            expect(service).toEqual({
              environment: {
                WERFT_VERSION: expect.stringContaining(`\${${version}:?`),
              },
            });
          }
        }
      });
    });

    test("an upgrade on S3 looks for no lost file and takes no approval of them", async () => {
      await deployedOnOld("s3");
      const list = join(dir, "list");
      await writeFile(list, "a-file 2026-01-02 1 calls\n");
      const approving = await run(
        ["upgrade", join(dir, "release.json"), "--approve-lost-files", list],
        env,
      );
      expect(approving.stderr).toContain(
        "--approve-lost-files is for LocalStack, which loses its files in a restart; this installation is on s3",
      );
      expect(approving.exitCode).toBe(1);
      expect(await dockerCalls()).not.toContain(" stop ");
      const result = await upgrade();
      expect(result.stderr).toContain("upgrade: done");
      // Nor does it ask the database which moved files there are.
      expect(await dockerCalls()).not.toContain("session_event_archives");
    }, 30_000);

    test("an upgrade that finds a file of moved model calls unreadable stops nothing and offers no approval", async () => {
      await deployedOnOld("localstack");
      await writeFile(
        join(world, "plans-fail"),
        "FAIL archive model-call-archive/w/d/1.jsonl.gz: does not read back\n",
      );
      const result = await upgrade();
      expect(result.stderr).toContain("1 file(s) of moved model calls");
      expect(result.stderr).not.toContain("--approve-sessions");
      expect(result.exitCode).toBe(3);
      expect(await dockerCalls()).not.toContain(" stop ");
    }, 30_000);

    test("a deploy from a bundle caches the builds its own release-manifest.json names", async () => {
      const manifest = await testOpsManifest("6");
      await stubs("localstack");
      const root = join(dir, "bundle");
      const files: Record<string, string> = {
        BUNDLE: JSON.stringify({
          tag: "v0.7.0",
          commit: manifest.source_commit,
        }),
        "release-manifest.json": JSON.stringify(
          releaseManifest(manifest, { ...own, restorableRuntimes: [earlier] }),
        ),
        "scripts/test-ops.sh": await readFile(script, "utf8"),
        "scripts/lib/backup-lib.sh": await readFile(
          join(repoRoot, "scripts/lib/backup-lib.sh"),
          "utf8",
        ),
        "scripts/lib/test-ops.ts": await readFile(
          join(repoRoot, "scripts/lib/test-ops.ts"),
          "utf8",
        ),
      };
      for (const [name, body] of Object.entries(files)) {
        await mkdir(join(root, name, ".."), { recursive: true });
        await writeFile(join(root, name), body);
      }
      await writeFile(
        join(root, "SHA256SUMS"),
        `${Object.entries(files)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(
            ([name, body]) =>
              `${createHash("sha256").update(body).digest("hex")}  ${name}`,
          )
          .join("\n")}\n`,
      );
      await writeFile(join(dir, "release.json"), JSON.stringify(manifest));
      await rm(join(dir, "state", "installation"));
      const deploy = async () => {
        const handle = Bun.spawn(
          [
            "bash",
            join(root, "scripts/test-ops.sh"),
            "deploy",
            join(dir, "release.json"),
          ],
          {
            cwd: dir,
            env: { ...process.env, ...env },
            stderr: "pipe",
            stdout: "pipe",
          },
        );
        const [exitCode, stderr] = await Promise.all([
          handle.exited,
          new Response(handle.stderr).text(),
        ]);
        return { exitCode, stderr };
      };

      const result = await deploy();
      expect(result.stderr).toContain("deploy: done");
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain(
        "deploy: the worker image also resumes checkpoints of SDK 0.3.319 CLI 2.1.319, as its release names",
      );
      expect(await cached(NEW)).toEqual({
        engine: "claude",
        sdkVersion: "0.3.334",
        cliVersion: "2.1.334",
        profileDigestScheme: 2,
        restorableRuntimes: [{ sdkVersion: "0.3.319", cliVersion: "2.1.319" }],
      });
      // The helper ran in the bundle's control-host image, on the bundle's file.
      const helperCall = (await dockerCalls())
        .split("\n")
        .find((call) => call.includes(" release-runtime "));
      expect(helperCall).toContain(`${NEW} ${manifest.source_commit} --file `);
      expect(helperCall).toEndWith("/bundle/release-manifest.json");

      // A helper that cannot run is not a reason to stop: the list the cache
      // held before goes, the deploy finishes, and one line says why.
      await rm(join(dir, "state"), { recursive: true });
      await mkdir(join(dir, "state", "worker-runtimes"), { recursive: true });
      await writeFile(
        cacheOf(NEW),
        JSON.stringify({ ...own, restorableRuntimes: [stale] }),
      );
      await writeFile(join(world, "helper-fails"), "");
      const failed = await deploy();
      expect(failed.stderr).toContain("deploy: done");
      expect(failed.exitCode).toBe(0);
      expect(failed.stderr).toContain(
        "deploy: the release's earlier builds could not be read (above); the worker image resumes only checkpoints of its own build",
      );
      expect(await cached(NEW)).toEqual({
        engine: "claude",
        sdkVersion: "0.3.334",
        cliVersion: "2.1.334",
        profileDigestScheme: 2,
      });
    }, 30_000);

    describe("scripts/verify-restore.sh --restorable-runtimes", () => {
      const verify = async (args: string[]) => {
        const handle = Bun.spawn(
          ["bash", join(repoRoot, "scripts/verify-restore.sh"), ...args],
          {
            cwd: repoRoot,
            env: { ...process.env, ...env },
            stderr: "pipe",
            stdout: "pipe",
          },
        );
        const [exitCode, stderr, stdout] = await Promise.all([
          handle.exited,
          new Response(handle.stderr).text(),
          new Response(handle.stdout).text(),
        ]);
        return { exitCode, stderr, stdout };
      };
      const listed = () => join(dir, "restorable.json");

      beforeEach(async () => {
        await stubs("localstack");
        await writeFile(listed(), JSON.stringify([earlier]));
      });

      test("hands the file's builds to the plans of that image", async () => {
        const result = await verify([
          "--project",
          "werft-test-ops",
          "--image",
          NEW,
          "--restorable-runtimes",
          listed(),
        ]);
        expect(result.exitCode).toBe(0);
        expect(await plansAsked()).toEqual([
          [NEW, [{ sdkVersion: "0.3.319", cliVersion: "2.1.319" }]],
        ]);
      });

      test("asks the plans with the image's own build when no file is named", async () => {
        const result = await verify([
          "--project",
          "werft-test-ops",
          "--image",
          NEW,
        ]);
        expect(result.exitCode).toBe(0);
        expect(await plansAsked()).toEqual([[NEW, null]]);
      });

      test.each([
        [
          "without --image",
          () => ["--restorable-runtimes", listed()],
          "--restorable-runtimes needs --image",
        ],
        [
          "with --record",
          () => ["--image", NEW, "--record", "--restorable-runtimes", listed()],
          "--restorable-runtimes is for the upgrade gate's plans",
        ],
        [
          "of a file that is not there",
          () => ["--image", NEW, "--restorable-runtimes", join(dir, "absent")],
          "--restorable-runtimes file",
        ],
      ])("refuses it %s before reading anything", async (_, extra, message) => {
        const result = await verify([
          "--project",
          "werft-test-ops",
          ...extra(),
        ]);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(message);
        expect(await plansAsked()).toEqual([]);
      });
    });
  });
});

describe("rendered installation", () => {
  let scratch: string;
  let document: string;

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "test-ops-settings-"));
    document = join(scratch, "installation.json");
    await writeFile(document, '{"version":1}\n');
  });

  afterEach(async () => {
    await rm(scratch, { force: true, recursive: true });
  });

  // Placeholders only: the render never leaves this process.
  const filler = (c: string) => c.repeat(16);

  /** The real layers rendered as scripts/test-ops.sh renders them. */
  function compose(store: ObjectStoreMode, settings: Record<string, string>) {
    const { PATH = "", HOME = "" } = Bun.env;
    const digest = (c: string) => `@sha256:${c.repeat(64)}`;
    return Bun.spawnSync(
      [
        "docker",
        "compose",
        "--env-file",
        "/dev/null",
        "--profile",
        "apps",
        ...[...TEST_OPS_LAYERS, TEST_OPS_STORE_LAYERS[store]].flatMap(
          (file) => ["-f", join(repoRoot, file)],
        ),
        "config",
        "--format",
        "json",
      ],
      {
        env: {
          PATH,
          HOME,
          API_IMAGE: `ghcr.io/x/control-host${digest("a")}`,
          WORKER_IMAGE: `ghcr.io/x/worker${digest("b")}`,
          EGRESS_PROXY_IMAGE: `ghcr.io/x/egress-proxy${digest("c")}`,
          POSTGRES_PASSWORD: filler("p"),
          POSTGRES_APP_PASSWORD: filler("q"),
          EGRESS_AUTHORIZER_TOKEN: "t".repeat(32),
          ...(store === "s3" ? { S3_BUCKET: "ops-bucket" } : {}),
          AWS_ACCESS_KEY_ID: filler("i"),
          AWS_SECRET_ACCESS_KEY: filler("s"),
          PLATFORM_SETTINGS_DOCUMENT: document,
          PLATFORM_SECRET_KEY: filler("m"),
          EXECUTION_WORKSPACE_QUOTA: "on",
          EXECUTION_INSTALLATION_ID: "test-ops",
          ...settings,
        },
      },
    );
  }

  /** The layers on an env file alone, as scripts/test-ops.sh hands it to compose. */
  function composeEnvFile(store: ObjectStoreMode, envFile: string) {
    const { PATH = "", HOME = "" } = Bun.env;
    const digest = (c: string) => `@sha256:${c.repeat(64)}`;
    return Bun.spawnSync(
      [
        "docker",
        "compose",
        "--env-file",
        envFile,
        "--profile",
        "apps",
        ...[...TEST_OPS_LAYERS, TEST_OPS_STORE_LAYERS[store]].flatMap(
          (file) => ["-f", join(repoRoot, file)],
        ),
        "config",
        "--format",
        "json",
      ],
      {
        env: {
          PATH,
          HOME,
          API_IMAGE: `ghcr.io/x/control-host${digest("a")}`,
          WORKER_IMAGE: `ghcr.io/x/worker${digest("b")}`,
          EGRESS_PROXY_IMAGE: `ghcr.io/x/egress-proxy${digest("c")}`,
        },
      },
    );
  }

  test.each(["localstack", "s3"] as const)(
    "an init-config file on %s renders as preflight wants it",
    async (store) => {
      const file = join(scratch, "settings");
      const made = Bun.spawnSync(
        [
          "bash",
          join(repoRoot, "scripts/test-ops.sh"),
          "init-config",
          "--console-origin",
          "https://werft.example.com",
          "--settings-document",
          document,
          ...(store === "s3"
            ? ["--aws-region", "ap-northeast-1", "--s3-bucket", "ops-bucket"]
            : []),
        ],
        {
          env: {
            PATH: Bun.env.PATH ?? "",
            HOME: Bun.env.HOME ?? "",
            TEST_OPS_ENV_FILE: file,
            TEST_OPS_OBJECT_STORE: store,
            // Placeholders, not keys.
            AWS_ACCESS_KEY_ID: "IDPLACEHOLDER0000000",
            AWS_SECRET_ACCESS_KEY: "placeholder/secret+value",
          },
        },
      );
      expect(made.stderr.toString()).toContain("init-config: wrote");
      expect(made.exitCode).toBe(0);
      const result = composeEnvFile(store, file);
      expect(result.stderr.toString()).toBe("");
      const model = JSON.parse(result.stdout.toString()) as RenderedModel;
      await checkRender(model, { store });
      expect(model.services?.api?.environment?.CONSOLE_ORIGIN).toBe(
        "https://werft.example.com",
      );
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  function render(
    store: ObjectStoreMode,
    settings: Record<string, string> = {},
  ): RenderedModel {
    const result = compose(store, settings);
    expect(result.stderr.toString()).toBe("");
    return JSON.parse(result.stdout.toString()) as RenderedModel;
  }

  const published = (model: RenderedModel, service: string) =>
    model.services?.[service]?.ports?.map((port) => ({
      host_ip: port.host_ip,
      published: port.published,
      target: port.target,
    }));

  test(
    "without settings the API, postgres and LocalStack keep their loopback ports",
    () => {
      const model = render("localstack");
      expect(published(model, "api")).toEqual([
        { host_ip: "127.0.0.1", published: "3000", target: 3000 },
      ]);
      expect(published(model, "postgres")).toEqual([
        { host_ip: "127.0.0.1", published: "5432", target: 5432 },
      ]);
      expect(published(model, "localstack")).toEqual([
        { host_ip: "127.0.0.1", published: "4566", target: 4566 },
      ]);
      expect(model["x-test-ops-api-url"]).toBe("http://127.0.0.1:3000");
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "the LocalStack port moves only the host side, on loopback",
    async () => {
      const model = render("localstack", {
        TEST_OPS_LOCALSTACK_PORT: "14566",
      });
      expect(published(model, "localstack")).toEqual([
        { host_ip: "127.0.0.1", published: "14566", target: 4566 },
      ]);
      // Services still reach it on the compose network's own port.
      expect(model.services?.api?.environment?.AWS_ENDPOINT_URL).toBe(
        "http://localstack:4566",
      );
      await checkRender(model, { store: "localstack" });
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "on LocalStack the API is a test installation that gives lost checkpoints up at start; on S3 neither is set",
    () => {
      // A name passed through without a value renders as null; the API's are set.
      const environmentOf = (store: ObjectStoreMode) =>
        (render(store).services?.api?.environment ?? {}) as Record<
          string,
          string
        >;
      const trial = environmentOf("localstack");
      expect(trial.INSTALLATION_PROFILE).toBe("test");
      expect(trial.CHECKPOINT_OBJECTS_LOST).toBe("forget");
      // The API's own reading of what the layer hands it: it accepts forget
      // only on a test installation whose object store is LocalStack.
      expect(checkpointStorageConfigFromEnv(trial)).toMatchObject({
        objectsLost: "forget",
      });
      const s3 = environmentOf("s3");
      expect(s3).not.toHaveProperty("INSTALLATION_PROFILE");
      expect(s3).not.toHaveProperty("CHECKPOINT_OBJECTS_LOST");
      expect(checkpointStorageConfigFromEnv(s3)).not.toHaveProperty(
        "objectsLost",
      );
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "preflight refuses to move the port of a running LocalStack, not to keep it",
    async () => {
      const model = render("localstack", {
        TEST_OPS_LOCALSTACK_PORT: "14566",
      });
      await checkRender(model, {
        runningLocalstackPort: "14566",
        store: "localstack",
      });
      await expect(
        checkRender(model, {
          runningLocalstackPort: "4566",
          store: "localstack",
        }),
      ).rejects.toThrow("LocalStack runs on port 4566");
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "the shell's preflight compares the running port with the render",
    async () => {
      const head = Bun.spawnSync(["git", "-C", repoRoot, "rev-parse", "HEAD"])
        .stdout.toString()
        .trim();
      const dirty = Bun.spawnSync([
        "git",
        "-C",
        repoRoot,
        "status",
        "--porcelain",
        "--untracked-files=no",
      ]).stdout.toString();
      // The checkout check comes first; a working tree with edits stops there.
      if (dirty !== "") return;
      const dir = await mkdtemp(join(tmpdir(), "test-ops-"));
      const manifest = JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8"));
      manifest.source_commit = head;
      manifest.settings_digest = await settingsDigest(document);
      await writeFile(join(dir, "release.json"), JSON.stringify(manifest));
      await writeFile(join(dir, "settings"), "EXECUTION_INSTALLATION_ID=t\n", {
        mode: 0o600,
      });
      await writeFile(
        join(dir, "render.json"),
        JSON.stringify(
          render("localstack", { TEST_OPS_LOCALSTACK_PORT: "14566" }),
        ),
      );
      await mkdir(join(dir, "bin"));
      await writeFile(
        join(dir, "bin", "docker"),
        `#!/bin/sh
case "$*" in
  version*) echo 29.0.0 ;;
  "compose version"*) echo 2.30.0 ;;
  *" config --format json") cat "${join(dir, "render.json")}" ;;
  *" ps -q localstack") echo running-container ;;
  *" port localstack 4566") echo 127.0.0.1:4566 ;;
esac
exit 0
`,
        { mode: 0o755 },
      );
      const result = await run(["preflight", join(dir, "release.json")], {
        PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`,
        TEST_OPS_ENV_FILE: join(dir, "settings"),
        TEST_OPS_STATE_DIR: join(dir, "state"),
      });
      await rm(dir, { force: true, recursive: true });
      expect(result.stderr).toContain("LocalStack runs on port 4566");
      expect(result.exitCode).toBe(1);
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "the s3 store has no LocalStack, so its port setting changes nothing",
    async () => {
      const model = render("s3", { TEST_OPS_LOCALSTACK_PORT: "14566" });
      expect(model).toEqual(render("s3"));
      await checkRender(model, { store: "s3" });
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "the API port moves the published port and the URL together, on loopback",
    async () => {
      const model = render("localstack", {
        TEST_OPS_API_PORT: "13000",
        TEST_OPS_POSTGRES_PORT: "15432",
      });
      expect(published(model, "api")).toEqual([
        { host_ip: "127.0.0.1", published: "13000", target: 3000 },
      ]);
      expect(published(model, "postgres")).toEqual([
        { host_ip: "127.0.0.1", published: "15432", target: 5432 },
      ]);
      expect(model["x-test-ops-api-url"]).toBe("http://127.0.0.1:13000");
      await checkRender(model, { store: "localstack" });
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test.each(["https://ops.example.test", "https://ops.example.test:443"])(
    "the API URL may name a proxy in front of the installation: %p",
    async (url) => {
      const model = render("localstack", { TEST_OPS_API_URL: url });
      expect(model["x-test-ops-api-url"]).toBe(url);
      await checkRender(model, { store: "localstack" });
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "the test mode without a workspace quota passes on LocalStack and reaches the API",
    async () => {
      const model = render("localstack", { EXECUTION_WORKSPACE_QUOTA: "off" });
      await checkRender(model, { store: "localstack" });
      // The API reads the same value for readiness and the console banner.
      expect(model.services?.api?.environment?.EXECUTION_WORKSPACE_QUOTA).toBe(
        "off",
      );
      expect(model.services?.api?.environment?.INSTALLATION_PROFILE).toBe(
        "test",
      );
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "the test mode without a workspace quota is refused on S3",
    async () => {
      await expect(
        checkRender(render("s3", { EXECUTION_WORKSPACE_QUOTA: "off" }), {
          store: "s3",
        }),
      ).rejects.toThrow(
        "EXECUTION_WORKSPACE_QUOTA must be on (xfs with prjquota); off is for the LocalStack store only",
      );
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "an API port that is its scheme's default passes",
    async () => {
      const model = render("localstack", { TEST_OPS_API_PORT: "80" });
      expect(model["x-test-ops-api-url"]).toBe("http://127.0.0.1:80");
      await checkRender(model, { store: "localstack" });
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test.each([
    "0",
    "65536",
    "70000",
    "abc",
    "3000-3001",
    "3000:3000",
    "3000/udp",
    "bad:port:marker",
    "4566\nsecond-line-marker",
  ])(
    "preflight refuses the port %p without showing it or a secret",
    async (value) => {
      for (const name of [
        "TEST_OPS_API_PORT",
        "TEST_OPS_POSTGRES_PORT",
        "TEST_OPS_LOCALSTACK_PORT",
      ]) {
        const result = compose("localstack", { [name]: value });
        let refusal = renderRefusal(result.stderr.toString());
        if (result.exitCode === 0) {
          const model = JSON.parse(result.stdout.toString()) as RenderedModel;
          refusal = await checkRender(model, { store: "localstack" }).then(
            () => "",
            (error: Error) => error.message,
          );
        }
        expect({ name, refusal }).toEqual({
          name,
          refusal: expect.stringContaining("one port from 1 to 65535"),
        });
        expect(refusal).not.toContain(value);
        expect(refusal).not.toContain(filler("p"));
        expect(refusal).not.toContain(filler("t"));
        expect(refusal).not.toContain(filler("s"));
      }
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test.each([
    [
      { TEST_OPS_API_PORT: "15432", TEST_OPS_POSTGRES_PORT: "15432" },
      "services api and postgres both publish port 15432",
    ],
    [
      { TEST_OPS_API_PORT: "14566", TEST_OPS_LOCALSTACK_PORT: "14566" },
      "services api and localstack both publish port 14566",
    ],
    [
      { TEST_OPS_POSTGRES_PORT: "4566" },
      "services localstack and postgres both publish port 4566",
    ],
    [
      { TEST_OPS_LOCALSTACK_PORT: "3000" },
      "services api and localstack both publish port 3000",
    ],
  ])(
    "preflight refuses one port for two services: %j",
    async (settings, message) => {
      const model = render("localstack", settings);
      await expect(checkRender(model, { store: "localstack" })).rejects.toThrow(
        message,
      );
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test.each([
    ["not a url", "must be scheme://host[:port]"],
    ["ftp://127.0.0.1:3000", "must be http or https"],
    ["http://127.0.0.1:3000/", "must be scheme://host[:port]"],
    ["http://127.0.0.1:3000/api", "must be scheme://host[:port]"],
    ["http://127.0.0.1:3000?x=1", "must be scheme://host[:port]"],
    ["http://127.0.0.1:3000#x", "must be scheme://host[:port]"],
    ["http://ops.example.test:0", "must be scheme://host[:port]"],
    ["http://127.0.0.1:13000", "must use the published API port 3000"],
    ["http://localhost:13000", "must use the published API port 3000"],
    ["http://[::1]:13000", "must use the published API port 3000"],
    ["http://[::ffff:127.0.0.1]:13000", "must use the published API port 3000"],
    ["http://127.0.0.2:13000", "must use the published API port 3000"],
    ["http://localhost.:13000", "must use the published API port 3000"],
    ["http://app.localhost:13000", "must use the published API port 3000"],
    ["http://0.0.0.0:13000", "must use the published API port 3000"],
    ["http://ops{.example.test", "must be scheme://host[:port]"],
  ])(
    "preflight refuses the API URL %p",
    async (url, message) => {
      await expect(
        checkRender(render("localstack", { TEST_OPS_API_URL: url }), {
          store: "localstack",
        }),
      ).rejects.toThrow(message);
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "preflight never quotes the API URL, which can carry a credential",
    async () => {
      const url = `http://operator:${filler("p")}@127.0.0.1:3000`;
      const message = await checkRender(
        render("localstack", { TEST_OPS_API_URL: url }),
        { store: "localstack" },
      ).then(
        () => "",
        (error: Error) => error.message,
      );
      expect(message).toContain("must be scheme://host[:port]");
      expect(message).not.toContain(filler("p"));
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test.each(["localstack", "s3"] as const)(
    "the test-ops layers on %s pass, and the mounted settings document is what the manifest names",
    async (store) => {
      const digest = await settingsDigest(document);
      expect(
        await checkRender(render(store), { settingsDigest: digest, store }),
      ).toBe(digest);
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "a render is checked against the store it is meant for",
    async () => {
      await expect(
        checkRender(render("localstack"), { store: "s3" }),
      ).rejects.toThrow("service localstack is local-only");
      await expect(
        checkRender(render("s3"), { store: "localstack" }),
      ).rejects.toThrow("service localstack is missing");
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "the apps' password equal to the superuser's is refused: an app would hold the superuser's",
    async () => {
      const model = render("s3");
      const migrate = model.services?.migrate?.environment;
      const postgres = model.services?.postgres?.environment;
      if (migrate === undefined || postgres === undefined)
        throw new Error("migrate or postgres has no environment");
      const digest = await settingsDigest(document);
      // The control: as rendered, the two differ and the render passes.
      expect(
        await checkRender(model, { settingsDigest: digest, store: "s3" }),
      ).toBe(digest);
      migrate.POSTGRES_APP_PASSWORD = postgres.POSTGRES_PASSWORD ?? "";
      await expect(
        checkRender(model, { settingsDigest: digest, store: "s3" }),
      ).rejects.toThrow(
        "POSTGRES_APP_PASSWORD must differ from POSTGRES_PASSWORD",
      );
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test("the settings digest follows the document's bytes", async () => {
    const before = await settingsDigest(document);
    expect(await settingsDigest(document)).toBe(before);
    await writeFile(document, '{"version": 1}\n');
    expect(await settingsDigest(document)).not.toBe(before);
  });

  test(
    "reports every way a render is not a test-ops installation",
    async () => {
      const model = render("s3");
      const services = model.services ?? {};
      const env = (name: string) => {
        const found = services[name]?.environment;
        if (found === undefined) throw new Error(`${name} has no environment`);
        return found;
      };
      services.localstack = { image: "localstack/localstack:3" };
      services["local-s3-init"] = { image: "localstack/localstack:3" };
      services.migrate = { ...services.migrate, build: { context: ".." } };
      services.worker = { ...services.worker, image: "ghcr.io/x/worker:v1" };
      services.postgres = {
        ...services.postgres,
        ports: [{ host_ip: "0.0.0.0", published: "5432", target: 5432 }],
      };
      services["fake-git"] = { image: "ghcr.io/x/control-host:v1" };
      env("api").CHECKPOINT_OBJECT_PROTECTION = "unversioned";
      env("postgres").POSTGRES_PASSWORD = "a/b@c";
      env("migrate").POSTGRES_APP_PASSWORD = "it's";
      env("slack").DATABASE_URL = env("migrate").DATABASE_URL ?? null;
      env("scheduler").EXECUTION_WORKSPACE_QUOTA = "off";
      env("scheduler").EXECUTION_INSTALLATION_ID = "local";
      env("api").AWS_ENDPOINT_URL = "http://localstack:4566";
      const found = await checkRender(model, {
        settingsDigest: `sha256:${"0".repeat(64)}`,
        store: "s3",
      }).then(
        () => "",
        (error: Error) => error.message,
      );
      for (const expected of [
        "service localstack is local-only",
        "service local-s3-init is local-only",
        "service migrate builds its image",
        "service worker runs ghcr.io/x/worker:v1, not an image by digest",
        "service postgres publishes 5432 on 0.0.0.0",
        "service fake-git is local-only",
        "api CHECKPOINT_OBJECT_PROTECTION must be locked",
        "POSTGRES_PASSWORD may hold only letters, digits and . _ ~ -",
        "POSTGRES_APP_PASSWORD may hold only letters, digits and . _ ~ -",
        "service slack must connect to postgres as the apps' role, not as POSTGRES_USER",
        "EXECUTION_WORKSPACE_QUOTA must be on",
        'EXECUTION_INSTALLATION_ID must name this installation, not "local"',
        "api AWS_ENDPOINT_URL must be unset: the store is AWS S3",
        `the manifest says sha256:${"0".repeat(64)}`,
      ])
        expect(found).toContain(expected);
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "reports every way a render is not a LocalStack test-ops installation",
    async () => {
      const model = render("localstack");
      const services = model.services ?? {};
      const api = services.api?.environment;
      if (api === undefined) throw new Error("api has no environment");
      services["fake-messages"] = {
        image: `registry.invalid/fake-messages@sha256:${"d".repeat(64)}`,
      };
      api.AWS_ENDPOINT_URL = "http://127.0.0.1:4566";
      api.S3_BUCKET = "ops-bucket";
      const found = await checkRender(model, { store: "localstack" }).then(
        () => "",
        (error: Error) => error.message,
      );
      for (const expected of [
        "service fake-messages is local-only",
        "api AWS_ENDPOINT_URL must be http://localstack:4566",
        "S3_BUCKET must be claude-sessions",
      ])
        expect(found).toContain(expected);
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "refuses a repository without a GitHub App before anything starts, naming the field",
    async () => {
      const model = render("localstack");
      for (const repositories of [
        { sample: { url: "https://github.com/o/r" } },
        { sample: { auth: { kind: "basic" } } },
        { sample: { auth: { kind: "bearer" } } },
      ]) {
        await writeFile(document, JSON.stringify({ version: 1, repositories }));
        const found = await checkRender(model, { store: "localstack" }).then(
          () => "",
          (error: Error) => error.message,
        );
        // Once skipped with a note and a fix to copy; now the import's own
        // refusal, as migrate would give it.
        expect(found).toContain(`settings document ${document}`);
        expect(found).toMatch(/repositories\.sample\.(auth|branch)/);
        expect(found).not.toContain("copy the fixed manifest over it");
      }
      await writeFile(
        document,
        JSON.stringify({
          version: 1,
          repositories: {
            sample: {
              url: "https://github.com/o/r",
              branch: "main",
              auth: { kind: "github_app" },
            },
          },
        }),
      );
      await checkRender(model, { store: "localstack" });
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "refuses a settings document migrate would refuse, with migrate's own message",
    async () => {
      const model = render("localstack");
      // An owner run: ids with no credential source.
      await writeFile(
        document,
        JSON.stringify({
          version: 1,
          repositories: {
            sample: {
              url: "https://github.com/o/r",
              branch: "main",
              auth: { kind: "github_app", app_id: 1, installation_id: 1 },
            },
          },
        }),
      );
      await expect(checkRender(model, { store: "localstack" })).rejects.toThrow(
        "repositories.sample.auth: name app_id, installation_id and stored, or none of them to use the App registered in the console",
      );
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "refuses an egress authorizer token the egress proxy would not start with",
    async () => {
      const model = render("localstack");
      for (const service of ["api", "egress-proxy"]) {
        const environment = model.services?.[service]?.environment;
        if (environment === undefined) throw new Error(`${service} has no env`);
        environment.EGRESS_AUTHORIZER_TOKEN = "t".repeat(31);
      }
      const found = await checkRender(model, { store: "localstack" }).then(
        () => "",
        (error: Error) => error.message,
      );
      expect(found).toContain(
        "api EGRESS_AUTHORIZER_TOKEN must be at least 32",
      );
      expect(found).toContain(
        "egress-proxy EGRESS_AUTHORIZER_TOKEN must be at least 32",
      );
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );

  test(
    "refuses the checkout's own settings document",
    async () => {
      const model = render("localstack");
      const volume = model.services?.migrate?.volumes?.find(
        ({ target }) => target === "/settings/installation.json",
      );
      if (volume === undefined) throw new Error("migrate mounts no document");
      volume.source = join(repoRoot, "tests/fixtures/settings/real-model.json");
      await expect(checkRender(model, { store: "localstack" })).rejects.toThrow(
        "is inside the checkout",
      );
    },
    COMPOSE_RENDER_TIMEOUT_MS,
  );
});

describe("bucket round trip", () => {
  test("puts, holds, reads back, releases and deletes, leaving nothing", async () => {
    const store = createMemoryCheckpointObjectStore({ versioned: true });
    await probeRoundTrip({
      collector: store,
      key: "test-ops-preflight/probe",
      objects: store,
    });
    expect(await store.listVersions("test-ops-preflight/")).toEqual([]);
  });

  test("names the permission of the step that failed", async () => {
    const store = createMemoryCheckpointObjectStore({ versioned: true });
    await expect(
      probeRoundTrip({
        collector: store,
        key: "test-ops-preflight/probe",
        objects: {
          ...store,
          hold: async () => {
            throw new Error("Access Denied");
          },
        },
      }),
    ).rejects.toThrow(
      "s3:PutObjectLegalHold on test-ops-preflight/probe failed: Access Denied",
    );
  });

  test("refuses a store that gives no versions", async () => {
    const store = createMemoryCheckpointObjectStore();
    await expect(
      probeRoundTrip({ collector: store, key: "k", objects: store }),
    ).rejects.toThrow("the bucket must be versioned");
  });

  // Off rather than skipped where LocalStack is not configured: an
  // undeclared skip fails the integration job.
  (localstackEnabled() ? describe : describe.skip)("on LocalStack", () => {
    const model = (bucket: {
      bucket: string;
      env: { [key: string]: string };
    }): RenderedModel => ({
      services: {
        api: {
          environment: {
            AWS_ACCESS_KEY_ID: bucket.env.accessKeyId ?? null,
            AWS_ENDPOINT_URL: bucket.env.endpoint ?? null,
            AWS_REGION: bucket.env.region ?? null,
            AWS_SECRET_ACCESS_KEY: bucket.env.secretAccessKey ?? null,
            CHECKPOINT_OBJECT_PROTECTION: "locked",
            S3_BUCKET: bucket.bucket,
          },
        },
      },
    });

    test("passes on a locked SSE-S3 bucket and leaves it empty", async () => {
      await withLocalstackBucket(
        async (bucket) => {
          await bucket.s3.send(
            new PutBucketEncryptionCommand({
              Bucket: bucket.bucket,
              ServerSideEncryptionConfiguration: {
                Rules: [
                  {
                    ApplyServerSideEncryptionByDefault: {
                      SSEAlgorithm: "AES256",
                    },
                  },
                ],
              },
            }),
          );
          expect(await probeStore(model(bucket))).toBe(bucket.bucket);
          expect(await bucketHoldsObjectVersion(bucket.s3, bucket.bucket)).toBe(
            false,
          );
        },
        { objectLock: true, prefix: "test-ops-it" },
      );
    });

    test("refuses a bucket without Object Lock", async () => {
      await withLocalstackBucket(
        async (bucket) => {
          await expect(probeStore(model(bucket))).rejects.toThrow(
            "Object Lock not configured",
          );
        },
        { prefix: "test-ops-it" },
      );
    });
  });
});

describe("the earlier builds a release's worker image resumes (release-runtime)", () => {
  const own = {
    engine: "claude",
    sdkVersion: "0.3.334",
    cliVersion: "2.1.334",
    profileDigestScheme: 2,
  };
  const earlier = { sdkVersion: "0.3.319", cliVersion: "2.1.319" };
  const release = () => {
    const commit = randomBytes(20).toString("hex");
    const image = "ghcr.io/example/werft-worker";
    const digest = `sha256:${randomBytes(32).toString("hex")}`;
    const manifest = {
      schema: 1,
      tag: "v0.7.0",
      commit,
      images: { worker: { image, digest } },
      workerRuntime: { ...own, restorableRuntimes: [earlier] },
    };
    return { commit, workerImage: `${image}@${digest}`, manifest };
  };
  const merge = (
    r: ReturnType<typeof release>,
    manifest: () => Promise<string>,
    imageRuntime: object = own,
  ) =>
    releaseRuntime({
      imageRuntime: JSON.stringify(imageRuntime),
      workerImage: r.workerImage,
      sourceCommit: r.commit,
      manifest,
    });
  const ownOnly = (note: string) => ({
    runtime: JSON.stringify(own),
    note: expect.stringContaining(note),
  });

  test("adds the release's earlier builds to what the image prints", async () => {
    const r = release();
    const merged = await merge(r, async () => JSON.stringify(r.manifest));
    expect(JSON.parse(merged.runtime)).toEqual({
      ...own,
      restorableRuntimes: [earlier],
    });
    expect(merged.note).toBe(
      "the worker image also resumes checkpoints of SDK 0.3.319 CLI 2.1.319, as its release names",
    );
  });

  test("a manifest that cannot be read leaves the image its own build, and a list cached before goes", async () => {
    const r = release();
    const merged = await merge(
      r,
      async () => {
        throw new Error("https://example.invalid answered 404");
      },
      { ...own, restorableRuntimes: [earlier] },
    );
    expect(merged).toEqual(
      ownOnly(
        "could not read the release manifest: https://example.invalid answered 404; the worker image resumes only checkpoints of its own build",
      ),
    );
  });

  test.each([
    ["not JSON", () => "{", "the release manifest is not JSON"],
    [
      "no workerRuntime",
      (m: ReturnType<typeof release>["manifest"]) =>
        JSON.stringify({ ...m, workerRuntime: undefined }),
      "has no commit, worker image or workerRuntime",
    ],
    [
      "a list naming the image's own build",
      (m: ReturnType<typeof release>["manifest"]) =>
        JSON.stringify({
          ...m,
          workerRuntime: {
            ...own,
            restorableRuntimes: [
              { sdkVersion: own.sdkVersion, cliVersion: own.cliVersion },
            ],
          },
        }),
      "restorableRuntimes must be {sdkVersion, cliVersion} builds other than its own",
    ],
    [
      "a list entry with a field more",
      (m: ReturnType<typeof release>["manifest"]) =>
        JSON.stringify({
          ...m,
          workerRuntime: {
            ...own,
            restorableRuntimes: [{ ...earlier, engine: "claude" }],
          },
        }),
      "restorableRuntimes must be {sdkVersion, cliVersion} builds other than its own",
    ],
  ])("a broken manifest (%s) adds nothing", async (_, body, note) => {
    const r = release();
    expect(await merge(r, async () => body(r.manifest))).toEqual(ownOnly(note));
  });

  test.each([
    [
      "another commit",
      (m: ReturnType<typeof release>["manifest"]) => ({
        ...m,
        commit: randomBytes(20).toString("hex"),
      }),
      "the release manifest is of commit",
    ],
    [
      "another worker image",
      (m: ReturnType<typeof release>["manifest"]) => ({
        ...m,
        images: {
          worker: {
            ...m.images.worker,
            digest: `sha256:${randomBytes(32).toString("hex")}`,
          },
        },
      }),
      "the release manifest's worker is",
    ],
    [
      "another CLI build than the image prints",
      (m: ReturnType<typeof release>["manifest"]) => ({
        ...m,
        workerRuntime: { ...m.workerRuntime, cliVersion: "2.1.335" },
      }),
      "differs from what the worker image prints (cliVersion)",
    ],
  ])("a manifest of %s adds nothing", async (_, edit, note) => {
    const r = release();
    expect(
      await merge(r, async () => JSON.stringify(edit(r.manifest))),
    ).toEqual(ownOnly(note));
  });

  test("a release that names no earlier build says so", async () => {
    const r = release();
    const merged = await merge(r, async () =>
      JSON.stringify({ ...r.manifest, workerRuntime: own }),
    );
    expect(merged).toEqual(ownOnly("the release names no earlier build"));
  });

  test("the manifest of a tag comes from its GitHub Release; no tag or an error answer is a refusal", async () => {
    const asked: string[] = [];
    const answer =
      (status: number) =>
      async (url: string | URL | Request): Promise<Response> => {
        asked.push(String(url));
        return new Response("{}", { status });
      };
    expect(
      await fetchReleaseManifest("v0.7.0", answer(200) as typeof fetch),
    ).toBe("{}");
    expect(asked).toEqual([
      "https://github.com/JeongJaeSoon/werft/releases/download/v0.7.0/release-manifest.json",
    ]);
    await expect(
      fetchReleaseManifest("v0.7.0", answer(404) as typeof fetch),
    ).rejects.toThrow("answered 404");
    await expect(
      fetchReleaseManifest("", answer(200) as typeof fetch),
    ).rejects.toThrow("no v* release tag points at the source commit");
    expect(asked).toHaveLength(2);
  });

  test("the CLI prints the runtime, then the line test-ops.sh logs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "test-ops-runtime-"));
    try {
      const r = release();
      await writeFile(join(dir, "runtime.json"), JSON.stringify(own));
      await writeFile(join(dir, "release.json"), JSON.stringify(r.manifest));
      const args = (source: string[]) => [
        "bun",
        "run",
        join(repoRoot, "scripts/lib/test-ops.ts"),
        "release-runtime",
        join(dir, "runtime.json"),
        r.workerImage,
        r.commit,
        ...source,
      ];
      const found = Bun.spawnSync(args(["--file", join(dir, "release.json")]));
      expect(found.exitCode).toBe(0);
      const [runtime, note, ...rest] = found.stdout.toString().split("\n");
      expect(JSON.parse(runtime as string).restorableRuntimes).toEqual([
        earlier,
      ]);
      expect(note).toContain("also resumes checkpoints of SDK 0.3.319");
      expect(rest).toEqual([""]);
      const missing = Bun.spawnSync(args(["--file", join(dir, "absent")]));
      expect(missing.exitCode).toBe(0);
      expect(missing.stdout.toString()).toContain(
        "could not read the release manifest",
      );
      expect(Bun.spawnSync(args(["--url", "x"])).exitCode).toBe(2);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
