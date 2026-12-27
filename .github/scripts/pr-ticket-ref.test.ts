import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  fragmentProblems,
  hasTicketRef,
  isBotAuthor,
  isProduct,
} from "./pr-ticket-ref.ts";

describe("hasTicketRef", () => {
  test.each(["Fixes 94S-3090", "Part of 94S-1", "refs 94s-22"])(
    "%s passes, anywhere in the body",
    (line) => {
      expect(hasTicketRef(`요약\n\n${line}\n\n끝`)).toBe(true);
    },
  );

  test.each([
    "",
    "티켓 없음",
    "Refs ABC-1",
    "Fixes 94S-",
    "Closes 94S-5",
    // leading \b
    "Prefixes 94S-1",
    "xrefs 94S-1",
    // trailing \b
    "Fixes 94S-12abc",
    // exactly one space between verb and key
    "Fixes  94S-1",
    "Fixes\t94S-1",
    "Fixes94S-1",
    "Part  of 94S-1",
  ])("%j fails", (body) => {
    expect(hasTicketRef(body)).toBe(false);
  });
});

describe("isBotAuthor", () => {
  test("type Bot is a bot", () => {
    expect(isBotAuthor("Bot", "renovate")).toBe(true);
  });

  test("login ending in [bot] is a bot", () => {
    expect(isBotAuthor("User", "dependabot[bot]")).toBe(true);
  });

  test.each([
    ["User", "JeongJaeSoon"],
    ["User", "bot"],
    ["User", "[bot]x"],
    ["", ""],
  ])("%s %s is not a bot", (type, login) => {
    expect(isBotAuthor(type, login)).toBe(false);
  });
});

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
      [process.execPath, `${import.meta.dir}/pr-ticket-ref.ts`, ...changed],
      {
        env: { PATH: process.env.PATH ?? "", GH_REPO: "o/r", ...env },
        stdout: "pipe",
        stderr: "pipe",
      },
    );

  test("a product change without a fragment fails", () => {
    const result = run({ PR_BODY: "Fixes 94S-1" }, "M\tpackages/core/a.ts");
    expect(result.exitCode).toBe(1);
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
      expect(result.stderr.toString()).not.toContain("94S-123");
    }
  });

  test("the release pull request needs neither, and a fork's branch of that name does", () => {
    expect(run({ PR_HEAD: "o/r:release/next" }).exitCode).toBe(0);
    expect(run({ PR_HEAD: "fork/r:release/next" }).exitCode).toBe(1);
  });

  test("exits 1 with an error when the body names no ticket", () => {
    const result = run({
      PR_BODY: "티켓 없음",
      PR_AUTHOR_TYPE: "User",
      PR_AUTHOR_LOGIN: "a",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("::error::");
  });

  test("exits 0 when the body names a ticket", () => {
    const result = run({
      PR_BODY: "Fixes 94S-1",
      PR_AUTHOR_TYPE: "User",
      PR_AUTHOR_LOGIN: "a",
    });
    expect(result.exitCode).toBe(0);
  });

  test("skips a bot PR without a ticket and says so", () => {
    const result = run({
      PR_BODY: "",
      PR_AUTHOR_TYPE: "Bot",
      PR_AUTHOR_LOGIN: "dependabot[bot]",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("bot PR이라 티켓 검사 생략");
  });
});
