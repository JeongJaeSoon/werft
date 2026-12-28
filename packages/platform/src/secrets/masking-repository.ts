import {
  MASKING_REPOSITORY_NAME,
  MASKING_RULE_FILE_PATH,
  type MaskingRuleFileIssue,
} from "@werft-ai/contracts";
import {
  coveringInstallationOf,
  type InstallationReads,
} from "../github/index.ts";
import {
  GitHubAppCheckError,
  type GitHubAppCredential,
  type GitHubAppOwner,
} from "../github/ports/github-app-store.ts";
import type {
  MaskingFileFound,
  MaskingRepositoryAt,
  MaskingRepositoryRecord,
  MaskingRepositoryStore,
  MaskingRuleReader,
} from "./ports/masking-rules.ts";

// The company repository: `werft`, in the account that owns the workspace's
// GitHub App, read at its default branch's tip on a push and about once a
// day. A merge there is the change, so whoever may merge there writes the
// rules. Only the App's own account counts: anyone can install a public App,
// so that an installation exists says nothing about whose company this is.

type AppKey = Pick<GitHubAppCredential, "appId" | "apiBase" | "privateKey">;

/** GitHub as an installation's token reads it. Throws GitHubAppCheckError. */
export interface MaskingRepositoryReader {
  repository(
    app: AppKey,
    installationId: number,
    owner: string,
    name: string,
  ): Promise<{
    id: number;
    fullName: string;
    ownerId: number;
    defaultBranch: string;
  } | null>;
  resolve(
    app: AppKey,
    installationId: number,
    repositoryId: number,
    ref: string,
  ): Promise<string | null>;
  tree(
    app: AppKey,
    installationId: number,
    repositoryId: number,
    commit: string,
  ): Promise<{
    entries: {
      path: string;
      mode: string;
      type: string;
      sha: string;
      size: number;
    }[];
    truncated: boolean;
  } | null>;
  blobs(
    app: AppKey,
    installationId: number,
    repositoryId: number,
    shas: readonly string[],
  ): Promise<Map<string, Uint8Array>>;
}

export type MaskingRepositoryDeps = InstallationReads & {
  store: MaskingRepositoryStore;
  github: MaskingRepositoryReader;
  rules: MaskingRuleReader;
  /** The workspace's author Apps with their keys, oldest first. */
  apps: (workspaceId: string) => Promise<AppKey[]>;
  /** The account an App is registered under; null when GitHub names none. */
  ownerOf: (app: AppKey) => Promise<GitHubAppOwner | null>;
  /** A read that failed; never what a file held. */
  failed: (error: unknown, fields: Record<string, unknown>) => void;
};

/** As much as GitHub hands over in one read, and the filter takes. */
export const MASKING_RULE_FILE_MAX_BYTES = 1024 * 1024;

export const MASKING_DAILY_INTERVAL_MS = 24 * 60 * 60_000;
/** How often a replica looks for workspaces whose day has passed. */
export const MASKING_DAILY_PASS_MS = 10 * 60_000;
/** A replica that died before it read lets its workspaces go then. */
const DAILY_CLAIM_MS = 30 * 60_000;
const DAILY_BATCH = 10;

const FILE_MODES: ReadonlySet<string> = new Set(["100644", "100755"]);

const whole = (message: string): MaskingRuleFileIssue[] => [
  { line: null, message },
];

type Reached = {
  app: AppKey;
  installationId: number;
  repository: MaskingRepositoryAt;
};

export function createMaskingRepositoryCheck(deps: MaskingRepositoryDeps) {
  const { store, github } = deps;

  async function reached(
    app: AppKey,
    owner: string,
    followed: MaskingRepositoryRecord | null,
  ): Promise<Reached | null> {
    const name = MASKING_REPOSITORY_NAME;
    const covering = await coveringInstallationOf(deps, app, { owner, name });
    if (covering === null || covering === "denied") return null;
    const found = await github.repository(app, covering.id, owner, name);
    // GitHub answers a renamed or moved repository under its old name too.
    if (
      found === null ||
      found.fullName.split("/")[1]?.toLowerCase() !== name ||
      (followed !== null && found.ownerId !== followed.ownerId)
    ) {
      return null;
    }
    return {
      app,
      installationId: covering.id,
      repository: {
        id: found.id,
        ownerId: found.ownerId,
        fullName: found.fullName,
        branch: found.defaultBranch,
      },
    };
  }

  /** The company repository as it can be read now; null when none can. */
  async function find(
    workspaceId: string,
    followed: MaskingRepositoryRecord | null,
  ): Promise<Reached | null> {
    for (const app of await deps.apps(workspaceId)) {
      const owner = await deps.ownerOf(app);
      if (owner === null) continue;
      const at = await reached(app, owner.login, followed);
      if (at !== null) return at;
    }
    return null;
  }

  /** The file at the branch's tip; null when GitHub did not say what it is. */
  async function fileAt({
    app,
    installationId,
    repository,
  }: Reached): Promise<MaskingFileFound | null> {
    const at = [app, installationId, repository.id] as const;
    const commit = await github.resolve(...at, `heads/${repository.branch}`);
    if (commit === null) return null;
    const tree = await github.tree(...at, commit);
    if (tree === null) return null;
    const entry = tree.entries.find(
      ({ path }) => path === MASKING_RULE_FILE_PATH,
    );
    // A list GitHub cut short may have left the file out.
    if (entry === undefined) {
      return tree.truncated ? null : { commit, state: "absent" };
    }
    const invalid = (issues: MaskingRuleFileIssue[]) =>
      ({ commit, state: "invalid", issues }) as const;
    if (entry.type !== "blob" || !FILE_MODES.has(entry.mode)) {
      return invalid(whole("The path is not a regular file"));
    }
    if (entry.size > MASKING_RULE_FILE_MAX_BYTES) {
      return invalid(whole("The file is larger than 1 MiB"));
    }
    const bytes = (await github.blobs(...at, [entry.sha])).get(entry.sha);
    let text: string;
    try {
      // GitHub names no text for a file it holds as binary.
      if (bytes === undefined) throw new TypeError("not text");
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return invalid(whole("The file is not UTF-8 text"));
    }
    const read = await deps.rules.read(text);
    return read.kind === "invalid"
      ? invalid(read.issues)
      : { commit, state: "ok", text };
  }

  /**
   * Reads one workspace's company repository now. Whatever keeps the file
   * from being read leaves the rules in use as they are.
   */
  async function check(workspaceId: string): Promise<void> {
    const { startedAt, followed } = await store.begin(workspaceId);
    try {
      const at = await find(workspaceId, followed);
      if (at !== null) {
        const file = await fileAt(at);
        if (file !== null) {
          await store.record(workspaceId, startedAt, {
            kind: "found",
            repository: at.repository,
            file,
          });
          return;
        }
      }
      await store.record(workspaceId, startedAt, {
        kind: followed === null ? "none" : "unreachable",
      });
    } catch (error) {
      // GitHub not answering says nothing about the file.
      if (error instanceof GitHubAppCheckError && followed !== null) {
        await store.record(workspaceId, startedAt, { kind: "unreachable" });
      }
      throw error;
    }
  }

  const checked = (workspaceId: string) =>
    check(workspaceId).catch((error: unknown) =>
      deps.failed(error, { workspace_id: workspaceId }),
    );

  /** The workspaces a push has read now, and whether another came meanwhile. */
  const reading = new Map<string, boolean>();
  /** However many pushes come, one read runs and one more follows it. */
  async function wake(workspaceId: string): Promise<void> {
    if (reading.has(workspaceId)) {
      reading.set(workspaceId, true);
      return;
    }
    do {
      reading.set(workspaceId, false);
      await checked(workspaceId);
    } while (reading.get(workspaceId));
    reading.delete(workspaceId);
  }

  return {
    check,

    /** Reads the company repositories last read a day ago; returns how many. */
    async daily(): Promise<number> {
      const due = await store.due(
        MASKING_DAILY_INTERVAL_MS,
        DAILY_BATCH,
        DAILY_CLAIM_MS,
      );
      for (const workspaceId of due) await checked(workspaceId);
      return due.length;
    },

    /**
     * A push the webhook delivered. Only that some `werft` repository moved is
     * taken from it: the check asks GitHub which one is the company's.
     * Resolves once the workspaces it woke are read.
     */
    async pushed(push: {
      workspaceIds: readonly string[];
      /** `owner/name`; null when the delivery named none. */
      repository: string | null;
      ref: string;
    }): Promise<void> {
      if (
        push.repository?.split("/")[1]?.toLowerCase() ===
          MASKING_REPOSITORY_NAME &&
        push.ref.startsWith("refs/heads/")
      ) {
        await Promise.all(push.workspaceIds.map(wake));
      }
    },
  };
}

export type MaskingRepositoryCheck = ReturnType<
  typeof createMaskingRepositoryCheck
>;
