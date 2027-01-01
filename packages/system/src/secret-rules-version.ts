import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// The package is pinned in the manifest. Werft's own rules and what is asked
// of both are in these files.
const PACKAGE = new URL("../", import.meta.url);
const DECIDED_IN = [
  "package.json",
  "src/secret-filter.ts",
  "src/secret-rules.ts",
  "src/values-after-names.ts",
  "src/wire-values.ts",
];

let version: string | undefined;

/**
 * Changes whenever `findSecrets` may find something else in the same text, so
 * that what was looked through before is looked through again.
 */
export function secretRulesVersion(): string {
  if (version === undefined) {
    const digest = createHash("sha256");
    for (const file of DECIDED_IN) {
      digest.update(readFileSync(new URL(file, PACKAGE)));
    }
    version = digest.digest("hex").slice(0, 16);
  }
  return version;
}
