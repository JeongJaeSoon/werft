import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withNextRelease } from "../apps/docs/src/lib/upgrade-notes.ts";

const repo = join(import.meta.dir, "..");

/** Every self-hosting page, by its path under run-server/self-hosting. */
export const selfHostingPages = [
  ...new Bun.Glob("**/*.mdx").scanSync(
    join(repo, "apps/docs/content/docs/run-server/self-hosting"),
  ),
]
  .filter((file) => !/\.(en|ja)\.mdx$/.test(file))
  .map((file) => file.replace(/\.mdx$/, ""))
  .sort();

/** A docs page as the site shows it: an upgrade page with the next release's notes. */
export function readDocsPage(path: string): string {
  return withNextRelease(repo, path, readFileSync(path, "utf8"));
}
