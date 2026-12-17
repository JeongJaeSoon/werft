import { expect, test } from "bun:test";
import { readCheckpointSizeRefusal } from "./checkpoint-limits.ts";
import { transcriptSizeProblem } from "./checkpoint-manifest.ts";

test("reads the transcript check's own details back", () => {
  const limits = { partBytes: 10, totalBytes: 15 };
  const total = transcriptSizeProblem(
    [
      { bytes: 9, key: "a" },
      { bytes: 8, key: "b" },
    ],
    limits,
  );
  const part = transcriptSizeProblem([{ bytes: 11, key: "a b" }], limits);
  expect(readCheckpointSizeRefusal(total?.detail ?? "")).toEqual({
    kind: "transcript",
    value: 17,
    allowed: 15,
  });
  expect(readCheckpointSizeRefusal(part?.detail ?? "")).toEqual({
    kind: "transcript_part",
    value: 11,
    allowed: 10,
  });
});

test.each([
  [
    "the checkpoint would pin 22 bytes of the workspace, over the 20 one checkpoint may",
    { kind: "workspace", value: 22, allowed: 20 },
  ],
  [
    "the untracked files are over the 8 bytes this checkpoint has left",
    { kind: "workspace", allowed: 8 },
  ],
  [
    "the workspace bundle is over the 10 bytes the control plane verifies",
    { kind: "bundle", allowed: 10 },
  ],
  [
    "12000 untracked files, over the 10000 a checkpoint carries",
    { kind: "untracked_files", value: 12000, allowed: 10000 },
  ],
  [
    "more untracked files than the 10000 a checkpoint carries",
    { kind: "untracked_files", allowed: 10000 },
  ],
  [
    "data/a is 9 bytes.bin is 600 bytes, over the 512 a checkpoint restores",
    { kind: "file", value: 600, allowed: 512 },
  ],
  [
    "the tracked changes are over the 512 bytes a checkpoint stages",
    { kind: "tracked_changes", allowed: 512 },
  ],
] as const)("%s", (detail, read) => {
  expect(readCheckpointSizeRefusal(detail)).toEqual(read);
});

test("a detail of another shape is not read, so the notice says what it said before", () => {
  for (const detail of [
    "an untracked file's name is not valid UTF-8",
    "the checkpoint would pin many bytes of the workspace",
    "workspace: 12000 untracked files, over the 10000",
  ]) {
    expect(readCheckpointSizeRefusal(detail)).toBeUndefined();
  }
});
