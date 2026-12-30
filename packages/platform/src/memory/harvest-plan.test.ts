import { describe, expect, test } from "bun:test";
import { MEMORY_BODY_MAX_BYTES, memoryPathSchema } from "@werft-ai/contracts";
import {
  lineUpMemoryFile,
  memoryFileNeedsLineUp,
  memoryHarvestDeletion,
  memoryHarvestWrite,
  memoryPathBeside,
  storedMemoryHarvestAnswer,
} from "./harvest-plan.ts";
import { mergeMemoryLines } from "./index-merge.ts";

test("the name beside another stays in its directory, and is cut between characters to what a path may be long", () => {
  expect(memoryPathBeside("ops/logs.md", 2)).toBe("ops/logs-2.md");
  const long = `${"a".repeat(194)}😀b.md`;
  expect(long).toHaveLength(200);
  expect(memoryPathBeside(long, 2)).toBe(`${"a".repeat(194)}-2.md`);
  expect(memoryPathSchema.safeParse(memoryPathBeside(long, 10)).success).toBe(
    true,
  );
});

describe("a harvested deletion", () => {
  const deletion = (
    state: "absent" | "active" | "quarantined" | "deleted",
    baseRevision: number | null,
    currentRevision: number | null,
    handed = true,
  ) =>
    memoryHarvestDeletion({
      state,
      exists: state !== "absent",
      handed,
      baseRevision,
      currentRevision,
    });

  test("takes out the active file the session's copy came from", () => {
    expect(deletion("active", 3, 3)).toEqual({ kind: "delete", to: "deleted" });
    expect(deletion("active", null, null)).toEqual({
      kind: "delete",
      to: "deleted",
    });
  });

  test("hands back a file another session wrote since, and takes nothing out", () => {
    expect(deletion("active", 2, 3)).toEqual({
      kind: "hand_back",
      revision: 3,
    });
    expect(deletion("active", null, 1)).toEqual({
      kind: "hand_back",
      revision: 1,
    });
  });

  test("leaves a file with no row, a held file and a deleted file as they are", () => {
    expect(deletion("absent", 1, 1)).toEqual({ kind: "unchanged" });
    expect(deletion("quarantined", 1, 1)).toEqual({ kind: "unchanged" });
    expect(deletion("deleted", 1, 1)).toEqual({ kind: "unchanged" });
    expect(
      memoryHarvestDeletion({
        state: "active",
        exists: false,
        handed: true,
        baseRevision: 1,
        currentRevision: 1,
      }),
    ).toEqual({ kind: "unchanged" });
  });

  test("leaves a file the session was never handed, whatever its revision", () => {
    for (const current of [1, 2]) {
      expect(deletion("active", 1, current, false)).toEqual({
        kind: "unchanged",
      });
    }
  });
});

describe("when a file is lined up against the folder's", () => {
  const needs = (
    over: Partial<Parameters<typeof memoryFileNeedsLineUp>[0]> = {},
  ) =>
    memoryFileNeedsLineUp({
      path: "notes.md",
      state: "active",
      verdict: { kind: "clean" },
      baseRevision: 1,
      currentRevision: 2,
      ...over,
    });

  test("another session wrote the active file since the session's copy", () => {
    expect(needs()).toBe(true);
    expect(needs({ baseRevision: null })).toBe(true);
    expect(needs({ verdict: { kind: "quarantined", findings: ["x"] } })).toBe(
      true,
    );
  });

  test("not when the copy is the current revision or there is none", () => {
    expect(needs({ baseRevision: 2 })).toBe(false);
    expect(needs({ currentRevision: null })).toBe(false);
    expect(needs({ currentRevision: undefined })).toBe(false);
  });

  test("not for a body refused alone", () => {
    expect(needs({ verdict: { kind: "refused", reason: "secret" } })).toBe(
      false,
    );
  });

  test("a deleted topic file is written as the session left it; the index file is lined up all the same", () => {
    expect(needs({ state: "deleted" })).toBe(false);
    expect(needs({ state: "quarantined" })).toBe(false);
    expect(needs({ state: "deleted", path: "MEMORY.md" })).toBe(true);
  });
});

describe("lining a file up", () => {
  const lineUp = (over: Partial<Parameters<typeof lineUpMemoryFile>[0]> = {}) =>
    lineUpMemoryFile({
      path: "notes.md",
      mine: "- a\n- mine\n",
      verdict: { kind: "clean" },
      current: "- a\n- theirs\n",
      base: { body: "- a\n", erased: false },
      active: true,
      merge: mergeMemoryLines,
      ...over,
    });

  test("keeps both sessions' lines and checks the merged body again", () => {
    expect(lineUp()).toEqual({
      body: "- a\n- theirs\n- mine\n",
      verdict: { kind: "clean" },
      unmerged: [],
      merged: true,
      apart: false,
    });
    const long = "x".repeat(MEMORY_BODY_MAX_BYTES);
    expect(lineUp({ current: `- a\n- ${long}\n` })).toMatchObject({
      verdict: { kind: "refused", reason: "size" },
      merged: true,
    });
  });

  test("a base whose text was erased is nothing to line up against: an active file is held apart", () => {
    const never = () => {
      throw new Error("merged");
    };
    const held = lineUp({
      base: { body: "- a\n", erased: true },
      verdict: { kind: "quarantined", findings: ["x"] },
      merge: never,
    });
    expect(held).toEqual({
      body: "- a\n- mine\n",
      verdict: { kind: "quarantined", findings: ["x"] },
      unmerged: [],
      merged: false,
      apart: true,
    });
  });

  test("two files changed too much are held apart when active, and written as left when deleted", () => {
    const none = () => null;
    expect(lineUp({ merge: none }).apart).toBe(true);
    expect(lineUp({ merge: none, active: false })).toEqual({
      body: "- a\n- mine\n",
      verdict: { kind: "clean" },
      unmerged: [],
      merged: false,
      apart: false,
    });
  });

  test("a missing base revision is lined up against an empty one", () => {
    const seen: string[] = [];
    lineUp({
      base: null,
      merge: (input) => {
        seen.push(input.base);
        return { body: input.mine, unmerged: [] };
      },
    });
    expect(seen).toEqual([""]);
  });
});

describe("writing a checked body", () => {
  test("the same body the active file has is not written again, unless it is held apart", () => {
    expect(
      memoryHarvestWrite({
        state: "active",
        verdict: "clean",
        apart: false,
        sameBody: true,
      }),
    ).toBe(null);
    expect(
      memoryHarvestWrite({
        state: "active",
        verdict: "clean",
        apart: true,
        sameBody: true,
      }),
    ).toEqual({ clean: false, to: "active", written: false });
  });

  test("a clean body becomes the current revision from any state", () => {
    for (const state of [
      "absent",
      "active",
      "quarantined",
      "deleted",
    ] as const) {
      expect(
        memoryHarvestWrite({
          state,
          verdict: "clean",
          apart: false,
          sameBody: false,
        }),
      ).toEqual({ clean: true, to: "active", written: true });
    }
  });

  test("a held body is kept beside the file, which keeps its state", () => {
    expect(
      memoryHarvestWrite({
        state: "absent",
        verdict: "quarantined",
        apart: false,
        sameBody: false,
      }),
    ).toEqual({ clean: false, to: "quarantined", written: false });
    expect(
      memoryHarvestWrite({
        state: "deleted",
        verdict: "quarantined",
        apart: false,
        sameBody: false,
      }),
    ).toEqual({ clean: false, to: "deleted", written: false });
  });
});

describe("the answer kept for a request sent again", () => {
  test("keeps the revision and, of a file held apart, both revisions", () => {
    expect(
      storedMemoryHarvestAnswer(
        { path: "n.md", outcome: "accepted", revision: 4, body: null },
        "doc-1",
      ),
    ).toEqual({ outcome: "accepted", documentId: "doc-1", revision: 4 });
    expect(
      storedMemoryHarvestAnswer(
        { path: "n.md", outcome: "quarantined", revision: 2 },
        "doc-1",
      ),
    ).toEqual({ outcome: "quarantined", revision: 2 });
    expect(
      storedMemoryHarvestAnswer(
        {
          path: "n.md",
          outcome: "refused",
          reason: "size",
          merged: true,
          held: 5,
          current: { revision: 4, body: "- theirs\n" },
        },
        "doc-1",
      ),
    ).toEqual({
      outcome: "refused",
      reason: "size",
      merged: true,
      apart: { documentId: "doc-1", held: 5, current: 4 },
    });
  });

  test("keeps no line of the file", () => {
    expect(
      storedMemoryHarvestAnswer(
        { path: "n.md", outcome: "refused", reason: "secret" },
        undefined,
      ),
    ).toEqual({ outcome: "refused", reason: "secret" });
    expect(
      storedMemoryHarvestAnswer(
        { path: "n.md", outcome: "deleted" },
        undefined,
      ),
    ).toEqual({ outcome: "deleted" });
    expect(
      storedMemoryHarvestAnswer(
        { path: "n.md", outcome: "unchanged" },
        undefined,
      ),
    ).toEqual({ outcome: "unchanged" });
  });
});
