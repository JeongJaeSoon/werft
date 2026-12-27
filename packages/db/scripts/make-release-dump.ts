// Writes tests/fixtures/golden/db/release-data.json: the rows of a database
// the given release migrated and then used, for
// src/migrations-on-release-data.integration.test.ts to migrate on.
//
//   bun run packages/db/scripts/make-release-dump.ts <release tag>
//
// The schema is the release's migrations, which shipped-migrations.ts keeps
// byte for byte, so only the rows are kept; the baseline stands for the
// release it is named after. The rows are those the migrations write and
// those release-seed.sql adds, written as that release's schema takes them;
// the seed is plain SQL because today's stores write today's columns. Ids and
// secrets are made at run time, never written in the seed.

import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "../src/migrate.ts";
import { MIGRATIONS_FOLDER, readBaseline } from "../src/migration-journal.ts";
import { migrationsWhere } from "../src/testing/migrations-through.ts";
import { dumpRows, type ReleaseData } from "../src/testing/release-data.ts";

const root = join(import.meta.dir, "..", "..", "..");
const golden = join(root, "tests/fixtures/golden/db");
const release = process.argv[2];
if (!release || !/^v\d+\.\d+\.\d+$/.test(release)) {
  console.error("usage: make-release-dump.ts <release tag, as v0.7.0>");
  process.exit(2);
}

function shippedBy(tag: string): string[] {
  const baseline = readBaseline(MIGRATIONS_FOLDER);
  if (tag === baseline.release) return [baseline.tag];
  const listed = spawnSync(
    "git",
    ["ls-tree", "--name-only", `${tag}:packages/db/migrations`],
    { cwd: root, encoding: "utf8" },
  );
  if (listed.status !== 0) {
    console.error(
      `make-release-dump: no migrations at ${tag}: ${listed.stderr}`,
    );
    process.exit(1);
  }
  const files = listed.stdout.split("\n");
  if (!files.includes(`${baseline.tag}.sql`)) {
    console.error(
      `make-release-dump: ${tag} is before ${baseline.release}, which the baseline starts from`,
    );
    process.exit(1);
  }
  return files
    .filter((file) => file.endsWith(".sql"))
    .map((file) => file.slice(0, -".sql".length))
    .sort();
}

const migrations = shippedBy(release);
const folder = migrationsWhere(({ tag }) => migrations.includes(tag));
const client = new PGlite();
try {
  await migrate(drizzle(client), { migrationsFolder: folder });
  await client.exec("SET session_replication_role = replica");
  await client.exec(readFileSync(join(golden, "release-seed.sql"), "utf8"));
  await client.exec("SET session_replication_role = DEFAULT");
  const data: ReleaseData = {
    release,
    migrations,
    tables: await dumpRows(client),
  };
  writeFileSync(
    join(golden, "release-data.json"),
    `${JSON.stringify(data, null, 2)}\n`,
  );
  const rows = Object.values(data.tables).flat().length;
  console.log(
    `release-data.json: ${release}, ${migrations.length} migrations, ${rows} rows in ${Object.keys(data.tables).length} tables`,
  );
} finally {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
}
