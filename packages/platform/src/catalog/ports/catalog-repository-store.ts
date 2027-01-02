import type { ReceiptActor, UsingAgent } from "@werft-ai/contracts";

/**
 * A repository that uses the console's GitHub App, as the database holds it.
 * Removed rows are never listed.
 */
export interface CatalogRepositoryRow {
  id: string;
  github_repository_id: number | null;
  owner: string;
  name: string;
  url: string;
  branch: string;
  source: "seed" | "console" | "selection";
  version: number;
  created_at: string;
  updated_at: string;
  /** Its git host's network, where one is written: `readCatalog` only. */
  network?: "public" | "private" | undefined;
}

interface RepositoryWrite {
  workspaceId: string;
  userId: string;
  actor: ReceiptActor;
  requestId: string | null;
  /** The id of the receipt the write leaves, which the response names. */
  receiptId: string;
}

/** A row whose name another repository has now. */
export type HeldName = {
  id: string;
  /** What GitHub calls the row's own repository; null when it has none. */
  now: RepositoryNow | null;
  /**
   * The rows whose names that one and each after it take in turn, with the
   * name GitHub has for each.
   */
  next?: readonly { id: string; now: RepositoryNow }[];
};

export type RepositoryNow = { owner: string; name: string; url: string };

export interface CatalogRepositoryStore {
  listActive(): Promise<CatalogRepositoryRow[]>;
  /**
   * `listActive` and the rows with an App of their own (`github_app_explicit`):
   * every repository an agent can be given, since a PAT one cannot. Both can
   * have one GitHub id: the console App's come first.
   */
  listAgentChoosable(): Promise<CatalogRepositoryRow[]>;
  /**
   * `listActive`, or null while the table has never held a row.
   */
  readCatalog(): Promise<CatalogRepositoryRow[] | null>;
  /**
   * The row of that GitHub repository: found by its id (taking the new
   * owner/name and URL after a rename), else by owner/name on a row with no
   * GitHub id yet (filling it in), else inserted as a `selection` row under
   * `base`, numbered `-2`, `-3` past ids ever used. A row of
   * another GitHub repository, or a second row with no GitHub id, under that
   * name is `name_held`, unless `replaces` names that row: a person chose the
   * new repository under its name, so the row takes the name its own has now,
   * or is removed when it has none. An insert or a rename leaves a receipt.
   */
  resolve(
    input: RepositoryWrite & {
      replaces?: HeldName | undefined;
      /**
       * The agent it is picked for: the right to manage it is read again
       * under locks.
       */
      agentId: string;
      base: string;
      githubRepositoryId: number;
      owner: string;
      name: string;
      url: string;
      branch: string;
    },
  ): Promise<
    | {
        outcome: "resolved";
        repository: CatalogRepositoryRow;
        /** False when an earlier row was found. */
        created: boolean;
        /** Whether the catalog changed, an insert or a rename: a receipt was written. */
        changed: boolean;
        /** The row of `replaces`, when it was removed. */
        removed?: string;
      }
    | { outcome: "name_held"; id: string }
    | { outcome: "actor_inactive" | "outranked" }
  >;
  setBranch(
    input: RepositoryWrite & { id: string; branch: string; version: number },
  ): Promise<
    | { outcome: "stored"; repository: CatalogRepositoryRow }
    | { outcome: "actor_inactive" | "not_found" | "revision_conflict" }
  >;
  /**
   * By catalog id, the agents with GitHub on whose settings, as a session
   * started now reads them, name it and whose names `userId` may see
   * (`author`), and those of them that turn review on (`reviewer`).
   */
  agentsUsing(
    workspaceId: string,
    userId: string,
  ): Promise<
    ReadonlyMap<string, { author: UsingAgent[]; reviewer: UsingAgent[] }>
  >;
  /** By catalog id, when the last session that attached it was created. */
  lastUses(workspaceId: string): Promise<ReadonlyMap<string, Date>>;
}
