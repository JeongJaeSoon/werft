/**
 * What an image can run, as the image itself holds it: its Python
 * distributions, the modules its Python imports, its Debian packages and the
 * commands on its PATH. Run in the image at the end of its build
 * (apps/worker/Dockerfile), it prints the list the worker announces by digest
 * at claim time:
 *
 *   bun scripts/image-packages.ts >IMAGE_PACKAGES.json
 *
 * Read from the image, not from the repository: the daily `apt-get upgrade`
 * makes Debian versions a property of the build, and an operator's derived
 * image adds its own.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseDpkgStatus } from "./third-party-notices.ts";

export type ImagePackages = {
  python: Record<string, string>;
  system: Record<string, string>;
  commands: string[];
  python_modules: string[];
};

const DPKG_STATUS = "/var/lib/dpkg/status";

// The distributions the interpreter would import first, by their own
// metadata name; isolated, so no PYTHONPATH of the build changes the answer.
const PYTHON_DISTRIBUTIONS = `
import importlib.metadata, json
found = {}
for dist in importlib.metadata.distributions():
    name = dist.metadata["Name"]
    if name and name not in found:
        found[name] = dist.version
print(json.dumps(found))
`;

// What `import <name>` finds, by top-level name: built-in modules, every
// module and package on the path, and the namespace packages pkgutil skips,
// which installed distributions name.
const PYTHON_MODULES = `
import importlib.metadata, json, pkgutil, sys
names = set(sys.builtin_module_names)
names.update(module.name for module in pkgutil.iter_modules())
names.update(importlib.metadata.packages_distributions())
print(json.dumps(sorted(names)))
`;

function sorted(entries: Iterable<[string, string]>): Record<string, string> {
  return Object.fromEntries(
    [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

function python3(code: string, what: string): unknown {
  const run = Bun.spawnSync(["python3", "-I", "-c", code]);
  if (run.exitCode !== 0) {
    throw new Error(`python3 failed to list its ${what}: ${run.stderr}`);
  }
  return JSON.parse(run.stdout.toString());
}

export function pythonDistributions(): Record<string, string> {
  if (Bun.which("python3") === null) return {};
  const found = python3(PYTHON_DISTRIBUTIONS, "distributions");
  return sorted(Object.entries(found as Record<string, string>));
}

/** Without a python3, no module imports. */
export function pythonModules(): string[] {
  if (Bun.which("python3") === null) return [];
  return python3(PYTHON_MODULES, "modules") as string[];
}

export function debianPackages(status: string): Record<string, string> {
  const found = new Map<string, string>();
  for (const pkg of parseDpkgStatus(status)) {
    if (!found.has(pkg.name)) found.set(pkg.name, pkg.version);
  }
  return sorted(found);
}

/** Every executable file a command name resolves to on `path`, by name. */
export function commandsOn(path: string): string[] {
  const names = new Set<string>();
  for (const dir of path.split(":")) {
    if (dir === "") continue;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      try {
        const stat = statSync(join(dir, name));
        if (stat.isFile() && (stat.mode & 0o111) !== 0) names.add(name);
      } catch {
        // A dangling link runs nothing.
      }
    }
  }
  return [...names].sort();
}

export function imagePackages(): ImagePackages {
  let status = "";
  try {
    status = readFileSync(DPKG_STATUS, "utf8");
  } catch {
    // An image without dpkg has no Debian packages to list.
  }
  return {
    python: pythonDistributions(),
    system: debianPackages(status),
    commands: commandsOn(process.env.PATH ?? ""),
    python_modules: pythonModules(),
  };
}

if (import.meta.main) {
  process.stdout.write(`${JSON.stringify(imagePackages())}\n`);
}
