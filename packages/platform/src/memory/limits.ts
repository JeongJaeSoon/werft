import {
  MEMORY_FOLDER_MAX_BYTES,
  MEMORY_FOLDER_MAX_FILES,
} from "@werft-ai/contracts";
import type { MemoryFileState } from "./document-machine.ts";

export { MEMORY_FOLDER_MAX_BYTES, MEMORY_FOLDER_MAX_FILES };
export const MEMORY_VARIABLE_MIN_LENGTH = 8;
/** The folder's index file, merged line by line when two sessions change it. */
export const MEMORY_INDEX_PATH = "MEMORY.md";

type FolderFile = { state: MemoryFileState; bytes: number | null };

/**
 * What making `file` current with a body of `bytes` would leave the folder
 * too full in: its file count or its bytes; null when it fits. Only active
 * files are mounted, so only they count.
 */
export function memoryFolderFull(
  folder: readonly FolderFile[],
  file: FolderFile | undefined,
  bytes: number,
): "file_count" | "folder_size" | null {
  const active = folder.filter((one) => one.state === "active");
  const wasActive = file?.state === "active";
  if (!wasActive && active.length + 1 > MEMORY_FOLDER_MAX_FILES) {
    return "file_count";
  }
  const total = active.reduce((sum, one) => sum + (one.bytes ?? 0), 0);
  const after = total - (wasActive ? (file?.bytes ?? 0) : 0) + bytes;
  return after > MEMORY_FOLDER_MAX_BYTES ? "folder_size" : null;
}
