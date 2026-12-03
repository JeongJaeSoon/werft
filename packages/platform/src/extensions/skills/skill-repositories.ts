import {
  type CheckSkillRepositoryResponse,
  type GitHubAppPermissions,
  type PutSkillRepositoryRefResponse,
  type PutSkillRepositorySkillSwitchResponse,
  type RegisterSkillRepositoryRequest,
  type RegisterSkillRepositoryResponse,
  type RemoveSkillRepositoryResponse,
  type SetSkillRepositoryAccessResponse,
  SKILL_REPOSITORY_URL,
  type SkillRepositoryDetail,
  type SkillRepositoryGeneration,
  type SkillRepositoryList,
  type SkillRepositorySkillView,
  type SkillRepositoryUsage as SkillRepositoryUsageView,
  type SkillRepositoryView,
  skillRepositoryGenerationSchema,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
  sentIfMatchOf,
} from "../../access-control/index.ts";
import type { GitHubAppCredential } from "../../github/ports/github-app-store.ts";
import { GitHubAppCheckError } from "../../github/ports/github-app-store.ts";
import {
  type createExtensionBundleService,
  EXTENSION_MANAGER_ROLES,
} from "../bundles/bundle-service.ts";
import type { BundleIssue } from "../bundles/bundle-validator.ts";
import type {
  SkillSyncIssue,
  SkillSyncTrigger,
} from "../ports/skill-git-source-store.ts";
import type {
  SkillGateFindingRecord,
  SkillRepository,
  SkillRepositoryPendingVersion,
  SkillRepositoryRead,
  SkillRepositorySkill,
  SkillRepositorySkillCheck,
  SkillRepositoryStore,
  SkillRepositorySync,
  SkillRepositoryTrigger,
  SkillRepositoryVersionPoint,
} from "../ports/skill-repository-store.ts";
import {
  type GitHubSkillReader,
  type GitHubSkillRepository,
  type GitHubSkillTree,
  publicReadingInstallation,
  SKILL_CHECK_LEASE_MS,
  SKILL_DAILY_CLAIM_MS,
  SKILL_DAILY_INTERVAL_MS,
} from "./skill-github-reader.ts";
import { refused, skillManager, unavailable } from "./skill-manage.ts";
import {
  pluginSlugOf,
  skillDirectoryOf,
  sourceNamesFor,
} from "./skill-names.ts";
import {
  listSkillRepository,
  repositoryRootFiles,
  storable,
} from "./skill-repository-listing.ts";

// Skill repositories: an admin registers a GitHub repository by its address,
// a private one once the workspace's App is installed on it. Its SKILL.md
// directories are listed, each switched off.
// Registering, "지금 확인", a ref change and the daily pass all read the
// listing the same way, and then check the skills switched on: each one's
// files are read and judged by the gate, and what passes waits for a
// manager's approval before it becomes the current version.

type AppKey = Pick<GitHubAppCredential, "appId" | "apiBase" | "privateKey">;

export type SkillRepositoryServiceDeps = {
  authorization: AuthorizationPolicy;
  store: SkillRepositoryStore;
  reader: GitHubSkillReader;
  /** The workspace's author App connections, with their keys. */
  apps: (workspaceId: string) => Promise<GitHubAppCredential[]>;
  /** Every installation of an App; one of them reads public repositories. */
  installations: (
    app: AppKey,
  ) => Promise<Array<{ id: number; suspendedAt: Date | null }>>;
  /** Which installation of the App covers `owner/name`; null when none does. */
  installationFor: (
    app: AppKey,
    repo: { owner: string; name: string },
  ) => Promise<{ id: number } | null>;
  /** One installation of the App as GitHub has it now; null when it is gone. */
  installation: (
    app: AppKey,
    installationId: number,
  ) => Promise<{
    id: number;
    suspendedAt: Date | null;
    permissions: GitHubAppPermissions;
  } | null>;
  /** Registers a switched-on skill's content as a version once its gate passes it. */
  bundles: Pick<ReturnType<typeof createExtensionBundleService>, "register">;
  /** A check that failed outside GitHub, or a gate with no answer; never a secret or file content. */
  failed?: (error: unknown, fields: Record<string, unknown>) => void;
  /** Skills a check left unread because their tree is the one that passed. */
  skipped?: (fields: Record<string, unknown>) => void;
  /** A write sent without `If-Match`, so no generation was checked. */
  unguarded?: (fields: Record<string, unknown>) => void;
  now?: () => Date;
  /** How long a listing holds its repository; a replica that died lets go then. */
  leaseMs?: number;
  /** How long a request waits for its own check before it answers `running`. */
  answerMs?: number;
  newId?: () => string;
};

/** How many repositories one daily pass checks, one after another. */
const DAILY_BATCH = 10;

/**
 * How long a request waits for its own check: under the API's 30 s request
 * deadline, with room for the reads that build the answer.
 */
const SKILL_CHECK_ANSWER_MS = 20_000;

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

const NOT_REACHABLE = () =>
  refused(
    "repository_not_reachable",
    "No repository at that address can be read with the workspace's App: a private one needs the App installed on it",
  );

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
        issues: blocks
          .flatMap((block) =>
            block.paths.map((path) => ({
              path: path.startsWith(root) ? path.slice(root.length) : path,
              code: block.rule,
              message: "The repository's automatic check refused this file.",
            })),
          )
          .slice(0, MAX_ISSUES),
      };
    }
    case "source_missing":
    case "github_unavailable":
      return { trigger, result, issues: [] };
    default:
      return null;
  }
}

/**
 * A skill switched on that a manager should look at: an update the gate or
 * the checker held back, or no version after a check. Only a later check
 * clears them. A version waiting for approval is counted with the others
 * awaiting review, not here.
 */
export function needsAttention(skill: SkillRepositorySkill): boolean {
  if (!skill.enabled) return false;
  if (skill.currentVersionId === null) {
    return skill.lastCheck !== null && skill.pendingVersion === null;
  }
  const result = skill.lastCheck?.result;
  return result === "blocked" || result === "rejected" || result === "withheld";
}

const MISMATCH = (current: number) =>
  new SessionServiceError(
    "VERSION_MISMATCH",
    "The repository was removed, registered again or pointed at another ref since it was read, or a listing renamed the directory being switched on; read it again",
    undefined,
    { reason_code: "repository_changed", current_generation: current },
  );

/** The skills it is given are the repository's: `attention_count` counts them. */
export function skillRepositoryView(
  repository: SkillRepository,
  skills: readonly SkillRepositorySkill[] = [],
): SkillRepositoryView {
  const sync = repository.lastSync;
  return {
    id: repository.id,
    repository_id: repository.repositoryId,
    repository: repository.repository,
    source_name: repository.sourceName,
    ref: repository.ref,
    generation: skillRepositoryGenerationSchema.parse(repository.generation),
    access: repository.access,
    connection_id: repository.connectionId,
    installation_id: repository.installationId,
    owner_id: repository.ownerId,
    license: repository.license,
    state: repository.removedAt === null ? "active" : "removed",
    last_commit: repository.lastCommit,
    last_sync:
      sync === null
        ? null
        : {
            at: sync.at.toISOString(),
            trigger: { kind: sync.trigger.kind, user_id: sync.trigger.userId },
            commit: sync.commit,
            result: sync.result,
            issues: sync.issues,
          },
    checking: repository.checking,
    discovery: repository.listing?.discovery ?? null,
    plugins: (repository.listing?.plugins ?? []).map(
      ({ name, external, paths }) => ({ name, external, paths }),
    ),
    skill_count: repository.skillCount,
    attention_count:
      repository.removedAt === null ? skills.filter(needsAttention).length : 0,
    created_by: repository.createdBy,
    created_at: repository.createdAt.toISOString(),
    removed_by: repository.removedBy,
    removed_at: repository.removedAt?.toISOString() ?? null,
  };
}

function checkView(
  check: SkillRepositorySkillCheck,
): NonNullable<SkillRepositorySkillView["last_check"]> {
  return {
    at: check.at.toISOString(),
    trigger: { kind: check.trigger.kind, user_id: check.trigger.userId },
    commit: check.commit,
    result: check.result,
    version_id: check.versionId,
    issues: check.issues,
    blocks: check.blocks,
    warnings: check.warnings,
    notices: check.notices,
  };
}

/**
 * Off: what would keep it from being switched on, if anything. On: whether
 * it has a version agents can be given, whatever its last check said (a
 * held-back update leaves the version before it in place).
 */
function statusOf(
  skill: SkillRepositorySkill,
): SkillRepositorySkillView["status"] {
  if (skill.enabled) {
    if (skill.currentVersionId !== null) return "on";
    if (skill.pendingVersion !== null) return "awaiting_approval";
    return skill.lastCheck === null ? "checking" : "failed";
  }
  if (skill.issues.length > 0) return "unavailable";
  // Its own skill holds its name; anyone else's is a conflict.
  return skill.nameOwner !== null && skill.skillName !== skill.fullName
    ? "conflict"
    : "off";
}

/** GitHub's comparison of two commits of `owner/name`; null when there is nothing to compare. */
function compareUrl(
  repository: string,
  from: string | null,
  to: string | null,
): string | null {
  if (from === null || to === null || from === to) return null;
  return `https://github.com/${repository}/compare/${from}...${to}`;
}

/** The version waiting for a manager, as the approval screen reads it. */
function pendingView(
  pending: SkillRepositoryPendingVersion | null,
  repository: SkillRepository,
): SkillRepositorySkillView["pending_version"] {
  if (pending === null) return null;
  const point = (one: SkillRepositoryVersionPoint) => ({
    version_id: one.versionId,
    version: one.version,
    commit: one.commit,
  });
  return {
    ...point(pending),
    baseline: pending.baseline === null ? null : point(pending.baseline),
    current: pending.current === null ? null : point(pending.current),
    compare_url: compareUrl(
      repository.repository,
      pending.baseline?.commit ?? null,
      pending.commit,
    ),
    checked_at: pending.gate?.at.toISOString() ?? null,
    warnings: pending.gate?.warnings ?? [],
    notices: pending.gate?.notices ?? [],
    refusal: pending.refusal,
  };
}

function skillView(
  skill: SkillRepositorySkill,
  repository: SkillRepository,
): SkillRepositorySkillView {
  return {
    id: skill.id,
    path: skill.path,
    name: skill.name,
    skill_name: skill.skillName ?? skill.fullName,
    description: skill.description,
    license: skill.license,
    status: statusOf(skill),
    issues: skill.issues,
    name_owner: skill.nameOwner,
    name_shared: skill.nameShared,
    present: skill.present,
    enabled: skill.enabled,
    current_version_id: skill.currentVersionId,
    // Approval took the place of the notice; kept for consoles that read it.
    notice: null,
    pending_version: pendingView(skill.pendingVersion, repository),
    last_check: skill.lastCheck === null ? null : checkView(skill.lastCheck),
    tree_sha: skill.treeSha,
    file_count: skill.fileCount,
    size_bytes: skill.totalBytes,
    has_scripts: skill.hasScripts,
  };
}

export function createSkillRepositoryService(deps: SkillRepositoryServiceDeps) {
  const { store, reader, authorization } = deps;
  const now = deps.now ?? (() => new Date());
  const leaseMs = deps.leaseMs ?? SKILL_CHECK_LEASE_MS;
  const answerMs = deps.answerMs ?? SKILL_CHECK_ANSWER_MS;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  const manager = (caller: Caller) => skillManager(authorization, caller);
  const reads = (caller: Caller) =>
    requirePermitted(authorization, caller, "workspace.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });

  /**
   * The generation a write names in `If-Match`. A write that names none is
   * not checked; each one is logged, as the ground for requiring it later.
   */
  function sentGeneration(
    header: string | undefined,
    operation: string,
    caller: Caller,
    id: string,
  ): SkillRepositoryGeneration | undefined {
    const sent = sentIfMatchOf(header);
    if (sent === undefined) {
      deps.unguarded?.({
        operation,
        workspace_id: caller.ownerId,
        skill_repository_id: id,
      });
      return undefined;
    }
    const generation = skillRepositoryGenerationSchema.safeParse(sent);
    if (!generation.success) {
      throw new SessionServiceError(
        "BAD_REQUEST",
        "If-Match must be a generation the repository showed",
      );
    }
    return generation.data;
  }

  async function detail(
    repository: SkillRepository,
  ): Promise<SkillRepositoryDetail> {
    const skills = await store.skills(repository.workspaceId, repository.id);
    return {
      repository: skillRepositoryView(repository, skills),
      skills: skills.map((skill) => skillView(skill, repository)),
    };
  }

  /** The repository a change is made to: there, and not removed. */
  async function active(caller: Caller, id: string): Promise<SkillRepository> {
    const repository = await store.find(caller.ownerId, id);
    if (repository === null) throw NOT_FOUND();
    if (repository.removedAt !== null) {
      throw refused(
        "repository_removed",
        "The repository is removed; register it again to bring it back",
      );
    }
    return repository;
  }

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
   * the public path's token is an installation's, and one that covers the
   * repository would read it even once it turned private.
   */
  async function reach(
    app: AppKey,
    repository: SkillRepository,
  ): Promise<Reach> {
    const [owner = "", name = ""] = repository.repository.split("/");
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
          // Which step, and why: "gate timeout", "secret scan busy".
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
    ) =>
      store.record({
        workspaceId,
        id,
        token,
        generation: repository.generation,
        sync: { at, trigger, commit, result, issues },
        read,
      });
    const app = (await deps.apps(workspaceId)).find(
      (one) => one.id === repository.connectionId,
    );
    if (app === undefined) return record("github_unavailable", null);
    // Nothing of it is asked for (no commit, no tree) before this.
    const reached = await reach(app, repository);
    switch (reached.kind) {
      case "unavailable":
        return record("github_unavailable", null);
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
        return record("github_unavailable", listing.commit);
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

  return {
    check,

    /** Checks the repositories whose last check is a day old; returns how many. */
    async daily(): Promise<number> {
      const due = await store.due(
        new Date(now().getTime() - SKILL_DAILY_INTERVAL_MS),
        DAILY_BATCH,
        SKILL_DAILY_CLAIM_MS,
      );
      for (const { workspaceId, id } of due) {
        await check(workspaceId, id, { kind: "daily", userId: null }).catch(
          (error) =>
            deps.failed?.(error, {
              workspace_id: workspaceId,
              skill_repository_id: id,
            }),
        );
      }
      return due.length;
    },

    /**
     * A push the webhook delivered, signed with the secret of one of
     * `connectionIds`. Only which repositories to check is taken from it:
     * each check asks GitHub again whether it may read, at the ref it
     * follows, and pushes that arrive while one runs fold into one more run.
     * Returns how many repositories it woke; their checks run after this.
     */
    async pushed(push: {
      connectionIds: readonly string[];
      installationId: number;
      repositoryId: number;
      ref: string;
    }): Promise<number> {
      const targets = await store.pushTargets(push);
      for (const { workspaceId, id } of targets) {
        void check(workspaceId, id, { kind: "push", userId: null }).catch(
          (error) =>
            deps.failed?.(error, {
              workspace_id: workspaceId,
              skill_repository_id: id,
            }),
        );
      }
      return targets.length;
    },

    /**
     * Turns a skill's switch on or off. On, its content is checked at once:
     * the answer carries what the check found. Off, the skill is hidden from
     * new sessions; its versions stay for the sessions that run them.
     */
    async setSwitch(
      caller: Caller,
      id: string,
      skillId: string,
      enabled: boolean,
      ifMatch?: string,
    ): Promise<PutSkillRepositorySkillSwitchResponse> {
      const userId = await manager(caller);
      const sent = sentGeneration(
        ifMatch,
        "putSkillRepositorySkillSwitch",
        caller,
        id,
      );
      const result = await store.setSwitch({
        workspaceId: caller.ownerId,
        id,
        skillId,
        enabled,
        ifMatch: sent,
        receiptId: newId(),
        principal: caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      switch (result.outcome) {
        case "not_found":
          throw NOT_FOUND();
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "removed":
          throw refused(
            "repository_removed",
            "The repository is removed; register it again to bring it back",
          );
        case "mismatch":
          throw MISMATCH(result.current);
        case "unavailable":
          throw refused(
            "skill_listing_refused",
            "The listing check refuses this directory; its issues say why",
          );
        case "missing":
          throw refused(
            "skill_missing",
            "The directory is gone from the repository",
          );
        case "name_conflict":
          throw new SessionServiceError(
            "ALREADY_EXISTS",
            "Another skill of the workspace holds this name; the one that had a version first keeps it",
            undefined,
            { reason_code: "skill_name_conflict", name_owner: result.owner },
          );
        case "unchanged":
        case "updated": {
          let ran: Awaited<ReturnType<typeof check>> | null = null;
          if (result.outcome === "updated" && enabled) {
            try {
              ran = await check(
                caller.ownerId,
                id,
                { kind: "enable", userId },
                skillId,
                undefined,
                "after",
              );
            } catch (error) {
              // A move that took the skill from agents stands: the answer
              // tells them, and the daily check tries again.
              if (result.detached.length === 0) throw error;
              deps.failed?.(error, {
                workspace_id: caller.ownerId,
                skill_repository_id: id,
              });
            }
          }
          const repository = await store.find(caller.ownerId, id);
          if (repository === null) throw NOT_FOUND();
          return {
            ...(await detail(repository)),
            receipt_id: result.outcome === "updated" ? result.receiptId : null,
            check: ran === "not_found" ? null : ran,
            ...(result.outcome === "updated" && result.detached.length > 0
              ? {
                  detached_agents: result.detached.map((one) => ({
                    agent_id: one.agentId,
                    mode: one.mode,
                  })),
                }
              : {}),
          };
        }
      }
    },

    /**
     * Asked right before a manager approves a version of the skill `name`:
     * whether GitHub still answers for its repository as its checks read it:
     * through the installation it is read with, or public and covered by no
     * installation of its App, and under the owner it was registered with.
     * An App installed again reads only once a check moved the repository to
     * the new installation. `not_repository`
     * for a name no registered repository's skill holds.
     */
    async readableForApproval(
      workspaceId: string,
      name: string,
    ): Promise<"readable" | "unreadable" | "not_repository"> {
      const id = await store.repositoryOf(workspaceId, name);
      if (id === null) return "not_repository";
      const repository = await store.find(workspaceId, id);
      if (repository === null || repository.removedAt !== null) {
        return "unreadable";
      }
      const app = (await deps.apps(workspaceId)).find(
        (one) => one.id === repository.connectionId,
      );
      if (app === undefined) return "unreadable";
      const reached = await reach(app, repository);
      return reached.kind === "readable" &&
        reached.installationId === repository.installationId
        ? "readable"
        : "unreadable";
    },

    /** Who uses the repository's skills now, removed or not. */
    async usage(caller: Caller, id: string): Promise<SkillRepositoryUsageView> {
      await reads(caller);
      const usage = await store.usage(caller.ownerId, id);
      if (usage === null) throw NOT_FOUND();
      return {
        agents: usage.agents,
        sessions: usage.sessions,
        skills: usage.skills.map((skill) => ({
          skill_id: skill.skillId,
          agents: skill.agents,
          sessions: skill.sessions,
        })),
      };
    },

    /** Every repository the workspace registered, removed ones too. */
    async list(caller: Caller): Promise<SkillRepositoryList> {
      await reads(caller);
      const repositories = await store.list(caller.ownerId);
      return {
        items: await Promise.all(
          repositories.map(async (repository) =>
            skillRepositoryView(
              repository,
              repository.removedAt === null
                ? await store.skills(caller.ownerId, repository.id)
                : [],
            ),
          ),
        ),
      };
    },

    async get(caller: Caller, id: string): Promise<SkillRepositoryDetail> {
      await reads(caller);
      const repository = await store.find(caller.ownerId, id);
      if (repository === null) throw NOT_FOUND();
      return detail(repository);
    },

    /**
     * Registers the repository at `url`, which approves it: its listing is
     * read and written with the row. A removed row of the same GitHub
     * repository is brought back instead. An installation of an author App
     * that covers it reads it (`installation`), public or private; with
     * none, a public repository is read with any installation (`public`).
     * One that covers it but may not read it is not passed over for the
     * public path.
     */
    async register(
      caller: Caller,
      request: RegisterSkillRepositoryRequest,
    ): Promise<RegisterSkillRepositoryResponse> {
      await manager(caller);
      const [, owner = "", name = ""] =
        SKILL_REPOSITORY_URL.exec(request.url) ?? [];
      let reading: {
        app: GitHubAppCredential;
        installationId: number;
        access: SkillRepository["access"];
      } | null = null;
      let denied = false;
      let github: GitHubSkillRepository | null = null;
      try {
        const apps = await deps.apps(caller.ownerId);
        // The oldest author connection installed on the repository.
        for (const app of apps) {
          const covering = await coveringInstallation(app, { owner, name });
          if (covering === "denied") {
            denied = true;
          } else if (covering !== null) {
            reading = {
              app,
              installationId: covering.id,
              access: "installation",
            };
            break;
          }
        }
        // Else the oldest author connection with an installation to read with.
        for (const app of reading === null && !denied ? apps : []) {
          const installation = publicReadingInstallation(
            await deps.installations(app),
          );
          if (installation !== null) {
            reading = {
              app,
              installationId: installation.id,
              access: "public",
            };
            break;
          }
        }
        if (reading !== null) {
          github = await reader.repository(
            reading.app,
            reading.installationId,
            owner,
            name,
          );
        }
      } catch (error) {
        if (!(error instanceof GitHubAppCheckError)) throw error;
        throw unavailable(error);
      }
      if (reading === null) {
        if (denied) throw NOT_REACHABLE();
        throw refused(
          "no_installation",
          "No author App of the workspace has an installation to read GitHub with",
        );
      }
      // GitHub answers a repository that is not there and a private one the
      // token may not read alike.
      if (github === null) throw NOT_REACHABLE();
      const notPublic = () =>
        refused(
          "repository_not_public",
          "A repository no installation of the workspace's App covers must be public",
        );
      if (reading.access === "public" && !github.public) throw notPublic();
      const ref = request.ref ?? github.defaultBranch;
      const listing = await listingOf(
        reading.app,
        reading.access,
        reading.installationId,
        github.id,
        ref,
      );
      switch (listing.kind) {
        case "unavailable":
          throw unavailable(listing.error);
        case "missing":
          throw listing.what === "ref"
            ? refused("ref_not_found", "The ref names no commit")
            : reading.access === "public"
              ? notPublic()
              : NOT_REACHABLE();
        case "refused":
          throw refused(
            "listing_refused",
            "The repository is past what a listing reads",
            { issues: listing.issues },
          );
      }
      const result = await store.register({
        workspaceId: caller.ownerId,
        id: newId(),
        receiptId: newId(),
        principal: caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
        url: request.url,
        github: {
          repositoryId: listing.github.id,
          repository: listing.github.fullName,
          ownerId: listing.github.ownerId,
        },
        sourceNames: sourceNamesFor(listing.github.fullName),
        ref,
        connectionId: reading.app.id,
        installationId: reading.installationId,
        access: reading.access,
        read: listing.read,
        at: now(),
      });
      switch (result.outcome) {
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "already_registered":
          throw new SessionServiceError(
            "ALREADY_EXISTS",
            "The workspace already follows that repository; change its ref instead",
            undefined,
            {
              reason_code: "repository_already_registered",
              skill_repository_id: result.repository.id,
            },
          );
        case "source_name_taken":
          throw new SessionServiceError(
            "ALREADY_EXISTS",
            [
              "Other repositories of the workspace hold both names this one's skills could start with",
              ...(result.holders.length === 0
                ? []
                : [
                    result.holders
                      .map((one) => `${one.repository} (${one.sourceName})`)
                      .join(", "),
                  ]),
            ].join(": "),
            undefined,
            {
              reason_code: "source_name_taken",
              holders: result.holders.map((one) => ({
                skill_repository_id: one.id,
                repository: one.repository,
                source_name: one.sourceName,
              })),
            },
          );
        case "registered":
        case "restored":
          return {
            outcome: result.outcome,
            ...(await detail(result.repository)),
            receipt_id: result.receiptId,
          };
      }
    },

    /** Removes the repository: its skills are withdrawn, nothing is deleted. */
    async remove(
      caller: Caller,
      id: string,
    ): Promise<RemoveSkillRepositoryResponse> {
      await manager(caller);
      const result = await store.remove({
        workspaceId: caller.ownerId,
        id,
        receiptId: newId(),
        principal: caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      switch (result.outcome) {
        case "not_found":
          throw NOT_FOUND();
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "unchanged":
          return {
            repository: skillRepositoryView(result.repository),
            receipt_id: null,
          };
        case "removed":
          return {
            repository: skillRepositoryView(result.repository),
            receipt_id: result.receiptId,
          };
      }
    },

    /**
     * "지금 확인": reads the listing again, and waits for that read; what
     * arrived meanwhile is read after the answer.
     */
    async checkNow(
      caller: Caller,
      id: string,
      ifMatch?: string,
    ): Promise<CheckSkillRepositoryResponse> {
      const userId = await manager(caller);
      await active(caller, id);
      const sent = sentGeneration(ifMatch, "checkSkillRepository", caller, id);
      const outcome = await check(
        caller.ownerId,
        id,
        { kind: "manual", userId },
        null,
        sent,
        "after",
      );
      const repository = await store.find(caller.ownerId, id);
      if (outcome === "not_found" || repository === null) throw NOT_FOUND();
      return { outcome, ...(await detail(repository)) };
    },

    /**
     * Points the repository at another ref, once GitHub resolves it to a
     * commit, and reads the listing there.
     */
    async setRef(
      caller: Caller,
      id: string,
      ref: string,
      ifMatch?: string,
    ): Promise<PutSkillRepositoryRefResponse> {
      const userId = await manager(caller);
      const before = await active(caller, id);
      const sent = sentGeneration(ifMatch, "putSkillRepositoryRef", caller, id);
      // Told before GitHub is asked; the store decides again under its lock.
      if (sent !== undefined && before.generation !== sent) {
        throw MISMATCH(before.generation);
      }
      // Nothing to follow, and nothing written: every ref the store takes
      // below is one this call resolved.
      if (before.ref === ref) {
        return { ...(await detail(before)), receipt_id: null, check: null };
      }
      const app = (await deps.apps(caller.ownerId)).find(
        (one) => one.id === before.connectionId,
      );
      if (app === undefined) {
        throw unavailable(new GitHubAppCheckError("github_rejected"));
      }
      // Asked as a check asks, before the ref is resolved.
      const reached = await reach(app, before);
      switch (reached.kind) {
        case "unavailable":
          throw unavailable(reached.error);
        case "access_lost":
          throw NOT_REACHABLE();
        case "access_changed":
          throw refused(
            "access_changed",
            "An installation of the App covers the repository now; read it with that installation first",
          );
        case "source_missing":
          throw refused(
            "repository_not_public",
            "The repository is no longer public",
          );
        case "owner_changed":
          throw refused(
            "owner_changed",
            "Another account owns the repository than when it was registered; remove it and register it again",
          );
      }
      let commit: string | null;
      try {
        commit = await reader.resolve(
          app,
          reached.installationId,
          before.repositoryId,
          ref,
        );
      } catch (error) {
        if (!(error instanceof GitHubAppCheckError)) throw error;
        throw unavailable(error);
      }
      if (commit === null) {
        throw refused("ref_not_found", "The ref names no commit");
      }
      const result = await store.setRef({
        workspaceId: caller.ownerId,
        id,
        ref,
        generation: before.generation,
        ifMatch: sent,
        receiptId: newId(),
        principal: caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      switch (result.outcome) {
        case "mismatch":
          throw MISMATCH(result.current);
        case "changed":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "The repository changed while its ref was checked; send the change again",
            undefined,
            { reason_code: "repository_changed" },
          );
        case "not_found":
          throw NOT_FOUND();
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "unchanged":
          return {
            ...(await detail(result.repository)),
            receipt_id: null,
            check: null,
          };
        case "updated": {
          const ran = await check(
            caller.ownerId,
            id,
            { kind: "ref", userId },
            null,
            undefined,
            "after",
          );
          const repository =
            (await store.find(caller.ownerId, id)) ?? result.repository;
          return {
            ...(await detail(repository)),
            receipt_id: result.receiptId,
            check: ran === "not_found" ? null : ran,
          };
        }
      }
    },

    /**
     * "App 설치로 읽기": a repository read as public that an installation of an
     * author App covers now is read with that installation from now on, and
     * checked with it. Its skills' versions stay; content the check reads
     * waits for a manager's approval as any new version does.
     */
    async setAccess(
      caller: Caller,
      id: string,
      ifMatch?: string,
    ): Promise<SetSkillRepositoryAccessResponse> {
      const userId = await manager(caller);
      const before = await active(caller, id);
      const sent = sentGeneration(
        ifMatch,
        "setSkillRepositoryAccess",
        caller,
        id,
      );
      if (sent !== undefined && before.generation !== sent) {
        throw MISMATCH(before.generation);
      }
      if (before.access === "installation") {
        return { ...(await detail(before)), receipt_id: null, check: null };
      }
      const [owner = "", name = ""] = before.repository.split("/");
      let reading: { app: GitHubAppCredential; installationId: number } | null =
        null;
      let github: GitHubSkillRepository | null = null;
      try {
        for (const app of await deps.apps(caller.ownerId)) {
          const covering = await coveringInstallation(app, { owner, name });
          if (covering !== null && covering !== "denied") {
            reading = { app, installationId: covering.id };
            break;
          }
        }
        if (reading !== null) {
          github = await reader.repositoryById(
            reading.app,
            reading.installationId,
            before.repositoryId,
          );
        }
      } catch (error) {
        if (!(error instanceof GitHubAppCheckError)) throw error;
        throw unavailable(error);
      }
      if (reading === null || github === null) throw NOT_REACHABLE();
      if (github.ownerId !== before.ownerId) {
        throw refused(
          "owner_changed",
          "Another account owns the repository than when it was registered; remove it and register it again",
        );
      }
      const result = await store.setAccess({
        workspaceId: caller.ownerId,
        id,
        generation: before.generation,
        ifMatch: sent,
        connectionId: reading.app.id,
        installationId: reading.installationId,
        receiptId: newId(),
        principal: caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      switch (result.outcome) {
        case "mismatch":
          throw MISMATCH(result.current);
        case "changed":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "The repository changed while its installation was looked up; send the change again",
            undefined,
            { reason_code: "repository_changed" },
          );
        case "not_found":
          throw NOT_FOUND();
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "unchanged":
          return {
            ...(await detail(result.repository)),
            receipt_id: null,
            check: null,
          };
        case "updated": {
          const ran = await check(
            caller.ownerId,
            id,
            { kind: "manual", userId },
            null,
            undefined,
            "after",
          );
          const repository =
            (await store.find(caller.ownerId, id)) ?? result.repository;
          return {
            ...(await detail(repository)),
            receipt_id: result.receiptId,
            check: ran === "not_found" ? null : ran,
          };
        }
      }
    },
  };
}

export type SkillRepositoryService = ReturnType<
  typeof createSkillRepositoryService
>;
