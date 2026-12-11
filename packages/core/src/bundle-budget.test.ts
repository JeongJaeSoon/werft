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
  // by how much it went over. The session checkpoint list and the files each
  // checkpoint changed put ./schemas 124 and ./forms 83 bytes over, measured
  // at 107,900 and 104,915 on tree bfb16ed07874c5ef4901de8f2e90543731add017.
  "./schemas": 105 * 1024 + 384,
  "./forms": 102 * 1024 + 512,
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
