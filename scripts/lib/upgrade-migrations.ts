/**
 * Whether this release's migrate will take an installation, for test-ops.sh
 * upgrade
 *
 *   bun run scripts/lib/upgrade-migrations.ts <applied> < <render>
 *
 * <applied> has the database's migration record, one `<sha256> <time>` a line.
 * <render> is `docker compose config --format json`: it holds secrets, so it
 * comes on stdin and no value of it is printed. Exit 3 when migrate would
 * refuse, with its reasons; 1 on anything else. Apart from test-ops.ts, whose
 * imports take longer to load than this takes to run.
 */

import { readFileSync } from "node:fs";
import { ownerPasswordRefusal } from "@werft-ai/db/migrate";
import {
  MIGRATIONS_FOLDER,
  migrationRefusal,
  readMigrations,
} from "@werft-ai/db/migration-journal";

const render = (await Bun.stdin.json()) as {
  services: { migrate?: { environment?: Record<string, string | null> } };
};
const applied = readFileSync(process.argv[2] ?? "", "utf8")
  .split("\n")
  .filter((line) => line !== "")
  .map((line) => {
    const [, hash, when] = /^([0-9a-f]{64}) (\d+)$/.exec(line) ?? [];
    if (hash === undefined) throw new Error("not a migration record");
    return { hash, when: Number(when) };
  });
const refusals = [
  // Only an installed release is upgraded, so the tables are there.
  migrationRefusal(readMigrations(MIGRATIONS_FOLDER), applied, true),
  ownerPasswordRefusal(render.services.migrate?.environment ?? {}),
].filter((refusal) => refusal !== null);
for (const refusal of refusals) console.error(`upgrade refused: ${refusal}`);
if (refusals.length > 0) process.exit(3);
