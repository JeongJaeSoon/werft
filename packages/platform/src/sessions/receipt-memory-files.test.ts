import { expect, test } from "bun:test";
import type { ReceiptRead } from "@werft-ai/contracts";
import { memoryFileIn, withMemoryFileShown } from "./receipt-memory-files.ts";

const receipt = (operation: string, result: object | null): ReceiptRead => ({
  id: "4d6d1a3e-1f1c-4c3a-9f3e-2b1c1d1e1f10",
  operation,
  target_ref: {
    resource: { kind: "agent", id: "a" },
    workspace_id: "019a0000-0000-7000-8000-0000000000a1",
  },
  status: "succeeded",
  result,
  error: null,
  created_at: "2026-12-28T00:00:00.000Z",
  updated_at: "2026-12-28T00:00:00.000Z",
});
const moved = receipt("move_memory_file", {
  document_id: "file",
  revision: 3,
  from_folder_id: "from",
  folder_id: "to",
  folder: "team",
});
const shownOf = (
  of: ReceiptRead,
  file: boolean,
  ...folders: (string | null)[]
) => withMemoryFileShown(of, { file, folderIds: new Set(folders) }).result;

test("a receipt of a memory file names the file, and each folder, to who reads that one", () => {
  expect(memoryFileIn(moved)).toEqual({
    documentId: "file",
    folderIds: ["from", "to"],
  });
  expect(shownOf(moved, true, "from", "to")).toEqual(moved.result);
  expect(shownOf(moved, true, "to")).toEqual({
    document_id: "file",
    revision: 3,
    folder_id: "to",
    folder: "team",
  });
  expect(shownOf(moved, true, "from")).toEqual({
    document_id: "file",
    revision: 3,
    from_folder_id: "from",
  });
  expect(shownOf(moved, false, "from", "to")).toEqual({});
});

test("whether channels were told of a move is said to who reads both of its folders", () => {
  const counted = { told_channels: 0, posting_off_channels: 1 };
  const told = receipt("move_memory_file", {
    ...(moved.result as object),
    ...counted,
  });
  expect(shownOf(told, true, "from", "to")).toEqual(told.result);
  for (const folder of ["from", "to"]) {
    expect(shownOf(told, true, folder)).toEqual(shownOf(moved, true, folder));
  }
  expect(shownOf(told, false, "from", "to")).toEqual({});
});

test("a move out of no folder, or back to none, says it alike to who is not sure to know of the channels, whether there were any", () => {
  for (const none of ["from_folder_id", "folder_id"]) {
    const quiet = receipt("move_memory_file_back", {
      ...(moved.result as object),
      [none]: null,
    });
    const told = receipt("move_memory_file_back", {
      ...(quiet.result as object),
      told_channels: 1,
      posting_off_channels: 0,
    });
    expect(memoryFileIn(told)?.folderIds).toContain(null);
    expect(shownOf(told, true, "from", "to")).toEqual(quiet.result);
    expect(shownOf(told, true, "from", "to", null)).toEqual(told.result);
  }
  expect(memoryFileIn(receipt("edit_memory_file", {}))?.folderIds).toEqual([]);
});

test("the hash of a file's text is told to nobody, and what is not of the file to all", () => {
  const again = receipt("delete_memory_again", {
    document_id: "file",
    up_to_revision: 2,
    body_sha256: "0",
    deletion: "file_purged",
  });
  expect(shownOf(again, true)).toEqual({
    document_id: "file",
    up_to_revision: 2,
    deletion: "file_purged",
  });
  expect(shownOf(again, false)).toEqual({ deletion: "file_purged" });
  expect(shownOf(receipt("purge_memory_file", null), false)).toBeNull();
  expect(
    memoryFileIn(receipt("update_agent", { document_id: "x" })),
  ).toBeNull();
});
