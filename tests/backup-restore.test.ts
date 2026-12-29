import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCheckpointCodec } from "@werft-ai/runtime-claude-codec";
import { digestParts } from "@werft-ai/runtime-codecs";
import type { CheckpointManifest } from "@werft-ai/runtime-core";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import {
  captureWorkspace,
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
  type WorkspaceCapture,
} from "../apps/worker/src/workspace-capture.ts";
import {
  MIGRATIONS_FOLDER,
  readBaseline,
  readMigrations,
} from "../packages/db/src/migration-journal.ts";
import {
  addMigration,
  migrationsWhere,
} from "../packages/db/src/testing/migrations-through.ts";
import { backupPath } from "../scripts/lib/checkpoint-pins.ts";
import { ReadObjects } from "../scripts/lib/read-objects.ts";
import { parseRows, verifyRows } from "../scripts/lib/verify-rows.ts";

/**
 * The refusal paths of scripts/restore.sh, exercised without Docker: the
 * schema gate compares a backup's applied migration list (as the drizzle
 * journal recorded it) with this checkout's migration files, and a bundle
 * whose checksums do not match its SHA256SUMS is refused before that. The
 * compose round trip itself is the E2E recorded on the PR.
 */

const repoRoot = join(import.meta.dir, "..");
const lib = join(repoRoot, "scripts/lib/backup-lib.sh");

/**
 * What a database that started with the baseline recorded, or with `upgraded`,
 * one that is older and ran what the baseline replaces.
 */
const checkoutMigrations = async (
  folder = MIGRATIONS_FOLDER,
  upgraded = false,
) =>
  readMigrations(folder)
    .flatMap((migration) =>
      upgraded && migration.replaces
        ? readBaseline(folder).migrations
        : [migration],
    )
    .map(({ hash, when, tag }) => ({ hash, when: String(when), tag }));

async function bash(
  script: string,
  cwd: string,
  env: Record<string, string> = {},
) {
  const handle = Bun.spawn(["bash", "-c", script], {
    cwd,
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

async function withManifest(
  applied: { hash: string; when: string }[],
  run: (dir: string, manifest: string) => Promise<void>,
  version = 1,
  objects: Record<string, unknown> = { bucket: "claude-sessions", count: 0 },
) {
  const dir = await mkdtemp(join(tmpdir(), "backup-restore-"));
  try {
    const manifest = join(dir, "manifest.json");
    await writeFile(
      manifest,
      JSON.stringify({
        version,
        schema: { head_tag: "fixture", applied },
        objects,
        repos: { bundled: [], empty: [] },
        source: { project: "fixture" },
      }),
    );
    await run(dir, manifest);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

const schemaCheck = (manifest: string) =>
  bash(`source "${lib}"; schema_check "${manifest}"`, repoRoot);

describe("restore schema gate", () => {
  test.each([
    ["that started with the baseline", false],
    ["older than the baseline", true],
  ])(
    "expected_migrations lists what ran in a database %s, in its order",
    async (_, upgraded) => {
      const folder = migrationsWhere(({ idx }) => idx === 0);
      addMigration(folder, "later", "SELECT 2;", "20270102030405");
      addMigration(folder, "earlier", "SELECT 1;", "20270102030404");
      const expected = await checkoutMigrations(folder, upgraded);
      expect(expected).toHaveLength(
        2 + (upgraded ? readBaseline(folder).migrations.length : 1),
      );
      const result = await bash(
        `source "${lib}"; MIGRATIONS_DIR="${folder}"; expected_migrations "$APPLIED"`,
        repoRoot,
        { APPLIED: JSON.stringify(expected.slice(0, 1)) },
      );
      await rm(folder, { recursive: true });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim().split("\n")).toEqual(
        expected.map((entry) => `${entry.hash} ${entry.when} ${entry.tag}`),
      );
    },
  );

  test.each([
    ["the baseline", false],
    ["what the baseline replaces", true],
  ])(
    "accepts a backup whose applied list is exactly this checkout's, with %s",
    async (_, upgraded) => {
      const applied = await checkoutMigrations(MIGRATIONS_FOLDER, upgraded);
      await withManifest(applied, async (_dir, manifest) => {
        const result = await schemaCheck(manifest);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toContain("backup matches checkout head");
      });
    },
    30_000,
  );

  test("refuses a backup with one migration's hash changed", async () => {
    const applied = await checkoutMigrations();
    const last = applied.at(-1);
    if (!last) throw new Error("no migrations");
    applied[applied.length - 1] = { ...last, hash: "0".repeat(64) };
    await withManifest(applied, async (_dir, manifest) => {
      const result = await schemaCheck(manifest);
      expect(result.exitCode).toBe(3);
      expect(result.stderr).toContain("differ from this checkout");
    });
  }, 30_000);

  test("refuses an older backup missing the newest migration", async () => {
    for (const upgraded of [false, true]) {
      const applied = await checkoutMigrations(MIGRATIONS_FOLDER, upgraded);
      await withManifest(applied.slice(0, -1), async (_dir, manifest) => {
        expect((await schemaCheck(manifest)).exitCode).toBe(3);
      });
    }
  }, 30_000);

  test("refuses a newer backup carrying a migration this checkout lacks", async () => {
    const applied = await checkoutMigrations();
    applied.push({ hash: "f".repeat(64), when: "1999999999999", tag: "x" });
    await withManifest(applied, async (_dir, manifest) => {
      expect((await schemaCheck(manifest)).exitCode).toBe(3);
    });
  }, 30_000);

  test("refuses a manifest of another format version", async () => {
    await withManifest(
      await checkoutMigrations(),
      async (_dir, manifest) => {
        expect((await schemaCheck(manifest)).exitCode).toBe(3);
      },
      2,
    );
  });
});

describe("a new backup's manifest", () => {
  const manifest = async () => {
    const result = await bash(
      `source "${lib}"
       docker() { return 0; }
       PROJECT=fixture PG_VERSION=16 HEAD_TAG=fixture PG_DB=sessions PG_USER=postgres
       BUCKET=claude-sessions ENDPOINT= OBJECT_COUNT=0 APPLIED_JSON='[]'
       IMAGES_JSON="$(manifest_images fixture)"
       backup_manifest`,
      repoRoot,
    );
    expect(result.exitCode).toBe(0);
    return JSON.parse(result.stdout) as Record<string, unknown>;
  };

  test("names no git host, its repositories or its image", async () => {
    const written = await manifest();
    expect(Object.keys(written).sort()).toEqual([
      "created_at",
      "db",
      "images",
      "objects",
      "schema",
      "source",
      "version",
    ]);
    expect(Object.keys(written.images as object).sort()).toEqual([
      "api",
      "egress-proxy",
      "localstack",
      "postgres",
      "scheduler",
      "worker",
    ]);
  });
});

describe("restore.sh on an older manifest v1", () => {
  const restoreManifest = async (
    fields: Record<string, unknown>,
    run: (result: Awaited<ReturnType<typeof bash>>) => void,
  ) => {
    const dir = await mkdtemp(join(tmpdir(), "backup-restore-gitea-"));
    const bin = await mkdtemp(join(tmpdir(), "backup-restore-bin-"));
    try {
      await writeFile(
        join(dir, "manifest.json"),
        JSON.stringify({
          version: 1,
          schema: {
            head_tag: "fixture",
            applied: await checkoutMigrations(),
          },
          objects: { bucket: "claude-sessions", count: 0 },
          source: { project: "fixture", checkout_commit: "abc1234" },
          ...fields,
        }),
      );
      await bash(`source "${lib}"; write_checksums "${dir}"`, repoRoot);
      // An empty docker: no project exists, so --check-only runs to its end.
      await writeFile(join(bin, "docker"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755,
      });
      run(
        await bash(
          `PATH="${bin}:$PATH" scripts/restore.sh "${dir}" --into backup-restore-test --check-only`,
          repoRoot,
        ),
      );
    } finally {
      await rm(dir, { force: true, recursive: true });
      await rm(bin, { force: true, recursive: true });
    }
  };

  // One with Gitea data used to be refused with exit 3; its gitea/ and repos/
  // are not read now.
  test.each([
    [
      "Gitea data",
      {
        gitea: { version: "Gitea version 1.22", dir: "gitea" },
        repos: { bundled: [], empty: [], dir: "repos" },
      },
    ],
    ["`gitea: null`", { gitea: null, repos: { bundled: [], empty: [] } }],
    ["no `gitea` at all", {}],
  ])(
    "takes one with %s",
    async (_name, fields) => {
      await restoreManifest(fields, (result) => {
        expect(result.stderr).not.toContain("Gitea");
        expect(result.stderr).toContain("backup matches checkout head");
        expect(result.stderr).toContain("checks passed");
        expect(result.exitCode).toBe(0);
      });
    },
    30_000,
  );
});

describe("restore.sh over fake docker and bun", () => {
  /**
   * A whole restore.sh run, ending in `migrate`. `original` is what the
   * backup's own bucket has under deletions/ (null: it cannot be read),
   * `backedUp` what the backup has of it. `steps` answers each object store
   * step as "<bucket>@<endpoint> <command>", an upload with the keys it
   * would write; the steps `failing` matches fail. `tables`, `journal` and
   * `count` are what the new database and bucket answer in place of a
   * restore's own; `docker` is cases of the fake docker before its others;
   * `store` is where the original kept its objects.
   */
  async function restoreWithMigrateLog(
    migrateLog: string,
    {
      original = [],
      backedUp = [],
      args = "",
      failing = "^$",
      tables = 0,
      journal,
      count = backedUp.length,
      docker = "",
      store = "env",
    }: {
      original?: readonly string[] | null;
      backedUp?: readonly string[];
      args?: string;
      failing?: string;
      tables?: number;
      journal?: string;
      count?: number;
      docker?: string;
      store?: "env" | "localstack";
    } = {},
  ) {
    const fake = await mkdtemp(join(tmpdir(), "backup-restore-fake-"));
    const applied = await checkoutMigrations();
    let result: Awaited<ReturnType<typeof bash>> | undefined;
    let steps: string[] = [];
    let started = false;
    const records = async (dir: string, names: readonly string[]) => {
      await mkdir(join(dir, "deletions/memory"), { recursive: true });
      for (const name of names) {
        await writeFile(join(dir, "deletions/memory", name), name);
      }
    };
    try {
      if (original !== null) await records(join(fake, "original"), original);
      await writeFile(join(fake, "steps"), "");
      await writeFile(join(fake, "migrate.log"), migrateLog);
      await writeFile(
        join(fake, "applied"),
        journal ??
          applied.map((entry) => `${entry.hash} ${entry.when}\n`).join(""),
      );
      await writeFile(
        join(fake, "docker"),
        `#!/usr/bin/env bash
case "$*" in
  ${docker}
  *" up -d --wait "*) touch "${fake}/started" ;;
  *" run --rm -T -e INSTALLATION_PROFILE=test migrate") cat "${fake}/migrate.log" ;;
  *__drizzle_migrations*) cat "${fake}/applied" ;;
  *pg_tables*) echo ${tables} ;;
  *"SELECT count(*)"*) echo 0 ;;
  *" port postgres 5432") echo 127.0.0.1:1 ;;
esac
`,
        { mode: 0o755 },
      );
      await writeFile(
        join(fake, "bun"),
        `#!/usr/bin/env bash
[ "$1" = run ] && shift 2
at="$S3_BUCKET@$AWS_ENDPOINT_URL $1"
[[ "$at" =~ ${failing} ]] && exit 1
case "$1" in
  count) echo ${count} ;;
  download)
    echo "$at $3" >> "${fake}/steps"
    cp -R "${fake}/original/." "$2" 2>/dev/null || exit 1 ;;
  upload)
    keys="$(cd "$2" && find . -type f | sed 's#^./##' | grep -vxFf "$3" | sort | tr '\\n' ' ')"
    [[ "$at $keys" =~ ${failing} ]] && exit 1
    echo "$at $keys" >> "${fake}/steps"
    echo "$keys" | wc -w ;;
  repin) echo "$at" >> "${fake}/steps" ;;
  restart-cleanups)
    echo "$at" >> "${fake}/steps"
    echo 4 ;;
esac
`,
        { mode: 0o755 },
      );
      await withManifest(
        applied,
        async (dir) => {
          await writeFile(join(dir, "db.sql"), "");
          await records(join(dir, "objects"), backedUp);
          await bash(`source "${lib}"; write_checksums "${dir}"`, repoRoot);
          result = await bash(
            `PATH="${fake}:$PATH" scripts/restore.sh "${dir}" --into backup-restore-test --object-store env --bucket fresh ${args}`,
            repoRoot,
            {
              ...Object.fromEntries(
                ["REGION", "ACCESS_KEY_ID", "SECRET_ACCESS_KEY"].map((name) => [
                  `AWS_${name}`,
                  "unused",
                ]),
              ),
              AWS_ENDPOINT_URL: "http://target",
            },
          );
        },
        1,
        {
          bucket: "claude-sessions",
          count: backedUp.length,
          endpoint: "http://original",
          store,
        },
      );
      steps = (await readFile(join(fake, "steps"), "utf8"))
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      started = await Bun.file(join(fake, "started")).exists();
    } finally {
      await rm(fake, { force: true, recursive: true });
    }
    if (result === undefined) throw new Error("restore.sh did not run");
    return { ...result, started, steps };
  }

  const NOOP = `{"event":"db.migrate.noop"}\n`;

  test("copies the deletion records made since the backup from its own bucket, after the backup's objects, and none the backup has", async () => {
    const result = await restoreWithMigrateLog(NOOP, {
      original: ["1.json", "2.json", "3.json"],
      backedUp: ["1.json"],
    });
    expect(result.stderr).toContain(
      "2 deletion records made since the backup copied",
    );
    expect(result.exitCode).toBe(0);
    expect(result.steps).toEqual([
      "claude-sessions@http://original download deletions/",
      "fresh@http://target upload deletions/memory/1.json",
      "fresh@http://target repin",
      "fresh@http://target upload deletions/memory/2.json deletions/memory/3.json",
      "fresh@http://target restart-cleanups",
    ]);
    expect(result.stderr).toContain(
      "4 sessions the cleanup had told or hidden are shown again and told anew",
    );
  }, 30_000);

  test("reads the deletion records of an original on its own LocalStack from there, on the port it has now, and writes them to the store the restore goes into", async () => {
    const result = await restoreWithMigrateLog(NOOP, {
      original: ["1.json"],
      store: "localstack",
      docker: `*"-p fixture "*" port localstack 4566") echo 127.0.0.1:4599 ;;
  *"-p fixture "*" ps -aq localstack") echo original-localstack ;;
  inspect*original-localstack) printf 'AWS_%s=unused\\n' DEFAULT_REGION ACCESS_KEY_ID SECRET_ACCESS_KEY ;;`,
    });
    expect(result.exitCode).toBe(0);
    expect(result.steps).toEqual([
      "claude-sessions@http://127.0.0.1:4599 download deletions/",
      "fresh@http://target upload",
      "fresh@http://target repin",
      "fresh@http://target upload deletions/memory/1.json",
      "fresh@http://target restart-cleanups",
    ]);
  }, 30_000);

  test.each([
    ["cannot be read", null, ["1.json"]],
    // A backup made before the first deletion has no record to miss.
    ["cannot be read and the backup has no record", null, []],
    ["lacks a record the backup has", ["2.json"], ["1.json"]],
  ] as const)(
    "stops before anything starts when the original bucket %s; --allow-missing-deletions says deleted memory may come back, and goes on",
    async (_name, original, backedUp) => {
      const stopped = await restoreWithMigrateLog(NOOP, { original, backedUp });
      expect(stopped.stderr).toContain(
        "deletion records of the original bucket claude-sessions could not be read",
      );
      expect(stopped.exitCode).toBe(1);
      expect(stopped.started).toBe(false);

      const allowed = await restoreWithMigrateLog(NOOP, {
        original,
        backedUp,
        args: "--allow-missing-deletions",
      });
      expect(allowed.stderr).toMatch(
        /warning — going on without the original bucket's deletion records: what was deleted since the backup may come back/,
      );
      expect(allowed.exitCode).toBe(0);
    },
    30_000,
  );

  test.each<[string, Parameters<typeof restoreWithMigrateLog>[1], string]>([
    [
      "the new bucket is refused",
      { failing: "check-target" },
      "bucket fresh cannot take this restore",
    ],
    [
      "the new database has tables already",
      { tables: 3 },
      "fresh database already has 3 tables",
    ],
    [
      "the restored journal is another",
      { journal: "another 1\n" },
      "restored drizzle journal differs",
    ],
    [
      "the new bucket takes a second create-only write",
      { failing: "create-only-check" },
      "does not refuse a second create-only write",
    ],
    [
      "the backup's objects are not all written",
      { failing: "upload.*1.json" },
      "objects could not be uploaded to fresh",
    ],
    [
      "the checkpoints are not pinned again",
      { failing: "repin" },
      "checkpoint re-pin failed",
    ],
    [
      "the new bucket cannot be counted",
      { failing: "count" },
      "could not count the objects in fresh",
    ],
    [
      "the new bucket has another number of objects",
      { count: 7 },
      "object count after sync and re-pin is 7, manifest says 1",
    ],
    [
      "the deletion records are not all copied",
      { failing: "upload.*2.json" },
      "the deletion records made since the backup could not be copied to fresh",
    ],
  ])(
    "stops, and says why, when %s",
    async (_name, scene, reason) => {
      const result = await restoreWithMigrateLog(NOOP, {
        original: ["1.json", "2.json"],
        backedUp: ["1.json"],
        ...scene,
      });
      expect(result.stderr).toContain(reason);
      expect(result.stdout).not.toContain("restore: done");
      expect(result.exitCode).toBe(1);
    },
    30_000,
  );

  test.each([
    [
      "is a project with a volume",
      "volume*) echo left ;;",
      "already has containers, volumes or networks",
    ],
    [
      "is being restored into",
      '"network create"*) exit 1 ;;',
      "another restore into 'backup-restore-test' is in progress",
    ],
  ])(
    "exits 4 before anything starts when the name %s",
    async (_name, docker, reason) => {
      const result = await restoreWithMigrateLog(NOOP, { docker });
      expect(result.stderr).toContain(reason);
      expect(result.started).toBe(false);
      expect(result.exitCode).toBe(4);
    },
    30_000,
  );

  // The verdict line first and more behind it than a pipe holds: a reader that
  // stops at its match would leave the writer with SIGPIPE every time.
  const after = `${"x".repeat(64 * 1024)}\n`.repeat(19);

  test("accepts a noop reported ahead of more output than a pipe holds", async () => {
    const result = await restoreWithMigrateLog(`${NOOP}${after}`);
    expect(result.stderr.slice(-500)).toContain(
      "restore: migrate reports noop",
    );
    expect(result.exitCode).toBe(0);
  }, 30_000);

  test("stops when migrate reports no noop", async () => {
    const result = await restoreWithMigrateLog(
      `{"event":"db.migrate.applied"}\n`,
    );
    expect(result.stderr).toContain('{"event":"db.migrate.applied"}');
    expect(result.stderr).toContain(
      "migrate did not report noop on the restored database",
    );
    expect(result.exitCode).toBe(1);
  }, 30_000);
});

describe("restore.sh preflight", () => {
  test("refuses a bundle whose files no longer match SHA256SUMS", async () => {
    await withManifest(await checkoutMigrations(), async (dir) => {
      await writeFile(join(dir, "db.sql"), "-- dump\n");
      const wrote = await bash(
        `source "${lib}"; write_checksums "${dir}" && verify_checksums "${dir}"`,
        repoRoot,
      );
      expect(wrote.exitCode).toBe(0);
      await writeFile(join(dir, "db.sql"), "-- edited\n");
      const result = await bash(
        `scripts/restore.sh "${dir}" --into backup-restore-test --check-only`,
        repoRoot,
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("SHA256SUMS mismatch");
    });
  });

  test("refuses a bundle with a file SHA256SUMS does not list", async () => {
    await withManifest(await checkoutMigrations(), async (dir) => {
      await bash(`source "${lib}"; write_checksums "${dir}"`, repoRoot);
      await writeFile(join(dir, "repos-extra.bundle"), "not listed\n");
      const result = await bash(
        `scripts/restore.sh "${dir}" --into backup-restore-test --check-only`,
        repoRoot,
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("files present differ from SHA256SUMS");
    });
  });

  test("checks the schema before touching docker", async () => {
    const applied = (await checkoutMigrations()).slice(0, -1);
    await withManifest(applied, async (dir) => {
      await bash(`source "${lib}"; write_checksums "${dir}"`, repoRoot);
      const result = await bash(
        `PATH=/nonexistent:$PATH scripts/restore.sh "${dir}" --into backup-restore-test --check-only`,
        repoRoot,
      );
      expect(result.exitCode).toBe(3);
    });
  }, 30_000);

  test("rejects a project name compose could not scope volumes by", async () => {
    await withManifest(await checkoutMigrations(), async (dir) => {
      await bash(`source "${lib}"; write_checksums "${dir}"`, repoRoot);
      const result = await bash(
        `scripts/restore.sh "${dir}" --into "Bad Name" --check-only`,
        repoRoot,
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("project name must match");
    });
  });
});

type FakeBucket = {
  readonly deleteMarkers?: number;
  readonly encryption?: string;
  readonly objectLock?: boolean;
  readonly retention?: boolean;
  readonly versioning?: "Enabled" | "Suspended";
  readonly versions?: number;
};

/**
 * Just enough of S3 for `check-target`, over HTTP so the production adapter
 * talks to it unchanged: the bucket's versioning, Object Lock and default
 * encryption, and its version listing. Anything else is answered 501 and
 * recorded, so a test can tell that nothing was written.
 */
function fakeS3(buckets: Record<string, FakeBucket>) {
  const requests: string[] = [];
  const xml = (body: string, status = 200) =>
    new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${body}`, {
      headers: { "content-type": "application/xml" },
      status,
    });
  const notFound = (code: string) =>
    xml(`<Error><Code>${code}</Code><Message>${code}</Message></Error>`, 404);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname}${url.search}`);
      const bucket = buckets[url.pathname.split("/")[1] ?? ""];
      if (request.method !== "GET" || bucket === undefined) {
        return new Response("not implemented", { status: 501 });
      }
      const ns = 'xmlns="http://s3.amazonaws.com/doc/2006-03-01/"';
      if (url.searchParams.has("versioning")) {
        return xml(
          `<VersioningConfiguration ${ns}>${bucket.versioning ? `<Status>${bucket.versioning}</Status>` : ""}</VersioningConfiguration>`,
        );
      }
      if (url.searchParams.has("object-lock")) {
        return bucket.objectLock
          ? xml(
              `<ObjectLockConfiguration ${ns}><ObjectLockEnabled>Enabled</ObjectLockEnabled>${bucket.retention ? "<Rule><DefaultRetention><Mode>COMPLIANCE</Mode><Days>1</Days></DefaultRetention></Rule>" : ""}</ObjectLockConfiguration>`,
            )
          : notFound("ObjectLockConfigurationNotFoundError");
      }
      if (url.searchParams.has("encryption")) {
        return bucket.encryption
          ? xml(
              `<ServerSideEncryptionConfiguration ${ns}><Rule><ApplyServerSideEncryptionByDefault><SSEAlgorithm>${bucket.encryption}</SSEAlgorithm></ApplyServerSideEncryptionByDefault></Rule></ServerSideEncryptionConfiguration>`,
            )
          : notFound("ServerSideEncryptionConfigurationNotFoundError");
      }
      if (url.searchParams.has("versions")) {
        const entry = (tag: string, index: number) =>
          `<${tag}><Key>sessions/s/${tag}-${index}</Key><VersionId>v${index}</VersionId><IsLatest>true</IsLatest></${tag}>`;
        return xml(
          `<ListVersionsResult ${ns}><Name>b</Name><IsTruncated>false</IsTruncated>${Array.from(
            { length: bucket.versions ?? 0 },
            (_, i) => entry("Version", i),
          ).join("")}${Array.from(
            { length: bucket.deleteMarkers ?? 0 },
            (_, i) => entry("DeleteMarker", i),
          ).join("")}</ListVersionsResult>`,
        );
      }
      return new Response("not implemented", { status: 501 });
    },
  });
  return {
    endpoint: `http://127.0.0.1:${server.port}`,
    requests,
    stop: () => server.stop(true),
  };
}

const LOCKED: FakeBucket = {
  encryption: "AES256",
  objectLock: true,
  versioning: "Enabled",
};

describe("restore target bucket (--object-store env)", () => {
  let s3: ReturnType<typeof fakeS3>;

  beforeEach(() => {
    s3 = fakeS3({
      "claude-sessions": { ...LOCKED, versions: 3 },
      fresh: LOCKED,
      "has-marker": { ...LOCKED, deleteMarkers: 1 },
      "has-version": { ...LOCKED, versions: 1 },
      "no-lock": { encryption: "AES256", versioning: "Enabled" },
      retained: { ...LOCKED, retention: true },
    });
  });

  afterEach(() => s3.stop());

  const storeEnv = () => ({
    AWS_ACCESS_KEY_ID: "fixture-key-id",
    AWS_ENDPOINT_URL: s3.endpoint,
    AWS_REGION: "ap-northeast-1",
    AWS_SECRET_ACCESS_KEY: "fixture-key",
  });

  /** restore.sh --check-only into `bucket`, from a backup of `objects`. */
  async function restoreInto(
    bucket: string | undefined,
    objects: Record<string, unknown>,
  ) {
    let result: Awaited<ReturnType<typeof bash>> | undefined;
    await withManifest(
      await checkoutMigrations(),
      async (dir) => {
        await bash(`source "${lib}"; write_checksums "${dir}"`, repoRoot);
        result = await bash(
          `scripts/restore.sh "${dir}" --into backup-restore-test --check-only --object-store env${bucket === undefined ? "" : ` --bucket ${bucket}`}`,
          repoRoot,
          storeEnv(),
        );
      },
      1,
      objects,
    );
    if (result === undefined) throw new Error("restore.sh did not run");
    return result;
  }

  const writes = () =>
    s3.requests.filter((request) => !request.startsWith("GET "));

  test("refuses the bucket the backup was taken from, before asking the store anything", async () => {
    const result = await restoreInto("claude-sessions", {
      bucket: "claude-sessions",
      count: 0,
      endpoint: s3.endpoint.replace("127.0.0.1", "localhost"),
    });
    expect(result.stderr).toContain(
      "has the source installation's bucket name; restore only into a new, empty bucket of another name",
    );
    expect(result.exitCode).toBe(4);
    expect(s3.requests).toEqual([]);
  }, 30_000);

  test("the source's bucket name is refused at another endpoint too", async () => {
    const result = await restoreInto("claude-sessions", {
      bucket: "claude-sessions",
      count: 0,
      endpoint: "https://s3.ap-northeast-1.amazonaws.com",
    });
    expect(result.exitCode).toBe(4);
    expect(s3.requests).toEqual([]);
  }, 30_000);

  test("refuses a bucket with one delete marker, writing nothing", async () => {
    const result = await restoreInto("has-marker", {
      bucket: "claude-sessions",
      count: 0,
      endpoint: "http://127.0.0.1:4566",
    });
    expect(result.stderr).toContain(
      "bucket has-marker is not empty (it has object versions or delete markers)",
    );
    expect(result.exitCode).toBe(4);
    expect(
      s3.requests.some((r) => /^GET \/has-marker\/\?.*\bversions=/.test(r)),
    ).toBe(true);
    expect(writes()).toEqual([]);
  }, 30_000);

  test("refuses a bucket with one object version, writing nothing", async () => {
    const result = await restoreInto("has-version", {
      bucket: "claude-sessions",
      count: 0,
      endpoint: "http://127.0.0.1:4566",
    });
    expect(result.stderr).toContain("bucket has-version is not empty");
    expect(result.exitCode).toBe(4);
    expect(writes()).toEqual([]);
  }, 30_000);

  test("refuses a bucket without Object Lock", async () => {
    const result = await restoreInto("no-lock", {
      bucket: "claude-sessions",
      count: 0,
      endpoint: "http://127.0.0.1:4566",
    });
    expect(result.stderr).toContain(
      "bucket no-lock has versioning Enabled and Object Lock not configured; a restore needs both",
    );
    expect(result.exitCode).toBe(1);
    expect(writes()).toEqual([]);
  }, 30_000);

  test("refuses a bucket with a default retention, which would keep anything the restore wrote", async () => {
    const result = await restoreInto("retained", {
      bucket: "claude-sessions",
      count: 0,
    });
    expect(result.stderr).toContain(
      "bucket retained has an Object Lock default retention",
    );
    expect(result.exitCode).toBe(1);
    expect(writes()).toEqual([]);
  }, 30_000);

  test("needs --bucket", async () => {
    const result = await restoreInto(undefined, {
      bucket: "claude-sessions",
      count: 0,
    });
    expect(result.stderr).toContain("--object-store env needs --bucket");
    expect(result.exitCode).toBe(1);
    expect(s3.requests).toEqual([]);
  }, 30_000);

  test("accepts a new, empty, locked SSE-S3 bucket", async () => {
    const result = await bash(
      `bun run scripts/lib/object-store-cli.ts check-target --source-bucket claude-sessions`,
      repoRoot,
      { ...storeEnv(), S3_BUCKET: "fresh" },
    );
    expect(result.stderr).toContain(
      "bucket fresh is versioned, Object Lock, SSE-S3 and empty",
    );
    expect(result.exitCode).toBe(0);
    expect(writes()).toEqual([]);
  }, 30_000);
});

/**
 * backup.sh's preflight against a `docker` that answers only what it asks
 * before the first byte is copied: which services and installation-labelled
 * containers run. Everything else fails, as a dead daemon would.
 */
describe("backup object paths", () => {
  test("a key only maps to a path inside objects/", () => {
    expect(backupPath("/b/objects", "sessions/s/part-1")).toBe(
      "/b/objects/sessions/s/part-1",
    );
    for (const key of [
      "../db.sql",
      "a/../../db.sql",
      "/etc/x",
      "a//b",
      "./a",
      "",
    ]) {
      expect(() => backupPath("/b/objects", key)).toThrow("has no single path");
    }
  });
});

describe("backup.sh writers", () => {
  let dir: string;
  let out: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "backup-writers-"));
    out = join(dir, "backups");
    await mkdir(join(dir, "bin"));
    await writeFile(
      join(dir, "bin", "docker"),
      [
        "#!/bin/bash",
        "for last; do :; done",
        'case "$*" in',
        '  *" ps -q --status running "*) case " $FAKE_RUNNING " in *" $last "*) echo "cid-$last" ;; esac ;;',
        '  "volume inspect "*) [ -n "$FAKE_LEFT_VOLUME" ] ;;',
        '  "ps -q -a --filter label=com.docker.compose.project=fixture --filter label=com.docker.compose.service=scheduler")',
        '    [ -z "$FAKE_INSTALLATION" ] || echo cid-scheduler ;;',
        '  "ps -q --filter label=com.docker.compose.project=fixture --filter label=com.docker.compose.service="*)',
        '    service="$(printf %s "$last" | sed "s/.*=//")"',
        '    case " $FAKE_RUNNING " in *" $service "*) echo "cid-$service" ;; esac ;;',
        '  "inspect "*) printf "EXECUTION_INSTALLATION_ID=%s\\n" "$FAKE_INSTALLATION" ;;',
        '  "ps -q --filter label=werft.installation") [ -z "$FAKE_WORKERS_OF" ] || echo cid-worker ;;',
        '  "ps -q --filter label=werft.installation=$FAKE_WORKERS_OF") echo cid-worker ;;',
        '  "ps -q --filter label=werft.installation="*) ;;',
        '  *) echo "fake docker: no answer for: $*" >&2; exit 1 ;;',
        "esac",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  const backup = (env: Record<string, string>, ...args: string[]) =>
    bash(
      `PATH="${join(dir, "bin")}:$PATH" scripts/backup.sh --project fixture --out "${out}" ${args.join(" ")}`,
      repoRoot,
      {
        FAKE_RUNNING: "postgres localstack",
        ...env,
      },
    );

  const written = async () => {
    try {
      return await readdir(out);
    } catch {
      return [];
    }
  };

  test("refuses while the api runs, before writing anything", async () => {
    const result = await backup({
      FAKE_RUNNING: "postgres localstack api scheduler",
    });
    expect(result.stderr).toContain(
      "writers are running: api scheduler; stop them first",
    );
    expect(result.exitCode).toBe(1);
    expect(await written()).toEqual([]);
  }, 30_000);

  test("does not wait for a git host", async () => {
    const result = await backup({ FAKE_RUNNING: "postgres localstack api" });
    expect(result.stderr).toContain("writers are running: api");
    expect(result.stderr).not.toContain("gitea-data");
  }, 30_000);

  // It used to warn that the volume was left out.
  test("says nothing of a Gitea volume left from an older stack", async () => {
    const result = await backup({
      FAKE_RUNNING: "postgres localstack api",
      FAKE_LEFT_VOLUME: "1",
    });
    expect(result.stderr).toContain("writers are running: api");
    expect(result.stderr).not.toContain("gitea-data");
  }, 30_000);

  test("refuses while the reconciler runs", async () => {
    const result = await backup({
      FAKE_RUNNING: "postgres localstack reconciler",
    });
    expect(result.stderr).toContain(
      "writers are running: reconciler; stop them first",
    );
    expect(result.exitCode).toBe(1);
    expect(await written()).toEqual([]);
  }, 30_000);

  test("refuses while a worker of the scheduler's installation runs", async () => {
    const result = await backup({
      FAKE_INSTALLATION: "inst-1",
      FAKE_WORKERS_OF: "inst-1",
    });
    expect(result.stderr).toContain(
      "writers are running: 1 worker container(s) of installation inst-1",
    );
    expect(result.exitCode).toBe(1);
    expect(await written()).toEqual([]);
  }, 30_000);

  test("with no scheduler container to name the installation, a worker of any installation counts", async () => {
    const result = await backup({ FAKE_WORKERS_OF: "someone-else" });
    expect(result.stderr).toContain(
      "1 worker container(s) of any installation (project 'fixture' names none)",
    );
    expect(result.exitCode).toBe(1);
  }, 30_000);

  test("--allow-running-writers warns and goes on; the failed run is left as .failed, never as a backup", async () => {
    const result = await backup(
      { FAKE_RUNNING: "postgres localstack api" },
      "--allow-running-writers",
    );
    expect(result.stderr).toContain("warning — writers are running: api");
    // The fake daemon cannot run pg_dump, so the run fails after the
    // directory was reserved.
    expect(result.exitCode).not.toBe(0);
    const names = await written();
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^backup-\d{8}T\d{6}Z\.failed$/);
    expect(result.stderr).toContain(`what it wrote is in ${out}/${names[0]}`);
  }, 30_000);
});

describe("backup.sh database dump", () => {
  const END = "-- PostgreSQL database dump complete";
  let dir: string;
  let out: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "backup-dump-"));
    out = join(dir, "backups");
    await mkdir(join(dir, "bin"));
    // Everything a backup asks answers, and pg_dump exits 0 whatever it wrote.
    const stubs = {
      docker: `#!/bin/bash
case "$*" in
  *" ps -q --status running postgres") echo pg1 ;;
  *" exec -T postgres sh -c "*) echo postgres ;;
  *" exec -T postgres pg_dump "*) cat "${dir}/dump" ;;
  *"SELECT json_agg("*) echo '[{"hash":"h","when":1}]' ;;
  *"SELECT count(*) FROM checkpoints"*) echo 0 ;;
  *" exec -T postgres psql "*) echo "2026-01-01 00:00:00+00" ;;
  *" exec -T postgres postgres --version") echo "postgres (PostgreSQL) 16" ;;
esac
`,
      bun: "#!/bin/sh\nexit 0\n",
    };
    for (const [name, body] of Object.entries(stubs))
      await writeFile(join(dir, "bin", name), body, { mode: 0o755 });
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  async function backupOf(dump: string) {
    await writeFile(join(dir, "dump"), dump);
    const result = await bash(
      `PATH="${join(dir, "bin")}:$PATH" AWS_REGION=r AWS_ACCESS_KEY_ID=unused AWS_SECRET_ACCESS_KEY=unused \
        scripts/backup.sh --project fixture --out "${out}" --object-store env`,
      repoRoot,
    );
    return { ...result, names: await readdir(out) };
  }

  test.each([
    ["ends at its completion line", `SELECT 1;\n--\n${END}\n--\n\n`],
    [
      "has psql's \\unrestrict after it",
      `SELECT 1;\n--\n${END}\n--\n\n\\unrestrict k\n\n`,
    ],
  ])(
    "a dump that %s is a backup",
    async (_, dump) => {
      const result = await backupOf(dump);
      expect(result.stderr).toContain("backup: done");
      expect(result.exitCode).toBe(0);
      expect(result.names).toHaveLength(1);
      expect(result.names[0]).toMatch(/^backup-\d{8}T\d{6}Z$/);
    },
    30_000,
  );

  test.each([
    ["stops partway", "CREATE TABLE t (body text);\nCOPY t FROM stdin;\nhal"],
    ["is empty", ""],
    [
      "only quotes the completion line in a row",
      `COPY t (a, b) FROM stdin;\n1\t${END}\n`,
    ],
  ])(
    "a dump that %s and exits 0 is not",
    async (_, dump) => {
      const result = await backupOf(dump);
      expect(result.stderr).toContain("db.sql is incomplete");
      expect(result.exitCode).toBe(1);
      expect(result.names).toHaveLength(1);
      expect(result.names[0]).toMatch(/\.failed$/);
    },
    30_000,
  );
});

/**
 * Ctrl-C at a terminal is SIGINT to the whole foreground process group. What
 * the installed compose does with it is printed, so a run's log records it.
 */
(process.env.DOCKER_BACKEND_TEST === "1" ? describe : describe.skip)(
  "backup.sh interrupted on a real compose project",
  () => {
    const project = `backup-int-${randomUUID().slice(0, 8)}`;
    let dir: string;
    let compose: string;

    const sh = async (command: string) => {
      const result = await bash(command, repoRoot);
      if (result.exitCode !== 0) throw new Error(result.stderr);
      return result.stdout;
    };

    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "backup-int-"));
      const override = join(dir, "port.yml");
      // Any free port: a CI job's own PostgreSQL holds 5432.
      await writeFile(
        override,
        'services:\n  postgres:\n    ports: !override ["127.0.0.1::5432"]\n',
      );
      const mirror = process.env.CI ? "-f tests/e2e/compose.ci-mirror.yml" : "";
      compose = `docker compose -p ${project} -f infra/compose.yml ${mirror} -f "${override}"`;
      await sh(`${compose} up -d --wait postgres`);
      await sh(
        `${compose} exec -T postgres psql -q -v ON_ERROR_STOP=1 -U postgres -d sessions -c \
          "CREATE TABLE ballast AS SELECT g, repeat(md5(g::text), 8) FROM generate_series(1, 1000000) g"`,
      );
    }, 180_000);

    afterAll(async () => {
      await bash(`${compose} down -v`, repoRoot);
      await rm(dir, { force: true, recursive: true });
    }, 60_000);

    test("leaves no backup under the final name", async () => {
      const out = join(dir, "backups");
      const run = Bun.spawn(
        [
          "bash",
          "scripts/backup.sh",
          "--project",
          project,
          "--out",
          out,
          "--object-store",
          "env",
          // Other suites' workers on this daemon are no writers of this one.
          "--allow-running-writers",
        ],
        { cwd: repoRoot, detached: true, stderr: "pipe", stdout: "ignore" },
      );
      const stderr = new Response(run.stderr).text();
      const dumped = async () => {
        const [name] = await readdir(out).catch(() => []);
        if (name === undefined) return 0;
        const dump = Bun.file(join(out, name, "db.sql"));
        return (await dump.exists()) ? dump.size : 0;
      };
      while ((await dumped()) < 1_000_000 && run.exitCode === null)
        await Bun.sleep(10);
      expect(run.exitCode).toBeNull();
      process.kill(-run.pid, "SIGINT");
      const exitCode = await run.exited;
      const names = await readdir(out);
      const code = run.signalCode ?? exitCode;
      console.log(
        `backup.sh interrupted by Ctrl-C (compose ${(await sh("docker compose version --short")).trim()}): exit ${code}, left ${names.join(" ")}\n${await stderr}`,
      );
      expect(exitCode).not.toBe(0);
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(/\.(failed|partial)$/);
    }, 90_000);
  },
);

describe("verify-restore bundle chain", () => {
  let dir: string;
  let root: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "verify-chain-"));
    root = join(dir, "workspace");
    await mkdir(root);
    await git("init", "--quiet", "--initial-branch=main");
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  // No global or system config: hooks a developer's git runs on commit have
  // no business in a throwaway workspace.
  function gitEnv() {
    return {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: dir,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@example.test",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@example.test",
    };
  }

  async function git(...args: string[]) {
    const handle = Bun.spawn(["git", ...args], {
      cwd: root,
      env: gitEnv(),
      stderr: "pipe",
      stdout: "pipe",
    });
    const [exitCode, stderr, stdout] = await Promise.all([
      handle.exited,
      new Response(handle.stderr).text(),
      new Response(handle.stdout).text(),
    ]);
    if (exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
    return stdout.trim();
  }

  async function commit(path: string, body: string) {
    await writeFile(join(root, path), body);
    await git("add", "--all");
    await git("commit", "--quiet", "-m", path);
  }

  /** The worker's own capture, on top of `earlier` the way a chain grows. */
  async function capture(
    ...earlier: WorkspaceCapture[]
  ): Promise<WorkspaceCapture> {
    const result = await captureWorkspace({
      root,
      bundlePath: join(dir, `${randomUUID()}.bundle`),
      signal: new AbortController().signal,
      ...(earlier.length === 0
        ? {}
        : {
            base: {
              maxBytes: DEFAULT_WORKSPACE_CAPTURE_LIMITS.maxBundleBytes,
              tips: earlier.flatMap(({ bundle }) => bundle.tips),
            },
          }),
    });
    if (result.status !== "captured") throw new Error(result.reason);
    return result.capture;
  }

  async function unbundle(commit: string, ...chain: WorkspaceCapture[]) {
    const repository = join(dir, `verify-${randomUUID()}.git`);
    expect(
      (await bash(`git init --quiet --bare "${repository}"`, dir)).exitCode,
    ).toBe(0);
    return bash(
      `source "${lib}"; unbundle_chain "${repository}" "${commit}" ${chain.map(({ bundle }) => `"${bundle.path}"`).join(" ")}`,
      repoRoot,
    );
  }

  test("an incremental bundle alone does not verify in an empty repository", async () => {
    await commit("a.txt", "a\n");
    const first = await capture();
    await commit("a.txt", "a, then b\n");
    const second = await capture(first);

    expect(second.bundle.incremental).toBe(true);
    const result = await unbundle(second.gitCommit, second);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      "bundle 1 of 1: git bundle verify rejected it",
    );
  });

  test("the chain applied base first verifies, and the last bundle's worktree ref is the checkpoint's commit", async () => {
    await commit("a.txt", "a\n");
    const first = await capture();
    await commit("a.txt", "a, then b\n");
    await writeFile(join(root, "a.txt"), "uncommitted\n");
    const second = await capture(first);

    expect(second.bundle.incremental).toBe(true);
    const result = await unbundle(second.gitCommit, first, second);
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(0);
  });

  // Both turns wrote only an
  // untracked file, which travels outside the bundle. So the second capture
  // changed nothing git tracks, and carries its refs as annotated tags over
  // commits the base has: the last bundle lists the tag, never the commit. A
  // restore peels refs/checkpoint/worktree; the verifier has to as well.
  test("verifies a capture that changed nothing tracked, whose worktree ref is a tag over a commit of its base", async () => {
    await commit("a.txt", "a\n");
    const first = await capture();
    const second = await capture(first);

    expect(second.bundle.incremental).toBe(true);
    expect(second.gitCommit).toBe(first.gitCommit);
    const result = await unbundle(second.gitCommit, first, second);
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(0);
  });

  test("refuses the chain out of order, or a commit other than the last bundle's worktree", async () => {
    await commit("a.txt", "a\n");
    const first = await capture();
    await commit("a.txt", "a, then b\n");
    const second = await capture(first);

    const reversed = await unbundle(second.gitCommit, second, first);
    expect(reversed.exitCode).toBe(1);
    expect(reversed.stdout).toContain("bundle 1 of 2");
    const stale = await unbundle(first.gitCommit, first, second);
    expect(stale.exitCode).toBe(1);
    expect(stale.stdout).toBe(
      `the last bundle's refs/checkpoint/worktree is ${second.gitCommit}, not ${first.gitCommit}\n`,
    );
  });

  async function objectsOf(...args: string[]) {
    return (await git(...args))
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.split(" ")[0] as string);
  }

  // What a worker writes for a version 3 checkpoint: a bundle header over a
  // pack `git bundle create` would not make, since this one carries the remote
  // base's commit and folders without their files.
  async function lightBundle(input: {
    objects: string[];
    prerequisites: string[];
    refs: Record<string, string>;
    /** Header lines before the prerequisites: the first line, then a version 3 bundle's capabilities. */
    preamble?: string[];
  }) {
    const packing = Bun.spawn(
      ["git", "pack-objects", "--stdout", "--delta-base-offset"],
      {
        cwd: root,
        env: gitEnv(),
        stdin: new Blob(input.objects.map((oid) => `${oid}\n`)),
        stderr: "pipe",
        stdout: "pipe",
      },
    );
    const [exitCode, stderr, pack] = await Promise.all([
      packing.exited,
      new Response(packing.stderr).text(),
      new Response(packing.stdout).arrayBuffer(),
    ]);
    if (exitCode !== 0) throw new Error(`git pack-objects: ${stderr}`);
    const header = [
      ...(input.preamble ?? ["# v2 git bundle"]),
      ...input.prerequisites.map((oid) => `-${oid}`),
      ...Object.entries(input.refs).map(([name, oid]) => `${oid} ${name}`),
      "",
      "",
    ].join("\n");
    const path = join(dir, `${randomUUID()}.bundle`);
    await Bun.write(path, new Blob([header, pack]));
    return path;
  }

  /**
   * A remote with three commits, the third its base, and two local commits on
   * top. Its history, and its files, stay out of the bundle.
   */
  async function lightScene() {
    await mkdir(join(root, "dir"));
    await commit(".gitattributes", "*.txt text\n");
    await commit("a.txt", "a\n");
    await commit("dir/b.txt", "b\n");
    const base = await git("rev-parse", "HEAD");
    await commit("a.txt", "a, then local\n");
    const head = await git("rev-parse", "HEAD");
    await commit("dir/c.txt", "c\n");
    const worktree = await git("rev-parse", "HEAD");
    const carried = await objectsOf(
      "rev-list",
      "--objects",
      worktree,
      "--not",
      base,
    );
    // The base's commit and folders; the file as it was before the change,
    // which a restore does not need but a changed-file count does; and the
    // .gitattributes git's fsck reads while it checks the folder.
    const folders = await objectsOf(
      "rev-list",
      "--objects",
      "--no-walk",
      "--filter=blob:none",
      base,
    );
    const before = await git("rev-parse", `${base}:a.txt`);
    const attributes = await git("rev-parse", `${base}:.gitattributes`);
    return {
      attributes,
      base,
      carried,
      everything: [...carried, ...folders, before, attributes],
      folders,
      refs: {
        "refs/checkpoint/head": head,
        "refs/checkpoint/worktree": worktree,
      },
      worktree,
    };
  }

  async function unbundleLight(
    commit: string,
    needs: string[],
    ...bundles: string[]
  ) {
    const repository = join(dir, `verify-${randomUUID()}.git`);
    expect(
      (await bash(`git init --quiet --bare "${repository}"`, dir)).exitCode,
    ).toBe(0);
    const result = await bash(
      `source "${lib}"; unbundle_light_chain "${repository}" "${commit}" "${needs.join("\n")}" ${bundles.map((path) => `"${path}"`).join(" ")}`,
      repoRoot,
    );
    return { ...result, repository };
  }

  test("a light checkpoint passes, and one missing an object fails", async () => {
    const scene = await lightScene();
    const whole = await lightBundle({
      objects: scene.everything,
      prerequisites: [scene.base],
      refs: scene.refs,
    });
    const passes = await unbundleLight(scene.worktree, [scene.base], whole);
    expect(passes.stdout).toBe("");
    expect(passes.exitCode).toBe(0);
    // The remote base is left as the opened repository's shallow boundary.
    expect(await readFile(join(passes.repository, "shallow"), "utf8")).toBe(
      `${scene.base}\n`,
    );

    expect(scene.carried.length).toBeGreaterThan(5);
    for (const missing of scene.carried) {
      const bundle = await lightBundle({
        objects: scene.everything.filter((oid) => oid !== missing),
        prerequisites: [scene.base],
        refs: scene.refs,
      });
      const refused = await unbundleLight(scene.worktree, [scene.base], bundle);
      expect({ missing, exitCode: refused.exitCode }).toEqual({
        missing,
        exitCode: 1,
      });
      expect(refused.stdout).not.toBe("");
    }
  }, 60_000);

  test("a light checkpoint that carries stash entries passes, and one missing a stash object fails", async () => {
    const scene = await lightScene();
    await writeFile(join(root, "a.txt"), "stashed\n");
    await git("stash", "push", "--quiet", "-m", "kept");
    const stash = await git("rev-parse", "refs/stash");
    const own = await objectsOf(
      "rev-list",
      "--objects",
      stash,
      "--not",
      scene.worktree,
    );
    const refs = { ...scene.refs, "refs/checkpoint/stash/0": stash };
    const bundleOf = (objects: string[]) =>
      lightBundle({ objects, prerequisites: [scene.base], refs });

    // The entry's commit and its index commit, their folder and the file.
    expect(own.length).toBeGreaterThan(2);
    const passes = await unbundleLight(
      scene.worktree,
      [scene.base],
      await bundleOf([...scene.everything, ...own]),
    );
    expect(passes.stdout).toBe("");
    expect(passes.exitCode).toBe(0);
    for (const missing of own) {
      const refused = await unbundleLight(
        scene.worktree,
        [scene.base],
        await bundleOf(
          [...scene.everything, ...own].filter((oid) => oid !== missing),
        ),
      );
      expect({ missing, exitCode: refused.exitCode }).toEqual({
        missing,
        exitCode: 1,
      });
    }
  }, 60_000);

  test("a light bundle that leaves out the commit or a folder of its remote base fails", async () => {
    const scene = await lightScene();
    expect(scene.folders.length).toBeGreaterThan(2);
    for (const missing of scene.folders) {
      const bundle = await lightBundle({
        objects: scene.everything.filter((oid) => oid !== missing),
        prerequisites: [scene.base],
        refs: scene.refs,
      });
      const refused = await unbundleLight(scene.worktree, [scene.base], bundle);
      expect({ missing, exitCode: refused.exitCode }).toEqual({
        missing,
        exitCode: 1,
      });
    }
  }, 60_000);

  test("a light bundle without the .gitattributes of its remote base fails", async () => {
    const scene = await lightScene();
    const bundle = await lightBundle({
      objects: scene.everything.filter((oid) => oid !== scene.attributes),
      prerequisites: [scene.base],
      refs: scene.refs,
    });
    const refused = await unbundleLight(scene.worktree, [scene.base], bundle);
    expect(refused.stdout).toBe(
      "bundle 1 of 1: git index-pack refused its pack\n",
    );
    expect(refused.exitCode).toBe(1);
  });

  // A commit built on history the manifest never names is not covered by the
  // remote base, so the walk reaches a parent nobody has; naming that parent as
  // a need makes the same bundle pass.
  test("a light bundle with a commit built on history its remote base does not name fails", async () => {
    const scene = await lightScene();
    const parent = await git("rev-parse", `${scene.base}~1`);
    await git("checkout", "--quiet", "-b", "fork", parent);
    await commit("z.txt", "z\n");
    const forked = await git("rev-parse", "HEAD");
    const refs = { ...scene.refs, "refs/checkpoint/source/fork": forked };
    const objects = [
      ...scene.everything,
      ...(await objectsOf(
        "rev-list",
        "--objects",
        forked,
        "--not",
        scene.base,
      )),
    ];
    const unnamed = await lightBundle({
      objects,
      prerequisites: [scene.base],
      refs,
    });
    const refused = await unbundleLight(scene.worktree, [scene.base], unnamed);
    expect(refused.stdout).toBe(
      "the bundles lack an object between their refs and the remote base\n",
    );
    expect(refused.exitCode).toBe(1);

    const named = await lightBundle({
      objects: [
        ...objects,
        ...(await objectsOf(
          "rev-list",
          "--objects",
          "--no-walk",
          "--filter=blob:none",
          parent,
        )),
      ],
      prerequisites: [scene.base, parent],
      refs,
    });
    const passes = await unbundleLight(
      scene.worktree,
      [scene.base, parent],
      named,
    );
    expect(passes.stdout).toBe("");
    expect(passes.exitCode).toBe(0);
  }, 60_000);

  test("a light bundle that needs a commit neither the remote base nor an earlier bundle offers fails", async () => {
    const scene = await lightScene();
    const head = scene.refs["refs/checkpoint/head"];
    const bundle = await lightBundle({
      objects: scene.everything,
      prerequisites: [scene.base, head],
      refs: scene.refs,
    });
    const refused = await unbundleLight(scene.worktree, [scene.base], bundle);
    expect(refused.stdout).toContain(`bundle 1 of 1: needs ${head}`);
    expect(refused.exitCode).toBe(1);
  });

  /** A well-formed commit id no pack carries. */
  const absentCommit = () =>
    createHash("sha1").update(randomUUID()).digest("hex");

  test("a light bundle whose ref names a commit its pack lacks fails", async () => {
    const scene = await lightScene();
    const lacking = absentCommit();
    const bundle = await lightBundle({
      objects: scene.everything,
      prerequisites: [scene.base],
      refs: { ...scene.refs, "refs/checkpoint/source/fork": lacking },
    });
    const refused = await unbundleLight(scene.worktree, [scene.base], bundle);
    expect(refused.stdout).toBe(
      `bundle 1 of 1: its pack has no object ${lacking} for refs/checkpoint/source/fork\n`,
    );
    expect(refused.exitCode).toBe(1);
  });

  test("a light chain refuses a file that is no git bundle, a bundle with no ref, and a ref without a full commit id", async () => {
    const scene = await lightScene();
    const whole = {
      objects: scene.everything,
      prerequisites: [scene.base],
      refs: scene.refs,
    };

    const foreign = await unbundleLight(
      scene.worktree,
      [scene.base],
      await lightBundle({ ...whole, preamble: ["# v9 git bundle"] }),
    );
    expect(foreign.stdout).toBe("bundle 1 of 1: not a git bundle\n");
    expect(foreign.exitCode).toBe(1);

    const first = await lightBundle(whole);
    const refless = await lightBundle({
      objects: [],
      prerequisites: [],
      refs: {},
    });
    const gap = await unbundleLight(
      scene.worktree,
      [scene.base],
      first,
      refless,
      first,
    );
    expect(gap.stdout).toBe("bundle 2 of 3: offers no ref\n");
    expect(gap.exitCode).toBe(1);

    const short = scene.worktree.slice(0, 12);
    const abbreviated = await unbundleLight(
      scene.worktree,
      [scene.base],
      await lightBundle({
        ...whole,
        refs: { ...scene.refs, "refs/checkpoint/worktree": short },
      }),
    );
    expect(abbreviated.stdout).toBe(
      `bundle 1 of 1: its ref '${short} refs/checkpoint/worktree' has no object id\n`,
    );
    expect(abbreviated.exitCode).toBe(1);
  });

  test("a light bundle opens with a version 3 header, and a line outside refs/ is left alone", async () => {
    const scene = await lightScene();
    const whole = {
      objects: scene.everything,
      prerequisites: [scene.base],
      refs: scene.refs,
    };

    const v3 = await unbundleLight(
      scene.worktree,
      [scene.base],
      await lightBundle({
        ...whole,
        preamble: ["# v3 git bundle", "@object-format=sha1"],
      }),
    );
    expect(v3.stdout).toBe("");
    expect(v3.exitCode).toBe(0);

    // `git bundle create HEAD` writes such a line; the checkpoint's own refs
    // are the ones judged, so a HEAD no pack carries does not fail the bundle.
    const outside = await unbundleLight(
      scene.worktree,
      [scene.base],
      await lightBundle({
        ...whole,
        refs: { HEAD: absentCommit(), ...scene.refs },
      }),
    );
    expect(outside.stdout).toBe("");
    expect(outside.exitCode).toBe(0);
  });

  test("a light chain is judged in order, and ends at the manifest's commit", async () => {
    const scene = await lightScene();
    const first = await lightBundle({
      objects: scene.everything,
      prerequisites: [scene.base],
      refs: scene.refs,
    });
    await commit("dir/d.txt", "d\n");
    const last = await git("rev-parse", "HEAD");
    const second = await lightBundle({
      objects: await objectsOf(
        "rev-list",
        "--objects",
        last,
        "--not",
        scene.worktree,
      ),
      prerequisites: [scene.worktree],
      refs: {
        "refs/checkpoint/head": scene.worktree,
        "refs/checkpoint/worktree": last,
      },
    });

    const chain = await unbundleLight(last, [scene.base], first, second);
    expect(chain.stdout).toBe("");
    expect(chain.exitCode).toBe(0);
    const reversed = await unbundleLight(last, [scene.base], second, first);
    expect(reversed.stdout).toContain(`bundle 1 of 2: needs ${scene.worktree}`);
    expect(reversed.exitCode).toBe(1);
    const stale = await unbundleLight(
      scene.worktree,
      [scene.base],
      first,
      second,
    );
    expect(stale.stdout).toBe(
      `the last bundle's refs/checkpoint/worktree is ${last}, not ${scene.worktree}\n`,
    );
    expect(stale.exitCode).toBe(1);
  }, 60_000);

  test("a manifest that names a remote base is judged as a light chain, any other as a plain one", async () => {
    const scene = await lightScene();
    const light = await lightBundle({
      objects: scene.everything,
      prerequisites: [scene.base],
      refs: scene.refs,
    });
    const manifestOf = async (workspace: Record<string, unknown>) => {
      const path = join(dir, `${randomUUID()}.json`);
      await writeFile(path, JSON.stringify({ workspace }));
      return path;
    };
    const repository = async () => {
      const path = join(dir, `verify-${randomUUID()}.git`);
      await bash(`git init --quiet --bare "${path}"`, dir);
      return path;
    };
    const check = async (manifest: string, bundle: string) =>
      bash(
        `source "${lib}"; unbundle_checkpoint "${await repository()}" "${manifest}" "${bundle}"`,
        repoRoot,
      );

    const named = await check(
      await manifestOf({
        gitCommit: scene.worktree,
        remoteBase: { commits: [scene.base], needs: [scene.base] },
      }),
      light,
    );
    expect(named.stdout).toBe("");
    expect(named.exitCode).toBe(0);
    const plain = await check(
      await manifestOf({ gitCommit: scene.worktree }),
      light,
    );
    expect(plain.stdout).toContain("bundle 1 of 1: git bundle verify rejected");
    expect(plain.exitCode).toBe(1);

    const whole = await capture();
    const wholeResult = await check(
      await manifestOf({ gitCommit: whole.gitCommit }),
      whole.bundle.path,
    );
    expect(wholeResult.stdout).toBe("");
    expect(wholeResult.exitCode).toBe(0);
  }, 60_000);

  /** The one row of a held checkpoint whose bundle is `file`, as judged. */
  async function judged(
    workspace: Pick<
      CheckpointManifest["workspace"],
      "gitCommit" | "remoteBase"
    >,
    file: string,
  ) {
    const objects = createMemoryCheckpointObjectStore({ versioned: true });
    const put = async (key: string, bytes: Uint8Array) => {
      const made = await objects.putImmutable(key, bytes);
      if (made.outcome !== "created" || made.version === undefined) {
        throw new Error(`${key} was not created`);
      }
      await objects.hold?.(key, made.version);
      return {
        bytes: bytes.byteLength,
        key,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        version: made.version,
      };
    };
    const parts = [await put("part", new TextEncoder().encode("{}\n"))];
    const sealed = claudeCheckpointCodec.encode({
      createdAt: new Date(0).toISOString(),
      cwd: "/workspace",
      engine: "claude",
      resume: "engine-session",
      revision: 1,
      runtime: {
        cliVersion: "1",
        engine: "claude",
        profileSha256: "0".repeat(64),
        sdkVersion: "1",
      },
      sessionId: "session-1",
      transcripts: {
        root: { entryCount: 1, parts, sha256: digestParts(parts) },
        subagents: {},
      },
      version: 3,
      workspace: {
        ...workspace,
        bundle: await put("bundle", new Uint8Array(await readFile(file))),
        untracked: [],
      },
    });
    const manifest = await put("manifest", sealed.bytes);
    const { lines } = await verifyRows({
      objects,
      read: ReadObjects.none(),
      rows: parseRows(
        `session-1|1|manifest|${manifest.sha256}|${manifest.version}|t|1\n`,
      ),
    });
    return lines;
  }

  test("a stored manifest that names a remote base has its bundles judged as a light chain", async () => {
    const scene = await lightScene();
    const light = await lightBundle({
      objects: scene.everything,
      prerequisites: [scene.base],
      refs: scene.refs,
    });
    const remoteBase = { commits: [scene.base], needs: [scene.base] };

    expect(
      await judged({ gitCommit: scene.worktree, remoteBase }, light),
    ).toEqual([expect.stringMatching(/^PASS session-1@1 pointer \(/)]);

    const other = scene.refs["refs/checkpoint/head"];
    expect(await judged({ gitCommit: other, remoteBase }, light)).toEqual([
      `FAIL session-1@1 pointer bundle: the last bundle's refs/checkpoint/worktree is ${scene.worktree}, not ${other} (bundle)`,
    ]);
  }, 60_000);

  // verify-restore.sh with docker and bun stood in for: docker answers the two
  // queries and the object store's address, bun answers each step with the
  // file and exit status named after it.
  async function verifyRestore(
    answers: { rows: [string, number]; plans: [string, number] },
    args = "",
  ) {
    const stubs = join(dir, "stubs");
    await mkdir(stubs, { recursive: true });
    await writeFile(
      join(dir, "row"),
      "session-1|1|manifest|0|v1|t|1\nsession-2|0|manifest|0|v1|t|1\n",
    );
    for (const [step, [text, code]] of Object.entries(answers)) {
      await writeFile(join(dir, step), text);
      await writeFile(join(dir, `${step}-status`), String(code));
    }
    await writeFile(join(dir, "asked"), "");
    await writeFile(
      join(stubs, "docker"),
      `#!/bin/bash
case "$*" in
  *"exec -T postgres sh -c"*) printf x ;;
  *"count(*)"*) echo 0 ;;
  *"exec -T postgres psql"*) cat "${dir}/row" ;;
  *" port localstack 4566") echo 127.0.0.1:4566 ;;
  *" port postgres 5432") echo 127.0.0.1:5432 ;;
  *" ps -aq localstack") echo ls1 ;;
  "inspect -f"*) printf 'AWS_DEFAULT_REGION=r\\nAWS_ACCESS_KEY_ID=k\\nAWS_SECRET_ACCESS_KEY=s\\n' ;;
esac
`,
      { mode: 0o755 },
    );
    await writeFile(
      join(stubs, "bun"),
      `#!/bin/bash
case "$2:$3" in
  */verify-rows.ts:*) step=rows; read="$4"; cat "$3" >> "${dir}/asked" ;;
  */checkpoint-pins-cli.ts:plans) step=plans; read="\${*: -1}" ;;
  *) exit 0 ;;
esac
[ -w "$read" ] || { echo "no file to keep the reads in"; exit 9; }
echo "$step $read" >> "${dir}/asked"
cat "${dir}/$step"
exit "$(cat "${dir}/$step-status")"
`,
      { mode: 0o755 },
    );
    const result = await bash(
      `bash "${join(repoRoot, "scripts/verify-restore.sh")}" --project verify-chain ${args}`,
      repoRoot,
      { PATH: `${stubs}:${process.env.PATH ?? ""}` },
    );
    return { ...result, asked: await readFile(join(dir, "asked"), "utf8") };
  }

  test("verify-restore.sh counts what both steps failed, and hands them one read file", async () => {
    const pass = "PASS session-1@1 pointer (0)\nPASS session-2@0 pointer (0)\n";
    const kept = join(dir, "kept");
    await writeFile(kept, "");
    const passes = await verifyRestore(
      { plans: ["PASS bucket\n", 0], rows: [pass, 0] },
      `--read "${kept}"`,
    );
    expect(passes.stdout).toContain("checkpoints=2 passed=2 failed=0");
    expect(passes.exitCode).toBe(0);
    expect(passes.asked).toBe(
      `session-1|1|manifest|0|v1|t|1\nsession-2|0|manifest|0|v1|t|1\nrows ${kept}\nplans ${kept}\n`,
    );

    const refused = await verifyRestore({
      plans: ["FAIL session-1@1 plan: gone\n", 5],
      rows: ["FAIL session-1@1 part: gone\nPASS session-2@0 (0)\n", 0],
    });
    expect(refused.stdout).toContain("checkpoints=2 passed=1 failed=2");
    expect(refused.exitCode).toBe(5);
  });

  test.each([
    ["checkpoint check", { plans: ["", 0], rows: ["", 1] }],
    ["restore plan check", { plans: ["", 5], rows: ["", 0] }],
    ["restore plan check", { plans: ["", 1], rows: ["", 0] }],
  ] as [string, Parameters<typeof verifyRestore>[0]][])(
    "verify-restore.sh fails when the %s stops partway",
    async (what, answers) => {
      const result = await verifyRestore(answers);
      expect(result.stdout).toContain(`FAIL ${what} exited`);
      expect(result.stdout).toContain("failed=1");
      expect(result.exitCode).toBe(5);
    },
  );

  test.each([
    ["verify-restore.sh", "[--read <file>]\n"],
    ["restore.sh", "[--allow-missing-deletions]\n"],
  ])("%s prints its whole usage", async (script, end) => {
    const result = await bash(
      `bash "${join(repoRoot, "scripts", script)}" --help`,
      repoRoot,
    );
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toEndWith(end);
  });
});
