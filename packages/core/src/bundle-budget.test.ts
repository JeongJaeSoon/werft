import { expect, test } from "bun:test";
import { join } from "node:path";
import packageJson from "../package.json" with { type: "json" };

// Minified and gzipped, as a browser downloads each entry on its own. The
// schemas and forms entries each carry zod and every contracts module: the
// contracts are not marked side-effect free, so a bundler keeps all of them.
const BUDGET_BYTES: Record<string, number> = {
  ".": 4 * 1024,
  // Set from Bun 1.4.5's bundles, which gzip about 65 KB (38%) under Bun
  // 1.3.14's: on one tree, ./schemas was 107,504 and ./forms 104,551 on 1.4.5
  // against 173,308 and 170,191 on 1.3.14. The exported names and what every
  // response schema, validator and form step answers are the same in both.
  // On main at 5c6c109c, 1.4.5 gives ./schemas 107,695 and ./forms 104,752.
  // Each budget sits a few bytes over its measure, rounded up to a multiple
  // of 128; a change that puts an entry over takes 128 bytes more, and says
  // by how much it went over.
  // The admin's list and restore of the unused-session cleanup put ./schemas
  // 210 and ./forms 174 over (107,986 and 105,006 on 1.4.5, over main at
  // a7336abc): 256 more each.
  "./schemas": 105 * 1024 + 512,
  "./forms": 102 * 1024 + 640,
};

test("every entry has a budget", () => {
  expect(Object.keys(packageJson.exports).sort()).toEqual(
    Object.keys(BUDGET_BYTES).sort(),
  );
});

for (const [entry, file] of Object.entries(packageJson.exports)) {
  test(`${entry} stays within its bundle budget`, async () => {
    // In its own process: after another suite's Bun.build in the same run
    // (openapi.test.ts), Bun 1.3.14 fails this one with EISDIR.
    const build = Bun.spawn(
      [
        process.execPath,
        "build",
        join(import.meta.dir, "..", file),
        "--target=browser",
        "--minify",
      ],
      { stdout: "pipe", stderr: "inherit" },
    );
    const code = await new Response(build.stdout).text();
    expect(await build.exited).toBe(0);
    const gzip = Bun.gzipSync(code).length;
    const budget = BUDGET_BYTES[entry] ?? 0;
    console.log(
      `bundle budget ${entry}: ${gzip} / ${budget} bytes gzip (${code.length} minified)`,
    );
    expect(gzip).toBeLessThanOrEqual(budget);
  });
}
