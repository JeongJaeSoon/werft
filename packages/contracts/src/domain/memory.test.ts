import { describe, expect, test } from "bun:test";
import {
  MEMORY_ACCESS_VALUES,
  MEMORY_TITLE_MAX_LENGTH,
  memoryAccessSchema,
  memoryPathSchema,
} from "./memory.ts";

describe("memoryPathSchema", () => {
  test("takes a Markdown file up to three deep", () => {
    for (const path of [
      "MEMORY.md",
      "notes/deploys.md",
      "a/b/c.md",
      ".hidden.md",
      "x..y.md",
    ]) {
      expect(memoryPathSchema.safeParse(path).success).toBe(true);
    }
  });

  test("refuses a path that leaves the folder, nests deeper or is not Markdown", () => {
    for (const path of [
      "",
      "/etc/x.md",
      "../x.md",
      "a/../x.md",
      "./x.md",
      "a/./x.md",
      "a//x.md",
      "a/b/c/d.md",
      "a\\x.md",
      "notes.txt",
      "notes/",
      `${"a".repeat(MEMORY_TITLE_MAX_LENGTH - 2)}.md`,
    ]) {
      expect(memoryPathSchema.safeParse(path).success).toBe(false);
    }
  });

  test("refuses a lone surrogate, and keeps a character a surrogate pair spells", () => {
    for (const code of [0xd800, 0xdbff, 0xdc00, 0xdfff]) {
      expect(
        memoryPathSchema.safeParse(`a${String.fromCharCode(code)}.md`).success,
      ).toBe(false);
    }
    expect(
      memoryPathSchema.safeParse(`a${String.fromCodePoint(0x1f600)}.md`)
        .success,
    ).toBe(true);
  });

  test("refuses a control character, NUL included", () => {
    for (const code of [0x00, 0x0a, 0x1f, 0x7f, 0x85]) {
      expect(
        memoryPathSchema.safeParse(`a${String.fromCharCode(code)}.md`).success,
      ).toBe(false);
    }
  });
});

describe("memoryAccessSchema", () => {
  test("lists the levels lowest first, off the lowest", () => {
    expect(MEMORY_ACCESS_VALUES).toEqual(["off", "read_only", "read_write"]);
    expect(memoryAccessSchema.safeParse("write").success).toBe(false);
  });
});
