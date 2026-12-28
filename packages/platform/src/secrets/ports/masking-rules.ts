import type {
  MaskingFileState,
  MaskingRepositoryRule,
  MaskingRuleFileIssue,
  MaskingRuleId,
  MaskingRuleInput,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";

/** A rule added on the settings screen. */
export type MaskingRuleRecord = {
  id: MaskingRuleId;
  name: string;
  regex: string;
  blocksPush: boolean;
  revision: number;
  updatedBy: { userId: string; displayName: string } | null;
  updatedAt: Date;
};

/** The company repository's rule file as the last read left it. */
export type MaskingRepositoryRecord = {
  id: number;
  /** The owning account's id: a transfer changes it, a rename does not. */
  ownerId: number;
  /** `owner/werft`. */
  fullName: string;
  branch: string;
  state: MaskingFileState;
  issues: MaskingRuleFileIssue[];
  checkedAt: Date;
  /** The last file that could be used, in use until another one can. */
  file: { text: string; commit: string; appliedAt: Date } | null;
};

export type MaskingRuleSet = {
  /** Moves with every change of either source. */
  revision: number;
  rules: MaskingRuleRecord[];
  repository: MaskingRepositoryRecord | null;
};

export type MaskingRuleChange = {
  principal: Principal;
  actorUserId: string;
  workspaceId: string;
  receiptId: string;
  /**
   * The set the change was judged beside. Written only while it is still the
   * one here, so two changes that fit alone never make a set that does not.
   */
  setRevision: number;
};

type Refused =
  | { outcome: "actor_inactive" }
  /** The set moved since it was read: judge the change again. */
  | { outcome: "set_changed" };

export type MaskingRuleWritten = Refused | { outcome: "name_taken" };

/** Whose rules a text is checked by: a workspace's, or a session's own one's. */
export type MaskingRuleSetOwner =
  | { workspaceId: string }
  | { sessionId: string };

export interface MaskingRuleStore {
  /**
   * The workspace and where its set stands now, asked for each text; null
   * where no rule was ever kept, or the session has no workspace.
   */
  revisionOf(
    owner: MaskingRuleSetOwner,
  ): Promise<{ workspaceId: string; revision: number } | null>;
  /** Both sources as of one moment: no rule is missing from each. */
  read(workspaceId: string): Promise<MaskingRuleSet>;
  add(
    change: MaskingRuleChange & { id: MaskingRuleId; rule: MaskingRuleInput },
  ): Promise<
    MaskingRuleWritten | { outcome: "saved"; rule: MaskingRuleRecord }
  >;
  update(
    change: MaskingRuleChange & {
      id: MaskingRuleId;
      ifMatch: number;
      rule: MaskingRuleInput;
    },
  ): Promise<
    | MaskingRuleWritten
    | { outcome: "not_found" }
    | { outcome: "mismatch"; current: number }
    | { outcome: "saved"; rule: MaskingRuleRecord; changed: boolean }
  >;
  remove(
    change: Omit<MaskingRuleChange, "setRevision"> & {
      id: MaskingRuleId;
      ifMatch: number;
    },
  ): Promise<
    | { outcome: "actor_inactive" }
    | { outcome: "not_found" }
    | { outcome: "mismatch"; current: number }
    | { outcome: "removed" }
  >;
  /**
   * Ends the use of the company file, and the following of its repository,
   * while the repository cannot be seen. `ifMatch` is the set's revision.
   */
  removeFile(
    change: Omit<MaskingRuleChange, "setRevision"> & { ifMatch: number },
  ): Promise<
    | { outcome: "actor_inactive" }
    | { outcome: "not_found" }
    | { outcome: "mismatch"; current: number }
    /** It could be seen since. */
    | { outcome: "visible" }
    | { outcome: "removed"; names: string[] }
  >;
}

/** The company repository as a read found it. */
export type MaskingRepositoryAt = Pick<
  MaskingRepositoryRecord,
  "id" | "ownerId" | "fullName" | "branch"
>;

/** What the file at the default branch's tip came to. */
export type MaskingFileFound = { commit: string } & (
  | { state: "ok"; text: string }
  | { state: "invalid"; issues: MaskingRuleFileIssue[] }
  | { state: "absent" }
);

export interface MaskingRepositoryStore {
  /**
   * Workspaces whose company repository was not read for `intervalMs`, or
   * whose hold is over with nothing read since, held for `claimMs` so one
   * replica reads each.
   */
  due(intervalMs: number, limit: number, claimMs: number): Promise<string[]>;
  /**
   * Now as the database writes it, for `record` alone, and the repository
   * followed; null while none was found.
   */
  begin(
    workspaceId: string,
  ): Promise<{ startedAt: string; followed: MaskingRepositoryRecord | null }>;
  /**
   * Writes what a read begun at `startedAt` found; one begun before the last
   * one written changes nothing. Only `ok` and `absent` change the rules in
   * use. The admins are told once that a file cannot be used, and once that
   * it is gone.
   */
  record(
    workspaceId: string,
    startedAt: string,
    read:
      | {
          kind: "found";
          repository: MaskingRepositoryAt;
          file: MaskingFileFound;
        }
      /** GitHub said that no company repository can be seen. */
      | { kind: "unseen" }
      /** Nothing certain was learned: only when to ask again is written. */
      | { kind: "unknown" },
  ): Promise<void>;
}

export type MaskingRuleFileReading =
  | { kind: "rules"; rules: MaskingRepositoryRule[] }
  | { kind: "invalid"; issues: MaskingRuleFileIssue[] };

/**
 * Reads a rule file as the masking itself will, and refuses what it could not
 * use: a file it cannot read, or a rule that would hold every text up. Throws
 * when it could not tell, which is never "nothing wrong".
 */
export interface MaskingRuleReader {
  read(file: string): Promise<MaskingRuleFileReading>;
}

export interface MaskingRuleFinder {
  /**
   * What the rules of a file the reader took match in each text, in its order,
   * without the rules Werft always has. Throws when it could not tell.
   */
  find(file: string, texts: readonly string[]): Promise<RuleMatch[][]>;
}

export type RuleMatch = MaskedSpan & {
  /** The rule's description, or its id. */
  name: string;
  blocksPush: boolean;
};

/** Offsets into the text, as `slice` takes them. */
export type MaskedSpan = { start: number; end: number };

/** What people read of sessions, as stored: with its secrets masked. */
export interface MaskingPreviewTexts {
  /**
   * The answers and progress notes since `since` of the workspace's sessions
   * the viewer may see, newest first, a page at a time. `from` is the time
   * every text after it was on a page by then; the last page's is `since`.
   */
  pages(input: {
    workspaceId: string;
    viewer: SessionViewer;
    since: Date;
  }): AsyncIterable<{ texts: string[]; from: Date }>;
}
