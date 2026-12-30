import { describe, expect, test } from "bun:test";
import {
  MEMORY_ACCESS_VALUES,
  MEMORY_TITLE_MAX_LENGTH,
  memoryAccessSchema,
  memoryPathBeside,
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

describe("memoryPathBeside", () => {
  test("numbers a file in its own directory, its name cut between characters to 255 bytes and the path to 200 characters", () => {
    expect(memoryPathBeside("ops/logs.md", 2)).toBe("ops/logs-2.md");
    const family = "👨‍👩‍👧";
    const deep = `${"d".repeat(150)}/`;
    for (const [directory, character, room] of [
      ["", "가", 84],
      ["ops/", "か\u3099", 42],
      ["", "😀", 63],
      ["", family, 14],
      ["", "a", 197],
      [deep, "a", 46],
    ] as const) {
      const path = `${directory}${character.repeat(room)}.md`;
      expect(memoryPathSchema.safeParse(path).success).toBe(true);
      for (const number of [2, 10]) {
        const beside = memoryPathBeside(path, number) as string;
        expect(memoryPathSchema.safeParse(beside).success).toBe(true);
        const end = `-${number}.md`;
        expect(beside.startsWith(directory)).toBe(true);
        expect(beside.endsWith(end)).toBe(true);
        const name = beside.slice(directory.length);
        const longer = character + name;
        expect(name.slice(0, -end.length).replaceAll(character, "")).toBe("");
        // As long as it may be: with one character more it would not fit.
        expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255);
        expect(
          Buffer.byteLength(longer) > 255 ||
            directory.length + longer.length > MEMORY_TITLE_MAX_LENGTH,
        ).toBe(true);
      }
    }
  });

  test("is none where the directory leaves the name no room", () => {
    const path = `${"d".repeat(195)}/a.md`;
    expect(path).toHaveLength(200);
    expect(memoryPathBeside(path, 2)).toBeNull();
  });
});

describe("memoryAccessSchema", () => {
  test("lists the levels lowest first, off the lowest", () => {
    expect(MEMORY_ACCESS_VALUES).toEqual(["off", "read_only", "read_write"]);
    expect(memoryAccessSchema.safeParse("write").success).toBe(false);
  });
});
