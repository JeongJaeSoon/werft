import { describe, expect, test } from "bun:test";
import {
  addFile,
  countNewlines,
  type Kind,
  kindOf,
  render,
  type Totals,
} from "./line-report.ts";

describe("kindOf", () => {
  test.each<[string, Kind]>([
    ["bun.lock", "generated"],
    ["apps/web/bun.lock", "generated"],
    ["packages/client/src/schema.gen.ts", "generated"],
    ["docs/openapi.json", "generated"],
    ["packages/db/migrations/meta/_journal.json", "generated"],
    ["tests/__snapshots__/a.snap", "generated"],
    ["packages/db/migrations/0001_x.sql", "migration_sql"],
    ["packages/core/src/a.test.ts", "test"],
    ["apps/web/src/a.test.tsx", "test"],
    ["tests/architecture.ts", "test"],
    ["packages/testkit/src/index.ts", "test"],
    ["packages/x/src/fixtures/a.ts", "test"],
    ["packages/x/src/test-support/a.ts", "test"],
    ["scripts/verify/a.mjs", "script"],
    [".github/scripts/line-report.ts", "script"],
    ["README.md", "docs"],
    ["changelog.d/94S-1.md", "docs"],
    [".github/workflows/ci.yml", "deploy_ci"],
    ["packages/core/src/a.ts", "product"],
    ["apps/web/src/a.css", "product"],
    ["LICENSE", "other"],
  ])("%s is %s", (path, kind) => {
    expect(kindOf(path)).toBe(kind);
  });
});

describe("addFile", () => {
  test("skips generated files and counts tests apart from product", () => {
    const t: Totals = { hand: 0, test: 0, product: 0 };
    addFile(t, "bun.lock", 1000);
    addFile(t, "packages/core/src/a.ts", 10);
    addFile(t, "packages/core/src/a.test.ts", 20);
    addFile(t, "packages/x/src/fixtures/f.ts", 5);
    addFile(t, "README.md", 7);
    expect(t).toEqual({ hand: 42, test: 25, product: 10 });
  });
});

test("countNewlines counts newline bytes like wc -l", () => {
  expect(countNewlines(new TextEncoder().encode("a\nb\nc"))).toBe(2);
  expect(countNewlines(new TextEncoder().encode("a\n\n"))).toBe(2);
  expect(countNewlines(new Uint8Array())).toBe(0);
});

describe("render", () => {
  const now: Totals = { hand: 1_000, test: 600, product: 300 };
  test("shows the change against a base", () => {
    const base: Totals = { hand: 900, test: 650, product: 300 };
    expect(render(now, base).line).toBe(
      "line-report: hand-written 1,000 (+100), test 600 (-50), product 300 (0)",
    );
  });
  test("shows only the current value without a base", () => {
    expect(render(now).line).toBe(
      "line-report: hand-written 1,000, test 600, product 300",
    );
  });
});
