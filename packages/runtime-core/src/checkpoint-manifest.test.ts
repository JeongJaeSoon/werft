import { describe, expect, test } from "bun:test";
import {
  untrackedFiles,
  type WorkspaceArtifact,
} from "./checkpoint-manifest.ts";

const part = (
  path: string,
  bytes: number,
  offset?: number,
  executable?: true,
): WorkspaceArtifact => ({
  bytes,
  key: `untracked/${path}-${offset ?? 0}`,
  path,
  sha256: "0".repeat(64),
  ...(offset === undefined ? {} : { offset }),
  ...(executable === undefined ? {} : { executable }),
});

describe("untrackedFiles", () => {
  test("joins consecutive parts of one path into one file", () => {
    const result = untrackedFiles([
      part("a.bin", 4),
      part("a.bin", 4, 4),
      part("a.bin", 2, 8),
      part("b.txt", 0),
    ]);

    if (!("files" in result)) throw new Error(result.problem);
    expect(
      result.files.map(({ bytes, parts, path }) => [path, bytes, parts.length]),
    ).toEqual([
      ["a.bin", 10, 3],
      ["b.txt", 0, 1],
    ]);
  });

  test.each([
    ["a part with nothing before it", [part("a.bin", 4, 4)]],
    ["a part after another path", [part("a.bin", 4), part("b.bin", 4, 4)]],
    ["a gap", [part("a.bin", 4), part("a.bin", 4, 5)]],
    ["an overlap", [part("a.bin", 4), part("a.bin", 4, 3)]],
    ["another executable bit", [part("a.bin", 4), part("a.bin", 4, 4, true)]],
    ["an empty later part", [part("a.bin", 4), part("a.bin", 0, 4)]],
  ])("refuses %s", (_name, untracked) => {
    expect(untrackedFiles(untracked)).toEqual({
      problem: expect.stringMatching(/does not follow the part before it$/),
    });
  });
});
