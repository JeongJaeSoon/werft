// What a set of repository files reaches, for the CI guards that check a
// declared path list names everything a job's files can read.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

/**
 * How far an import of a workspace package reaches: "package" is all of its
 * source, whatever the importer takes from it.
 */
export type ReachPrecision = "package";

const repo = join(import.meta.dir, "../..");

/**
 * What a job's files reach: relative imports, CSS @import and @source, the
 * workspace packages they import (as each package.json), and relative path
 * strings such as "../../docs/openapi.json" (and with `rootStrings`, ones from
 * the repository root such as "infra/compose.yml"). Not followed: paths built
 * from pieces, which a reviewer of the job's own files has to catch.
 */
export function reach(
  entries: string[],
  {
    rootStrings = false,
    precision = "package",
  }: { rootStrings?: boolean; precision?: ReachPrecision } = {},
) {
  if (precision !== "package") {
    throw new Error(`unknown reach precision: ${precision}`);
  }
  const isFile = (p: string) =>
    statSync(join(repo, p), { throwIfNoEntry: false })?.isFile() ?? false;
  // name -> the directory an importer reaches: src/ when every export
  // points there, else the whole package.
  const workspaces = new Map<string, string>();
  for (const pattern of JSON.parse(
    readFileSync(join(repo, "package.json"), "utf8"),
  ).workspaces as string[]) {
    const parent = pattern.replace(/\/\*$/, "");
    for (const name of readdirSync(join(repo, parent))) {
      const manifest = join(repo, parent, name, "package.json");
      if (!existsSync(manifest)) continue;
      const { name: pkg, exports } = JSON.parse(readFileSync(manifest, "utf8"));
      const targets =
        JSON.stringify(exports ?? null).match(/"\.\/[^"]*"/g) ?? [];
      const keys =
        typeof exports === "object" && exports !== null
          ? Object.keys(exports)
          : [];
      const srcOnly =
        targets.length > 0 &&
        targets
          .filter((target) => !keys.includes(target.slice(1, -1)))
          .every((target) => target.startsWith('"./src/'));
      workspaces.set(pkg, `${parent}/${name}${srcOnly ? "/src" : ""}`);
    }
  }
  const seen = new Set<string>();
  const reached = new Set<string>();
  const stack = [...entries];
  // A compose file a test names starts containers whose commands run files.
  const leaf = (path: string) => {
    if (rootStrings && /\.ya?ml$/.test(path)) stack.push(path);
    else reached.add(path);
  };
  while (stack.length > 0) {
    const file = stack.pop() ?? "";
    if (seen.has(file)) continue;
    seen.add(file);
    reached.add(file);
    if (!/\.(sh|bash|ya?ml|m?[jt]sx?|css)$/.test(file)) continue;
    const text = readFileSync(join(repo, file), "utf8");
    // A container that mounts the repository at /app imports or runs a file
    // by that path; a path with more after it (`:269:13`, `:ro`) is not one.
    if (rootStrings)
      for (const [, path = ""] of text.matchAll(
        /(?:^|[\s"'`=([])\/app\/((?:apps|packages|tests|docs|deploy|scripts|infra|examples)\/[^\s"'`:,)\]]*)(?=$|[\s"'`,)\]])/gm,
      )) {
        const stat = statSync(join(repo, path), { throwIfNoEntry: false });
        if (stat?.isFile()) stack.push(path);
        else if (stat?.isDirectory())
          reached.add(`${path.replace(/\/$/, "")}/`);
      }
    if (/\.(sh|bash)$/.test(file)) {
      // A script names what it reads from the repository root.
      for (const path of repoPaths(text)) reached.add(path);
      continue;
    }
    if (!/\.(m?[jt]sx?|css)$/.test(file)) continue;
    const resolve = (spec: string) => normalize(join(dirname(file), spec));
    for (const [, spec = ""] of text.matchAll(
      /(?:\bfrom\s*|\bimport\s*\(?\s*|@source\s+|@import\s+)["']([^"']+)["']/g,
    )) {
      if (spec.startsWith(".")) {
        const base = resolve(spec);
        const found = [
          base,
          `${base}.ts`,
          `${base}.tsx`,
          `${base}/index.ts`,
          `${base}/index.tsx`,
          base.replace(/\.js$/, ".ts"),
          base.replace(/\.js$/, ".tsx"),
        ].find(isFile);
        if (found) stack.push(found);
        else reached.add(`${base}/`);
      } else {
        const parts = spec.split("/");
        const name = spec.startsWith("@")
          ? parts.slice(0, 2).join("/")
          : parts[0];
        // All of what it exports, and through it what that imports in turn.
        const dir = workspaces.get(name ?? "");
        if (dir)
          stack.push(
            `${dir.replace(/\/src$/, "")}/package.json`,
            ...source(dir),
          );
      }
    }
    // Such a string may be relative to a root the file names (join(ROOT,
    // "../../LICENSE")), not to the file: every ancestor's reading that exists
    // counts, and with none the file's own reading must match.
    for (const [, spec = ""] of text.matchAll(
      /["'`]((?:\.\.\/)+[^"'`$]+)["'`]/g,
    )) {
      const readings: string[] = [];
      for (let dir = dirname(file); dir !== "."; dir = dirname(dir))
        readings.push(normalize(join(dir, spec)));
      const existing = readings.filter((path) => existsSync(join(repo, path)));
      for (const path of existing.length > 0 ? existing : [resolve(spec)])
        if (isFile(path)) leaf(path);
        else reached.add(`${path.replace(/\/$/, "")}/`);
    }
    // Test code reads repository files by such strings; elsewhere they are
    // mostly names in messages.
    if (!rootStrings || !(entries.includes(file) || file.startsWith("tests/")))
      continue;
    for (const [, spec = ""] of text.matchAll(
      /["']((?:apps|packages|tests|docs|deploy|scripts|infra|examples)\/[^"'$\s]*)["']/g,
    )) {
      const path = spec.replace(/\/$/, "");
      const stat = statSync(join(repo, path), { throwIfNoEntry: false });
      if (stat?.isFile()) leaf(path);
      else if (stat?.isDirectory()) reached.add(`${path}/`);
    }
  }
  return [...reached].filter((path) => !path.startsWith(".."));
}

/**
 * The repository paths a shell text names: each token that is a file or a
 * directory from the root (a glob is cut at its first *).
 */
export function repoPaths(text: string) {
  const out = new Set<string>();
  for (const [token = ""] of text.matchAll(/[\w.-]+(?:\/[\w.*-]+)*/g)) {
    const path = token.replace(/\/?[^/]*\*.*$/, "").replace(/\/$/, "");
    // A bare word counts only as a root file with an extension or a capital
    // name (README.md, LICENSE), not as every directory a word names.
    if (path.startsWith("..") || path === "") continue;
    if (!token.includes("/") && !/\.|^[A-Z]+$/.test(path)) continue;
    const stat = statSync(join(repo, path), { throwIfNoEntry: false });
    if (stat?.isFile()) out.add(path);
    else if (stat?.isDirectory() && token.includes("/")) out.add(`${path}/`);
  }
  return [...out];
}

export function filesUnder(dir: string): string[] {
  return readdirSync(join(repo, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      if (
        ["node_modules", "dist", "out"].includes(entry.name) ||
        entry.name.startsWith(".")
      )
        return [];
      const path = `${dir}/${entry.name}`;
      return entry.isDirectory() ? filesUnder(path) : [path];
    },
  );
}

export const source = (dir: string) =>
  filesUnder(dir).filter((file) => !/\.test\.[jt]sx?$/.test(file));
