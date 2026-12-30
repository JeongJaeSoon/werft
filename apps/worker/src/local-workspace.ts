import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * What a session without a repository keeps out of its checkpoints, having
 * no `.gitignore` of its own: dependencies, caches and build output an
 * engine rebuilds, whose many small files would otherwise fill the bundle up
 * to its limit. A restore does not bring them back. Build output is left out
 * at the top only: a deeper folder of the same name (`src/build/`) is as
 * likely the engine's own source. `out/` stays in: it is where an engine
 * leaves what it made for the person.
 */
const LOCAL_WORKSPACE_EXCLUDES = [
  "node_modules/",
  ".venv/",
  "__pycache__/",
  ".cache/",
  "/dist/",
  "/build/",
  "/target/",
  "/.next/",
  "/.nuxt/",
  "/.svelte-kit/",
  "/.turbo/",
  "/.gradle/",
] as const;

export const LOCAL_WORKSPACE_IDENTITY = {
  GIT_AUTHOR_EMAIL: "workspace@werft.invalid",
  GIT_AUTHOR_NAME: "Werft workspace",
  GIT_COMMITTER_EMAIL: "workspace@werft.invalid",
  GIT_COMMITTER_NAME: "Werft workspace",
};

/**
 * Writes `LOCAL_WORKSPACE_EXCLUDES` into the `.git` an init or a restore
 * just made without a template. Neither leaves `info/` behind, so one that
 * exists was not made here and is refused rather than overwritten.
 */
export async function writeLocalExcludes(root: string): Promise<void> {
  const info = join(root, ".git", "info");
  await mkdir(info);
  await writeFile(
    join(info, "exclude"),
    LOCAL_WORKSPACE_EXCLUDES.map((pattern) => `${pattern}\n`).join(""),
    { flag: "wx" },
  );
}
