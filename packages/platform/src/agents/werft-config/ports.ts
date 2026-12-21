import type { WerftConfig, WerftConfigReadOutcome } from "@werft-ai/contracts";
import type { RepositoryReadable } from "../../action/ports/capabilities.ts";

/** Where a config is read: one branch of one repository of the catalog. */
export interface WerftConfigKey {
  readonly workspaceId: string;
  readonly repositoryId: string;
  readonly branch: string;
}

/** The forge reads a config needs; only the api role has a grant for them. */
export type WerftConfigRepository = Pick<
  RepositoryReadable,
  "getBranchHead" | "readTree" | "readBlob"
>;

/** What the last read of a branch came to. Nothing of the file but names. */
export interface RepositoryConfigRecord {
  /** When the last read started, a failed one too. */
  readonly checkedAt: Date;
  readonly outcome: WerftConfigReadOutcome;
  readonly reason: string | null;
  readonly line: number | null;
  readonly headCommit: string | null;
  /** The last config that passed. `config` is as stored: check it before use. */
  readonly good: {
    readonly commit: string;
    readonly config: unknown;
    readonly at: Date;
  } | null;
}

export type WerftConfigMemoryChange =
  | { readonly kind: "keep" }
  | { readonly kind: "clear" }
  | {
      readonly kind: "set";
      readonly commit: string;
      readonly config: WerftConfig;
      readonly at: Date;
    };

export interface WerftConfigMemory {
  read(key: WerftConfigKey): Promise<RepositoryConfigRecord | null>;
  /**
   * Writes a read's result unless the row holds one from a read that started
   * later. A null `headCommit` keeps the one stored.
   */
  record(
    key: WerftConfigKey,
    result: {
      readonly startedAt: Date;
      readonly outcome: WerftConfigReadOutcome;
      readonly reason: string | null;
      readonly line: number | null;
      readonly headCommit: string | null;
      readonly good: WerftConfigMemoryChange;
    },
  ): Promise<void>;
}
