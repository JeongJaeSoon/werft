import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fragmentProblems, isProduct } from "./changelog-fragment.ts";

describe("isProduct", () => {
  test.each([
    "apps/web/src/main.tsx",
    "packages/db/migrations/20261227000000_x.sql",
    "packages/client/package.json",
    "deploy/helm/werft/values.yaml",
    "infra/compose.yml",
    "apps/worker/Dockerfile",
  ])("%s is", (path) => expect(isProduct(path)).toBe(true));

  test.each([
    "apps/docs/content/docs/index.mdx",
    "apps/web/src/main.test.tsx",
    "packages/ui/README.md",
    "packages/testkit/src/index.ts",
    "packages/db/src/testing/seed.ts",
    "packages/adapters/chat/slack/src/__fixtures__/a.json",
    "tests/images.test.ts",
    "scripts/changed.ts",
    ".github/workflows/ci.yml",
    "CHANGELOG.md",
  ])("%s is not", (path) => expect(isProduct(path)).toBe(false));

  test("every script the single-server bundle carries is", () => {
    const bundle = readFileSync(
      `${import.meta.dir}/test-ops-bundle.sh`,
      "utf8",
    );
    const files = /^FILES=\(\n([\s\S]*?)^\)$/m.exec(bundle)?.[1] ?? "";
    const carried = files.match(/\bscripts\/\S+/g) ?? [];
    expect(carried).toContain("scripts/test-ops.sh");
    expect(carried.filter((path) => !isProduct(path))).toEqual([]);
  });
});

describe("fragmentProblems", () => {
  const product = "M\tpackages/core/src/index.ts";

  test("a product change needs a new fragment or a stated reason for none", () => {
    expect(fragmentProblems("", ["M\tdocs/README.md"])).toEqual([]);
    expect(fragmentProblems("", [product, "A\tchangelog.d/94S-1.md"])).toEqual(
      [],
    );
    for (const line of [
      "변경 기록: 없음 (안에서만 쓰는 이름을 바꿈)",
      "변경 기록:없음(리팩터링)\r",
      "<!-- 쓰는 법 -->\n변경 기록: 없음 (까닭) <!-- 끝 -->",
    ]) {
      expect(fragmentProblems(`앞\n${line}\n`, [product])).toEqual([]);
    }
  });

  test.each(["D", "M"])("another's fragment, %s, is no new one", (status) => {
    expect(
      fragmentProblems("", [product, `${status}\tchangelog.d/94S-1.md`]),
    ).toHaveLength(1);
  });

  test.each([
    "",
    "변경 기록:",
    "변경 기록: 없음",
    "변경 기록: 없음 ()",
    "변경 기록: 없음 ( )",
    "변경 기록: <!-- 없음 (까닭) -->",
    "이 PR의 변경 기록: 없음 (까닭)",
    "<!--\n변경 기록: 없음 (까닭)\n-->",
    "<!--\n변경 기록: 없음 (까닭)",
  ])("%j does not say there is nothing to write", (line) => {
    const found = fragmentProblems(`앞\n${line}\n`, [
      product,
      "A\tchangelog.d/README.md",
    ]);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("packages/core/src/index.ts");
  });
});

describe("CLI", () => {
  const run = (env: Record<string, string>, ...changed: string[]) =>
    Bun.spawnSync(
      [
        process.execPath,
        `${import.meta.dir}/changelog-fragment.ts`,
        ...changed,
      ],
      {
        env: { PATH: process.env.PATH ?? "", GH_REPO: "o/r", ...env },
        stdout: "pipe",
        stderr: "pipe",
      },
    );

  test("a product change without a fragment fails", () => {
    const result = run({ PR_BODY: "Fixes 94S-1" }, "M\tpackages/core/a.ts");
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("::error::변경 기록이 빠졌");
    expect(result.stderr.toString()).toContain("changelog.d/");
  });

  test("of the bots only the dependency bot needs no fragment", () => {
    const by = (type: string, login: string) =>
      run(
        { PR_AUTHOR_TYPE: type, PR_AUTHOR_LOGIN: login },
        "M\tpackages/core/package.json",
      );
    expect(by("Bot", "dependabot[bot]").exitCode).toBe(0);
    for (const login of ["some-app[bot]", "github-actions[bot]"]) {
      const result = by("Bot", login);
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain("changelog.d/");
    }
  });

  test("the release pull request needs none, and a fork's branch of that name does", () => {
    const from = (head: string) =>
      run({ PR_HEAD: head }, "M\tpackages/core/package.json").exitCode;
    expect(from("o/r:release/next")).toBe(0);
    expect(from("fork/r:release/next")).toBe(1);
  });
});
