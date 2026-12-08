import { describe, expect, test } from "bun:test";
import type { MemoryFileState } from "./document-machine.ts";
import { memoryFolderOverLimit } from "./limits.ts";

const MiB = 1048576;
const files = (count: number, state: MemoryFileState, bytes = 1) =>
  Array.from({ length: count }, () => ({ state, bytes }));

describe("the memory folder's limits", () => {
  test("a new file fits beside 199 active files, not beside 200", () => {
    expect(memoryFolderOverLimit(files(199, "active"), undefined, 1)).toBe(
      null,
    );
    expect(memoryFolderOverLimit(files(200, "active"), undefined, 1)).toBe(
      "file_count",
    );
  });

  test("a file that is active already does not count again", () => {
    const folder = files(200, "active");
    expect(memoryFolderOverLimit(folder, folder[0], 1)).toBe(null);
  });

  test("a quarantined or deleted file comes back as a new one", () => {
    const folder = files(200, "active");
    for (const state of ["quarantined", "deleted"] as const) {
      expect(memoryFolderOverLimit(folder, { state, bytes: 1 }, 1)).toBe(
        "file_count",
      );
    }
  });

  test("only active files count toward the folder", () => {
    const folder = [
      ...files(199, "active"),
      ...files(5, "quarantined"),
      ...files(5, "deleted"),
    ];
    expect(memoryFolderOverLimit(folder, undefined, 1)).toBe(null);
  });

  test("the folder holds exactly 1 MiB and refuses one byte more", () => {
    const folder = [{ state: "active" as const, bytes: MiB - 10 }];
    expect(memoryFolderOverLimit(folder, undefined, 10)).toBe(null);
    expect(memoryFolderOverLimit(folder, undefined, 11)).toBe("folder_size");
  });

  test("a rewritten file's old bytes leave the folder", () => {
    const folder = [
      { state: "active" as const, bytes: MiB - 100 },
      { state: "active" as const, bytes: 100 },
    ];
    expect(memoryFolderOverLimit(folder, folder[1], 100)).toBe(null);
    expect(memoryFolderOverLimit(folder, folder[1], 101)).toBe("folder_size");
  });

  test("bytes of files that are not active are not counted", () => {
    const folder = [
      { state: "active" as const, bytes: MiB - 10 },
      { state: "quarantined" as const, bytes: MiB },
    ];
    expect(memoryFolderOverLimit(folder, undefined, 10)).toBe(null);
  });

  test("an active row without a body counts as empty", () => {
    const folder = [
      { state: "active" as const, bytes: null },
      { state: "active" as const, bytes: MiB - 1 },
    ];
    expect(memoryFolderOverLimit(folder, undefined, 1)).toBe(null);
    expect(memoryFolderOverLimit(folder, undefined, 2)).toBe("folder_size");
  });

  test("the file count is judged before the size", () => {
    expect(
      memoryFolderOverLimit(files(200, "active", MiB), undefined, MiB),
    ).toBe("file_count");
  });
});
