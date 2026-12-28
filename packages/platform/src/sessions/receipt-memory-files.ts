import type { ReceiptOperation, ReceiptRead } from "@werft-ai/contracts";

/** The receipts of one file of an agent's memory, which name its folder too. */
export const MEMORY_FILE_OPERATIONS = [
  "revert_memory_file",
  "purge_memory_file",
  "release_memory_file",
  "move_memory_file",
  "move_memory_file_back",
  "edit_memory_file",
  "delete_memory_file_lines",
  "erase_memory_revision",
  "delete_memory_again",
] as const satisfies readonly ReceiptOperation[];

const OPERATIONS: ReadonlySet<string> = new Set(MEMORY_FILE_OPERATIONS);

/**
 * The `result` fields that tell a file from another or how it is, for who
 * reads the file alone. No audit export has them: it has no one reader.
 */
export const MEMORY_FILE_FIELDS = [
  "document_id",
  "revision",
  "reverted_to",
  "up_to_revision",
  "parts",
  "from_folder_id",
  "folder_id",
  "folder",
  "told_channels",
  "posting_off_channels",
  // For nobody: the text it is of may be from before the file came to where
  // its reader reads it.
  "body_sha256",
] as const;

type Result = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" ? value : null);

/** The folders a file was moved between, null for none; empty for no move. */
const foldersIn = (result: Result) =>
  [result.from_folder_id, result.folder_id]
    .filter((id) => id !== undefined)
    .map(text);

/** The file and the folders a receipt names; null for a receipt of no file. */
export function memoryFileIn(
  receipt: ReceiptRead,
): { documentId: string | null; folderIds: (string | null)[] } | null {
  const { operation, result } = receipt;
  if (!OPERATIONS.has(operation)) return null;
  const named = (result ?? {}) as Result;
  return {
    documentId: text(named.document_id),
    folderIds: foldersIn(named),
  };
}

/** The receipt with what its reader may be told of the file and the folders. */
export function withMemoryFileShown(
  receipt: ReceiptRead,
  shown: { file: boolean; folderIds: ReadonlySet<string | null> },
): ReceiptRead {
  const { result } = receipt;
  if (typeof result !== "object" || result === null) return receipt;
  const kept: Result = { ...result };
  const drop = (...fields: (typeof MEMORY_FILE_FIELDS)[number][]) => {
    for (const field of fields) delete kept[field];
  };
  const unseen = (id: unknown) =>
    text(id) !== null && !shown.folderIds.has(id as string);
  drop("body_sha256");
  if (!shown.file) drop(...MEMORY_FILE_FIELDS);
  if (foldersIn(kept).some((id) => !shown.folderIds.has(id))) {
    drop("told_channels", "posting_off_channels");
  }
  if (unseen(kept.from_folder_id)) drop("from_folder_id");
  if (unseen(kept.folder_id)) drop("folder_id", "folder");
  return { ...receipt, result: kept };
}
