import type {
  AttemptId,
  SentFileFound,
  SentFileKept,
  SentFilesResponse,
  SessionId,
} from "@werft-ai/contracts";
import type { StoredOutput } from "@werft-ai/runtime-core";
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
   * Those its worker has yet to check, each at the object the turn's own
   * checkpoint keeps. A picked file that checkpoint does not hold stays in the
   * session, and is not among them.
   */
  toCheck(turn: SentFilesTurn): Promise<SentFilesResponse["files"]>;
  /** What the worker made of each. A file's first answer stands. */
  checked(
    turn: SentFilesTurn,
    found: readonly { id: string; found: SentFileFound }[],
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
}): WorkerSentFiles {
  return {
    async toCheck(turn) {
      const { files, revision } = await deps.store.unchecked(turn);
      if (files.length === 0) return [];
      const listed = await deps.outputs.readOutputs(turn.sessionId);
      // Another turn's `out/`, or none that can be read, tells nothing of
      // what this one's agent saw there.
      const outputs =
        listed.status === "ready" && listed.revision === revision
          ? new Map(listed.outputs.map((output) => [output.path, output]))
          : null;
      const located = files.map(({ id, path }) => {
        const output = outputs?.get(path);
        const at: StoredOutput | SentFileKept =
          outputs === null
            ? "unchecked"
            : output === undefined
              ? "missing"
              : "omitted" in output
                ? "too_large"
                : output;
        return { id, path, at };
      });
      await deps.store.located(turn, located);
      return located.flatMap(({ id, path, at }) =>
        typeof at === "string"
          ? []
          : [{ id, path, key: at.key, sha256: at.sha256 }],
      );
    },
    checked: deps.store.checked,
  };
}
