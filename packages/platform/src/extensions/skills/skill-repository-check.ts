import type { SkillRepositoryGeneration } from "@werft-ai/contracts";
import { SessionServiceError } from "../../access-control/index.ts";
import type { GitHubAppCredential } from "../../github/ports/github-app-store.ts";
import { GitHubAppCheckError } from "../../github/ports/github-app-store.ts";
import type { BundleIssue } from "../bundles/bundle-validator.ts";
import type {
  SkillSyncIssue,
  SkillSyncTrigger,
} from "../ports/skill-git-source-store.ts";
import type {
  SkillGateFindingRecord,
  SkillRepository,
  SkillRepositoryCheckStore,
  SkillRepositoryConsoleStore,
  SkillRepositoryRead,
  SkillRepositorySkill,
  SkillRepositorySkillCheck,
  SkillRepositoryStore,
  SkillRepositorySync,
  SkillRepositoryTrigger,
} from "../ports/skill-repository-store.ts";
import {
  type GitHubSkillRepository,
  type GitHubSkillTree,
  SKILL_DAILY_INTERVAL_MS,
} from "./skill-github-reader.ts";
import { pluginSlugOf, skillDirectoryOf } from "./skill-names.ts";
import type { SkillRepositoryServiceDeps } from "./skill-repositories.ts";
import { gateBlockIssues } from "./skill-repository-gate.ts";
import {
  listSkillRepository,
  repositoryRootFiles,
  storable,
} from "./skill-repository-listing.ts";

// One check of a skill repository: whether its access still reads it, its
// listing, then each skill switched on, read and judged by the gate, and
// registered as a version when it passes.

export type AppKey = Pick<
  GitHubAppCredential,
  "appId" | "apiBase" | "privateKey"
>;

/**
 * Whether a repository may be read as its access says, asked before any of
 * its data: `readable` names the installation whose token reads it.
 */
type Reach =
  | {
      kind: "readable";
      installationId: number;
      github: GitHubSkillRepository;
    }
  | { kind: "access_lost" | "access_changed" | "source_missing" }
  | { kind: "owner_changed" }
  | { kind: "unavailable"; error: unknown };

type Listing =
  | {
      kind: "listed";
      github: GitHubSkillRepository;
      read: SkillRepositoryRead;
      /** File names at the repository's root, which the gate reads for a notice. */
      rootFiles: string[];
    }
  | { kind: "unavailable"; commit: string | null; error: unknown }
  /** The ref names no commit, or the repository is gone or no longer public. */
  | { kind: "missing"; commit: string | null; what: "ref" | "repository" }
  | { kind: "refused"; commit: string; issues: SkillSyncIssue[] };

/**
 * The directory's tree is the one whose content last passed the gate, and that
 * content is the current version: reading it again would write nothing new.
 * A git tree sha covers every path, mode and byte under it. Any other last
 * check (a blocked update, a withdrawn version) reads the files again, so an
 * upstream that went back to what passed clears what that check said.
 */
function unchanged(skill: SkillRepositorySkill): boolean {
  return (
    skill.present &&
    skill.passedTreeSha !== null &&
    skill.passedTreeSha === skill.treeSha &&
    skill.currentVersionId !== null &&
    skill.lastCheck?.result === "passed" &&
    skill.lastCheck.versionId === skill.currentVersionId
  );
}

/** The trigger a version, and the skill's own source row, keep of a repository's check. */
function skillTrigger(
  trigger: SkillRepositoryTrigger,
  first: boolean,
): SkillSyncTrigger {
  return {
    kind:
      trigger.kind === "daily"
        ? "daily"
        : trigger.kind === "push"
          ? "webhook"
          : trigger.kind === "enable"
            ? first
              ? "register"
              : "resume"
            : "manual",
    deliveryId: null,
    userId: trigger.userId,
  };
}

const MAX_ISSUES = 20;

/** When GitHub's rate limit, which refused the read, lets the next through. */
const retryAtOf = (error: unknown): Date | undefined =>
  error instanceof GitHubAppCheckError ? error.retryAt : undefined;

/** The checker's issues by their path inside the skill. */
function bundleIssues(root: string, issues: BundleIssue[]): SkillSyncIssue[] {
  return issues.slice(0, MAX_ISSUES).map((issue) => ({
    path: storable(
      issue.path.startsWith(root) ? issue.path.slice(root.length) : issue.path,
    ),
    code: issue.code,
    message: storable(issue.message),
  }));
}

/**
 * What the skill's own source row keeps of a check that wrote no version: a
 * host from before repositories reads that row, so only results it knows.
 * The gate's refusal reads there as the checker's.
 */
function sourceCheckOf(
  result: SkillRepositorySkillCheck["result"],
  issues: SkillSyncIssue[],
  blocks: SkillGateFindingRecord[],
  trigger: SkillSyncTrigger,
  name: string | null,
): Parameters<SkillRepositoryStore["recordSkillCheck"]>[0]["sourceCheck"] {
  switch (result) {
    case "rejected":
      return { trigger, result, issues };
    case "blocked": {
      const root = name === null ? "" : `skills/${skillDirectoryOf(name)}/`;
      return {
        trigger,
        result: "rejected",
        issues: gateBlockIssues(root, blocks),
      };
    }
    case "source_missing":
    case "github_unavailable":
      return { trigger, result, issues: [] };
    default:
      return null;
  }
}

export const MISMATCH = (current: number) =>
  new SessionServiceError(
    "VERSION_MISMATCH",
    "The repository was removed, registered again or pointed at another ref since it was read, or a listing renamed the directory being switched on; read it again",
    undefined,
    { reason_code: "repository_changed", current_generation: current },
  );

/** What a check needs of the service's deps, with their defaults filled in. */
export type SkillRepositoryCheckDeps = Pick<
  SkillRepositoryServiceDeps,
  | "readers"
  | "apps"
  | "installationFor"
  | "installation"
  | "bundles"
  | "failed"
  | "skipped"
> & {
  store: SkillRepositoryCheckStore &
    Pick<SkillRepositoryConsoleStore, "find" | "skills">;
  now: () => Date;
  leaseMs: number;
  answerMs: number;
};

export function createSkillRepositoryCheck(deps: SkillRepositoryCheckDeps) {
  const { store, readers, now, leaseMs, answerMs } = deps;

  /**
   * The installation of `app` that covers `owner/name` and may read its
   * contents: not suspended, and granted contents. `denied`: one covers it
   * but may not read it; null: none covers it.
   */
  async function coveringInstallation(
    app: AppKey,
    repo: { owner: string; name: string },
  ): Promise<{ id: number } | "denied" | null> {
    const found = await deps.installationFor(app, repo);
    if (found === null) return null;
    const installation = await deps.installation(app, found.id);
    const contents = installation?.permissions.contents;
    if (
      installation === null ||
      installation.suspendedAt !== null ||
      (contents !== "read" && contents !== "write")
    ) {
      return "denied";
    }
    return { id: installation.id };
  }

  /**
   * Whether the repository may be read as its access says, asked before any
   * of its data. Read through `installation`, an installation of its App
   * must cover it, unsuspended and granted contents, and a reinstall names
   * the new one. Read as `public`, no installation of its App may cover it:
   * one that does is asked to be read with that installation.
   */
  async function reach(
    app: AppKey,
    repository: SkillRepository,
  ): Promise<Reach> {
    const [owner = "", name = ""] = repository.repository.split("/");
    const reader = readers[repository.access];
    try {
      const covering = await coveringInstallation(app, { owner, name });
      if (repository.access === "public") {
        if (covering !== null) return { kind: "access_changed" };
        const github = await reader.repositoryById(
          app,
          repository.installationId,
          repository.repositoryId,
        );
        if (github?.public !== true) return { kind: "source_missing" };
        if (github.ownerId !== repository.ownerId) {
          return { kind: "owner_changed" };
        }
        return {
          kind: "readable",
          installationId: repository.installationId,
          github,
        };
      }
      if (covering === null || covering === "denied") {
        return { kind: "access_lost" };
      }
      const github = await reader.repositoryById(
        app,
        covering.id,
        repository.repositoryId,
      );
      if (github === null) return { kind: "access_lost" };
      // Looked up under the name it was registered with: renamed since, the
      // same installation must cover it under the name it has now.
      if (
        github.fullName.toLowerCase() !== repository.repository.toLowerCase()
      ) {
        const [nowOwner = "", nowName = ""] = github.fullName.split("/");
        const now = await coveringInstallation(app, {
          owner: nowOwner,
          name: nowName,
        });
        if (now === null || now === "denied" || now.id !== covering.id) {
          return { kind: "access_lost" };
        }
      }
      if (github.ownerId !== repository.ownerId) {
        return { kind: "owner_changed" };
      }
      return { kind: "readable", installationId: covering.id, github };
    } catch (error) {
      if (!(error instanceof GitHubAppCheckError)) throw error;
      return { kind: "unavailable", error };
    }
  }

  /**
   * The ref's commit, its whole tree and its SKILL.md files, read once.
   * The caller has just read the repository as `access` says; GitHub is
   * asked again after the files: one read as `public` that turned private is
   * not listed through the public path.
   */
  async function listingOf(
    app: AppKey,
    access: SkillRepository["access"],
    installationId: number,
    repositoryId: number,
    ref: string,
  ): Promise<Listing> {
    const reader = readers[access];
    let commit: string | null = null;
    const readableNow = async () => {
      const github = await reader.repositoryById(
        app,
        installationId,
        repositoryId,
      );
      return github !== null && (access === "installation" || github.public)
        ? github
        : null;
    };
    try {
      commit = await reader.resolve(app, installationId, repositoryId, ref);
      if (commit === null) return { kind: "missing", commit, what: "ref" };
      const tree = await reader.tree(app, installationId, repositoryId, commit);
      if (tree === null) return { kind: "missing", commit, what: "ref" };
      const listing = await listSkillRepository(tree, (shas) =>
        reader.blobs(app, installationId, repositoryId, shas),
      );
      const github = await readableNow();
      if (github === null) {
        return { kind: "missing", commit, what: "repository" };
      }
      if (listing.kind === "refused") {
        return { kind: "refused", commit, issues: listing.issues };
      }
      return {
        kind: "listed",
        github,
        read: {
          commit,
          license: github.license,
          entries: listing.entries,
          discovery: listing.discovery,
          plugins: listing.plugins,
        },
        rootFiles: repositoryRootFiles(tree),
      };
    } catch (error) {
      if (!(error instanceof GitHubAppCheckError)) throw error;
      return { kind: "unavailable", commit, error };
    }
  }

  /**
   * Checks one switched-on skill at the commit a listing read: its files, the
   * checker, the gate, and its next version when they pass. What it found is
   * kept on the skill. False when the repository was no longer this check's
   * to write.
   */
  async function checkSkill(input: {
    repository: SkillRepository;
    skill: SkillRepositorySkill & { grantId: string };
    app: AppKey;
    commit: string;
    rootFiles: string[];
    trigger: SkillRepositoryTrigger;
    token: string;
    at: Date;
  }): Promise<boolean> {
    const { repository, skill, app, commit, trigger, token, at } = input;
    const workspaceId = repository.workspaceId;
    // The name its first version took; a directory with none yet takes the
    // one its SKILL.md names now, after its repository's source name.
    const name = skill.skillName ?? skill.fullName;
    const versionTrigger = skillTrigger(trigger, skill.skillName === null);
    const record = (
      result: SkillRepositorySkillCheck["result"],
      found: {
        issues?: SkillSyncIssue[];
        blocks?: SkillGateFindingRecord[];
      } = {},
    ) => {
      const issues = found.issues ?? [];
      const blocks = found.blocks ?? [];
      return store.recordSkillCheck({
        workspaceId,
        id: repository.id,
        skillId: skill.id,
        token,
        generation: repository.generation,
        grantId: skill.grantId,
        check: {
          at,
          trigger,
          commit,
          result,
          versionId: null,
          issues,
          blocks,
          warnings: [],
          notices: [],
        },
        sourceCheck: sourceCheckOf(
          result,
          issues,
          blocks,
          versionTrigger,
          name,
        ),
      });
    };
    if (!skill.present) return record("source_missing");
    if (name === null) return record("rejected", { issues: skill.issues });
    const reader = readers[repository.access];
    let tree: GitHubSkillTree;
    try {
      tree = await reader.read(
        app,
        repository.installationId,
        repository.repositoryId,
        commit,
        skill.path,
      );
      if (tree.kind === "files") {
        // Asked again after the files, as a listing does: what was read from
        // a repository the installation no longer reads, one read as public
        // that turned private, or one that changed hands, is not stored.
        const github = await reader.repositoryById(
          app,
          repository.installationId,
          repository.repositoryId,
        );
        if (
          github === null ||
          (repository.access === "public" && !github.public)
        ) {
          return record("source_missing");
        }
        // The repository's next check says so, and stops there.
        if (github.ownerId !== repository.ownerId) return true;
      }
    } catch (error) {
      if (!(error instanceof GitHubAppCheckError)) throw error;
      // No failure of the skill's: the repository waits for the reset.
      if (error.retryAt !== undefined) throw error;
      return record("github_unavailable");
    }
    if (tree.kind === "missing") return record("source_missing");
    if (tree.kind === "refused") {
      return record("rejected", { issues: tree.issues });
    }
    const root = `skills/${skillDirectoryOf(name)}/`;
    const result = await deps.bundles.register({
      principal: { ownerId: workspaceId },
      name,
      slug: pluginSlugOf(name),
      files: tree.files.map((file) => ({
        ...file,
        path: `${root}${file.path}`,
      })),
      label: name,
      source: "github",
      skill: true,
      git: {
        location: {
          repositoryId: repository.repositoryId,
          path: skill.path,
          ref: repository.ref,
          commit,
        },
        trigger: versionTrigger,
        checkedAt: at,
        repository: {
          skillRepositoryId: repository.id,
          skillId: skill.id,
          generation: repository.generation,
          leaseToken: token,
          grantId: skill.grantId,
          trigger,
          treeSha: skill.treeSha,
          rootFiles: input.rootFiles,
        },
      },
    });
    switch (result.outcome) {
      // Kept on the skill by the version's own write.
      case "registered":
      case "already_registered":
      case "withheld":
      case "baseline_changed":
      case "name_conflict":
      // The repository or the switch changed under the check: nothing of it
      // is written, and nothing is this check's to say.
      case "stale":
        return true;
      case "lease_lost":
        return false;
      case "rejected":
        return record("rejected", {
          issues: bundleIssues(root, result.issues),
        });
      case "blocked":
        return record("blocked", { blocks: result.blocks });
      case "gate_unavailable":
        deps.failed?.(new Error("the gate gave no answer"), {
          workspace_id: workspaceId,
          skill_repository_id: repository.id,
          skill: name,
          // Which step, and why: "gate timeout", "secret scan tool_failed".
          detail: result.detail,
        });
        return record("gate_unavailable");
      default:
        throw new Error(
          `a repository skill's check reached the ${result.outcome} path`,
        );
    }
  }

  /**
   * One check of a repository: its listing, then every skill switched on
   * (`only`: that one). Records what it read; throws only off GitHub. False
   * when another check had taken the repository over before this one had
   * written everything.
   */
  async function once(
    workspaceId: string,
    id: string,
    trigger: SkillRepositoryTrigger,
    token: string,
    only: string | null,
  ): Promise<boolean> {
    // Read again each run: a ref change kept as a trigger runs at the new ref.
    const found = await store.find(workspaceId, id);
    if (found === null || found.removedAt !== null) return true;
    // Moved to a new installation below once the App was installed again.
    let repository: SkillRepository = found;
    const at = now();
    const record = (
      result: SkillRepositorySync["result"],
      commit: string | null,
      issues: SkillSyncIssue[] = [],
      read: SkillRepositoryRead | null = null,
      retryAt?: Date,
    ) =>
      store.record({
        workspaceId,
        id,
        token,
        generation: repository.generation,
        sync: {
          at,
          trigger,
          commit,
          result,
          issues,
          ...(retryAt === undefined ? {} : { retryAt }),
        },
        read,
        // The daily pass takes it once the limit resets, not a day on.
        ...(retryAt === undefined
          ? {}
          : { dayFrom: new Date(retryAt.getTime() - SKILL_DAILY_INTERVAL_MS) }),
      });
    /**
     * GitHub's rate limit is not a failure: it is read again once it resets. A
     * reset more than a day off does not push the schedule past the usual
     * daily read, and the time shown is that read's.
     */
    const unavailable = (error: unknown, commit: string | null) => {
      const reset = retryAtOf(error);
      if (reset === undefined) return record("github_unavailable", commit);
      const usualDay = new Date(at.getTime() + SKILL_DAILY_INTERVAL_MS);
      return record(
        "github_waiting",
        commit,
        [],
        null,
        reset > usualDay ? usualDay : reset,
      );
    };
    const app = (await deps.apps(workspaceId)).find(
      (one) => one.id === repository.connectionId,
    );
    if (app === undefined) return record("github_unavailable", null);
    // Nothing of it is asked for (no commit, no tree) before this.
    const reached = await reach(app, repository);
    switch (reached.kind) {
      case "unavailable":
        return unavailable(reached.error, null);
      case "access_lost":
      case "access_changed":
      case "source_missing":
      case "owner_changed":
        return record(reached.kind, null);
    }
    if (reached.installationId !== repository.installationId) {
      const moved = await store.moveInstallation({
        workspaceId,
        id,
        token,
        generation: repository.generation,
        installationId: reached.installationId,
      });
      if (moved === null) return false;
      repository = moved;
    }
    const listing = await listingOf(
      app,
      repository.access,
      repository.installationId,
      repository.repositoryId,
      repository.ref,
    );
    switch (listing.kind) {
      case "unavailable":
        return unavailable(listing.error, listing.commit);
      case "missing":
        return record(
          listing.what === "repository" && repository.access === "installation"
            ? "access_lost"
            : "source_missing",
          listing.commit,
        );
      case "refused":
        return record("rejected", listing.commit, listing.issues);
    }
    // Registering approved what that owner publishes. Under another owner
    // nothing more is taken: not the listing, and no skill's files. The
    // versions the skills have stay.
    if (listing.github.ownerId !== repository.ownerId) {
      return record("owner_changed", listing.read.commit);
    }
    if (!(await record("listed", listing.read.commit, [], listing.read))) {
      return false;
    }
    let held = true;
    let failure: { error: unknown } | null = null;
    let waiting: { error: unknown } | null = null;
    const skipped: string[] = [];
    for (const skill of await store.skills(workspaceId, id)) {
      const { grantId } = skill;
      if (!skill.enabled || grantId === null) continue;
      if (only !== null && skill.id !== only) continue;
      if (unchanged(skill)) {
        skipped.push(skill.path);
        continue;
      }
      // Each skill gets the whole lease: many take longer than one.
      if (!(await store.extend(workspaceId, id, leaseMs, token))) return false;
      try {
        const kept = await checkSkill({
          repository,
          skill: { ...skill, grantId },
          app,
          commit: listing.read.commit,
          rootFiles: listing.rootFiles,
          trigger,
          token,
          at,
        });
        if (!kept) held = false;
      } catch (error) {
        // The rate limit holds the skills after it too: all wait for it.
        if (retryAtOf(error) !== undefined) {
          waiting = { error };
          break;
        }
        // One skill failing off GitHub leaves the others their check.
        failure ??= { error };
      }
    }
    if (skipped.length > 0) {
      // Skipping reads nothing and extends nothing: a check that lost its
      // lease meanwhile must not report its successor's trees as its own.
      if (!(await store.extend(workspaceId, id, leaseMs, token))) return false;
      deps.skipped?.({
        workspace_id: workspaceId,
        skill_repository_id: id,
        trigger: trigger.kind,
        commit: listing.read.commit,
        paths: skipped,
      });
    }
    if (
      waiting !== null &&
      !(await unavailable(waiting.error, listing.read.commit))
    ) {
      return false;
    }
    if (failure !== null) throw failure.error;
    return held;
  }

  /**
   * Runs the check of one repository, or leaves the trigger for the check
   * that holds it. The holder runs once more for what arrived meanwhile.
   * `lease_lost`, never `checked`, for a check another one took over.
   * `meanwhile: "after"`, for a request, answers once its own run ends and
   * leaves those further runs going on: a request that waited for them could
   * outlast its deadline over checks it never asked for. Its own run longer
   * than `answerMs` answers `running` and goes on too.
   */
  async function check(
    workspaceId: string,
    id: string,
    trigger: SkillRepositoryTrigger,
    only: string | null = null,
    ifMatch?: SkillRepositoryGeneration,
    meanwhile: "wait" | "after" = "wait",
  ): Promise<"checked" | "queued" | "not_found" | "lease_lost" | "running"> {
    const begun = await store.begin(workspaceId, id, trigger, leaseMs, ifMatch);
    if (begun.outcome === "mismatch") throw MISMATCH(begun.current);
    if (begun.outcome !== "started") return begun.outcome;
    const token = begun.token;
    const failed = (error: unknown) =>
      deps.failed?.(error, {
        workspace_id: workspaceId,
        skill_repository_id: id,
      });
    const run = async (
      first: SkillRepositoryTrigger,
      firstScope: string | null,
      rest: "wait" | "after",
    ) => {
      let next: SkillRepositoryTrigger | null = first;
      let scope = firstScope;
      let held = true;
      let failure: { error: unknown } | null = null;
      try {
        while (next !== null) {
          // A run that fails still lets a trigger kept meanwhile run.
          try {
            if (!(await once(workspaceId, id, next, token, scope)))
              held = false;
          } catch (error) {
            failure ??= { error };
          }
          // What was kept meanwhile checks every skill, whichever it was for.
          scope = null;
          next = await store.finish(workspaceId, id, leaseMs, token);
          if (next !== null && rest === "after") {
            // The lease stays held: the runs left go on under it.
            void run(next, null, "wait").then(
              (later) => later.failure !== null && failed(later.failure.error),
              failed,
            );
            break;
          }
        }
      } catch (error) {
        // The store failed: let go; the lease would once it passes.
        await store.finish(workspaceId, id, 0, token).catch(() => undefined);
        throw error;
      }
      return { held, failure };
    };
    const own = run(trigger, only, meanwhile);
    if (meanwhile === "after") {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"running">((resolve) => {
        timer = setTimeout(() => resolve("running"), answerMs);
      });
      const first = await Promise.race([own, late]).finally(() =>
        clearTimeout(timer),
      );
      if (first === "running") {
        void own.then(
          (ended) => ended.failure !== null && failed(ended.failure.error),
          failed,
        );
        return "running";
      }
    }
    const { held, failure } = await own;
    if (failure !== null) throw failure.error;
    return held ? "checked" : "lease_lost";
  }

  return { check, coveringInstallation, listingOf, reach };
}
