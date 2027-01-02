import { randomUUID } from "node:crypto";
import {
  BundleArchiveError,
  type CheckpointObjectStore,
  packBundleTar,
  unpackBundleTar,
} from "@werft-ai/runtime-core";
import type { Principal } from "../../access-control/index.ts";
import type { UnrecordedAllow } from "../../access-control/ports/decision-log.ts";
import type {
  AttachmentReceiptResult,
  ExtensionAttachment,
  ExtensionBundle,
  ExtensionBundleSource,
  ExtensionBundleStore,
  GitVersionInput,
  RepositoryApprovalInput,
  ReviewExtensionBundleResult,
} from "../ports/extension-bundle-store.ts";
import type { SkillGateFindingRecord } from "../ports/skill-repository-store.ts";
import { repositoryVersionUsable } from "../skills/repository-version-usable.ts";
import {
  checkBaseline,
  checkSkillVersion,
  type HostExtractor,
} from "../skills/skill-checks.ts";
import { skillDirectoryOf } from "../skills/skill-names.ts";
import {
  judgeRepositoryVersion,
  type RepositoryGateJudgment,
  type RepositorySkillGate,
} from "../skills/skill-repository-gate.ts";
import {
  type BundleInputFile,
  type BundleIssue,
  type BundleLimits,
  type CanonicalBundleFile,
  DEFAULT_BUNDLE_LIMITS,
  type ValidatedBundle,
  validateExtensionBundle,
} from "./bundle-validator.ts";
import type { ExtensionMode } from "./resolve.ts";
import type { ScheduledCheck } from "./secret-scan.ts";

/**
 * A GitHub version as a check hands it in; the checks and, for a registered
 * repository's skill, the gate are run here.
 */
export type GitRegistration = Omit<GitVersionInput, "repository"> & {
  repository: Omit<RepositoryApprovalInput, "gate"> & {
    /** File names at the repository's root at that commit, for the gate. */
    rootFiles: readonly string[];
  };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGEST = /^[0-9a-f]{64}$/;

/**
 * `workspaces/<id>/bundles/<digest>.tar`. Both parts are checked here, so a
 * crafted id cannot add a path segment and reach into another workspace. A
 * session prefix token never covers this prefix.
 */
export function bundleObjectKey(workspaceId: string, digest: string): string {
  if (!UUID.test(workspaceId)) {
    throw new Error("A bundle object key needs a lowercase workspace uuid.");
  }
  if (!DIGEST.test(digest)) {
    throw new Error("A bundle object key needs a sha256 hex digest.");
  }
  return `workspaces/${workspaceId}/bundles/${digest}.tar`;
}

/** The stored object is damaged or no longer validates; never serve it. */
export class BundleIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BundleIntegrityError";
  }
}

export type RegisterBundleResult =
  | { outcome: "rejected"; issues: BundleIssue[] }
  | { outcome: "registered"; bundle: ExtensionBundle; receiptId: string }
  | { outcome: "already_registered"; bundle: ExtensionBundle }
  /** The gate refused a repository skill's content: no object, no row. */
  | { outcome: "blocked"; blocks: SkillGateFindingRecord[] }
  /** The gate gave no answer, which is not a pass: no object, no row. */
  | { outcome: "gate_unavailable"; detail: string }
  | { outcome: "withheld"; bundle: ExtensionBundle }
  | {
      outcome:
        | "actor_inactive"
        | "outranked"
        | "name_taken"
        | "source_mismatch"
        | "name_retired"
        | "lease_lost"
        | "stale"
        | "name_conflict"
        | "baseline_changed";
    };

/** The gate refused a tree, or gave no answer, which is not a pass. */
export type GateRefusal =
  | { outcome: "blocked"; blocks: SkillGateFindingRecord[] }
  | { outcome: "gate_unavailable"; detail: string };

function refusalOf(judgment: RepositoryGateJudgment): GateRefusal | null {
  switch (judgment.kind) {
    case "unavailable":
      return { outcome: "gate_unavailable", detail: judgment.detail };
    case "blocked":
      return { outcome: "blocked", blocks: judgment.blocks };
    default:
      return null;
  }
}

/**
 * The review checks that say what an update changed, for the approval of a
 * repository skill's version. The gate's own warnings already read hidden characters and
 * instruction-like lines; a first version is no update.
 */
const UPDATE_RULES = new Set([
  "large_change",
  "scripts_added",
  "description_changed",
  "new_url",
]);
function updateNotices(
  before: Parameters<typeof checkSkillVersion>[0],
  after: Parameters<typeof checkSkillVersion>[1],
  hosts: HostExtractor | undefined,
): SkillGateFindingRecord[] {
  if (before === null) return [];
  return checkSkillVersion(before, after, hosts)
    .filter((finding) => UPDATE_RULES.has(finding.rule))
    .map(({ rule, paths, samples }) => ({ rule, paths, samples }));
}

/**
 * The only way a bundle gets into the store. The upload is thrown away after
 * validation: what is hashed, packed and stored is the tree the validator
 * rebuilt, so a bundle with hooks/, .mcp.json or bin/ has no path in.
 */
export type RepositoryAccess = (
  workspaceId: string,
  name: string,
) => Promise<"readable" | "unreadable" | "not_repository">;

export function createExtensionBundleService(deps: {
  store: ExtensionBundleStore;
  objects: Pick<CheckpointObjectStore, "get" | "putImmutable">;
  limits?: BundleLimits;
  newId?: () => string;
  /** How `new_url` reads hosts; without it every changed file is unjudged. */
  hosts?: HostExtractor;
  /**
   * What a registered repository's skill passes before it is stored, and an
   * upload before it is stored and again before it is approved.
   */
  gate?: RepositorySkillGate;
  /**
   * Whether GitHub still answers for the repository of the skill `name`,
   * asked before a manager's approval of one of its versions.
   */
  repositoryAccess?: RepositoryAccess;
}) {
  const { store, objects } = deps;
  const limits = deps.limits ?? DEFAULT_BUNDLE_LIMITS;
  const newId = deps.newId ?? randomUUID;

  function judge(
    workspaceId: string,
    before: readonly CanonicalBundleFile[] | null,
    after: readonly CanonicalBundleFile[],
    repositoryRootFiles: readonly string[],
    scheduled?: ScheduledCheck,
  ): Promise<RepositoryGateJudgment> {
    if (deps.gate === undefined) {
      throw new Error("a skill version needs the gate to judge it");
    }
    return judgeRepositoryVersion(
      deps.gate,
      { workspaceId, before, after, repositoryRootFiles },
      scheduled,
    );
  }

  /**
   * An upload is held to a repository version's rules and secret scan, whole:
   * it has no baseline and no repository root, so only blocks count here.
   */
  async function judgeUpload(
    workspaceId: string,
    files: readonly CanonicalBundleFile[],
  ): Promise<GateRefusal | null> {
    return refusalOf(await judge(workspaceId, null, files, []));
  }

  /** What refuses an approval before the store is asked to write it. */
  async function refusedBeforeApproval(
    principal: Principal,
    bundleId: string,
  ): Promise<GateRefusal | { outcome: "repository_unreadable" } | null> {
    const workspaceId = principal.ownerId;
    const bundle = await store.find(workspaceId, bundleId);
    if (bundle === null) return null;
    // An upload that waits from before uploads were judged would otherwise
    // leave on one person's approval; the store's write reads the same
    // digest, so what is judged here is what it approves.
    if (
      bundle.source === "upload" &&
      bundle.review !== "approved" &&
      bundle.archivedAt === null
    ) {
      const tree = await service.read(workspaceId, bundle.digest);
      const refusal =
        tree === null ? null : await judgeUpload(workspaceId, tree.files);
      if (refusal?.outcome === "blocked") {
        await store.recordRefusal({
          receiptId: newId(),
          workspaceId,
          operation: "approve_extension",
          name: bundle.name,
          bundleId: bundle.id,
          blocks: refusal.blocks.map(({ rule, paths }) => ({ rule, paths })),
          principal,
        });
      }
      if (refusal !== null) return refusal;
    }
    // A registered repository's version is approved only while GitHub still
    // answers for the repository: asked here, right before, as the write
    // that follows cannot.
    return (await deps.repositoryAccess?.(workspaceId, bundle.name)) ===
      "unreadable"
      ? { outcome: "repository_unreadable" }
      : null;
  }

  const service = {
    /**
     * `skill: true` registers one skill as the next version of its name: the upload is checked as a person's
     * tree, so it holds one skill and no engine manifest.
     */
    async register(input: {
      principal: Principal;
      /** The workspace's name for it; the slug when left out. */
      name?: string;
      /** The plugin name the engine reads. */
      slug: string;
      files: BundleInputFile[];
      label: string;
      source: ExtensionBundleSource;
      skill?: boolean;
      /** A registered repository's version; the principal is its check. */
      git?: GitRegistration;
    }): Promise<RegisterBundleResult> {
      const workspaceId = input.principal.ownerId;
      const skill = input.skill === true;
      const name = input.name ?? input.slug;
      const validation = validateExtensionBundle(
        {
          slug: input.slug,
          files: input.files,
          ...(name === input.slug ? {} : { skill: skillDirectoryOf(name) }),
        },
        limits,
        skill ? "upload" : "stored",
      );
      if (!validation.ok) {
        return { outcome: "rejected", issues: validation.issues };
      }
      const { bundle } = validation;
      // The validator adds plugin.json to what it was given, so a tree at the
      // file-count limit grows past it. Judge the tree that will be stored by
      // the same rules `read` applies, or it would be stored and never served.
      const again = validateExtensionBundle(
        {
          slug: bundle.slug,
          files: bundle.files.map((file) => ({
            path: file.path,
            kind: "file" as const,
            mode: file.mode,
            bytes: file.bytes,
          })),
        },
        limits,
      );
      if (!again.ok) return { outcome: "rejected", issues: again.issues };
      if (again.bundle.digest !== bundle.digest) {
        throw new BundleIntegrityError(
          "The validated tree does not validate to its own digest.",
        );
      }
      // A GitHub version is a skill version: the source checks run there.
      if (input.git !== undefined && !skill) {
        throw new Error("a GitHub version must be registered as a skill");
      }
      if (input.git === undefined) {
        const may = await store.mayManage({
          workspaceId,
          principal: input.principal,
        });
        if (may !== "ok") return { outcome: may };
        const refusal = await judgeUpload(workspaceId, bundle.files);
        if (refusal !== null) {
          if (refusal.outcome === "blocked") {
            await store.recordRefusal({
              receiptId: newId(),
              workspaceId,
              operation: "register_extension",
              name,
              bundleId: null,
              blocks: refusal.blocks.map(({ rule, paths }) => ({
                rule,
                paths,
              })),
              principal: input.principal,
            });
          }
          return refusal;
        }
      }
      // Judged before anything is stored: what the gate refuses leaves no
      // object behind, and no row.
      let git: GitVersionInput | undefined;
      if (input.git !== undefined) {
        const { repository, ...rest } = input.git;
        const { rootFiles, ...approval } = repository;
        // Against what the reviewer's diff starts from; the write compares
        // the baseline again under the lock. Content a version already
        // holds is judged as that version.
        const named = (await store.list(workspaceId)).filter(
          (row) => row.name === name,
        );
        const same = named.find((row) => row.digest === bundle.digest);
        const baseline = checkBaseline(named, same?.id ?? null);
        // One an owner rejected or archived stays out, and one
        // `repositoryVersionUsable` hands out already passed: neither is
        // judged again. Any other is judged like new content, to wait
        // for a manager on this pass.
        if (
          same !== undefined &&
          (same.review === "rejected" ||
            same.archivedAt !== null ||
            repositoryVersionUsable(same))
        ) {
          git = { ...rest, repository: { ...approval, gate: null } };
        } else {
          const previous =
            baseline === null
              ? null
              : ((await service.read(workspaceId, baseline.digest))?.files ??
                null);
          // A push's check and the daily one wait behind the checks and
          // uploads a person waits on, the daily one behind the push's; one
          // whose own deadline passes first is run again by the next.
          const { kind } = repository.trigger;
          const judgment = await judge(
            workspaceId,
            previous,
            bundle.files,
            rootFiles,
            kind === "push" || kind === "daily" ? kind : undefined,
          );
          if (judgment.kind === "unavailable") {
            return { outcome: "gate_unavailable", detail: judgment.detail };
          }
          if (judgment.kind === "blocked") {
            return { outcome: "blocked", blocks: judgment.blocks };
          }
          git = {
            ...rest,
            repository: {
              ...approval,
              gate: {
                baselineId: baseline?.id ?? null,
                warnings: judgment.warnings,
                notices: [
                  ...updateNotices(previous, bundle.files, deps.hosts),
                  ...judgment.notices,
                ],
              },
            },
          };
        }
      }
      const tar = packBundleTar(bundle.files);
      // Object first: a row without its object is a bundle nothing can serve,
      // while an object without a row is unreferenced garbage; the checkpoint
      // collector lists session prefixes only, so nothing collects it yet.
      const key = bundleObjectKey(workspaceId, bundle.digest);
      const put = await objects.putImmutable(key, tar, {
        contentAddressed: true,
      });
      if (put.outcome === "conflict") {
        throw new BundleIntegrityError(
          `Object ${key} already holds different bytes.`,
        );
      }
      const result = await store.register({
        id: newId(),
        receiptId: newId(),
        workspaceId,
        name,
        digest: bundle.digest,
        label: input.label,
        source: input.source,
        sizeBytes: bundle.files.reduce(
          (sum, file) => sum + file.bytes.byteLength,
          0,
        ),
        manifest: bundle.manifest,
        principal: input.principal,
        ...(skill ? { skill: true } : {}),
        ...(git === undefined ? {} : { git }),
      });
      switch (result.outcome) {
        case "registered":
          return {
            outcome: result.outcome,
            bundle: result.bundle,
            receiptId: result.receiptId,
          };
        case "already_registered":
        case "withheld":
          return { outcome: result.outcome, bundle: result.bundle };
        default:
          return { outcome: result.outcome };
      }
    },

    /**
     * The bundle as the engine would read it. The stored tar is unpacked and
     * validated again and must come out with the digest it was stored under,
     * so an object that was swapped or damaged fails closed here.
     */
    async read(
      workspaceId: string,
      digest: string,
    ): Promise<ValidatedBundle | null> {
      const row = await store.findByDigest(workspaceId, digest);
      if (row === null) return null;
      const key = bundleObjectKey(workspaceId, digest);
      const tar = await objects.get(key);
      if (tar === undefined) {
        throw new BundleIntegrityError(`Object ${key} is missing.`);
      }
      let files: BundleInputFile[];
      try {
        files = unpackBundleTar(tar);
      } catch (error) {
        if (error instanceof BundleArchiveError) {
          throw new BundleIntegrityError(`Object ${key}: ${error.message}`);
        }
        throw error;
      }
      // The slug the version was stored under, not its name now: a name
      // may change while the bytes, and so the digest, stay.
      const validation = validateExtensionBundle(
        { slug: row.manifest.slug, files },
        limits,
      );
      if (!validation.ok) {
        throw new BundleIntegrityError(
          `Object ${key} no longer validates: ${validation.issues[0]?.code}`,
        );
      }
      if (validation.bundle.digest !== digest) {
        throw new BundleIntegrityError(
          `Object ${key} does not match its digest.`,
        );
      }
      return validation.bundle;
    },

    async archive(
      workspaceId: string,
      digest: string,
    ): Promise<Uint8Array | null> {
      const bundle = await this.read(workspaceId, digest);
      return bundle === null ? null : packBundleTar(bundle.files);
    },

    async review(input: {
      principal: Principal;
      bundleId: string;
      review: "approved" | "rejected";
      /** The pending version's check the approver saw (`approvalRefusal`). */
      checkedAt?: string;
      /** The request's allow, kept with whatever the review comes to. */
      decision?: UnrecordedAllow;
    }): Promise<ReviewExtensionBundleResult | GateRefusal> {
      const workspaceId = input.principal.ownerId;
      let ended = true;
      try {
        const refusal =
          input.review === "approved"
            ? await refusedBeforeApproval(input.principal, input.bundleId)
            : null;
        if (refusal !== null) return refusal;
        ended = false;
      } finally {
        if (ended && input.decision !== undefined) {
          await store.keepDecision(input.decision);
        }
      }
      return store.review({
        ...(input.decision === undefined ? {} : { decision: input.decision }),
        receiptId: newId(),
        workspaceId,
        bundleId: input.bundleId,
        review: input.review,
        ...(input.checkedAt === undefined
          ? {}
          : { checkedAt: input.checkedAt }),
        principal: input.principal,
      });
    },

    recordAttachment(input: {
      principal: Principal;
      bundleId: string;
      scope?: "agent" | "workspace";
      agentId?: string;
      mode?: ExtensionMode;
      kind: "attach" | "detach";
    }): Promise<AttachmentReceiptResult> {
      return store.recordAttachment({
        receiptId: newId(),
        workspaceId: input.principal.ownerId,
        bundleId: input.bundleId,
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
        ...(input.mode === undefined ? {} : { mode: input.mode }),
        kind: input.kind,
        principal: input.principal,
      });
    },

    listAttachments(input: {
      workspaceId: string;
      agentId?: string;
    }): Promise<ExtensionAttachment[]> {
      return store.listAttachments(input);
    },
  };
  return service;
}
