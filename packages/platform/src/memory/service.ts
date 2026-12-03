import { maskSecrets } from "../text-checks.ts";
import { checkMemoryFile } from "./harvest-checks.ts";
import type {
  CheckedMemoryFile,
  MemoryActionResult,
  MemoryFileAction,
  MemoryStore,
  MemoryTurnRef,
} from "./ports/memory-store.ts";

export type MemoryHandedFile = Omit<CheckedMemoryFile, "verdict">;

export function createMemoryService(store: MemoryStore) {
  /**
   * A revision a person brings back passes the content checks again: the
   * secret shapes may have grown since it was written. A held one may still
   * hold its instruction pattern; that is what the person read and let in.
   */
  async function recheck(
    input: MemoryFileAction & { revision: number },
    allowHeld: boolean,
  ): Promise<MemoryActionResult | null> {
    const read = await store.revision(
      input.workspaceId,
      input.agentId,
      input.documentId,
      input.revision,
    );
    if (read === null) return { outcome: "not_found" };
    const verdict = checkMemoryFile({
      path: read.path,
      body: read.body,
      variableValues: [],
    });
    if (verdict.kind === "refused") {
      return { outcome: "refused", reason: verdict.reason };
    }
    if (verdict.kind === "quarantined" && !allowHeld) {
      return { outcome: "refused", reason: "not_clean" };
    }
    return null;
  }

  return {
    async folder(...args: Parameters<MemoryStore["folder"]>) {
      const files = await store.folder(...args);
      // Secret shapes found after a body was taken are masked on the way out.
      return files.map((file) => ({ ...file, body: maskSecrets(file.body) }));
    },

    async harvest(turn: MemoryTurnRef, files: readonly MemoryHandedFile[]) {
      const variableValues = await store.turnVariableValues(turn);
      const checked = files.map(
        (file): CheckedMemoryFile => ({
          ...file,
          verdict:
            file.body === null
              ? null
              : checkMemoryFile({
                  path: file.path,
                  body: file.body,
                  variableValues,
                }),
        }),
      );
      return store.harvest(turn, checked, variableValues);
    },

    recordMount: store.recordMount,

    async revertFile(input: MemoryFileAction & { revision: number }) {
      return (await recheck(input, false)) ?? store.revertFile(input);
    },

    async releaseFile(input: MemoryFileAction & { revision: number }) {
      return (await recheck(input, true)) ?? store.releaseFile(input);
    },

    purgeFile: (input: MemoryFileAction) => store.purgeFile(input),
  };
}

export type MemoryService = ReturnType<typeof createMemoryService>;
