import type { SessionId } from "@werft-ai/contracts";

/** The thread a session answers in, as its agent's app reads it. */
export type SessionThread = {
  workspaceId: string;
  agentId: string;
  teamId: string;
  channelId: string;
  threadTs: string;
  /** A one-to-one DM, which nobody else can share. */
  dm: boolean;
  /** The turn that runs now; null between turns. */
  turn: number | null;
};

/** A file of a post in the thread whose writer the agent may hear. */
export type ThreadFile = {
  id: string;
  name: string | null;
  post: { ts: string; slackUserId: string };
};

export interface ThreadFileReader {
  /**
   * The thread's files as they are now, oldest first. `closed` counts those
   * nobody's session opens: their writer is a guest, of another organization
   * or not known, or the post has more than one message brings. `more`: the
   * thread goes on past what was read. Null when it could not be read.
   */
  read(thread: SessionThread): Promise<{
    files: ThreadFile[];
    closed: number;
    more: boolean;
  } | null>;
}

export interface ThreadFileStore {
  /**
   * The thread, for an attempt whose worker lays out a file its agent opens;
   * null without one, and where the app may not read files.
   */
  threadOf(call: {
    sessionId: string;
    attemptId: string;
  }): Promise<SessionThread | null>;
  /**
   * Makes the file the session's from the running turn on; false when its post
   * was deleted.
   */
  open(
    sessionId: string,
    thread: SessionThread & { turn: number },
    file: ThreadFile,
  ): Promise<boolean>;
}

/**
 * Opens a file of the session's thread for its agent: the running turn's
 * session has it from here on. The thread is read and the file's writer judged
 * anew. `none` for no file of it to open, null when Slack did not say.
 */
export async function openThreadFile(
  deps: { reader: ThreadFileReader; store: ThreadFileStore },
  call: { sessionId: SessionId; attemptId: string },
  fileId: string,
): Promise<ThreadFile | "none" | null> {
  const thread = await deps.store.threadOf(call);
  if (thread === null || thread.turn === null) return "none";
  const read = await deps.reader.read(thread);
  if (read === null) return null;
  const file = read.files.find(({ id }) => id === fileId);
  const at = { ...thread, turn: thread.turn };
  return file !== undefined && (await deps.store.open(call.sessionId, at, file))
    ? file
    : "none";
}
