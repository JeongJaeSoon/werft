import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The budget and the proxy's grant are Kiel's, given to any caller alike: the
 * limits folder and the worker gateway meter and grant a call without knowing
 * whom it serves. A conversation's calls reach them through the gates its own
 * module hands the gateway when it is assembled, by its tokens' prefixes.
 *
 * Read: the product files of packages/platform/src/limits (not tests, not the
 * generated price table, whose model names are a vendor's) and the gateway.
 * Any mention counts, a comment's or an import path's too.
 */
const root = join(import.meta.dir, "..");
const limits = "packages/platform/src/limits";
const gateway = "packages/platform/src/workers/worker-gateway.ts";
const named = /conversation|wec_|wct_/i;

function productFiles(): string[] {
  return [
    ...[...new Bun.Glob("**/*.ts").scanSync({ cwd: join(root, limits) })]
      .filter((file) => !/\.(test|gen)\.ts$/.test(file))
      .map((file) => `${limits}/${file}`),
    gateway,
  ].sort();
}

function namingLines(file: string): string[] {
  return readFileSync(join(root, file), "utf8")
    .split("\n")
    .flatMap((line, index) =>
      named.test(line) ? [`${file}:${index + 1}: ${line.trim()}`] : [],
    );
}

describe("limits and the worker gateway know no caller", () => {
  test("reads the limits folder and the gateway", () => {
    const files = productFiles();
    expect(files).toContain(gateway);
    expect(files).toContain(`${limits}/index.ts`);
    expect(files).toContain(`${limits}/ports/metered-call-gate.ts`);
  });

  test("no limits or gateway line names a conversation or its token prefixes", () => {
    expect(productFiles().flatMap(namingLines)).toEqual([]);
  });
});
