import { describe, expect, test } from "bun:test";
import { hasTicketRef, isBotAuthor } from "./pr-ticket-ref.ts";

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

describe("CLI", () => {
  const run = (env: Record<string, string>) =>
    Bun.spawnSync([process.execPath, `${import.meta.dir}/pr-ticket-ref.ts`], {
      env: { PATH: process.env.PATH ?? "", ...env },
      stdout: "pipe",
      stderr: "pipe",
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
