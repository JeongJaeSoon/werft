import type {
  AttemptId,
  SentFileFound,
  SentFilesResponse,
  SessionId,
} from "@werft-ai/contracts";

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
