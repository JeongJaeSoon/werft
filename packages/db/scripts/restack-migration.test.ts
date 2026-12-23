import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "../src/migrate.ts";
import { migrationFolderProblems } from "../src/migration-folder.ts";
import { readJournal } from "../src/migration-journal.ts";

// db:restack runs on git history, so each case builds it in a scratch
// repository: a copy of this package and of regen-only-check.ts, with the API
// generators and the statements golden replaced by small ones that copy
// api.txt. `fork` is where a branch left main.
const packageDir = join(import.meta.dir, "..");
const repoRoot = join(packageDir, "../..");
const TIMEOUT_MS = 180_000;
const STATEMENTS = "tests/fixtures/golden/db/a2-statements.json";
// Written only in the scratch repository. A whole path in one string says that
// the test reads the repository's own file (.github/scripts/reach.ts), and CI
// would run the db domain for every change to these.
const scratch = (folder: string, path: string) => `${folder}/${path}`;
const OPENAPI = scratch("docs", "openapi.json");
const CLIENT_SCHEMA = scratch("packages", "client/src/schema.gen.ts");

let root: string;
let pkg: string;
let migrations: string;
let next: number;

function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: Number.POSITIVE_INFINITY,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    stdout: result.stdout,
  };
}

function git(...args: string[]): string {
  const { status, output, stdout } = run("git", args, root);
  expect(status, `git ${args.join(" ")}: ${output}`).toBe(0);
  return stdout.trim();
}

const restack = (...args: string[]) =>
  run(process.execPath, ["run", "db:restack", ...args], pkg);

function write(path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}
const read = (path: string) => readFileSync(join(root, path), "utf8");

// A file of its own, so the fresh import of schema.ts below sees it.
function addTable(name: string): void {
  write(
    `packages/db/src/${name}.ts`,
    `import { pgTable, text } from "drizzle-orm/pg-core";\n\nexport const ${name} = pgTable("${name}", { id: text().primaryKey() });\n`,
  );
  // main and a branch each add theirs at an end of the file, not in one place.
  const schema = join(pkg, "src/schema.ts");
  const line = `export * from "./${name}.ts";\n`;
  if (name.startsWith("restack_main")) {
    writeFileSync(schema, line + readFileSync(schema, "utf8"));
  } else {
    appendFileSync(schema, line);
  }
}

function generate(name: string, ...args: string[]): string {
  const { status, output } = run(
    process.execPath,
    ["run", "db:generate", "--name", name, ...args],
    pkg,
  );
  expect(status, output).toBe(0);
  return readJournal(migrations).at(-1)?.tag ?? "";
}

function commit(message: string): void {
  git("add", ".");
  git("commit", "-qm", message);
}

/** A branch and a main that left `fork`; the merge of main is left open. */
function mergeMain(name: string, branch: () => void, main: () => void): void {
  git("switch", "-qc", `${name}-main`, "fork");
  main();
  commit("main");
  git("switch", "-qc", name, "fork");
  branch();
  commit("branch");
  run("git", ["merge", "--no-commit", "--no-ff", `${name}-main`], root);
}

function landTable(name: string): void {
  addTable(name);
  generate(name);
}

const tag = (index: number, name: string) =>
  `${String(index).padStart(4, "0")}_${name}`;

// schema.ts is edited between calls, so each import is a fresh module.
async function problems(): Promise<string[]> {
  const schema = await import(`${join(pkg, "src/schema.ts")}?${Date.now()}`);
  return migrationFolderProblems(migrations, schema);
}

// An existing database: migrated up to the journal minus its last `landed`
// entries with the real migrate(), then upgraded with the whole folder.
async function upgradeExisting(landed: number): Promise<{
  tables: string[];
  applied: number;
}> {
  const entries = readJournal(migrations);
  const older = mkdtempSync(join(tmpdir(), "restack-older-"));
  const db = new PGlite();
  try {
    cpSync(migrations, older, { recursive: true });
    writeFileSync(
      join(older, "meta/_journal.json"),
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: entries.slice(0, -landed),
      }),
    );
    await migrate(drizzle(db), { migrationsFolder: older });
    await migrate(drizzle(db), { migrationsFolder: migrations });
    const tables = await db.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'restack_%' ORDER BY 1",
    );
    const applied = await db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM "drizzle"."__drizzle_migrations"',
    );
    return {
      tables: tables.rows.map((row) => row.table_name),
      applied: applied.rows[0]?.n ?? 0,
    };
  } finally {
    await db.close();
    rmSync(older, { recursive: true, force: true });
  }
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "restack-"));
  pkg = join(root, "packages/db");
  migrations = join(pkg, "migrations");
  for (const path of [
    "packages/db/package.json",
    "packages/db/drizzle.config.ts",
    "packages/db/scripts",
    "packages/db/src",
    "packages/db/migrations",
    "scripts/regen-only-check.ts",
    "biome.json",
  ]) {
    cpSync(join(repoRoot, path), join(root, path), { recursive: true });
  }
  symlinkSync(join(repoRoot, "node_modules"), join(root, "node_modules"));
  // No trailing slash: git sees the symlink as a file, not a directory.
  write(".gitignore", "node_modules\n");

  write("api.txt", "a\nb\nc\nd\ne\n");
  for (const path of [
    scratch("docs", "api/index.html"),
    scratch("docs", "api/scalar.js"),
    scratch("packages", "core/src/schemas/responses.gen.ts"),
  ]) {
    write(path, "generated\n");
  }
  write(
    "apps/control-host/package.json",
    '{"scripts":{"openapi:generate":"bun run scripts/generate-openapi.ts"}}\n',
  );
  write(
    scratch("apps", "control-host/scripts/generate-openapi.ts"),
    `import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = join(import.meta.dir, "../../..");
export const generatedOutputs = () => [
  {
    path: join(root, "${OPENAPI}"),
    content: readFileSync(join(root, "api.txt"), "utf8").replaceAll("\\n", ";"),
  },
];
if (import.meta.main) {
  for (const { path, content } of generatedOutputs()) writeFileSync(path, content);
}
`,
  );
  write(
    "packages/client/package.json",
    '{"scripts":{"api:generate":"bun run scripts/generate-api.ts"}}\n',
  );
  // Reads what the generator before it wrote, as the real one does.
  write(
    scratch("packages", "client/scripts/generate-api.ts"),
    `import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = join(import.meta.dir, "../../..");
export const GENERATED_SCHEMA = join(root, "${CLIENT_SCHEMA}");
export const generateApiSchema = async () =>
  "// " + readFileSync(join(root, "${OPENAPI}"), "utf8");
if (import.meta.main) writeFileSync(GENERATED_SCHEMA, await generateApiSchema());
`,
  );
  write(CLIENT_SCHEMA, "// a;b;c;d;e;");
  write(OPENAPI, "a;b;c;d;e;");
  write(
    "packages/db/scripts/generate-a2-statements.ts",
    `import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = join(import.meta.dir, "../../..");
writeFileSync(join(root, "${STATEMENTS}"), readFileSync(join(root, "statements.txt"), "utf8"));
`,
  );
  write("statements.txt", "one\n");
  write(STATEMENTS, "one\n");

  next = Number(readJournal(migrations).at(-1)?.tag.slice(0, 4)) + 1;
  git("init", "-q", "-b", "fork");
  git("config", "user.name", "restack-test");
  git("config", "user.email", "restack-test@example.invalid");
  git("config", "commit.gpgsign", "false");
  commit("fork");
});

afterEach(() => {
  // Fails where the case left no merge open.
  run("git", ["merge", "--abort"], root);
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("db:restack", () => {
  test(
    "one call finishes a merge that conflicts in generated files alone: two migrations follow main's in order, main's are as they were, and only regenerated files changed",
    async () => {
      mergeMain(
        "collision",
        () => {
          landTable("restack_branch");
          const fill = generate("restack_fill", "--custom");
          write(
            `packages/db/migrations/${fill}.sql`,
            "-- by hand: '\u00e9'\nINSERT INTO restack_branch VALUES ('one');\n\n",
          );
          write("api.txt", "a\nb\nc\nd\nbranch\n");
          write(OPENAPI, "a;b;c;d;branch;");
          write(CLIENT_SCHEMA, "// a;b;c;d;branch;");
        },
        () => {
          landTable("restack_main");
          write("api.txt", "main\nb\nc\nd\ne\n");
          write(OPENAPI, "main;b;c;d;e;");
          write(CLIENT_SCHEMA, "// main;b;c;d;e;");
        },
      );
      const sqlOn = (ref: string, file: string) =>
        git("show", `${ref}:packages/db/migrations/${file}.sql`);
      const mainJournal = git(
        "show",
        "collision-main:packages/db/migrations/meta/_journal.json",
      );

      const result = restack();
      expect(result.status, result.output).toBe(0);
      expect(result.stdout).toContain("PASS");

      const added = [
        tag(next + 1, "restack_branch"),
        tag(next + 2, "restack_fill"),
      ];
      const entries = readJournal(migrations);
      expect(entries.slice(-3).map((entry) => entry.tag)).toEqual([
        tag(next, "restack_main"),
        ...added,
      ]);
      expect(sqlOn("HEAD", added[0] as string)).toBe(
        sqlOn("HEAD^1", tag(next, "restack_branch")),
      );
      expect(sqlOn("HEAD", added[1] as string)).toBe(
        sqlOn("HEAD^1", tag(next + 1, "restack_fill")),
      );
      // Against main the folder only gains: its SQL and its journal's bytes
      // stand, and its superseded snapshot gives way to the branch's.
      expect(
        git(
          ...["diff", "--name-status", "--no-renames", "collision-main"],
          ...["HEAD", "--", "packages/db/migrations"],
        ).split("\n"),
      ).toEqual([
        `A\tpackages/db/migrations/${added[0]}.sql`,
        `A\tpackages/db/migrations/${added[1]}.sql`,
        `D\tpackages/db/migrations/meta/${tag(next, "snapshot")}.json`,
        `A\tpackages/db/migrations/meta/${tag(next + 2, "snapshot")}.json`,
        "M\tpackages/db/migrations/meta/_journal.json",
      ]);
      const end = mainJournal.lastIndexOf("\n    }\n  ]");
      expect(read("packages/db/migrations/meta/_journal.json")).toStartWith(
        `${mainJournal.slice(0, end)}\n    },\n`,
      );
      // In main's order, so the snapshot's diff is the branch's own table.
      const tablesOn = (ref: string, number: number) =>
        Object.keys(
          JSON.parse(
            git(
              "show",
              `${ref}:packages/db/migrations/meta/${tag(number, "snapshot")}.json`,
            ),
          ).tables,
        );
      expect(tablesOn("HEAD", next + 2)).toEqual([
        ...tablesOn("collision-main", next),
        "public.restack_branch",
      ]);
      expect(await problems()).toEqual([]);
      expect(read(OPENAPI)).toBe("main;b;c;d;branch;");
      expect(read(CLIENT_SCHEMA)).toBe("// main;b;c;d;branch;");
      expect(git("rev-parse", "HEAD^2")).toBe(
        git("rev-parse", "collision-main"),
      );
      expect(git("status", "--porcelain")).toBe("");

      const settled = restack("--check", "--base", "collision-main");
      expect(settled.status, settled.output).toBe(0);
      // A database that stands at the fork, or already ran main's migration.
      for (const landed of [3, 2]) {
        expect(await upgradeExisting(landed)).toEqual({
          tables: ["restack_branch", "restack_main"],
          applied: entries.length,
        });
      }
    },
    TIMEOUT_MS,
  );

  test(
    "a conflict in code is named and nothing is touched; the same call finishes once it is resolved, also after a run cut off between two renames, and shows the golden's lines",
    () => {
      mergeMain(
        "code",
        () => {
          landTable("restack_code");
          generate("restack_after", "--custom");
          write("statements.txt", "branch\n");
          write(STATEMENTS, "branch\n");
        },
        () => {
          landTable("restack_main_code");
          write("statements.txt", "main\n");
          write(STATEMENTS, "main\n");
        },
      );
      const before = git("status", "--porcelain");
      const refused = restack();
      expect(refused.status).toBe(1);
      expect(refused.output).toContain(
        "run this again; nothing was changed:\nstatements.txt\n",
      );
      expect(git("status", "--porcelain")).toBe(before);

      write("statements.txt", "main and branch\n");
      git("add", "statements.txt");
      // The two share a number now, and by name the second would come first.
      renameSync(
        join(migrations, `${tag(next, "restack_code")}.sql`),
        join(migrations, `${tag(next + 1, "restack_code")}.sql`),
      );
      const result = restack();
      expect(result.status, result.output).toBe(0);
      expect(
        readJournal(migrations)
          .slice(-2)
          .map((entry) => entry.tag),
      ).toEqual([
        tag(next + 1, "restack_code"),
        tag(next + 2, "restack_after"),
      ]);
      expect(read(STATEMENTS)).toBe("main and branch\n");
      expect(result.stdout).toContain("\n1x +and branch\n");
      expect(result.stdout).toContain("FAIL");
      expect(result.stdout).toContain("- statements.txt:");
    },
    TIMEOUT_MS,
  );

  test(
    "a schema changed with no migration stops it before anything is written, until the caller says the SQL fits",
    () => {
      mergeMain(
        "drift",
        () => {
          landTable("restack_drift");
          addTable("restack_forgot");
        },
        () => landTable("restack_main_drift"),
      );
      const before = git("status", "--porcelain");
      const stopped = restack();
      expect(stopped.status).toBe(1);
      expect(stopped.output).toContain(
        'tables/public.restack_forgot/name: was unchanged, now "restack_forgot"',
      );
      expect(stopped.output).not.toContain("tables/public.restack_drift");
      expect(git("status", "--porcelain")).toBe(before);

      const told = restack("--sql-fits-main");
      expect(told.status, told.output).toBe(0);
      expect(told.stdout).toContain(
        "the branch changes the schema otherwise now: tables/public.restack_forgot",
      );
    },
    TIMEOUT_MS,
  );

  test(
    "a migration main already has is refused, whether the branch edits it or carries it under another number",
    () => {
      const first = readJournal(migrations)[0]?.tag as string;
      mergeMain(
        "edited",
        () => appendFileSync(join(migrations, `${first}.sql`), "\nSELECT 1;\n"),
        () => landTable("restack_main_edited"),
      );
      const edited = restack();
      expect(edited.status).toBe(1);
      expect(edited.output).toContain(`M\tpackages/db/migrations/${first}.sql`);
      git("merge", "--abort");

      mergeMain(
        "landed",
        () => landTable("restack_same"),
        () => {
          landTable("restack_main_first");
          landTable("restack_same");
        },
      );
      const landed = restack();
      expect(landed.status).toBe(1);
      expect(landed.output).toContain(
        `main has a migration of that name, ${tag(next + 1, "restack_same")}`,
      );
      git("merge", "--abort");
    },
    TIMEOUT_MS,
  );

  test(
    "a branch with no migration takes main's folder as it is",
    () => {
      git("switch", "-q", "fork");
      expect(restack().output).toContain("no merge is in progress");
      mergeMain(
        "api-only",
        () => {
          write("api.txt", "a\nb\nc\nd\nbranch\n");
          write(OPENAPI, "a;b;c;d;branch;");
        },
        () => {
          landTable("restack_main_api");
          write(OPENAPI, "a;b;c;d;e;f;");
        },
      );
      const result = restack();
      expect(result.status, result.output).toBe(0);
      expect(
        git("diff", "api-only-main", "HEAD", "--", "packages/db/migrations"),
      ).toBe("");
      expect(read(OPENAPI)).toBe("a;b;c;d;branch;");
    },
    TIMEOUT_MS,
  );

  test(
    "--check fails a branch that changed the schema without a migration, and one whose number main took",
    () => {
      git("switch", "-qc", "forgot", "fork");
      const clean = restack("--check", "--base", "fork");
      expect(clean.status, clean.output).toBe(0);
      addTable("restack_forgot");
      commit("schema only");
      const forgot = restack("--check", "--base", "fork");
      expect(forgot.status).toBe(1);
      expect(forgot.output).toContain("schema.ts differs from the newest");

      git("switch", "-qc", "taken-main", "fork");
      expect(restack("--check", "--base", "forgot").output).toContain(
        "HEAD does not contain forgot",
      );
      landTable("restack_main_taken");
      commit("main");
      git("switch", "-qc", "taken");
      const own = tag(next, "restack_taken");
      write(`packages/db/migrations/${own}.sql`, "SELECT 1;\n");
      commit("merged by hand");
      const due = restack("--check", "--base", "taken-main");
      expect(due.status).toBe(1);
      expect(due.output).toContain(
        `${own} should be ${tag(next + 1, "restack_taken")}`,
      );
    },
    TIMEOUT_MS,
  );
});
