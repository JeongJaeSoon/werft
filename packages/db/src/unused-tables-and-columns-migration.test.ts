import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  apiKeyLifetime,
  findApiKey,
} from "./access-control/api-key-records.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { diffCatalogs, readCatalog } from "./schema-drift.ts";
import {
  migrationsThrough,
  migrationsWhere,
} from "./testing/migrations-through.ts";
import { type ReleaseData, restoreRows } from "./testing/release-data.ts";
import {
  DROPPED_TABLES,
  fillUnusedValues,
  KEPT_PLACES,
  keptValuesSql,
  OWN_OBJECTS,
  OWN_UNTOUCHED,
  UNUSED_GO,
} from "./testing/unused-values.ts";
import { UPGRADE_GUIDES } from "./testing/way-back.ts";

/**
 * An installation of v0.6.21 whose every dropped table and column holds a
 * value: the guide's SQL finds and takes out what a person set, the upgrade
 * goes through and ends at an empty database's schema, and the audit, the
 * cost and the keys stay as they were.
 */

const release = JSON.parse(
  readFileSync(
    join(
      import.meta.dir,
      "../../../tests/fixtures/golden/db/release-data.json",
    ),
    "utf8",
  ),
) as ReleaseData;

type Rows = Record<string, unknown>[];

let old: PGlite;
let empty: PGlite;
let atRelease: string;
let before: string;
/** What the upgrade may not change, read before it. */
let kept: Rows[];

const rows = async (client: PGlite, sql: string) =>
  (await client.query<Record<string, unknown>>(sql)).rows;

const upTo = (migrationsFolder: string) =>
  migrate(drizzle(old), { migrationsFolder });

const readKept = () =>
  Promise.all(
    [
      "SELECT * FROM authz_decisions ORDER BY id",
      "SELECT to_jsonb(u) - 'first_header_ms' AS usage FROM provider_usage u",
      "SELECT id, expires_at, revoked_at, kind FROM api_keys ORDER BY id",
      "SELECT web_session_max_days, personal_key_max_days, agent_key_max_days FROM login_settings",
      "SELECT id, holds_unassigned FROM member_teams ORDER BY id",
    ].map((sql) => rows(old, sql)),
  );

/** What each guide's two statements answer on the database as it stands. */
const byGuide = () =>
  Promise.all(
    UPGRADE_GUIDES.map(async (guide) => {
      const { count, takeOut } = keptValuesSql(guide);
      return { count: await rows(old, count), out: await rows(old, takeOut) };
    }),
  );

beforeAll(async () => {
  atRelease = migrationsWhere(({ tag }) => release.migrations.includes(tag));
  before = migrationsThrough(UNUSED_GO, { exclusive: true });
  empty = await migratedPGlite({ agentBudgets: false });
  old = new PGlite();
  await upTo(atRelease);
  await restoreRows(old, release.tables);
}, 120_000);

afterAll(async () => {
  await old?.close();
  await empty?.close();
  for (const folder of [atRelease, before]) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** Each guide's search shows these objects, by name, and nothing else. */
async function expectOwn(objects: readonly (typeof OWN_OBJECTS)[number][]) {
  const shown = objects
    .map(({ shown: [yours, uses] }) => ({ yours, uses }))
    .sort((a, b) => (a.yours < b.yours ? -1 : 1));
  for (const guide of UPGRADE_GUIDES) {
    expect(await rows(old, keptValuesSql(guide).findOwn)).toEqual(shown);
  }
}

test("the guide's SQL finds nothing where no one set a value or built anything", async () => {
  for (const { count, out } of await byGuide()) {
    expect(count).toEqual([]);
    expect(out).toEqual([]);
  }
  await expectOwn([]);
});

test("the guide's search shows what someone built on the dropped tables and columns, on v0.6.21", async () => {
  await old.exec("BEGIN");
  await old.exec(OWN_UNTOUCHED);
  await expectOwn([]);
  for (const { make } of OWN_OBJECTS) await old.exec(make);
  await expectOwn(OWN_OBJECTS);
  await old.exec("ROLLBACK");
});

test("the guide's SQL finds every value someone set and takes it out, on v0.6.21 and on the release before this one", async () => {
  await fillUnusedValues(old);
  const answers = await byGuide();
  await upTo(before);
  answers.push(...(await byGuide()));
  for (const { count, out } of answers) {
    expect(count).toEqual(KEPT_PLACES.map((place) => ({ place, count: 1 })));
    expect(out.map(({ place }) => place).sort()).toEqual(KEPT_PLACES);
    const values = Object.fromEntries(
      out.map(({ place, value }) => [place, value]),
    );
    expect(values).toMatchObject({
      agent_pull_request_settings: { template: "our template" },
      "agent_releases.note": { note: "before the spring launch" },
      "agents.auto_model_migration": {
        auto_model_migration: false,
        model_migration_failure: "no newer model",
      },
      "github_workspace_settings.pull_request": {
        pull_request: { formatting: "on" },
      },
      login_settings: { operator_key_max_days: 30, org_admin_key_max_days: 7 },
      memory_tombstones: { kind: "normal" },
      "provider_connections.model_families": {
        model_families: { "model-a": "family-a" },
      },
    });
  }
}, 120_000);

test("the guide's search looks at every table and column the migration drops", () => {
  const sql = readFileSync(join(MIGRATIONS_FOLDER, `${UNUSED_GO}.sql`), "utf8");
  const dropped = sql.split("--> statement-breakpoint").flatMap((statement) => {
    const table = /DROP TABLE IF EXISTS "(\w+)"/.exec(statement)?.[1];
    const altered = /ALTER TABLE "(\w+)"/.exec(statement)?.[1];
    return [
      ...(table ? [table] : []),
      ...[...statement.matchAll(/DROP COLUMN IF EXISTS "(\w+)"/g)].map(
        ([, column]) => `${altered}.${column}`,
      ),
    ];
  });
  expect(dropped).toHaveLength(DROPPED_TABLES.length + 16);
  for (const guide of UPGRADE_GUIDES) {
    const list = /ARRAY\[([\s\S]*?)\]/.exec(keptValuesSql(guide).findOwn)?.[1];
    const looked = [...(list ?? "").matchAll(/'([\w.]+)'/g)].map(([, n]) => n);
    expect(looked.sort()).toEqual([...dropped].sort());
  }
});

test("[보안] an upgrade stopped part way by someone's own objects says so, takes none of them along, and finishes once what the guide's search shows is gone", async () => {
  kept = await readKept();
  await old.exec(OWN_UNTOUCHED);
  for (const { make } of OWN_OBJECTS) await old.exec(make);
  for (const [i, { drop }] of OWN_OBJECTS.entries()) {
    const stopped = await upTo(MIGRATIONS_FOLDER).then(
      () => "",
      (error: unknown) => String((error as { cause?: unknown }).cause ?? error),
    );
    expect(stopped).toContain("cannot drop");
    // Also part way, with some of the tables gone.
    await expectOwn(OWN_OBJECTS.slice(i));
    if (i === OWN_OBJECTS.length - 1) {
      expect(await rows(old, "SELECT note FROM our_notes")).toEqual([
        { note: "before the spring launch" },
      ]);
      // The tables went before it: each statement had committed on its own.
      expect(
        await rows(old, "SELECT to_regclass('workers') AS workers"),
      ).toEqual([{ workers: null }]);
    }
    await old.exec(drop);
  }
  await upTo(MIGRATIONS_FOLDER);
  await old.exec("DROP FUNCTION our_total(); DROP VIEW our_agents");
}, 120_000);

test("the schema ends as an empty database's does, with none of the dropped tables", async () => {
  const [upgraded, fresh] = await Promise.all(
    [old, empty].map((client) => readCatalog((sql) => rows(client, sql))),
  );
  expect(diffCatalogs(upgraded ?? [], fresh ?? [])).toEqual({
    migrationsOnly: [],
    schemaOnly: [],
  });
  const left = await rows(old, "SELECT tablename FROM pg_tables");
  const names = left.map(({ tablename }) => tablename);
  expect(DROPPED_TABLES.filter((table) => names.includes(table))).toEqual([]);
});

test("[보안] the audit's old columns, the cost of a call and every key and its maximum stay as they were", async () => {
  expect(await readKept()).toEqual(kept);
  const [decision] = kept[0] ?? [];
  expect(decision).toMatchObject({
    access_axis: "team",
    rule_mode: "enforce",
    access_policy_revision: 3,
    rule_position: 2,
  });
});

test("[보안] a key an operator had before signs in until the day it had, whatever the maximum was, and one without a day still has none", async () => {
  const db = drizzle(old, { schema }) as unknown as Database;
  for (const [secret, days] of [
    ["soon", 300],
    ["never", null],
  ] as const) {
    const hash = new Bun.CryptoHasher("sha256").update(secret).digest();
    expect(await findApiKey(db, hash)).toMatchObject({ kind: "operator" });
    const [key] = await rows(
      old,
      `SELECT round(extract(epoch FROM expires_at - created_at) / 86400)::int AS days
         FROM api_keys WHERE key_hash = sha256('${secret}'::bytea)`,
    );
    expect(key).toEqual({ days });
  }
  expect((await apiKeyLifetime(db, "personal")).maxDays).toBe(200);
  expect((await apiKeyLifetime(db, "agent")).maxDays).toBe(100);
});

test.each([
  "web_session_max_days",
  "personal_key_max_days",
  "agent_key_max_days",
])("[보안] %s still takes no more than a year", async (column) => {
  await expect(
    old.query(`UPDATE login_settings SET ${column} = 366`),
  ).rejects.toThrow(/login_settings_lifetime_days_check/);
});

test("an agent's repositories are saved without the one its sessions once started in", async () => {
  await old.exec("UPDATE agent_github_settings SET repositories = '[]'");
  expect(
    await rows(
      old,
      "SELECT repositories, start_repository_id FROM agent_github_settings",
    ),
  ).toEqual([{ repositories: [], start_repository_id: "acme/api" }]);
});
