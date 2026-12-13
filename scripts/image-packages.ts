/**
 * What an image can run, as the image itself holds it: its Python
 * distributions, its Debian packages and the commands on its PATH. Run in
 * the image at the end of its build (apps/worker/Dockerfile), it prints the
 * list the worker announces by digest at claim time:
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

function sorted(entries: Iterable<[string, string]>): Record<string, string> {
  return Object.fromEntries(
    [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

export function pythonDistributions(): Record<string, string> {
  if (Bun.which("python3") === null) return {};
  const run = Bun.spawnSync(["python3", "-I", "-c", PYTHON_DISTRIBUTIONS]);
  if (run.exitCode !== 0) {
    throw new Error(`python3 failed to list its distributions: ${run.stderr}`);
  }
  const found = JSON.parse(run.stdout.toString()) as Record<string, string>;
  return sorted(Object.entries(found));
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
  };
}

if (import.meta.main) {
  process.stdout.write(`${JSON.stringify(imagePackages())}\n`);
}
