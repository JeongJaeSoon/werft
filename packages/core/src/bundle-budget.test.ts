import { expect, test } from "bun:test";
import { join } from "node:path";
import packageJson from "../package.json" with { type: "json" };

// Minified and gzipped, as a browser downloads each entry on its own. The
// schemas and forms entries each carry zod and every contracts module their
// entry point re-exports: the contracts are not marked side-effect free, so a
// bundler keeps all of those.
const BUDGET_BYTES: Record<string, number> = {
  ".": 4 * 1024,
  // Set from Bun 1.4.5's bundles, which gzip about 65 KB (38%) under Bun
  // 1.3.14's: on one tree, ./schemas was 107,504 and ./forms 104,551 on 1.4.5
  // against 173,308 and 170,191 on 1.3.14. The exported names and what every
  // response schema, validator and form step answers are the same in both.
  // On main at 5c6c109c, 1.4.5 gives ./schemas 107,695 and ./forms 104,752.
  // Each budget sits a few bytes over its measure, rounded up to a multiple
  // of 128; a change that puts an entry over takes 128 bytes more, and says
  // by how much it went over. Two installation keys for task proposal expiry
  // (how long a proposal is open, how many a pass closes) put ./schemas at
  // 107,791 (15 over) and ./forms at 104,844 (12 over) on tree 4049ac2a, so
  // each takes 128 bytes more. A turn's tool call lines put ./schemas at
  // 107,913 (9 over) and ./forms at 104,943 (within) on tree 69273eed, so
  // ./schemas alone takes 128 bytes more. The fleet's fields (a session's
  // conversation and cost, a count's cost and awaiting requests, an agent's
  // cost, current task and awaiting count, and whether that count may be
  // short) put ./schemas at 108,211 (179 over main's budget) and ./forms at
  // 105,218 (258 over) on tree 65a20886, so ./schemas takes 256 bytes more
  // and ./forms 384. The admin's list and restore of the unused-session
  // cleanup put ./schemas at 108,489 (201 over) and ./forms at 105,493 (149
  // over) on tree 14065865, so each takes 256 bytes more. The session
  // checkpoint list and the files each checkpoint changed put ./schemas at
  // 108,686 (142 over) and ./forms at 105,681 (81 over) on tree
  // a38fe626e4338c349b5591327d7290315250431c, so ./schemas takes 256 bytes
  // more and ./forms 128.
  "./schemas": 106 * 1024 + 256,
  "./forms": 103 * 1024 + 256,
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
