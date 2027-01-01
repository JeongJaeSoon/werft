import type { UploadsPurge } from "../../checkpoints/index.ts";

/** The person whose upload it is, in the workspace they made it in. */
export type MessageFileOwner = { workspaceId: string; userId: string };

export type NewMessageFile = MessageFileOwner & {
  id: string;
  name: string;
  bytes: number;
  sha256: string;
  /**
   * Where it is until its session has a copy, for one an earlier thread handed
   * over; null for an upload.
   */
  from?: HandedFile["object"] | null;
  /** The earlier threads it is from; none for a file of the person's own. */
  fromSessionIds?: string[];
};

/** A file of a message one of the session's turns took. */
export type StoredMessageFile = Omit<NewMessageFile, "userId"> & {
  /** The session has its own copy. */
  stored: boolean;
  /** The turn that took the message. */
  turn: number;
};

/** The files people upload in the console to go with their messages. */
export interface MessageFileStore {
  /** Before its object is written, so that a stored one always has a row. */
  add(file: NewMessageFile): Promise<void>;
  /**
   * The names of the owner's own files, in the order asked, those a message
   * took included; null when one is not theirs.
   */
  namesOf(
    owner: MessageFileOwner,
    ids: readonly string[],
  ): Promise<string[] | null>;
  /** The owner's own files of `ids`, in that order, with the session each is in. */
  ofOwner(
    owner: MessageFileOwner,
    ids: readonly string[],
  ): Promise<
    (Omit<StoredMessageFile, "turn"> & { sessionId: string | null })[]
  >;
  /** Null for a file no message of the session brought. */
  ofSession(
    sessionId: string,
    fileId: string,
  ): Promise<StoredMessageFile | null>;
  markStored(fileId: string): Promise<void>;
  /**
   * Forgets those no message took in `UPLOAD_KEPT_HOURS`, and those whose DM
   * message or session was deleted, or with `deletedOnly` these alone; how
   * many.
   */
  dropUnheld(options: UploadsPurge): Promise<number>;
  /**
   * Of these, the ones whose upload is the only copy there is; with
   * `deletedOnly`, every one still kept a row of.
   */
  waiting(
    ids: readonly string[],
    options?: Pick<UploadsPurge, "deletedOnly">,
  ): Promise<ReadonlySet<string>>;
}

/** A file an agent handed over with its answer, as its session keeps it. */
export type HandedFile = {
  turn: number;
  path: string;
  bytes: number;
  object: { key: string; version: string | null };
};

export interface HandedFileReader {
  /** Null unless the session's agent handed it over and it is kept. */
  handed(sessionId: string, fileId: string): Promise<HandedFile | null>;
}
