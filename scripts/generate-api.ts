// Writes the files made from the API's definitions, which git does not hold:
// the OpenAPI document, the client's types and the core's response schemas.
// Installing, the typechecks, the tests and the dev servers call it, so it does
// nothing while the files are those of the current definitions.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const DOCUMENT = "apps/control-host/scripts/generate-openapi.ts";
const TYPES = "packages/client/scripts/generate-api.ts";

/** Each file, with the script that writes it. */
export const GENERATED: Readonly<Record<string, string>> = {
  "docs/openapi.json": DOCUMENT,
  "packages/core/src/schemas/responses.gen.ts": DOCUMENT,
  "packages/client/src/schema.gen.ts": TYPES,
};
const OUTPUTS = Object.keys(GENERATED);

// What the generators read, and bun.lock for the packages they use.
const INPUTS = [
  "bun.lock",
  "scripts/generate-api.ts",
  DOCUMENT,
  TYPES,
  "apps/control-host/src/api/openapi.ts",
  "apps/control-host/src/api/openapi-docs.ts",
  "apps/control-host/src/api/definitions/**/*.ts",
  "packages/contracts/src/**/*.ts",
  "packages/system/src/canonical-json.ts",
];

export function inputFiles(root: string): string[] {
  return INPUTS.flatMap((pattern) =>
    [...new Bun.Glob(pattern).scanSync(root)].sort(),
  ).filter((path) => !path.endsWith(".test.ts"));
}

/** The generated files a change to `files` can change: all of them, or none. */
export function generatedFrom(files: readonly string[]): string[] {
  const globs = INPUTS.map((pattern) => new Bun.Glob(pattern));
  return files.some(
    (file) =>
      !file.endsWith(".test.ts") && globs.some((glob) => glob.match(file)),
  )
    ? OUTPUTS
    : [];
}

function digest(root: string, paths: readonly string[]): string {
  const hash = new Bun.CryptoHasher("sha256");
  for (const path of paths)
    hash.update(`${path}\0`).update(readFileSync(join(root, path)));
  return hash.digest("hex");
}

export function generateApi(root = join(import.meta.dir, "..")): void {
  const stamp = join(root, "node_modules/.cache/werft-api");
  const inputs = digest(root, inputFiles(root));
  try {
    if (readFileSync(stamp, "utf8") === inputs + digest(root, OUTPUTS)) return;
  } catch {
    // Nothing was written yet, or a file is gone.
  }
  // In this order: the types are read from the document.
  for (const script of [DOCUMENT, TYPES]) {
    const run = Bun.spawnSync(
      [process.execPath, "--no-env-file", join(root, script)],
      { cwd: root, stdout: "inherit", stderr: "inherit" },
    );
    if (run.exitCode !== 0)
      throw new Error(`${script} failed: the API files are not written`);
  }
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, inputs + digest(root, OUTPUTS));
  console.error(`wrote ${OUTPUTS.join(", ")}`);
}

if (import.meta.main) generateApi();
