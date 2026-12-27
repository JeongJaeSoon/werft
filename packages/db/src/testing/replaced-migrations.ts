import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MIGRATIONS_FOLDER,
  type Migration,
  readBaseline,
} from "../migration-journal.ts";

const root = join(import.meta.dir, "../../../..");

function run(command: string, args: string[], input?: Buffer): Buffer {
  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd: root,
    input,
    maxBuffer: Number.POSITIVE_INFINITY,
  });
  if (status !== 0) throw new Error(`${command} ${args[0]}: ${stderr}`);
  return stdout;
}

/**
 * The migrations the baseline replaces, with their SQL: the files are gone from
 * the tree, so they are read from the release that has them, which a shallow
 * checkout fetches. Throws unless they are exactly the ones baseline.json
 * lists, byte for byte.
 */
export function replacedMigrations(): Migration[] {
  const { release, migrations } = readBaseline(MIGRATIONS_FOLDER);
  const tag = `refs/tags/${release}`;
  if (run("git", ["tag", "--list", release]).length === 0) {
    // Only a checkout that is shallow already: --depth would cut a whole one.
    const shallow = run("git", ["rev-parse", "--is-shallow-repository"])
      .toString()
      .startsWith("true");
    run("git", [
      "fetch",
      "--quiet",
      "--no-tags",
      ...(shallow ? ["--depth=1"] : []),
      "origin",
      `${tag}:${tag}`,
    ]);
  }
  const folder = mkdtempSync(join(tmpdir(), "replaced-migrations-"));
  try {
    const path = "packages/db/migrations";
    run("tar", ["-x", "-C", folder], run("git", ["archive", tag, path]));
    const files = join(folder, path);
    const shipped = readdirSync(files).filter((file) => file.endsWith(".sql"));
    const listed = new Set(migrations.map((entry) => `${entry.tag}.sql`));
    const unlisted = shipped.filter((file) => !listed.has(file));
    if (unlisted.length > 0) {
      throw new Error(`${release} has more: ${unlisted.join(", ")}`);
    }
    return migrations.map((entry) => {
      const text = readFileSync(join(files, `${entry.tag}.sql`), "utf8");
      const hash = createHash("sha256").update(text).digest("hex");
      if (hash !== entry.hash) {
        throw new Error(`${entry.tag} is another file in ${release}`);
      }
      return { ...entry, sql: text.split("--> statement-breakpoint") };
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
