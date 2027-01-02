import type {
  AgentSkillList,
  PutSkillAttachmentRequest,
  PutSkillDefaultInstallRequest,
  RegisterSkillRequest,
  RegisterSkillResponse,
  RevertSkillRequest,
  RevertSkillResponse,
  ReviewSkillVersionRequest,
  SkillAttachmentResponse,
  SkillDefaultInstallResponse,
  SkillGitSource,
  SkillList,
  SkillVersion,
  SkillVersionChangeResponse,
  SkillVersionFiles,
} from "@werft-ai/contracts";
import type { CheckpointObjectStore } from "@werft-ai/runtime-core";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  OUTRANKED,
  requireAllowedUnrecorded,
  requirePermitted,
  SessionServiceError,
} from "../../access-control/index.ts";
import {
  createExtensionBundleService,
  type RepositoryAccess,
} from "../bundles/bundle-service.ts";
import type {
  BundleInputFile,
  BundleIssue,
  BundleLimits,
  CanonicalBundleFile,
} from "../bundles/bundle-validator.ts";
import { isDocument } from "../bundles/bundle-validator.ts";
import type {
  AttachmentReceiptResult,
  ExtensionBundle,
  ExtensionBundleStore,
} from "../ports/extension-bundle-store.ts";
import type { SkillDefaultInstallStore } from "../ports/skill-default-install-store.ts";
import type { SkillGitSource as GitSourceRow } from "../ports/skill-git-source-store.ts";
import type { SkillGateFindingRecord } from "../ports/skill-repository-store.ts";
import { unifiedLineDiff } from "./line-diff.ts";
import { repositoryVersionUsable } from "./repository-version-usable.ts";
import {
  checkBaseline,
  checkSkillVersion,
  type HostExtractor,
} from "./skill-checks.ts";
import { skillDirectoryOf } from "./skill-names.ts";
import {
  gateBlockIssues,
  type RepositorySkillGate,
} from "./skill-repository-gate.ts";

// Skills: one SKILL.md directory per
// registration, stored as a single-skill bundle whose slug is the skill's
// name. Every write is a signed-in console user's; reads follow the
// workspace's and the agent's read rights.

/** A GitHub skill's source as the skill list shows it. */
function skillGitSourceView(source: GitSourceRow): SkillGitSource {
  const check = source.lastCheck;
  return {
    connection_id: source.connectionId,
    installation_id: source.installationId,
    access: source.access,
    repository_id: source.repositoryId,
    repository: source.repository,
    path: source.path,
    ref: source.ref,
    skill_repository_id: source.repositorySourceId,
    last_check:
      check === null
        ? null
        : {
            at: check.at.toISOString(),
            trigger: {
              kind: check.trigger.kind,
              delivery_id: check.trigger.deliveryId,
              user_id: check.trigger.userId,
            },
            commit: check.commit,
            result: check.result,
            version_id: check.versionId,
            issues: check.issues,
          },
  };
}

const refused = (reasonCode: string, message: string, details = {}) =>
  new SessionServiceError("BAD_REQUEST", message, undefined, {
    reason_code: reasonCode,
    ...details,
  });

/** A per-skill control asked of a registered repository's skill. */
const REPOSITORY_SKILL = (message: string) =>
  refused("repository_skill", message);

/** An approval or a change of the current version that does not hold now. */
const VERSION_CONFLICT = (reasonCode: string, message: string) =>
  new SessionServiceError("REVISION_CONFLICT", message, undefined, {
    reason_code: reasonCode,
  });

/** What the gate refused, by each file inside the skill named `name`. */
const GATE_BLOCKED = (name: string, blocks: SkillGateFindingRecord[]) =>
  refused("skill_invalid", "The skill did not pass the checks", {
    issues: gateBlockIssues(`skills/${skillDirectoryOf(name)}/`, blocks),
  });

/**
 * The gate gave no answer, which is not a pass: nothing was written. Asking
 * again is worth it (a slow check or a failing tool can clear), hence `retry`.
 */
const GATE_RETRY_AFTER_SECONDS = 5;
const GATE_UNAVAILABLE = () =>
  new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    "The automatic check gave no answer; nothing was written. Try again",
    { afterSeconds: GATE_RETRY_AFTER_SECONDS },
    { reason_code: "gate_unavailable" },
  );

const SELF_REVIEW = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "Another workspace owner reviews or archives the version you registered",
    undefined,
    { reason_code: "self_review" },
  );

// What each refusal a skill write answers becomes, whichever write answered
// it. Not here: `archived` (archiving answers it when it succeeds),
// `baseline_changed` (an upload's is a bug, an approval's a conflict), and
// what names the skill: `blocked` and an upload's name refusals.
const REFUSALS = {
  not_found: NOT_FOUND,
  bundle_not_found: NOT_FOUND,
  agent_not_found: NOT_FOUND,
  actor_inactive: ACTOR_INACTIVE,
  outranked: OUTRANKED,
  self_review: SELF_REVIEW,
  gate_unavailable: GATE_UNAVAILABLE,
  not_approved: () =>
    refused(
      "version_not_approved",
      "Only an approved version is attached; forbidding a name needs none",
    ),
  unavailable: (result: { availability: string }) =>
    refused(
      "skill_unavailable",
      result.availability === "withdrawn"
        ? "The skill's repository was removed; it is only taken back or forbidden"
        : "The skill is switched off in its repository; it is only taken back or forbidden",
      { availability: result.availability },
    ),
  repository_skill_workspace: () =>
    refused(
      "repository_skill_workspace",
      "A skill of a registered repository is attached to an agent, not to the workspace",
    ),
  attached: () =>
    refused(
      "version_attached",
      "A version a workspace or agent attaches is not archived; take it back first",
    ),
  in_use: ({ sessions }: { sessions: number }) =>
    refused(
      "version_in_use",
      "A session that has not ended runs this version",
      { sessions },
    ),
  current: () =>
    refused(
      "version_current",
      "The skill's current version is not archived; revert or reject it first",
    ),
  repository_skill: () =>
    REPOSITORY_SKILL(
      "This skill follows its repository, so a step back would be undone by the next check; reject the current version instead",
    ),
  moved: () =>
    VERSION_CONFLICT(
      "version_moved",
      "The skill's current version is not the one the change was made on; read it again",
    ),
  not_latest: () =>
    VERSION_CONFLICT(
      "not_latest",
      "Only the one version of this skill waiting for approval can be approved",
    ),
  repository_changed: () =>
    VERSION_CONFLICT(
      "repository_changed",
      "The repository or the skill's switch changed since its automatic check passed this version; check the repository again",
    ),
  repository_unreadable: () =>
    VERSION_CONFLICT(
      "repository_unreadable",
      "GitHub no longer answers for the repository as it was registered, or the skill is switched off or gone from it; nothing of it is approved",
    ),
};
type Refusal = keyof typeof REFUSALS;

// Narrowed by outcome, not by member: `{ outcome: "self_review" | "archived" }`
// comes back as `archived` alone.
type Accepted<R extends { outcome: string }> = R & {
  outcome: Exclude<R["outcome"], Refusal>;
};

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function accepted<R extends { outcome: string }>(
  result: R,
  own: Partial<Record<Refusal, () => SessionServiceError>> = {},
): Accepted<R> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    const outcome = result.outcome as Refusal;
    throw (own[outcome] ?? REFUSALS[outcome])(result as never);
  }
  return result as Accepted<R>;
}

// Registration order: two uploads in flight can take their numbers in the
// other order from their `registered_at` (each is its transaction's start).
const byVersion = (a: ExtensionBundle, b: ExtensionBundle) =>
  (a.version ?? 0) - (b.version ?? 0) ||
  a.registeredAt.getTime() - b.registeredAt.getTime();

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const lenient = new TextDecoder("utf-8", { ignoreBOM: true });
// biome-ignore lint/suspicious/noControlCharactersInRegex: showing control characters is the point
const CONTROL = /[\u{0}-\u{8}\u{B}\u{C}\u{E}-\u{1F}\u{7F}]/gu;

/**
 * The text a reviewer reads. A document (by its extension) that is not
 * clean UTF-8 is still shown, as the checks read it: bad bytes as U+FFFD
 * and control characters as their visible symbols (U+2400 to U+2421).
 * Other files that are not text are null.
 */
function textOf(path: string, bytes: Uint8Array): string | null {
  if (!bytes.includes(0)) {
    try {
      return decoder.decode(bytes);
    } catch {
      // shown below when it is a document
    }
  }
  if (!isDocument(path)) return null;
  return lenient
    .decode(bytes)
    .replace(CONTROL, (char) =>
      String.fromCodePoint(
        char === String.fromCodePoint(0x7f)
          ? 0x2421
          : 0x2400 + (char.codePointAt(0) as number),
      ),
    );
}

export function skillVersionViewOf(bundle: ExtensionBundle): SkillVersion {
  return {
    id: bundle.id,
    name: bundle.name,
    version: bundle.version,
    digest: bundle.digest,
    source: bundle.source,
    git:
      bundle.git === null
        ? null
        : {
            repository_id: bundle.git.repositoryId,
            path: bundle.git.path,
            ref: bundle.git.ref,
            commit: bundle.git.commit,
            trigger: {
              kind: bundle.git.trigger.kind,
              delivery_id: bundle.git.trigger.deliveryId,
              user_id: bundle.git.trigger.userId,
            },
          },
    size_bytes: bundle.sizeBytes,
    has_scripts: bundle.manifest.skills.some((skill) => skill.has_scripts),
    description: bundle.manifest.skills[0]?.description ?? null,
    review: bundle.review,
    registered_by: bundle.registeredBy,
    registered_at: bundle.registeredAt.toISOString(),
    reviewed_by: bundle.reviewedBy,
    reviewed_at: bundle.reviewedAt?.toISOString() ?? null,
    archived_at: bundle.archivedAt?.toISOString() ?? null,
    current: bundle.current,
  };
}

export type SkillServiceDeps = {
  authorization: AuthorizationPolicy;
  store: ExtensionBundleStore;
  objects: Pick<CheckpointObjectStore, "get" | "putImmutable">;
  limits?: BundleLimits;
  newId?: () => string;
  /**
   * How `new_url` reads hosts. The bundle service this one builds gets the
   * same one, so the review screen and a repository's gate read alike.
   */
  hosts?: HostExtractor;
  /** The workspace's GitHub skills' sources, for the list. */
  gitSources?: (workspaceId: string) => Promise<GitSourceRow[]>;
  /** Asked before a registered repository's version is approved. */
  repositoryAccess?: RepositoryAccess;
  /** What an upload passes before it is stored and again before it is approved. */
  gate: RepositorySkillGate;
  defaultInstalls: SkillDefaultInstallStore;
};

export function createSkillService(deps: SkillServiceDeps) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const bundles = createExtensionBundleService(deps);
  const workspace = (caller: Caller) =>
    ({ kind: "workspace", id: caller.ownerId }) as const;

  function webUser(caller: Caller): void {
    if (consoleUserOf(caller) === null || !caller.actor?.userId) {
      throw consoleSessionRequired(
        "Skills are changed from a signed-in console session, not with an API key",
      );
    }
  }

  async function version(caller: Caller, id: string) {
    const bundle = await store.find(caller.ownerId, id);
    if (bundle === null) throw NOT_FOUND();
    return bundle;
  }

  async function versionOfName(caller: Caller, name: string, id: string) {
    const bundle = await version(caller, id);
    if (bundle.name !== name) {
      throw refused(
        "version_name_mismatch",
        `Version ${id} is a version of "${bundle.name}", not "${name}"`,
      );
    }
    return bundle;
  }

  function attachmentRefusal(
    result: Exclude<AttachmentReceiptResult, { outcome: "recorded" }>,
  ): never {
    switch (accepted(result).outcome) {
      case "archived":
        throw refused(
          "version_archived",
          "An archived version is not attached",
        );
      case "not_attached":
        throw new Error("a detach outcome reached the attach path");
    }
  }

  async function attach(
    caller: Caller,
    scope: { agentId: string } | null,
    name: string,
    request: PutSkillAttachmentRequest,
  ): Promise<SkillAttachmentResponse> {
    const follow = "follow" in request;
    const versions = (await store.list(caller.ownerId)).filter(
      (row) => row.name === name,
    );
    // A following row names the skill; the store takes any of its versions.
    const bundle = follow
      ? versions[0]
      : await versionOfName(caller, name, request.version_id);
    if (bundle === undefined) throw NOT_FOUND();
    const seen = request.expected_attachment;
    const result = await store.recordAttachment({
      receiptId: newId(),
      workspaceId: caller.ownerId,
      bundleId: bundle.id,
      follow,
      ...(scope === null
        ? { scope: "workspace" as const }
        : { scope: "agent" as const, agentId: scope.agentId }),
      mode: request.mode,
      kind: "attach",
      principal: caller,
      seen: {
        read: seen && {
          bundleId: seen.follows ? null : seen.version_id,
          follows: seen.follows,
          mode: seen.mode,
        },
      },
    });
    if (result.outcome !== "recorded") attachmentRefusal(result);
    // Read again: an approval since the read above may have moved it.
    const current = follow
      ? (await store.list(caller.ownerId)).find(
          (row) => row.name === name && row.current,
        )
      : undefined;
    return {
      name,
      scope: scope === null ? "workspace" : "agent",
      agent_id: scope?.agentId ?? null,
      attachment: {
        version_id: follow ? (current?.id ?? null) : bundle.id,
        follows: follow,
        mode: request.mode,
      },
      receipt_id: result.receiptId,
    };
  }

  async function detach(
    caller: Caller,
    scope: { agentId: string } | null,
    name: string,
  ): Promise<SkillAttachmentResponse> {
    const attached = (
      await store.listAttachments({
        workspaceId: caller.ownerId,
        ...(scope === null ? {} : { agentId: scope.agentId }),
      })
    ).find(
      (row) =>
        row.name === name &&
        row.scope === (scope === null ? "workspace" : "agent"),
    );
    const response = {
      name,
      scope: scope === null ? ("workspace" as const) : ("agent" as const),
      agent_id: scope?.agentId ?? null,
      attachment: null,
    };
    const bundleId = attached?.follows
      ? (await store.list(caller.ownerId)).find((row) => row.name === name)?.id
      : attached?.bundle?.id;
    if (attached === undefined || bundleId === undefined) {
      return { ...response, receipt_id: null };
    }
    const result = await store.recordAttachment({
      receiptId: newId(),
      workspaceId: caller.ownerId,
      bundleId,
      follow: attached.follows,
      ...(scope === null
        ? { scope: "workspace" as const }
        : { scope: "agent" as const, agentId: scope.agentId }),
      kind: "detach",
      principal: caller,
    });
    // An agent deleted since the read took its attachments with it.
    if (
      result.outcome === "not_attached" ||
      result.outcome === "agent_not_found"
    ) {
      return { ...response, receipt_id: null };
    }
    if (result.outcome !== "recorded") attachmentRefusal(result);
    return { ...response, receipt_id: result.receiptId };
  }

  return {
    async list(caller: Caller): Promise<SkillList> {
      await requirePermitted(authorization, caller, "workspace.read", {
        ...workspace(caller),
      });
      const reader = consoleUserOf(caller);
      const [rows, attachments, sources, ofRepositories, defaults, using] =
        await Promise.all([
          store.list(caller.ownerId),
          store.listAttachments({ workspaceId: caller.ownerId }),
          deps.gitSources?.(caller.ownerId) ?? Promise.resolve([]),
          store.repositorySkills(caller.ownerId),
          deps.defaultInstalls.names(caller.ownerId),
          reader && store.agentsUsing(caller.ownerId, reader.id),
        ]);
      const gitByName = new Map(sources.map((one) => [one.name, one]));
      const byName = new Map<string, ExtensionBundle[]>();
      for (const row of rows) {
        // Its repository's screen shows it; no one picks it meanwhile.
        if ((ofRepositories.get(row.name) ?? "ok") !== "ok") continue;
        // A GitHub version with no source row is of a skill registered by
        // path, removed with its source: kept archived, listed nowhere.
        if (row.source === "github" && !gitByName.has(row.name)) continue;
        byName.set(row.name, [...(byName.get(row.name) ?? []), row]);
      }
      return {
        items: [...byName.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([name, versions]) => {
            const attached = attachments.find(
              (row) => row.scope === "workspace" && row.name === name,
            );
            const git = gitByName.get(name);
            return {
              name,
              source:
                git === undefined ? ("upload" as const) : ("github" as const),
              git: git === undefined ? null : skillGitSourceView(git),
              pending_count: versions.filter(
                (row) => row.review === "pending" && row.archivedAt === null,
              ).length,
              versions: versions.sort(byVersion).map(skillVersionViewOf),
              // What the store's attach takes (`recordAttachment`).
              attachable_version_ids: versions
                .filter(
                  (row) =>
                    row.archivedAt === null &&
                    row.review === "approved" &&
                    (!ofRepositories.has(name) || repositoryVersionUsable(row)),
                )
                .map((row) => row.id),
              workspace_attachment:
                attached === undefined
                  ? null
                  : {
                      version_id: attached.bundle?.id ?? null,
                      follows: attached.follows,
                      mode: attached.mode,
                    },
              default_install: defaults.has(name),
              agents: (using?.get(name) ?? []).map(
                ({ pinnedVersionId, ...agent }) => ({
                  ...agent,
                  pinned_version_id: pinnedVersionId,
                }),
              ),
            };
          }),
      };
    },

    /** Whether an agent created from now on starts with the skill. */
    async putDefaultInstall(
      caller: Caller,
      name: string,
      request: PutSkillDefaultInstallRequest,
    ): Promise<SkillDefaultInstallResponse> {
      webUser(caller);
      await requirePermitted(authorization, caller, "workspace.manage", {
        ...workspace(caller),
      });
      const result = accepted(
        await deps.defaultInstalls.set({
          workspaceId: caller.ownerId,
          name,
          defaultInstall: request.default_install,
          principal: caller,
        }),
      );
      switch (result.outcome) {
        case "saved":
          return {
            name,
            default_install: request.default_install,
            receipt_id: result.receiptId,
          };
      }
    },

    async register(
      caller: Caller,
      request: RegisterSkillRequest,
    ): Promise<RegisterSkillResponse> {
      webUser(caller);
      await requirePermitted(authorization, caller, "workspace.manage", {
        ...workspace(caller),
      });
      const root = `skills/${request.name}/`;
      const files: BundleInputFile[] = request.files.map((file) => ({
        path: `${root}${file.path}`,
        kind: "file",
        mode: file.executable === true ? 0o755 : 0o644,
        bytes: new Uint8Array(Buffer.from(file.content_base64, "base64")),
      }));
      const result = accepted(
        await bundles.register({
          principal: caller,
          slug: request.name,
          files,
          label: request.name,
          source: "upload",
          skill: true,
        }),
      );
      switch (result.outcome) {
        case "rejected":
          throw refused("skill_invalid", "The skill did not pass the checks", {
            issues: result.issues.map((issue: BundleIssue) => ({
              path: issue.path.startsWith(root)
                ? issue.path.slice(root.length)
                : issue.path,
              code: issue.code,
              // A message may name another path (a collision); the stored
              // prefix is ours, not the uploader's.
              message: issue.message.replaceAll(root, ""),
            })),
          });
        case "name_taken":
          throw new SessionServiceError(
            "ALREADY_EXISTS",
            `"${request.name}" is the name of an extension bundle registered before skills`,
            undefined,
            { reason_code: "name_taken" },
          );
        case "source_mismatch":
          throw new SessionServiceError(
            "ALREADY_EXISTS",
            `"${request.name}" is a skill from GitHub, or the name the engine calls the repository skill "${request.name}:${request.name}" by, or these files are already a version of another workspace skill; versions of a skill from GitHub come from its repository`,
            undefined,
            { reason_code: "source_mismatch" },
          );
        case "name_retired":
          throw new SessionServiceError(
            "ALREADY_EXISTS",
            `"${request.name}" was a GitHub skill registered by path, which was removed; its versions stay archived and the name is not used again`,
            undefined,
            { reason_code: "name_retired" },
          );
        case "blocked":
          throw GATE_BLOCKED(request.name, result.blocks);
        case "lease_lost":
        case "withheld":
        case "stale":
        case "name_conflict":
        case "baseline_changed":
          throw new Error(`an upload reached the ${result.outcome} path`);
        case "registered":
          return {
            outcome: "registered",
            version: skillVersionViewOf(result.bundle),
            receipt_id: result.receiptId,
          };
        case "already_registered":
          return {
            outcome: "already_registered",
            version: skillVersionViewOf(result.bundle),
            receipt_id: null,
          };
      }
    },

    /**
     * The stored tree, every file whole, and what changed since the version
     * of the name last approved before this one: what a reviewer approves.
     */
    async files(caller: Caller, id: string): Promise<SkillVersionFiles> {
      webUser(caller);
      await requirePermitted(authorization, caller, "workspace.manage", {
        ...workspace(caller),
      });
      const bundle = await version(caller, id);
      const previous = checkBaseline(
        (await store.list(caller.ownerId)).filter(
          (row) => row.name === bundle.name,
        ),
        bundle.id,
      );
      const tree = await bundles.read(caller.ownerId, bundle.digest);
      if (tree === null) throw NOT_FOUND();
      const before =
        previous === null
          ? null
          : await bundles.read(caller.ownerId, previous.digest);
      const old = new Map<string, CanonicalBundleFile>(
        (before?.files ?? []).map((file) => [file.path, file]),
      );
      return {
        version: skillVersionViewOf(bundle),
        previous_approved:
          previous === null ? null : skillVersionViewOf(previous),
        files: tree.files.map((file) => {
          const text = textOf(file.path, file.bytes);
          const earlier = old.get(file.path);
          const change =
            earlier === undefined
              ? ("added" as const)
              : earlier.sha256 === file.sha256 && earlier.mode === file.mode
                ? ("unchanged" as const)
                : ("changed" as const);
          const earlierText =
            earlier === undefined ? null : textOf(earlier.path, earlier.bytes);
          return {
            path: file.path,
            executable: file.mode === 0o755,
            size_bytes: file.bytes.byteLength,
            sha256: file.sha256,
            text,
            change,
            diff:
              change === "changed" &&
              earlier?.sha256 !== file.sha256 &&
              text !== null &&
              earlierText !== null
                ? unifiedLineDiff(earlierText, text)
                : null,
          };
        }),
        removed: (before?.files ?? [])
          .filter((file) => !tree.files.some((now) => now.path === file.path))
          .map((file) => ({
            path: file.path,
            size_bytes: file.bytes.byteLength,
            sha256: file.sha256,
          })),
        checks: checkSkillVersion(
          before?.files ?? null,
          tree.files,
          deps.hosts,
        ),
      };
    },

    async review(
      caller: Caller,
      id: string,
      request: ReviewSkillVersionRequest,
    ): Promise<SkillVersionChangeResponse> {
      webUser(caller);
      const decision = await requireAllowedUnrecorded(
        authorization,
        caller,
        "workspace.manage",
        workspace(caller),
      );
      const result = accepted(
        await bundles.review({
          principal: caller,
          decision,
          bundleId: id,
          review: request.decision,
          ...(request.checked_at === undefined
            ? {}
            : { checkedAt: request.checked_at }),
        }),
      );
      switch (result.outcome) {
        case "reviewed":
          return {
            version: skillVersionViewOf(result.bundle),
            receipt_id: result.receiptId,
          };
        case "unchanged":
          return {
            version: skillVersionViewOf(result.bundle),
            receipt_id: null,
          };
        case "archived":
          throw refused(
            "version_archived",
            "An archived version is not reviewed",
          );
        case "baseline_changed":
          throw VERSION_CONFLICT(
            "baseline_changed",
            "The version before it is no longer the one its automatic check compared it with; check the repository again, then approve the version that check leaves waiting",
          );
        case "blocked": {
          const version = await store.find(caller.ownerId, id);
          throw GATE_BLOCKED(version?.name ?? "", result.blocks);
        }
      }
    },

    async archive(
      caller: Caller,
      id: string,
    ): Promise<SkillVersionChangeResponse> {
      webUser(caller);
      const decision = await requireAllowedUnrecorded(
        authorization,
        caller,
        "workspace.manage",
        workspace(caller),
      );
      const result = accepted(
        await store.archive({
          receiptId: newId(),
          workspaceId: caller.ownerId,
          bundleId: id,
          principal: caller,
          decision,
        }),
      );
      switch (result.outcome) {
        case "archived":
        case "unchanged":
          return {
            version: skillVersionViewOf(result.bundle),
            receipt_id: result.outcome === "archived" ? result.receiptId : null,
          };
      }
    },

    /** Makes another approved version the current one. */
    async revert(
      caller: Caller,
      name: string,
      request: RevertSkillRequest,
    ): Promise<RevertSkillResponse> {
      webUser(caller);
      await requirePermitted(authorization, caller, "workspace.manage", {
        ...workspace(caller),
      });
      const result = accepted(
        await store.revert({
          receiptId: newId(),
          workspaceId: caller.ownerId,
          name,
          bundleId: request.version_id,
          seenBundleId: request.expected_version_id,
          principal: caller,
        }),
        {
          not_approved: () =>
            refused(
              "version_not_approved",
              "Only an approved version becomes the current one",
            ),
        },
      );
      switch (result.outcome) {
        case "archived":
          throw refused(
            "version_archived",
            "An archived version does not become the current one",
          );
        case "reverted":
          return {
            name,
            from: skillVersionViewOf(result.from),
            to: skillVersionViewOf(result.to),
            receipt_id: result.receiptId,
          };
      }
    },

    async putWorkspaceAttachment(
      caller: Caller,
      name: string,
      request: PutSkillAttachmentRequest,
    ): Promise<SkillAttachmentResponse> {
      webUser(caller);
      await requirePermitted(authorization, caller, "workspace.manage", {
        ...workspace(caller),
      });
      return attach(caller, null, name, request);
    },

    async deleteWorkspaceAttachment(
      caller: Caller,
      name: string,
    ): Promise<SkillAttachmentResponse> {
      webUser(caller);
      await requirePermitted(authorization, caller, "workspace.manage", {
        ...workspace(caller),
      });
      return detach(caller, null, name);
    },

    async listAgent(caller: Caller, agentId: string): Promise<AgentSkillList> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      const rows = await store.listAttachments({
        workspaceId: caller.ownerId,
        agentId,
      });
      return {
        items: rows.map((row) => ({
          name: row.name,
          scope: row.scope,
          mode: row.mode,
          follows: row.follows,
          version: row.bundle === null ? null : skillVersionViewOf(row.bundle),
          availability: row.availability,
        })),
      };
    },

    async putAgentAttachment(
      caller: Caller,
      agentId: string,
      name: string,
      request: PutSkillAttachmentRequest,
    ): Promise<SkillAttachmentResponse> {
      webUser(caller);
      await requirePermitted(authorization, caller, "agent.manage", {
        kind: "agent",
        id: agentId,
      });
      return attach(caller, { agentId }, name, request);
    },

    async deleteAgentAttachment(
      caller: Caller,
      agentId: string,
      name: string,
    ): Promise<SkillAttachmentResponse> {
      webUser(caller);
      await requirePermitted(authorization, caller, "agent.manage", {
        kind: "agent",
        id: agentId,
      });
      return detach(caller, { agentId }, name);
    },
  };
}

export type SkillService = ReturnType<typeof createSkillService>;
