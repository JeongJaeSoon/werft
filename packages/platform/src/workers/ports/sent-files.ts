import {
  type AttemptId,
  type SentFileKept,
  type SentFilesRequest,
  type SentFilesResponse,
  type SessionId,
  TURN_FILE_MAX_BYTES,
} from "@werft-ai/contracts";
import type {
  CheckpointObjectStore,
  StoredOutput,
} from "@werft-ai/runtime-core";
import {
  HANDED_FILES_OBJECT_DIRECTORY,
  sessionObjectPrefix,
} from "../../checkpoints/index.ts";
import type { SessionOutputSource } from "../../sessions/index.ts";

/** A turn as the attempt that ran it names it. */
export type SentFilesTurn = {
  sessionId: SessionId;
  attemptId: AttemptId;
  turn: number;
};

/** The files a completed turn's agent picked to go out under its answer. */
export interface WorkerSentFiles {
  /**
   * Those its worker has yet to check, each at a copy the session keeps of
   * what the turn's own checkpoint holds. A picked file that checkpoint does
   * not hold stays in the session, and is not among them. Of a turn that ended
   * without a checkpoint all are `unsaved`, for its worker to store.
   */
  toCheck(turn: SentFilesTurn): Promise<SentFilesResponse>;
  /** The `unsaved` ones its worker stored, now for it to check. */
  saved(
    turn: SentFilesTurn,
    saved: NonNullable<SentFilesRequest["saved"]>,
  ): Promise<SentFilesResponse["files"]>;
  /** What the worker made of each. A file's first answer stands. */
  checked(
    turn: SentFilesTurn,
    found: NonNullable<SentFilesRequest["found"]>,
  ): Promise<void>;
}

export interface WorkerSentFilesStore {
  /**
   * The files nobody looked at yet, once the attempt completed the turn, and
   * the revision its checkpoint committed; null when it committed none.
   */
  unchecked(turn: SentFilesTurn): Promise<{
    files: { id: string; path: string }[];
    revision: number | null;
  }>;
  /** Keeps where each file is, or why it stays in the session. */
  located(
    turn: SentFilesTurn,
    files: readonly { id: string; at: StoredOutput | SentFileKept }[],
  ): Promise<void>;
  checked: WorkerSentFiles["checked"];
}

export function createWorkerSentFiles(deps: {
  store: WorkerSentFilesStore;
  outputs: Pick<SessionOutputSource, "readOutputs">;
  objects: Pick<CheckpointObjectStore, "head" | "putImmutable" | "stream">;
}): WorkerSentFiles {
  const keyOf = ({ sessionId }: SentFilesTurn, id: string) =>
    `${sessionObjectPrefix(sessionId)}${HANDED_FILES_OBJECT_DIRECTORY}/${id}`;

  /** The file as the session keeps it, whatever becomes of its checkpoint. */
  async function kept(
    turn: SentFilesTurn,
    id: string,
    output: StoredOutput,
  ): Promise<StoredOutput> {
    const { bytes, sha256, version: from, ...rest } = output;
    const key = keyOf(turn, id);
    const put = await deps.objects.putImmutable(key, {
      bytes,
      sha256,
      async *open() {
        const body = await deps.objects.stream(output.key, from);
        if (body === undefined) throw new Error("an output is not in store");
        yield* body;
      },
    });
    if (put.outcome === "conflict") {
      throw new Error("another file is stored as one handed over");
    }
    const { version } = put;
    return { ...rest, bytes, sha256, key, ...(version && { version }) };
  }

  type Located = {
    id: string;
    path: string;
    at: StoredOutput | SentFileKept;
  };
  /** Keeps where they are, and gives those there is something to check of. */
  async function located(
    turn: SentFilesTurn,
    files: readonly Located[],
  ): Promise<SentFilesResponse["files"]> {
    await deps.store.located(turn, files);
    return files.flatMap(({ id, path, at }) =>
      typeof at === "string"
        ? []
        : [{ id, path, key: at.key, sha256: at.sha256 }],
    );
  }

  return {
    async toCheck(turn) {
      const { files, revision } = await deps.store.unchecked(turn);
      if (files.length === 0) return { files: [] };
      const takes_why = true as const;
      if (revision === null) {
        const unsaved = files.map((file) => ({
          ...file,
          key: keyOf(turn, file.id),
        }));
        return { files: [], unsaved, takes_why };
      }
      const listed = await deps.outputs.readOutputs(turn.sessionId);
      // Another turn's `out/`, or none that can be read, tells nothing of
      // what this one's agent saw there.
      const outputs =
        listed.status === "ready" && listed.revision === revision
          ? new Map(listed.outputs.map((output) => [output.path, output]))
          : null;
      const all: Located[] = [];
      for (const { id, path } of files) {
        const output = outputs?.get(path);
        const at =
          outputs === null
            ? "unchecked"
            : output === undefined || "expired" in output
              ? "missing"
              : "omitted" in output
                ? "too_large"
                : await kept(turn, id, output);
        all.push({ id, path, at });
      }
      return { files: await located(turn, all), takes_why };
    },

    async saved(turn, saved) {
      const { files } = await deps.store.unchecked(turn);
      const said = new Map(saved.map((one) => [one.id, one]));
      const all: Located[] = [];
      for (const { id, path } of files) {
        const one = said.get(id);
        if (one === undefined) continue;
        if ("left_out" in one) {
          all.push({ id, path, at: one.left_out });
          continue;
        }
        const key = keyOf(turn, id);
        const { sha256 } = one;
        const head = await deps.objects.head(key);
        if (head === undefined || (head.sha256 ?? sha256) !== sha256) {
          all.push({ id, path, at: "unchecked" });
          continue;
        }
        const { bytes, version } = head;
        all.push({
          id,
          path,
          at:
            bytes > TURN_FILE_MAX_BYTES
              ? "too_large"
              : { path, key, sha256, bytes, ...(version && { version }) },
        });
      }
      return located(turn, all);
    },
    checked: deps.store.checked,
  };
}
