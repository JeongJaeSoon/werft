/** What of a repository a mark is of, as a look-around routine's place names it. */
export const LOOK_AROUND_MARK_KINDS = ["code", "issues", "ci"] as const;
export type LookAroundMarkKind = (typeof LOOK_AROUND_MARK_KINDS)[number];

export type LookAroundMarkKey = {
  workspaceId: string;
  repositoryId: string;
  kind: LookAroundMarkKind;
};

/** A mark some routine compares soon, and whose GitHub settings may read it. */
export type LookAroundMarkDue = LookAroundMarkKey & {
  /** The repository's branch in the catalog. */
  branch: string;
  agentIds: string[];
};

/**
 * The marks of change of the repositories look-around routines watch: read
 * from GitHub by the api role, which holds the credential, and compared by the
 * slack role, which holds none. One per repository and kind, whatever the
 * number of agents, routines and api replicas.
 */
export interface LookAroundMarkStore {
  /** Marks a routine that is on compares soon, not asked for lately. */
  due(limit: number): Promise<LookAroundMarkDue[]>;
  /** Whether this caller reads it now; false when another just did. */
  claim(key: LookAroundMarkKey): Promise<boolean>;
  /** Null: it could not be read. */
  record(key: LookAroundMarkKey, mark: string | null): Promise<void>;
  /** The marks read lately, never one that could not be read. */
  fresh(
    workspaceId: string,
    repositoryIds: readonly string[],
  ): Promise<Omit<LookAroundMarkKey & { mark: string }, "workspaceId">[]>;
}
