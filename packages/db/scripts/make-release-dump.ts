// Writes tests/fixtures/golden/db/release-data.json: the rows of a database
// the given release migrated and then used, for
// src/migrations-on-release-data.integration.test.ts to migrate on.
//
//   bun run packages/db/scripts/make-release-dump.ts <release tag>
//
// The schema is the release's migrations, which shipped-migrations.ts keeps
// byte for byte, so only the rows are kept. They are those the migrations
// write and those release-seed.sql adds, written as that release's schema
// takes them; the seed is plain SQL because today's stores write today's
// columns. Ids and secrets are made at run time, never written in the seed.

import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "../src/migrate.ts";
import { dumpRows, type ReleaseData } from "../src/testing/release-data.ts";
import { migrationsThrough } from "../src/testing/migrations-through.ts";

const root = join(import.meta.dir, "..", "..", "..");
const golden = join(root, "tests/fixtures/golden/db");
const release = process.argv[2];
if (!release || !/^v\d+\.\d+\.\d+$/.test(release)) {
  console.error("usage: make-release-dump.ts <release tag, as v0.6.15>");
  process.exit(2);
}

const shown = spawnSync(
  "git",
  ["show", `${release}:packages/db/migrations/meta/_journal.json`],
  { cwd: root, encoding: "utf8" },
);
if (shown.status !== 0) {
  console.error(`make-release-dump: no journal at ${release}: ${shown.stderr}`);
  process.exit(1);
}
const through = (
  JSON.parse(shown.stdout) as { entries: { tag: string }[] }
).entries.at(-1)?.tag;
if (!through) throw new Error(`${release} shipped no migration`);

const folder = migrationsThrough(through);
const client = new PGlite();
try {
  await migrate(drizzle(client), { migrationsFolder: folder });
  await client.exec("SET session_replication_role = replica");
  await client.exec(readFileSync(join(golden, "release-seed.sql"), "utf8"));
  await client.exec("SET session_replication_role = DEFAULT");
  const data: ReleaseData = {
    release,
    through,
    tables: await dumpRows(client),
  };
  writeFileSync(
    join(golden, "release-data.json"),
    `${JSON.stringify(data, null, 2)}\n`,
  );
  const rows = Object.values(data.tables).flat().length;
  console.log(
    `release-data.json: ${release} through ${through}, ${rows} rows in ${Object.keys(data.tables).length} tables`,
  );
} finally {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
}
