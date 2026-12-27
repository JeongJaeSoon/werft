import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withNextRelease } from "../apps/docs/src/lib/upgrade-notes.ts";

const repo = join(import.meta.dir, "..");

/** A docs page as the site shows it: an upgrade page with the next release's notes. */
export function readDocsPage(path: string): string {
  return withNextRelease(repo, path, readFileSync(path, "utf8"));
}
