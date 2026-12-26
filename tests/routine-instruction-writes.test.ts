import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";

const ROOT = join(import.meta.dir, "../packages/db/src");

test("one statement saves a routine's instructions, with who wrote them", async () => {
  const updates: string[] = [];
  for await (const file of new Glob("**/*.ts").scan(ROOT)) {
    if (/\.test\.ts$|^testing\//.test(file)) continue;
    const text = await Bun.file(join(ROOT, file)).text();
    for (const [update] of text.matchAll(
      /UPDATE routines\b[^`]*|\.update\(routines\)[^;]*/g,
    )) {
      if (/\binstructions\b\s*[=:]/.test(update)) updates.push(update);
    }
  }
  expect(updates).toHaveLength(1);
  expect(updates[0]).toContain("instructions_by_user_id =");
});
