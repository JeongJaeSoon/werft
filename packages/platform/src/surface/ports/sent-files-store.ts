import type {
  SentFileKept,
  SentFileState,
  SessionId,
  UncheckedWhy,
} from "@werft-ai/contracts";
import type { SurfaceOutboxRow } from "../../ports/surface-outbox-store.ts";
import type { SurfaceToldPlace } from "./told-place.ts";

/** A turn whose agent picked files to go under its answer. */
export type SentFilesOf = { sessionId: SessionId; turn: number };

export type SentFile = {
  id: string;
  path: string;
  state: SentFileState;
  kept: SentFileKept | null;
  /** Of an `unchecked` one; null where its worker did not say. */
  uncheckedWhy: UncheckedWhy | null;
  /** The copy the turn's checkpoint keeps; null until it is known. */
  object: { key: string; version: string | null; sha256: string } | null;
  /** The surface's own id of its copy, nobody's to see yet. */
  uploadId: string | null;
};

/**
 * What holds a turn's files back wherever its answer went. `stopped`: an
 * emergency stop since they were picked, ended or not. `gone`: their session is
 * hidden or their agent deleted.
 */
export type SentFilesHeld = "stopped" | "gone";

/** One turn's files, all of them, claimed to be brought a step further. */
export type SentFilesDue = SentFilesOf & {
  files: SentFile[];
  held: SentFilesHeld | null;
  /** `ended`: some other way than with an answer. */
  turnState: "running" | "completed" | "ended";
  endedForMs: number;
  /** The tries that failed in a row before this one. */
  tries: number;
  /** The link the agent was asked through as it picked them. */
  linkId: string;
  /** The turn's answer as the outbox has it; null while it has none. */
  answer:
    | (SurfaceOutboxRow & {
        id: string;
        status: string;
        told: SurfaceToldPlace | null;
        /** Whether its thread would take the answer still, were it to go now. */
        stands: boolean;
      })
    | null;
  /** The row that shows the files, once one is queued. */
  post: { status: string; errorCode: string | null } | null;
};

export type SentFileChange =
  | { id: string; kept: SentFileKept }
  | { id: string; uploadId: string }
  | { id: string; posted: true };

/** Steps from an answer that went out to its files under it. */
export interface SentFilesStore {
  /**
   * Takes turns whose time to look has come, each for `leaseMs`; what is not
   * put off or over by then is taken again.
   */
  claim(input: { limit: number; leaseMs: number }): Promise<SentFilesDue[]>;
  /** What holds a claimed turn's files back by now. */
  held(
    of: Pick<SentFilesDue, "linkId" | "sessionId" | "turn">,
  ): Promise<SentFilesHeld | null>;
  change(of: SentFilesOf, changes: readonly SentFileChange[]): Promise<void>;
  /** Looks again after `inMs`; `failed` counts a try that did not work. */
  putOff(of: SentFilesOf, inMs: number, failed: boolean): Promise<void>;
  /** Nothing of the turn's files is left to do. */
  over(of: SentFilesOf): Promise<void>;
}

/** The dedupe key of the post that shows a turn's files, once a link. */
export const sentFilesPostKey = (linkId: string, turn: number) =>
  `files:${linkId}:${turn}`;
/** And of the line on those it does not show. */
export const sentFilesNoticeKey = (linkId: string, turn: number) =>
  `files_unsent:${linkId}:${turn}`;
/** Whether the key is one of the two, of the link. */
export const isSentFilesKey = (linkId: string, key: string) =>
  key.startsWith(`files:${linkId}:`) ||
  key.startsWith(`files_unsent:${linkId}:`);
