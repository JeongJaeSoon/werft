// Finishes a merge of main into this branch: gives the branch's migrations the
// numbers after main's, writes the journal and the snapshot for them, runs the
// generators of the other committed outputs, commits the merge, and prints what
// scripts/regen-only-check.ts says of it. It pushes nothing.
//
//   git fetch origin main && git merge --no-commit --no-ff origin/main
//   bun run --cwd packages/db db:restack [--sql-fits-main]
//
// Every open branch with a migration conflicts with main in the same generated
// files once another migration lands. Those are rewritten here, so leave them
// conflicted. Any other conflict is yours: until it is resolved and added, the
// command changes nothing, names the files and exits 1. Run it again then.
//
// The branch's SQL moves as it is, however many files there are; main's files
// and journal entries are not touched. The command stops when the merged
// schema.ts does not differ from main the way the branch's own snapshot
// differed from the main it left: either the schema was changed with no
// migration, or main changed what the SQL was written for. Once you have read
// the SQL against main's and corrected it, --sql-fits-main goes on.
//
//   bun run --cwd packages/db db:restack --check [--base <ref>]
// changes nothing: exit 0 when the branch's migrations already follow the
// base's last and the folder is sound, 1 with the reasons otherwise.

import { spawnSync } from "node:child_process";
import { readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import {
  type JournalEntry,
  MIGRATIONS_FOLDER,
  snapshotFile,
} from "../src/migration-journal.ts";
import { movedSnapshotChange, type Snapshot } from "../src/snapshot-change.ts";

const MIGRATIONS = "packages/db/migrations";
const META = `${MIGRATIONS}/meta`;
const STATEMENTS = "tests/fixtures/golden/db/a2-statements.json";
/** What the generators below write, in the order they run. */
const GENERATED = [
  "docs/openapi.json",
  "docs/api/index.html",
  "docs/api/scalar.js",
  "packages/core/src/schemas/responses.gen.ts",
  "packages/client/src/schema.gen.ts",
  STATEMENTS,
];
const GENERATORS = [
  ["apps/control-host", "openapi:generate"],
  ["packages/client", "api:generate"],
  ["packages/db", "a2:generate"],
] as const;

const root = join(import.meta.dir, "../../..");

function fail(message: string): never {
  console.error(`db:restack: ${message}`);
  process.exit(1);
}

const run = (command: string, args: string[]) =>
  spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: Number.POSITIVE_INFINITY,
  });

function git(...args: string[]): string {
  const result = run("git", args);
  if (result.status !== 0) {
    fail(`git ${args.join(" ")} failed:\n${result.stderr}`);
  }
  return result.stdout;
}

/** Runs a command whose output is for the person who ran this one. */
function show(command: string, ...args: string[]): void {
  const { status } = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (status !== 0) fail(`${[command, ...args].join(" ")} failed`);
}

const lines = (text: string) => text.split("\n").filter(Boolean);
const nameOf = (tag: string) => tag.replace(/^\d{4}_/, "");
const numbered = (number: number, tag: string) =>
  `${String(number).padStart(4, "0")}_${nameOf(tag)}`;

const journalOn = (ref: string) =>
  (
    JSON.parse(git("show", `${ref}:${META}/_journal.json`)) as {
      entries: JournalEntry[];
    }
  ).entries;

function newestOf(entries: JournalEntry[]): JournalEntry {
  return entries.at(-1) ?? fail("the migration journal is empty");
}

const snapshotOn = (ref: string, entries = journalOn(ref)) =>
  JSON.parse(
    git("show", `${ref}:${META}/${snapshotFile(newestOf(entries).tag)}`),
  ) as Snapshot;

/**
 * `value` with its keys in the order `like` has them. schema.ts read as a
 * module lists its tables by name, and the whole snapshot would show as changed.
 */
function inOrderOf(like: unknown, value: unknown): unknown {
  const isTree = (it: unknown): it is Snapshot =>
    it !== null && typeof it === "object" && !Array.isArray(it);
  if (!isTree(like) || !isTree(value)) return value;
  return Object.fromEntries(
    Object.keys({ ...like, ...value })
      .filter((key) => key in value)
      .map((key) => [key, inOrderOf(like[key], value[key])]),
  );
}

/** The tags of the migrations in the working tree that `base` lacks, in order. */
function ownTags(base: string): string[] {
  const edited = lines(
    git(
      ...["diff", "--name-status", "--no-renames", base, "--"],
      `${MIGRATIONS}/*.sql`,
    ),
  ).filter((line) => !line.startsWith("A"));
  if (edited.length > 0) {
    fail(
      `migrations already on main must stay as they are:\n${edited.join("\n")}`,
    );
  }
  const theirs = new Set(
    lines(git("ls-tree", "--name-only", base, `${MIGRATIONS}/`)).map((path) =>
      basename(path),
    ),
  );
  return readdirSync(MIGRATIONS_FOLDER)
    .filter((file) => file.endsWith(".sql") && !theirs.has(file))
    .map((file) => basename(file, ".sql"))
    .sort();
}

async function check(base: string): Promise<void> {
  if (base === "origin/main") git("fetch", "--quiet", "origin", "main");
  if (git("status", "--porcelain")) {
    fail("the working tree has uncommitted changes; commit first");
  }
  if (run("git", ["merge-base", "--is-ancestor", base, "HEAD"]).status !== 0) {
    fail(`HEAD does not contain ${base}; merge it and run db:restack`);
  }
  const last = newestOf(journalOn(base));
  const reasons = ownTags(base).flatMap((tag, index) => {
    const wanted = numbered(last.idx + 1 + index, tag);
    return tag === wanted
      ? []
      : [`${tag} should be ${wanted}: ${base} ends at ${last.tag}`];
  });
  const { migrationFolderProblems } = await import(
    "../src/migration-folder.ts"
  );
  const schema = await import("../src/schema.ts");
  reasons.push(...(await migrationFolderProblems(MIGRATIONS_FOLDER, schema)));
  if (reasons.length > 0) fail(`--check:\n${reasons.join("\n")}`);
  console.log(`db:restack --check: the migrations follow ${last.tag}`);
}

async function restack(sqlFitsMain: boolean): Promise<void> {
  const merging = run("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
  if (merging.status !== 0) {
    fail(
      "no merge is in progress; run `git merge --no-commit --no-ff origin/main` first",
    );
  }
  const main = merging.stdout.trim();
  const branch = git("rev-parse", "HEAD").trim();
  const fork = git("merge-base", branch, main).trim();

  // Whatever the index does not hold as the working tree has it: a conflict
  // nobody resolved, or an edit the merge commit would leave out.
  const open = git(
    ...["-c", "status.renames=false", "status", "--porcelain", "-z"],
    "--untracked-files=all",
  )
    .split("\0")
    .filter((line) => line !== "" && line[1] !== " ")
    .map((line) => line.slice(3))
    .filter(
      (path) => !GENERATED.includes(path) && !path.startsWith(`${MIGRATIONS}/`),
    );
  if (open.length > 0) {
    fail(
      `resolve these, \`git add\` them and run this again; nothing was changed:\n${open.join("\n")}`,
    );
  }

  const own = ownTags(main);
  const mainText = git("show", `${main}:${META}/_journal.json`);
  const mainEntries = journalOn(main);
  const last = newestOf(mainEntries);
  const branchEntries = journalOn(branch);
  const added = own.map((tag, index) => {
    const landed = mainEntries.find((it) => nameOf(it.tag) === nameOf(tag));
    if (landed) {
      fail(
        `${tag}.sql: main has a migration of that name, ${landed.tag}. If it is the same one, \`git rm\` yours; if not, rename yours`,
      );
    }
    const entry = branchEntries.find((it) => nameOf(it.tag) === nameOf(tag));
    if (!entry) fail(`${tag}.sql has no journal entry on this branch`);
    return {
      ...entry,
      idx: last.idx + 1 + index,
      // Drizzle skips an entry that is not newer than the last one applied.
      when: Math.max(Date.now(), last.when + 1) + index,
      tag: numbered(last.idx + 1 + index, tag),
    };
  });

  const { generateDrizzleJson } = await import("drizzle-kit/api");
  const schema = await import("../src/schema.ts");
  const mainSnapshot = snapshotOn(main, mainEntries);
  const merged = JSON.parse(
    JSON.stringify(generateDrizzleJson(schema, String(mainSnapshot.id))),
  ) as Snapshot;
  const moved = movedSnapshotChange(
    { from: snapshotOn(fork), to: snapshotOn(branch, branchEntries) },
    { from: mainSnapshot, to: merged },
  );
  if (moved.length > 0 && !sqlFitsMain) {
    fail(
      "the branch does not change the schema as its migrations did before the merge." +
        " Either schema.ts was changed with no migration, or main changed what your SQL was written for." +
        ` Correct that, then pass --sql-fits-main; nothing was changed:\n${moved.join("\n")}`,
    );
  }

  // Names are unique, so no file is written over, and a run cut off here is
  // finished by the next one.
  own.forEach((tag, index) => {
    renameSync(
      join(MIGRATIONS_FOLDER, `${tag}.sql`),
      join(MIGRATIONS_FOLDER, `${added[index]?.tag}.sql`),
    );
  });
  const meta = join(MIGRATIONS_FOLDER, "meta");
  for (const file of readdirSync(meta)) rmSync(join(meta, file));
  const journal = JSON.parse(mainText);
  journal.entries.push(...added);
  writeFileSync(
    join(meta, "_journal.json"),
    `${JSON.stringify(journal, null, 2)}\n`,
  );
  const newest = snapshotFile(added.at(-1)?.tag ?? last.tag);
  if (added.length === 0) {
    writeFileSync(join(meta, newest), git("show", `${main}:${META}/${newest}`));
  } else {
    writeFileSync(
      join(meta, newest),
      JSON.stringify(inOrderOf(mainSnapshot, merged), null, 2),
    );
    show("biome", "format", "--write", META);
  }
  const { migrationFolderProblems } = await import(
    "../src/migration-folder.ts"
  );
  const problems = await migrationFolderProblems(MIGRATIONS_FOLDER, schema);
  if (problems.length > 0) {
    fail(`the folder is not sound:\n${problems.join("\n")}`);
  }

  for (const [folder, script] of GENERATORS) {
    show(process.execPath, "run", "--cwd", folder, script);
  }
  git("add", "--all", "--", MIGRATIONS, ...GENERATED);
  show("git", "commit", "--no-edit", "--cleanup=strip");

  own.forEach((tag, index) => {
    console.log(`db:restack: ${tag} -> ${added[index]?.tag}`);
  });
  // The words alone, each once: a new column of a wide table changes dozens of
  // statements of a page each by the same word.
  const words = new Map<string, number>();
  for (const line of lines(
    git("diff", "--word-diff=porcelain", main, "HEAD", "--", STATEMENTS),
  )) {
    if (/^[+-](?!\+\+ |-- )/.test(line)) {
      words.set(line, (words.get(line) ?? 0) + 1);
    }
  }
  if (words.size > 0) {
    const shown = [...words].map(([word, times]) => `${times}x ${word}`);
    console.log(
      `db:restack: this branch changes the statements golden; read it with \`git diff ${main.slice(0, 10)} HEAD -- ${STATEMENTS}\`:\n${shown.join("\n")}`,
    );
  }
  // Its verdict is for whoever reviews the push; the merge is done either way.
  spawnSync(
    process.execPath,
    ["scripts/regen-only-check.ts", branch, "HEAD", "--base", main],
    { cwd: root, stdio: "inherit" },
  );
}

const { values: options } = parseArgs({
  options: {
    base: { type: "string", default: "origin/main" },
    check: { type: "boolean", default: false },
    "sql-fits-main": { type: "boolean", default: false },
  },
});
if (options.check) await check(options.base);
else await restack(options["sql-fits-main"]);
