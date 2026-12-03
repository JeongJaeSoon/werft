import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { readJournal, snapshotFile } from "./migration-journal.ts";

// Only the newest entry keeps a snapshot: migrate reads the journal and the
// SQL, and the next `drizzle-kit generate` diffs against that one file.
//
// Parallel branches each generate a migration on the main they started from.
// Merging one without regenerating it on top of the other leaves two snapshots,
// or one that misses the other's tables, so the next `drizzle-kit generate`
// either aborts on a prevId collision (with exit code 0) or re-emits the other
// branch's DDL. None of that fails a migrate, so it is checked here.

/** Every way the folder disagrees with itself or with `schema`; empty when sound. */
export async function migrationFolderProblems(
  folder: string,
  schema: Record<string, unknown>,
): Promise<string[]> {
  const entries = readJournal(folder);
  const problems: string[] = [];

  const tags = entries.map(({ tag }) => tag);
  const sqlFiles = readdirSync(folder)
    .filter((name) => name.endsWith(".sql"))
    .map((name) => name.slice(0, -".sql".length));
  const snapshotFiles = readdirSync(join(folder, "meta")).filter((name) =>
    name.endsWith("_snapshot.json"),
  );
  for (const name of sqlFiles.filter((name) => !tags.includes(name))) {
    problems.push(`${name}.sql has no journal entry`);
  }
  const newestTag = tags.at(-1);
  const newestSnapshot = newestTag && snapshotFile(newestTag);
  for (const name of snapshotFiles.filter((name) => name !== newestSnapshot)) {
    problems.push(
      `meta/${name} is not the newest journal entry's snapshot; only that one is kept`,
    );
  }
  if (newestSnapshot && !snapshotFiles.includes(newestSnapshot)) {
    problems.push(`${newestTag}: meta/${newestSnapshot} is missing`);
  }

  entries.forEach((entry, index) => {
    const previous = entries[index - 1];
    if (entry.tag.slice(0, 4) !== String(entry.idx).padStart(4, "0")) {
      problems.push(
        `${entry.tag}: file prefix does not match idx ${entry.idx}`,
      );
    }
    if (previous && entry.idx <= previous.idx) {
      problems.push(`${entry.tag}: idx is not above ${previous.tag}`);
    }
    // Drizzle applies by `when` and skips anything older than the newest
    // applied row, so a stale `when` is silently never applied.
    if (previous && entry.when <= previous.when) {
      problems.push(`${entry.tag}: when is not after ${previous.tag}`);
    }
    if (!sqlFiles.includes(entry.tag)) {
      problems.push(`${entry.tag}: sql file is missing`);
    }
  });
  if (problems.length > 0 || !newestSnapshot) {
    return problems;
  }

  // generateMigration types its inputs as the exported snapshot shape; the
  // file on disk is exactly that shape.
  const newest = JSON.parse(
    readFileSync(join(folder, "meta", newestSnapshot), "utf8"),
  ) as Parameters<typeof generateMigration>[0];
  const pending = await generateMigration(
    newest,
    generateDrizzleJson(schema, newest.id),
  );
  if (pending.length > 0) {
    problems.push(
      `schema.ts differs from the newest snapshot ${newestSnapshot}; it would generate:\n${pending.join("\n")}`,
    );
  }
  return problems;
}
