/**
 * Whether this release's migrate will take a database, for test-ops.sh upgrade
 *
 *   bun run scripts/lib/upgrade-migrations.ts <applied>
 *
 * <applied> has the database's migration record, one `<sha256> <time>` a line.
 * Exit 3 when migrate would refuse, with its reason; 1 on anything else. Apart
 * from test-ops.ts, whose imports take longer to load than this takes to run.
 */

import { readFileSync } from "node:fs";
import {
  MIGRATIONS_FOLDER,
  migrationRefusal,
  readMigrations,
} from "@werft-ai/db/migration-journal";

const applied = readFileSync(process.argv[2] ?? "", "utf8")
  .split("\n")
  .filter((line) => line !== "")
  .map((line) => {
    const [, hash, when] = /^([0-9a-f]{64}) (\d+)$/.exec(line) ?? [];
    if (hash === undefined) throw new Error("not a migration record");
    return { hash, when: Number(when) };
  });
// Only an installed release is upgraded, so the tables are there.
const refusal = migrationRefusal(
  readMigrations(MIGRATIONS_FOLDER),
  applied,
  true,
);
if (refusal !== null) {
  console.error(`upgrade refused: ${refusal}`);
  process.exit(3);
}
