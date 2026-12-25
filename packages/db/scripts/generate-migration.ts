// Writes the migration that takes the database from the migrations this
// checkout has to what schema.ts now declares:
//
//   bun run --cwd packages/db db:generate --name <name> [--custom]
//
// The result is one file, migrations/<UTC time>_<name>.sql, and nothing else
// changes. Arguments go to `drizzle-kit generate`; --custom writes an empty
// file for SQL by hand.
//
// drizzle-kit needs a snapshot of the schema to compare with. It is made here
// from the schema.ts of the commit that first had exactly these migrations: CI
// lets no commit onto main whose schema.ts is not what its migrations build.
// A second migration on a branch therefore needs the first one committed.

import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { generateDrizzleJson } from "drizzle-kit/api";
import { MIGRATIONS_FOLDER, stamp } from "../src/migration-journal.ts";

const packageDir = join(import.meta.dir, "..");
const root = join(packageDir, "../..");
const FOLDER = "packages/db/migrations";

function fail(message: string): never {
  console.error(`db:generate: ${message}`);
  process.exit(1);
}

function git(...args: string[]): Buffer {
  const { status, stdout, stderr } = spawnSync("git", args, {
    cwd: root,
    maxBuffer: Number.POSITIVE_INFINITY,
  });
  if (status !== 0) fail(`git ${args[0]} failed: ${stderr}`);
  return stdout;
}

const isMigration = (path: string) => path.endsWith(".sql");
const namesOf = (paths: string[]) =>
  paths
    .filter(isMigration)
    .map((path) => basename(path))
    .sort()
    .join("\n");

/** The oldest commit that has exactly the migrations of the working tree. */
function commitOfTheseMigrations(): string {
  const here = namesOf(readdirSync(MIGRATIONS_FOLDER));
  let found: string | undefined;
  for (const commit of git("log", "--format=%H", "--", FOLDER)
    .toString()
    .split("\n")
    .filter(Boolean)) {
    const there = namesOf(
      git("ls-tree", "--name-only", commit, `${FOLDER}/`)
        .toString()
        .split("\n"),
    );
    if (there === here) found = commit;
    else if (found) break;
  }
  return (
    found ??
    fail(
      `no commit has exactly the migrations in ${FOLDER}; commit or remove the ones you added`,
    )
  );
}

/** The snapshot of schema.ts as `commit` has it, with the packages it imports. */
async function snapshotAt(commit: string) {
  // Under node_modules, so third-party imports resolve as they do here, while
  // the workspace packages come from the commit.
  const cache = join(root, "node_modules/.cache");
  mkdirSync(cache, { recursive: true });
  const tree = mkdtempSync(join(cache, "db-generate-"));
  try {
    const { status } = spawnSync("tar", ["-x", "-C", tree], {
      input: git("archive", commit, "package.json", "packages"),
    });
    if (status !== 0) fail(`could not unpack ${commit}`);
    cpSync(
      join(root, "node_modules/@werft-ai"),
      join(tree, "node_modules/@werft-ai"),
      { recursive: true, verbatimSymlinks: true },
    );
    return generateDrizzleJson(
      await import(join(tree, "packages/db/src/schema.ts")),
    );
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

const out = mkdtempSync(join(tmpdir(), "db-generate-"));
try {
  const commit = commitOfTheseMigrations();
  mkdirSync(join(out, "meta"));
  writeFileSync(
    join(out, "meta/0000_snapshot.json"),
    JSON.stringify(await snapshotAt(commit)),
  );
  writeFileSync(
    join(out, "meta/_journal.json"),
    JSON.stringify({
      version: "7",
      dialect: "postgresql",
      entries: [{ idx: 0, version: "7", when: 0, tag: "0000_before" }],
    }),
  );
  const { status, error } = spawnSync(
    "drizzle-kit",
    [
      "generate",
      ...["--dialect", "postgresql", "--schema", "src/schema.ts"],
      // drizzle-kit puts "./" before the path, so an absolute one is lost.
      ...["--out", relative(packageDir, out)],
      ...process.argv.slice(2),
    ],
    { cwd: packageDir, stdio: "inherit" },
  );
  if (error) fail(`drizzle-kit failed: ${error.message}`);
  if (status !== 0) process.exit(status ?? 1);
  const [made] = readdirSync(out).filter(isMigration);
  if (made) {
    const file = `${stamp(new Date())}_${made.replace(/^\d+_/, "")}`;
    // Not a rename: the temporary folder may be on another disk.
    writeFileSync(join(MIGRATIONS_FOLDER, file), readFileSync(join(out, made)));
    console.log(`db:generate: wrote ${FOLDER}/${file}`);
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
