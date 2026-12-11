// Tells whether a push changed only regenerated files: given the head before
// and after, PASS when the new head's generated outputs are what the
// generators write, its migrations differ from the old head's only by number
// (with the journal and snapshot that follow), and every other line the
// branch changes is the same in both heads once main's own changes are set
// aside. Anything it cannot tell is a FAIL.
//
// Run from a clean checkout of the new head:
//   bun scripts/regen-only-check.ts <old head> [<new head, default HEAD>] [--base <ref, default origin/main>]
// Exit 0 on PASS, 1 on FAIL. Writes nothing.
// A stacked PR fails once the PR below it lands on main (the safe side);
// review that push's diff by hand instead.

import { basename, dirname, relative } from "node:path";

export const MIGRATIONS = "packages/db/migrations";

export interface Output {
  /** Repository-relative path. */
  path: string;
  content: string;
}

export interface JudgeOptions {
  cwd: string;
  oldHead: string;
  newHead: string;
  base: string;
  /** What the generators write from the checked-out tree. */
  regenerate: () => Promise<Output[]>;
  /** migrationFolderProblems over the checked-out tree. */
  migrationProblems: () => Promise<string[]>;
}

export interface Verdict {
  pass: boolean;
  reasons: string[];
}

interface Journal {
  entries: { idx: number; tag: string; [field: string]: unknown }[];
}

class Undecidable extends Error {}

function gitIn(cwd: string) {
  return (...args: string[]): string => {
    const result = Bun.spawnSync(["git", ...args], { cwd });
    if (result.exitCode !== 0) {
      throw new Undecidable(
        `git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`,
      );
    }
    return result.stdout.toString();
  };
}

export async function judge(options: JudgeOptions): Promise<Verdict> {
  try {
    return await judgeOrThrow(options);
  } catch (error) {
    if (error instanceof Undecidable) {
      return { pass: false, reasons: [error.message] };
    }
    throw error;
  }
}

async function judgeOrThrow(options: JudgeOptions): Promise<Verdict> {
  const git = gitIn(options.cwd);
  const commit = (ref: string) =>
    git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
  const oldHead = commit(options.oldHead);
  const newHead = commit(options.newHead);
  const base = commit(options.base);

  // The generators and the folder check read the working tree.
  if (git("rev-parse", "HEAD").trim() !== newHead) {
    return fail(`HEAD is not the new head ${newHead}; check it out first`);
  }
  if (git("status", "--porcelain", "--untracked-files=all") !== "") {
    return fail("the working tree has uncommitted changes");
  }

  const oldBase = git("merge-base", oldHead, base).trim();
  const newBase = git("merge-base", newHead, base).trim();
  const reasons: string[] = [];

  const outputs = await options.regenerate();
  for (const output of outputs) {
    if (show(git, newHead, output.path) !== output.content) {
      reasons.push(
        `${output.path}: differs from what the generator writes on the new head`,
      );
    }
  }

  const excluded = [MIGRATIONS, ...outputs.map((output) => output.path)].map(
    (path) => `:(exclude,literal)${path}`,
  );
  const changedFiles = (from: string, to: string) =>
    git(
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      from,
      to,
      "--",
      ".",
      ...excluded,
    )
      .split("\0")
      .filter(Boolean);
  const files = new Set([
    ...changedFiles(oldBase, oldHead),
    ...changedFiles(newBase, newHead),
  ]);
  for (const file of [...files].sort()) {
    if (
      ownLines(git, oldBase, oldHead, file) !==
      ownLines(git, newBase, newHead, file)
    ) {
      reasons.push(
        `${file}: the branch's own change differs between the heads (not only main's lines)`,
      );
    }
  }

  reasons.push(...migrationReasons(git, oldBase, oldHead, newBase, newHead));
  reasons.push(...(await options.migrationProblems()));
  return { pass: reasons.length === 0, reasons };
}

function fail(reason: string): Verdict {
  return { pass: false, reasons: [reason] };
}

function show(
  git: ReturnType<typeof gitIn>,
  ref: string,
  path: string,
): string | undefined {
  try {
    return git("show", `${ref}:${path}`);
  } catch {
    return undefined;
  }
}

// Hunks with their context but without positions, so main's lines
// elsewhere in the file do not count while a branch line that moved does.
// main changing a line next to the branch's fails, on the safe side.
function ownLines(
  git: ReturnType<typeof gitIn>,
  from: string,
  to: string,
  file: string,
): string {
  const lines = git(
    "diff",
    "-U3",
    "--binary",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    from,
    to,
    "--",
    `:(literal)${file}`,
  ).split("\n");
  // Body lines never start with "@@", and a removed "-- x" reads "--- x",
  // so the file header is only what comes before the first hunk.
  const start = lines.findIndex((line) => line.startsWith("@@"));
  const header = start === -1 ? lines : lines.slice(0, start);
  const hunks = start === -1 ? [] : lines.slice(start);
  return [
    ...header.filter(
      (line) => !/^(diff --git |index |--- |\+\+\+ )/.test(line),
    ),
    // The heading after the numbers quotes a line above the context, which
    // main may have changed.
    ...hunks.map((line) => (line.startsWith("@@") ? "@@" : line)),
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function migrationReasons(
  git: ReturnType<typeof gitIn>,
  oldBase: string,
  oldHead: string,
  newBase: string,
  newHead: string,
): string[] {
  const reasons: string[] = [];
  const changes = (from: string, to: string) => {
    const fields = git(
      "diff",
      "--name-status",
      "-z",
      "--no-renames",
      from,
      to,
      "--",
      `:(literal)${MIGRATIONS}`,
    )
      .split("\0")
      .filter(Boolean);
    const pairs: { status: string; path: string }[] = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
      pairs.push({
        status: fields[index] ?? "",
        path: fields[index + 1] ?? "",
      });
    }
    return pairs;
  };
  const isSql = (path: string) =>
    dirname(path) === MIGRATIONS && path.endsWith(".sql");
  const ownSql = (from: string, to: string) => {
    const sql = changes(from, to).filter(({ path }) => isSql(path));
    for (const { status, path } of sql.filter(({ status }) => status !== "A")) {
      reasons.push(
        `${path}: ${status === "D" ? "deletes" : "changes"} a migration already on the base`,
      );
    }
    return sql
      .filter(({ status }) => status === "A")
      .map(({ path }) => path)
      .sort();
  };
  const name = (path: string) => basename(path, ".sql").replace(/^\d{4}_/, "");

  const oldOwn = ownSql(oldBase, oldHead);
  const newOwn = ownSql(newBase, newHead);
  const oldByName = new Map(oldOwn.map((path) => [name(path), path]));
  const newByName = new Map(newOwn.map((path) => [name(path), path]));
  for (const [migration, newPath] of newByName) {
    const oldPath = oldByName.get(migration);
    if (!oldPath) {
      reasons.push(`migration ${migration}: only on the new head`);
    } else if (show(git, oldHead, oldPath) !== show(git, newHead, newPath)) {
      reasons.push(`migration ${migration}: SQL differs between the heads`);
    }
  }
  for (const migration of oldByName.keys()) {
    if (!newByName.has(migration)) {
      reasons.push(`migration ${migration}: only on the old head`);
    }
  }

  const journalPath = `${MIGRATIONS}/meta/_journal.json`;
  const journal = (ref: string) =>
    JSON.parse(show(git, ref, journalPath) ?? '{"entries":[]}') as Journal;
  const baseEntries = journal(newBase).entries;
  const newEntries = journal(newHead).entries;
  const lastBase = baseEntries.at(-1);
  if (
    JSON.stringify(newEntries.slice(0, baseEntries.length)) !==
    JSON.stringify(baseEntries)
  ) {
    reasons.push(`${journalPath}: changes entries that are on the base`);
  }
  const added = newEntries.slice(baseEntries.length);
  const ownTags = newOwn.map((path) => basename(path, ".sql"));
  if (JSON.stringify(added.map(({ tag }) => tag)) !== JSON.stringify(ownTags)) {
    reasons.push(
      `${journalPath}: the entries after the base are not exactly the branch's migrations`,
    );
  }
  added.forEach((entry, index) => {
    if (entry.idx !== (lastBase?.idx ?? -1) + 1 + index) {
      reasons.push(
        `${entry.tag}: number does not follow ${lastBase?.tag ?? "the base"}`,
      );
    }
  });
  // idx and tag follow the new number (checked above); when may be re-stamped.
  const rest = ({ idx, tag, when, ...fields }: Journal["entries"][number]) =>
    JSON.stringify(fields);
  const oldAdded = new Map(
    journal(oldHead)
      .entries.slice(journal(oldBase).entries.length)
      .map((entry) => [name(entry.tag), entry]),
  );
  for (const entry of added) {
    const before = oldAdded.get(name(entry.tag));
    if (before && rest(before) !== rest(entry)) {
      reasons.push(
        `${journalPath}: ${entry.tag} differs from the old head's entry beyond idx, tag and when`,
      );
    }
  }

  const snapshot = (tag: string) =>
    `${MIGRATIONS}/meta/${tag.slice(0, 4)}_snapshot.json`;
  const lastOwn = ownTags.at(-1);
  const allowed = new Set(
    lastOwn
      ? [
          ...newOwn.map((path) => `A ${path}`),
          `M ${journalPath}`,
          `A ${snapshot(lastOwn)}`,
          ...(lastBase ? [`D ${snapshot(lastBase.tag)}`] : []),
        ]
      : [],
  );
  for (const { status, path } of changes(newBase, newHead)) {
    if (!isSql(path) && !allowed.has(`${status} ${path}`)) {
      reasons.push(`${path}: changed beyond the branch's own migration`);
    }
  }
  return reasons;
}

export function report(verdict: Verdict, oldHead: string, newHead: string) {
  const range = `${oldHead.slice(0, 10)}..${newHead.slice(0, 10)}`;
  return verdict.pass
    ? [`PASS ${range}: only regenerated files and migration numbers changed`]
    : [`FAIL ${range}`, ...verdict.reasons.map((reason) => `- ${reason}`)];
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const baseAt = args.indexOf("--base");
  const base = baseAt === -1 ? "origin/main" : args[baseAt + 1];
  const [oldHead, newHead = "HEAD", ...extra] = args.filter(
    (_, index) => baseAt === -1 || (index !== baseAt && index !== baseAt + 1),
  );
  if (!oldHead || !base || extra.length > 0) {
    console.log("FAIL");
    console.log(
      "- usage: bun scripts/regen-only-check.ts <old head> [<new head>] [--base <ref>]",
    );
    process.exit(1);
  }
  const root = gitIn(process.cwd())("rev-parse", "--show-toplevel").trim();
  if (base === "origin/main") {
    gitIn(root)("fetch", "--quiet", "origin", "main");
  }
  const verdict = await judge({
    cwd: root,
    oldHead,
    newHead,
    base,
    regenerate: async () => {
      const { generatedOutputs } = await import(
        "../apps/control-host/scripts/generate-openapi.ts"
      );
      const { GENERATED_SCHEMA, generateApiSchema } = await import(
        "../packages/client/scripts/generate-api.ts"
      );
      return [
        ...generatedOutputs(),
        { path: GENERATED_SCHEMA, content: await generateApiSchema() },
      ].map(({ path, content }) => ({ path: relative(root, path), content }));
    },
    migrationProblems: async () => {
      const { migrationFolderProblems } = await import(
        "../packages/db/src/migration-folder.ts"
      );
      const { MIGRATIONS_FOLDER } = await import(
        "../packages/db/src/migration-journal.ts"
      );
      const schema = await import("../packages/db/src/schema.ts");
      return migrationFolderProblems(MIGRATIONS_FOLDER, schema);
    },
  });
  const shown = (ref: string) => {
    try {
      return gitIn(root)("rev-parse", "--verify", ref).trim();
    } catch {
      return ref;
    }
  };
  for (const line of report(verdict, shown(oldHead), shown(newHead))) {
    console.log(line);
  }
  process.exit(verdict.pass ? 0 : 1);
}
