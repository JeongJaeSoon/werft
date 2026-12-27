import { describe, expect, test } from "bun:test";
import {
  hasTicketRef,
  isBotAuthor,
  isProduct,
  problems,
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
});

describe("problems", () => {
  const product = "packages/core/src/index.ts";
  const ticket = "Fixes 94S-1";

  test("a product change needs a fragment or a stated reason for none", () => {
    expect(problems(ticket, ["docs/README.md"])).toEqual([]);
    expect(problems(ticket, [product, "changelog.d/94S-1.md"])).toEqual([]);
    for (const line of [
      "변경 기록: 없음 (안에서만 쓰는 이름을 바꿈)",
      "변경 기록:없음(리팩터링)\r",
    ]) {
      expect(problems(`${ticket}\n${line}\n`, [product])).toEqual([]);
    }
  });

  test.each([
    "",
    "변경 기록:",
    "변경 기록: 없음",
    "변경 기록: 없음 ()",
    "변경 기록: 없음 ( )",
    "변경 기록: <!-- 없음 (까닭) -->",
    "이 PR의 변경 기록: 없음 (까닭)",
  ])("%j does not say there is nothing to write", (line) => {
    const found = problems(`${ticket}\n${line}\n`, [
      product,
      "changelog.d/README.md",
    ]);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(product);
  });

  test("the ticket is asked for whatever changed", () => {
    expect(problems("", ["docs/README.md"])[0]).toContain("Fixes 94S-123");
    expect(problems("", [product])).toHaveLength(2);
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
    const result = run({ PR_BODY: "Fixes 94S-1" }, "packages/core/a.ts");
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("changelog.d/");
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
