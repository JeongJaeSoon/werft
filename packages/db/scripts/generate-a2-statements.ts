// Writes the statements golden that src/surface/a2-statements.test.ts reads.
// Its diff is for a person to read: a change that only moves a path leaves it
// as it is, and a condition dropped from a statement shows nowhere else.
import { join } from "node:path";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  a2Statements,
  recordingDatabase,
  statementLines,
} from "../src/testing/a2-statements.ts";

const GOLDEN = join(
  import.meta.dir,
  "../../../tests/fixtures/golden/db/a2-statements.json",
);
const client = await migratedPGlite();
const { db, record } = recordingDatabase(client);
const { statements } = await a2Statements(db, record);
await client.close();
const golden = Object.fromEntries(
  Object.entries(statements).map(([name, texts]) => [
    name,
    texts.map(statementLines),
  ]),
);
await Bun.write(GOLDEN, JSON.stringify(golden, null, 2));
// Past biome's default limit of 1 MiB, which would leave it unformatted.
await Bun.$`biome format --write --files-max-size=4194304 ${GOLDEN}`.quiet();
console.log(`wrote ${GOLDEN}`);
