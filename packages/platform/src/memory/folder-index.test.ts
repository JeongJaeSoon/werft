import { describe, expect, test } from "bun:test";
import {
  MEMORY_INDEX_LOADED_MAX_LENGTH,
  MEMORY_INDEX_LOADED_MAX_LINES,
} from "@werft-ai/contracts";
import { memoryFrontMatter, memoryIndexOf } from "./folder-index.ts";

const file = (path: string, description?: string) => ({
  path,
  body:
    description === undefined
      ? "a note\n"
      : `---\ndescription: ${description}\n---\na note\n`,
});

/** The index after its lines on how to write. */
const listed = (index: string) => index.slice(index.indexOf("\n## ") + 1);

test("a file's name and description are its front matter's alone", () => {
  const body = "---\nname: 'Tone'\ndescription: How we write\n---\nname: no\n";
  expect(memoryFrontMatter(body, "name")).toBe("Tone");
  expect(memoryFrontMatter(body, "description")).toBe("How we write");
  for (const without of ["name: no\n", "---\ntype: x\n---\nname: no\n", ""]) {
    expect(memoryFrontMatter(without, "name")).toBeNull();
  }
});

describe("the index the server writes over a turn's folders", () => {
  test("no folder has no index", () => {
    expect(memoryIndexOf([])).toBe("");
  });

  test("it lists each folder's files by path and description, the folder written last of all first", () => {
    const index = memoryIndexOf([
      { directory: "everyone", files: [file("a.md", "How deploys go")] },
      {
        directory: "team",
        files: [file("b.md", '"Who is on call"'), file("notes/c.md")],
      },
    ]);
    expect(listed(index)).toBe(
      [
        "## team/: the team's memory",
        "- team/b.md: Who is on call",
        "- team/notes/c.md",
        "",
        "## everyone/: the memory shared with everyone",
        "- everyone/a.md: How deploys go",
        "",
      ].join("\n"),
    );
    expect(index).toContain("write only under `team/`");
  });

  test("an empty folder is there to be written, and a folder that was not handed over is not named", () => {
    const index = memoryIndexOf([
      { directory: "everyone", files: [] },
      { directory: "channel", files: [] },
    ]);
    expect(listed(index)).toBe(
      [
        "## channel/: this channel's memory",
        "(empty)",
        "",
        "## everyone/: the memory shared with everyone",
        "(empty)",
        "",
      ].join("\n"),
    );
    expect(index).not.toMatch(/team|`me\/`|internal|external/);
    expect(index).toContain(
      "shows memory files that are not listed here, say neither their names nor what they are about",
    );
  });

  test("a description is one line, and does not start one of its own", () => {
    const index = memoryIndexOf([
      {
        directory: "me",
        files: [
          file("a.md", `x${"y".repeat(400)}`),
          { path: "b.md", body: "description: not front matter\n" },
        ],
      },
    ]);
    const lines = listed(index).trimEnd().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe(`- me/a.md: x${"y".repeat(149)}...`);
    expect(lines[2]).toBe("- me/b.md");
  });

  test("it stays within what the engine loads, and counts by folder what it left out", () => {
    for (const description of ["short", "d".repeat(140)]) {
      const files = Array.from({ length: 256 }, (_, at) =>
        file(`topic-${at}.md`, description),
      );
      const index = memoryIndexOf([
        { directory: "everyone", files },
        { directory: "team", files },
        { directory: "me", files },
      ]);
      expect(index.length).toBeLessThanOrEqual(MEMORY_INDEX_LOADED_MAX_LENGTH);
      const lines = index.trimEnd().split("\n");
      expect(lines.length).toBeLessThanOrEqual(MEMORY_INDEX_LOADED_MAX_LINES);
      for (const directory of ["everyone", "team", "me"]) {
        const shown = lines.filter((line) =>
          line.startsWith(`- ${directory}/`),
        ).length;
        expect(lines).toContain(
          `- and ${256 - shown} more: list \`${directory}/\` to see them`,
        );
      }
    }
  });
});
