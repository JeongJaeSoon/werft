// drizzle-kit generate, then drop the snapshot it superseded and biome format
// what it wrote under meta/.
//
// drizzle-kit lays out _journal.json and the snapshots its own way, which
// `bun run lint` rejects. Formatting here covers db:restack too, since it
// generates through this script. Arguments go to drizzle-kit generate.

import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  MIGRATIONS_FOLDER,
  readJournal,
  snapshotFile,
} from "../src/migration-journal.ts";

const packageDir = join(import.meta.dir, "..");

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, {
    cwd: packageDir,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(`db:generate: ${command} failed: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

const entriesBefore = readJournal(MIGRATIONS_FOLDER).length;
run("drizzle-kit", [
  "generate",
  "--config",
  "drizzle.config.ts",
  ...process.argv.slice(2),
]);
// Only after a new entry: on a snapshot collision drizzle-kit exits 0 having
// written nothing, and the other branch's snapshot is still needed.
const entries = readJournal(MIGRATIONS_FOLDER);
const newest = entries.at(-1);
if (newest && entries.length > entriesBefore) {
  const meta = join(MIGRATIONS_FOLDER, "meta");
  for (const name of readdirSync(meta)) {
    if (name.endsWith("_snapshot.json") && name !== snapshotFile(newest.tag)) {
      rmSync(join(meta, name));
    }
  }
}
run("biome", ["format", "--write", "migrations/meta"]);
