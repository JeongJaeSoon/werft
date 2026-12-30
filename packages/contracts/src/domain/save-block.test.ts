import { expect, test } from "bun:test";
import {
  SAVE_BLOCK_KINDS,
  saveBlockLine,
  saveBlockOf,
  saveCauseSchema,
} from "./save-block.ts";

const unknown = { kind: "unknown", path: null } as const;

test.each([
  ["workspace_too_large", null, { kind: "too_large", path: null }],
  // The cause is that of an earlier publish_failed.
  [
    "background_writer",
    { kind: "storage" },
    { kind: "program_running", path: null },
  ],
  [
    "publish_failed",
    { kind: "submodule_changed", path: "vendor/lib" },
    { kind: "submodule_changed", path: "vendor/lib" },
  ],
  ["publish_failed", { kind: "storage" }, { kind: "storage", path: null }],
  // An older worker, a newer one, and a row that is not what was written.
  ["publish_failed", null, unknown],
  ["publish_failed", { kind: "a_later_kind", path: "a.txt" }, unknown],
  ["publish_failed", "storage", unknown],
  [
    "publish_failed",
    { kind: "file_type", path: "a`b\n" },
    { kind: "file_type", path: null },
  ],
  ["mirror_error", { kind: "storage" }, null],
  ["transcript_too_large", null, null],
  [null, { kind: "storage" }, null],
] as const)(
  "%s with the cause %p is told of as %p",
  (reason, cause, expected) => {
    expect(saveBlockOf(reason, cause)).toEqual(expected);
  },
);

test("a worker names a cause its server does not know, and no name that would break out of its line", () => {
  expect(saveCauseSchema.safeParse({ kind: "a_later_kind" }).success).toBe(
    true,
  );
  for (const path of ["a`b", "a\nb", ""]) {
    expect(saveCauseSchema.safeParse({ kind: "file_type", path }).success).toBe(
      false,
    );
  }
});

test("the agent is told of every cause but those it can do nothing about", () => {
  expect(
    SAVE_BLOCK_KINDS.filter(
      (kind) => saveBlockLine({ kind, path: null }) === null,
    ),
  ).toEqual([
    "submodule_remote_silent",
    "submodule_remote_barred",
    "repository_unreachable",
    "storage",
    "unknown",
  ]);
  expect(
    saveBlockLine({ kind: "submodule_unpushed", path: "vendor/lib" }),
  ).toStartWith(
    'The last work in this session could not be saved, because the submodule "vendor/lib" has commits or stashes that its remote does not have.',
  );
  for (const kind of SAVE_BLOCK_KINDS) {
    expect(saveBlockLine({ kind, path: "a" }) ?? "").not.toMatch(
      /permission|access|allowed|authori[sz]/i,
    );
  }
});
