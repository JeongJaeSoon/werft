import type {
  SessionFileAnswer,
  SessionId,
  TurnFile,
} from "@werft-ai/contracts";

/** The files people attached to the messages a session's turns take. */
export interface WorkerSessionFiles {
  /** Those of the session's messages up to `turn`; its own are marked. */
  upToTurn(sessionId: SessionId, turn: number): Promise<TurnFile[]>;
  /**
   * The sha256 of each file the session, or one its workspace came from, was
   * handed from an earlier thread that was deleted since.
   */
  erased(sessionId: SessionId): Promise<string[]>;
  /**
   * Keeps the digest of each stored file that has none kept yet, once a
   * message it is attached to asks for a turn: a worker that has the file may
   * copy it without asking for it again. Fails while one cannot be read; after
   * a few tries it keeps that instead, and the turn goes out.
   */
  noteStored(sessionId: SessionId): Promise<void>;
  /**
   * Has the session's object store hold the file's bytes and says where, or
   * why there are none to read. Asked again, it answers from what is stored.
   */
  store(sessionId: SessionId, fileId: string): Promise<SessionFileAnswer>;
  /**
   * The same of a file of the session's thread, which the running turn makes
   * the session's; `deleted` for one the thread does not have to open.
   */
  open(
    call: { sessionId: SessionId; attemptId: string },
    fileId: string,
  ): Promise<SessionFileAnswer>;
}
