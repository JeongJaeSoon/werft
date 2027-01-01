import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import {
  keepWorkspaceGcAge,
  mergeSessionArchiving,
  savedInstallationConfig,
  WORKSPACES_KEPT_KEY,
} from "./retired-config.ts";

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client) as unknown as Database;
});
afterAll(() => client.close());
beforeEach(() => client.exec("DELETE FROM installation_config"));

const save = (key: string, value: unknown) =>
  client.query(
    `INSERT INTO installation_config (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, JSON.stringify(value)],
  );

test("a database that was never migrated has nothing saved", async () => {
  const empty = new PGlite();
  try {
    expect(
      await savedInstallationConfig(drizzle(empty) as unknown as Database),
    ).toEqual({});
  } finally {
    await empty.close();
  }
});

test("the archive settings become one and go; with neither saved nothing is", async () => {
  await save("worker_idle_sec", 300);
  await mergeSessionArchiving(db);
  expect(await savedInstallationConfig(db)).toEqual({ worker_idle_sec: 300 });

  await save("session_archive_after_days", 90);
  await save("session_archive_dry_run", false);
  await mergeSessionArchiving(db);
  await mergeSessionArchiving(db);
  expect(await savedInstallationConfig(db)).toEqual({
    worker_idle_sec: 300,
    session_archiving: { mode: "move", after_days: 90 },
  });

  // Saved again by the release before, after a rollback.
  await save("session_archive_dry_run", true);
  await mergeSessionArchiving(db);
  expect((await savedInstallationConfig(db)).session_archiving).toEqual({
    mode: "count",
    after_days: 180,
  });
});

const kept = async () =>
  (await savedInstallationConfig(db))[WORKSPACES_KEPT_KEY] as
    | { age_sec: number; before: string }
    | undefined;

test("a workspace age longer than the fixed hour is kept from the first migrate on, and moved only by another age", async () => {
  const started = Date.now();
  await save("workspace_gc_min_age_sec", 86_400);
  await keepWorkspaceGcAge(db);
  const first = await kept();
  expect(first?.age_sec).toBe(86_400);
  expect(Date.parse(first?.before ?? "")).toBeGreaterThan(started - 60_000);

  await keepWorkspaceGcAge(db);
  expect(await kept()).toEqual(first);

  await save("workspace_gc_min_age_sec", 172_800);
  await keepWorkspaceGcAge(db);
  const second = await kept();
  expect(second?.age_sec).toBe(172_800);
  expect(Date.parse(second?.before ?? "")).toBeGreaterThan(
    Date.parse(first?.before ?? ""),
  );
});

test.each([undefined, 0, 3600, { refused_env: "AGE" }])(
  "a saved workspace age of %p keeps nothing, and lets go of what was kept",
  async (age) => {
    await save(WORKSPACES_KEPT_KEY, { age_sec: 86_400, before: "2027-01-01" });
    if (age !== undefined) await save("workspace_gc_min_age_sec", age);
    await keepWorkspaceGcAge(db);
    expect(await kept()).toBeUndefined();
  },
);
