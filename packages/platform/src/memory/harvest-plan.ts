import { MEMORY_TITLE_MAX_LENGTH } from "@werft-ai/contracts";
import { type MemoryFileState, memoryFileMove } from "./document-machine.ts";
import { checkMemoryFile, type MemoryFileVerdict } from "./harvest-checks.ts";
import type { mergeMemoryLines } from "./index-merge.ts";
import { MEMORY_INDEX_PATH } from "./limits.ts";
import type {
  MemoryHarvestFileResult,
  StoredMemoryHarvestAnswer,
} from "./ports/memory-store.ts";

/**
 * What a session's deletion of a file does. Only the revision the session's
 * copy came from is taken out: a file another session wrote since stays,
 * and the session is handed it back, since what it deleted is not what the
 * folder has now. Another file made since by the name is none of the
 * session's: it stays, and is handed out with the folder's next mount.
 */
export function memoryHarvestDeletion(input: {
  state: MemoryFileState;
  exists: boolean;
  /** Whether what the session deleted was a copy of this very file. */
  handed: boolean;
  baseRevision: number | null;
  currentRevision: number | null;
}):
  | { kind: "unchanged" }
  | { kind: "hand_back"; revision: number }
  | { kind: "delete"; to: Exclude<MemoryFileState, "absent"> } {
  const move = memoryFileMove(input.state, "harvest_delete");
  if (!input.exists || !input.handed || !("current" in move)) {
    return { kind: "unchanged" };
  }
  if (
    input.currentRevision !== null &&
    input.baseRevision !== input.currentRevision
  ) {
    return { kind: "hand_back", revision: input.currentRevision };
  }
  return { kind: "delete", to: move.to };
}

/**
 * The name a new file is kept under when another session's new file has its
 * own: `logs-2.md` beside `logs.md`, cut to what a path may be long.
 */
export function memoryPathBeside(path: string, number: number): string {
  const end = `-${number}.md`;
  const stem = [...path.slice(0, -".md".length)];
  while (stem.join("").length + end.length > MEMORY_TITLE_MAX_LENGTH) {
    stem.pop();
  }
  return `${stem.join("")}${end}`;
}

/**
 * Whether another session changed the file since this session's copy was
 * mounted, so that neither one's lines may be dropped for the other's. A
 * file another session deleted is written as this one left it.
 */
export function memoryFileNeedsLineUp(input: {
  path: string;
  state: MemoryFileState;
  verdict: MemoryFileVerdict;
  baseRevision: number | null;
  currentRevision: number | null | undefined;
}): boolean {
  return (
    input.verdict.kind !== "refused" &&
    input.currentRevision != null &&
    input.baseRevision !== input.currentRevision &&
    (input.path === MEMORY_INDEX_PATH || input.state === "active")
  );
}

/**
 * Lines the session's file up against the folder's, from the base its copy
 * came from, and checks the merged body again. When the two cannot be lined
 * up, or the base's text was erased, an active file is held apart: the
 * folder keeps `current`, and the session's body stays as it was. A deleted
 * file leaves nothing to keep in its place, so the body is written as is.
 */
export function lineUpMemoryFile(input: {
  path: string;
  mine: string;
  verdict: MemoryFileVerdict;
  current: string;
  base: { body: string; erased: boolean } | null;
  active: boolean;
  merge: typeof mergeMemoryLines;
}): {
  body: string;
  verdict: MemoryFileVerdict;
  unmerged: string[];
  merged: boolean;
  apart: boolean;
} {
  const both = input.base?.erased
    ? null
    : input.merge({
        current: input.current,
        base: input.base?.body ?? "",
        mine: input.mine,
      });
  if (both === null) {
    return {
      body: input.mine,
      verdict: input.verdict,
      unmerged: [],
      merged: false,
      apart: input.active,
    };
  }
  return {
    body: both.body,
    verdict: checkMemoryFile({ path: input.path, body: both.body }),
    unmerged: both.unmerged,
    merged: true,
    apart: false,
  };
}

/**
 * How a checked body is written, or null when it is not: the same body the
 * active file has already, or a move the file's state refuses. A body held
 * apart is written as one a person must let in.
 */
export function memoryHarvestWrite(input: {
  state: MemoryFileState;
  verdict: "clean" | "quarantined";
  apart: boolean;
  sameBody: boolean;
}): {
  clean: boolean;
  to: Exclude<MemoryFileState, "absent">;
  written: boolean;
} | null {
  if (!input.apart && input.state === "active" && input.sameBody) return null;
  const clean = input.verdict === "clean" && !input.apart;
  const move = memoryFileMove(
    input.state,
    clean ? "harvest_clean" : "harvest_quarantined",
  );
  if (!("current" in move)) return null;
  return { clean, to: move.to, written: move.current === "written" };
}

/** A file's answer as its request's row keeps it, for the request sent again. */
export function storedMemoryHarvestAnswer(
  result: MemoryHarvestFileResult,
  documentId: string | undefined,
  besideId?: string,
): StoredMemoryHarvestAnswer {
  if (result.outcome === "accepted" && documentId !== undefined) {
    return {
      outcome: "accepted",
      documentId,
      revision: result.revision,
      ...(result.beside !== undefined && besideId !== undefined
        ? {
            beside: { documentId: besideId, revision: result.beside.revision },
          }
        : {}),
    };
  }
  if (result.outcome === "quarantined") {
    return { outcome: "quarantined", revision: result.revision };
  }
  if (result.outcome === "refused") {
    return {
      outcome: "refused",
      reason: result.reason,
      ...(result.merged ? { merged: true as const } : {}),
      ...(result.held !== undefined &&
      result.current !== undefined &&
      documentId !== undefined
        ? {
            apart: {
              documentId,
              held: result.held,
              current: result.current.revision,
            },
          }
        : {}),
    };
  }
  return { outcome: result.outcome === "deleted" ? "deleted" : "unchanged" };
}
