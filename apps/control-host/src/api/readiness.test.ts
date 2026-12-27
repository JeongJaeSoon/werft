import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { expectedMigrationHead, expectedMigrations } from "@werft-ai/db";
import { installationLimitProblems } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  API_READINESS_REQUIRED_ENV,
  apiReadinessConfigProblems,
} from "./api-settings.ts";
import { checkpointStorageConfigFromEnv } from "./checkpoints.ts";
import { createReadinessProbe, type QueryRunner } from "./readiness.ts";

const databases: PGlite[] = [];

// The newest migration file, found without expectedMigrationHead() so the
// assertions below can tell that function's answer from the folder's. A name
// is a number or a longer time, and both sort in the order they run.
function lastMigration(): string {
  const folder = join(import.meta.dir, "../../../../packages/db/migrations");
  const last = readdirSync(folder)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .at(-1);
  if (!last) throw new Error("no migration files");
  return last.replace(/\.sql$/, "");
}

async function database(migrated: boolean): Promise<PGlite> {
  const client = migrated ? await migratedPGlite() : new PGlite();
  databases.push(client);
  return client;
}

afterAll(async () => {
  await Promise.all(databases.map((client) => client.close()));
});

const environment = { DATABASE_URL: "postgres://x", AUTH_MODE: "api-key" };
const requiredEnv = ["DATABASE_URL", "AUTH_MODE"];

describe("readiness probe", () => {
  test("the expected head is the newest migration file", () => {
    // Read from the folder, not pinned: a literal tag here conflicts in every
    // migration PR.
    expect(expectedMigrationHead().tag).toBe(lastMigration());
  });

  test("passes on a migrated database with the required configuration", async () => {
    const probe = createReadinessProbe({
      db: await database(true),
      requiredEnv,
      environment,
    });
    expect(await probe()).toEqual({ ready: true });
  }, 30_000);

  test("a ready answer says how many sessions an unclosed start-time forget gave up", async () => {
    const db = await database(true);
    const probe = createReadinessProbe({ db, requiredEnv, environment });
    await db.query(
      `INSERT INTO lost_checkpoint_notices (session_ids) VALUES ('["a","b"]'), ('["c"]')`,
    );
    expect(await probe()).toEqual({
      ready: true,
      detail: { checkpoints_forgotten_on_boot: 3 },
    });
    // Closed by an administrator: nothing left to say.
    await db.query("UPDATE lost_checkpoint_notices SET closed_at = now()");
    expect(await probe()).toEqual({ ready: true });
  }, 30_000);

  test("an installation without a disk quota stays ready and says so", async () => {
    const db = await database(true);
    const probe = createReadinessProbe({
      db,
      requiredEnv,
      environment,
      noDiskQuota: true,
    });
    expect(await probe()).toEqual({
      ready: true,
      detail: { no_disk_quota: true },
    });
    await db.query(
      `INSERT INTO lost_checkpoint_notices (session_ids) VALUES ('["a"]')`,
    );
    expect(await probe()).toEqual({
      ready: true,
      detail: { checkpoints_forgotten_on_boot: 1, no_disk_quota: true },
    });
  }, 30_000);

  test("a ready answer says what outbound requests still wait on, while they do", async () => {
    let pending: "installation_hosts" | null = "installation_hosts";
    const probe = createReadinessProbe({
      db: await database(true),
      requiredEnv,
      environment,
      authorizationPending: () => pending,
    });
    expect(await probe()).toEqual({
      ready: true,
      detail: { authorization_pending: "installation_hosts" },
    });
    pending = null;
    expect(await probe()).toEqual({ ready: true });
  }, 30_000);

  test("fails the database check when the query errors or hangs", async () => {
    const down: QueryRunner = {
      query: async () => {
        throw Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        });
      },
    };
    expect(
      await createReadinessProbe({ db: down, requiredEnv, environment })(),
    ).toMatchObject({ ready: false, check: "database" });
    const hung: QueryRunner = { query: () => new Promise(() => {}) };
    expect(
      await createReadinessProbe({
        db: hung,
        requiredEnv,
        environment,
        timeoutMs: 20,
      })(),
    ).toMatchObject({ ready: false, check: "database" });
  });

  test("stays ready when the database is ahead by a later migration", async () => {
    // The migration Job runs before the rollout, so the
    // previous build must keep serving on a database that is one step ahead.
    const ahead = await database(true);
    await ahead.query(
      'INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES (\'future\', 9999999999999)',
    );
    expect(
      await createReadinessProbe({ db: ahead, requiredEnv, environment })(),
    ).toEqual({ ready: true });
  }, 30_000);

  test("a build waits for its own migration, whatever later ones the database ran", async () => {
    const db = await database(true);
    const late = {
      tag: "20970101000000_late",
      when: Date.UTC(2097, 0, 1),
      hash: "late",
    };
    const probe = createReadinessProbe({
      db,
      requiredEnv,
      environment,
      expected: { head: late, migrations: [...expectedMigrations(), late] },
    });
    const record = (hash: string, when: number) =>
      db.query(
        'INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES ($1, $2)',
        [hash, when],
      );
    await record("newer", late.when + 1);
    expect(await probe()).toEqual({
      ready: false,
      check: "schema",
      reason: `expected migrations up to ${late.tag}: the database is missing migration ${late.tag}`,
    });
    await record(late.hash, late.when);
    expect(await probe()).toEqual({ ready: true });
  }, 30_000);

  test("fails the schema check on an unmigrated or stale database", async () => {
    const empty = await database(false);
    expect(
      await createReadinessProbe({ db: empty, requiredEnv, environment })(),
    ).toMatchObject({ ready: false, check: "schema" });

    const stale = await database(true);
    await stale.query(
      'DELETE FROM "drizzle"."__drizzle_migrations" WHERE created_at = (SELECT max(created_at) FROM "drizzle"."__drizzle_migrations")',
    );
    const result = await createReadinessProbe({
      db: stale,
      requiredEnv,
      environment,
    })();
    expect(result).toMatchObject({ ready: false, check: "schema" });
    expect(result.ready === false && result.reason).toContain(lastMigration());

    // Same timestamp, different SQL behind it: not the schema this build ships.
    const rewritten = await database(true);
    await rewritten.query(
      `UPDATE "drizzle"."__drizzle_migrations" SET hash = 'deadbeef' WHERE created_at = ${expectedMigrationHead().when}`,
    );
    expect(
      await createReadinessProbe({ db: rewritten, requiredEnv, environment })(),
    ).toMatchObject({ ready: false, check: "schema" });

    // The head alone is not enough: an earlier migration missing or rewritten
    // must fail too.
    const gap = await database(true);
    await gap.query(
      'DELETE FROM "drizzle"."__drizzle_migrations" WHERE created_at = (SELECT min(created_at) FROM "drizzle"."__drizzle_migrations")',
    );
    const gapResult = await createReadinessProbe({
      db: gap,
      requiredEnv,
      environment,
    })();
    expect(gapResult).toMatchObject({ ready: false, check: "schema" });
    const middle = await database(true);
    await middle.query(
      'UPDATE "drizzle"."__drizzle_migrations" SET hash = \'deadbeef\' WHERE created_at = (SELECT min(created_at) FROM "drizzle"."__drizzle_migrations")',
    );
    expect(
      await createReadinessProbe({ db: middle, requiredEnv, environment })(),
    ).toMatchObject({ ready: false, check: "schema" });
  }, 30_000);

  test("a database the release before the baseline migrated is ready only with all of its migrations", async () => {
    const [baseline, ...after] = expectedMigrations();
    if (!baseline?.replaces) throw new Error("no baseline is packaged");
    const { release, migrations } = baseline.replaces;
    const db = await database(true);
    const probe = createReadinessProbe({ db, requiredEnv, environment });
    const record = async (rows: { hash: string; when: number }[]) => {
      await db.query('DELETE FROM "drizzle"."__drizzle_migrations"');
      await db.query(
        `INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at)
         SELECT hash, "when" FROM jsonb_to_recordset($1::jsonb) AS t(hash text, "when" bigint)`,
        [JSON.stringify(rows)],
      );
    };
    await record([...migrations, ...after]);
    expect(await probe()).toEqual({ ready: true });

    await record([...migrations.slice(0, -1), ...after]);
    expect(await probe()).toMatchObject({
      ready: false,
      check: "schema",
      reason: expect.stringContaining(`upgrade it to ${release} first`),
    });

    const [first, ...rest] = migrations;
    if (!first) throw new Error("the baseline replaces nothing");
    await record([{ ...first, hash: "deadbeef" }, ...rest, ...after]);
    expect(await probe()).toMatchObject({
      ready: false,
      check: "schema",
      reason: expect.stringContaining(`${first.tag} is not the file`),
    });
  }, 30_000);

  test("fails the config check on invalid installation limits", async () => {
    const db = await database(true);
    const limits = { EXECUTION_SLOT_LIMIT: "10" };
    const probe = (extra: Record<string, string | undefined>) =>
      createReadinessProbe({
        db,
        requiredEnv,
        configProblems: installationLimitProblems,
        environment: { ...environment, ...limits, ...extra },
      })();
    expect(await probe({})).toEqual({ ready: true });
    // A limit the console keeps is not read here, set or not.
    expect(
      await probe({
        SESSION_COST_LIMIT_USD: "abc",
        MAX_TURN_SECONDS: "0",
        PROVIDER_MAX_RETRIES: "11",
      }),
    ).toEqual({ ready: true });
    expect(await probe({ EXECUTION_SLOT_LIMIT: "ten" })).toEqual({
      ready: false,
      check: "config",
      reason:
        "configuration: EXECUTION_SLOT_LIMIT must be an integer from 0 to 10000",
    });
  });

  test("the api's own checks take an object store with no static keys (IRSA) as configured", async () => {
    const irsa = {
      ...environment,
      EXECUTION_SLOT_LIMIT: "10",
      SESSION_COST_LIMIT_USD: "25",
      STORAGE_LIMIT_BYTES: "1073741824",
      AWS_REGION: "ap-northeast-1",
      S3_BUCKET: "claude-sessions",
      AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/werft-api",
      AWS_WEB_IDENTITY_TOKEN_FILE:
        "/var/run/secrets/eks.amazonaws.com/serviceaccount/token",
    };
    // Startup parses the same environment first; it must not refuse it.
    expect(checkpointStorageConfigFromEnv(irsa)).not.toHaveProperty(
      "credentials",
    );
    expect(
      await createReadinessProbe({
        db: await database(true),
        requiredEnv: API_READINESS_REQUIRED_ENV,
        configProblems: apiReadinessConfigProblems,
        environment: irsa,
      })(),
    ).toEqual({ ready: true });
  }, 30_000);

  test("fails the config check when a required variable is missing or blank", async () => {
    const db = await database(true);
    expect(
      await createReadinessProbe({
        db,
        requiredEnv,
        environment: { DATABASE_URL: "postgres://x", AUTH_MODE: " " },
      })(),
    ).toEqual({
      ready: false,
      check: "config",
      reason: "configuration: missing AUTH_MODE",
    });
    // A value outside the allowed set is a misconfiguration too.
    expect(
      await createReadinessProbe({
        db,
        requiredEnv: [
          "DATABASE_URL",
          { name: "AUTH_MODE", allowed: ["api-key", "other"] },
        ],
        environment: { DATABASE_URL: "postgres://x", AUTH_MODE: "bogus" },
      })(),
    ).toEqual({
      ready: false,
      check: "config",
      reason: "configuration: AUTH_MODE must be one of api-key|other",
    });
    expect(
      await createReadinessProbe({
        db,
        requiredEnv: API_READINESS_REQUIRED_ENV,
        environment: { DATABASE_URL: "postgres://x", AUTH_MODE: "api-key" },
      })(),
    ).toEqual({ ready: true });
    // Surrounding whitespace is a typo to report, not a match.
    expect(
      await createReadinessProbe({
        db,
        requiredEnv: API_READINESS_REQUIRED_ENV,
        environment: { DATABASE_URL: "postgres://x", AUTH_MODE: " api-key " },
      })(),
    ).toMatchObject({ ready: false, check: "config" });
  }, 30_000);
});
