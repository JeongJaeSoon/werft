import { randomUUID } from "node:crypto";
import type { SkillAvailability, WorkspaceRole } from "@werft-ai/contracts";
import type {
  BundleManifest,
  ExtensionBundle,
  ExtensionBundleReview,
  ExtensionBundleSource,
  ExtensionBundleStore,
  GitVersionInput,
  Principal,
  RegisterExtensionBundleResult,
  RepositoryApprovalInput,
  ReviewExtensionBundleResult,
  SkillRepositorySkillCheck,
} from "@werft-ai/platform";
import { checkBaseline, repositoryVersionUsable } from "@werft-ai/platform";
import { and, desc, eq, isNull, lt, ne } from "drizzle-orm";
import { lockedRole } from "../../access-control/index.ts";
import { UUID } from "../../control-shared.ts";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import {
  extensionBundles,
  skillGitSources,
  skillRepositories,
  skillRepositorySkills,
} from "../../schema.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import {
  engineTwinOf,
  gitVersionJson,
  gitVersionOf,
  lockedManagers,
  lockedSource,
  lockSkillName,
  recordCheckInTx,
} from "../skills/skill-git-sources.ts";
import {
  approvalRefusal,
  gateRecordJson,
  gateRecordOf,
  SWITCH_OFF,
  skillCheckJson,
} from "../skills/skill-repository-rows.ts";

export type Row = typeof extensionBundles.$inferSelect;

export function bundleOf(row: Row): ExtensionBundle {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    digest: row.digest,
    label: row.label,
    source: row.source as ExtensionBundleSource,
    sizeBytes: row.sizeBytes,
    manifest: row.manifest as BundleManifest,
    review: row.review as ExtensionBundleReview,
    registeredBy: row.registeredBy,
    git: gitVersionOf(row.git),
    registeredAt: row.registeredAt,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    version: row.version,
    archivedAt: row.archivedAt,
    current: row.current,
    gate: gateRecordOf(row.gate),
    gateAutoApproved: row.gateAutoApproved,
  };
}

export const ofSkill = (workspaceId: string, name: string) =>
  and(
    eq(extensionBundles.workspaceId, workspaceId),
    eq(extensionBundles.name, name),
  );

/**
 * One change of a skill's versions at a time: its name's lock, then its Git source row's, as a registration takes.
 */
export async function lockSkill(
  tx: Database,
  workspaceId: string,
  name: string,
) {
  await lockSkillName(tx, workspaceId, name);
  return lockedSource(tx, workspaceId, name);
}

export async function currentOf(
  tx: Database,
  workspaceId: string,
  name: string,
): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(extensionBundles)
    .where(and(ofSkill(workspaceId, name), eq(extensionBundles.current, true)))
    .limit(1);
  return row;
}

/**
 * The highest approved, not archived version below `below`; for a
 * registered repository's skill (`ofRepository`), the highest of them
 * `repositoryVersionUsable` says may be handed out.
 */
export async function previousApproved(
  tx: Database,
  workspaceId: string,
  name: string,
  below: number,
  ofRepository = false,
): Promise<Row | undefined> {
  const rows = await tx
    .select()
    .from(extensionBundles)
    .where(
      and(
        ofSkill(workspaceId, name),
        eq(extensionBundles.review, "approved"),
        isNull(extensionBundles.archivedAt),
        lt(extensionBundles.version, below),
      ),
    )
    .orderBy(desc(extensionBundles.version));
  return ofRepository
    ? rows.find((row) =>
        repositoryVersionUsable({ ...bundleOf(row), current: false }),
      )
    : rows[0];
}

/**
 * The version a gate measures the version `id` from (null: content no version
 * holds yet): the rule the check's gate ran by, `checkBaseline`.
 */
async function baselineOf(
  tx: Database,
  workspaceId: string,
  name: string,
  id: string | null,
): Promise<string | null> {
  const named = await tx
    .select({
      id: extensionBundles.id,
      version: extensionBundles.version,
      review: extensionBundles.review,
      registeredAt: extensionBundles.registeredAt,
    })
    .from(extensionBundles)
    .where(ofSkill(workspaceId, name));
  return checkBaseline(named, id)?.id ?? null;
}

/**
 * Closes the skill's other versions still waiting: a registered repository's
 * skill has one version waiting at a time, the one its repository holds now.
 */
async function supersedeOthers(
  tx: Database,
  workspaceId: string,
  name: string,
  keep: string,
): Promise<{ id: string; version: number }[]> {
  const rows = await tx
    .update(extensionBundles)
    .set({ review: "superseded", reviewedBy: null, reviewedAt: DB_NOW })
    .where(
      and(
        ofSkill(workspaceId, name),
        eq(extensionBundles.review, "pending"),
        isNull(extensionBundles.archivedAt),
        ne(extensionBundles.id, keep),
      ),
    )
    .returning({ id: extensionBundles.id, version: extensionBundles.version });
  return rows
    .map((row) => ({ id: row.id, version: row.version as number }))
    .sort((a, b) => a.version - b.version);
}

/**
 * Closes the skill's not archived versions below `version` still awaiting
 * review: a newer one is approved or current, so they leave the review list.
 * `by` is who approved or moved it; null under the sync's auto-approve.
 */
export async function supersedeBelow(
  tx: Database,
  workspaceId: string,
  name: string,
  version: number,
  by: string | null,
): Promise<{ id: string; version: number }[]> {
  const rows = await tx
    .update(extensionBundles)
    .set({ review: "superseded", reviewedBy: by, reviewedAt: DB_NOW })
    .where(
      and(
        ofSkill(workspaceId, name),
        eq(extensionBundles.review, "pending"),
        isNull(extensionBundles.archivedAt),
        lt(extensionBundles.version, version),
      ),
    )
    .returning({ id: extensionBundles.id, version: extensionBundles.version });
  return rows
    .map((row) => ({ id: row.id, version: row.version as number }))
    .sort((a, b) => a.version - b.version);
}

/** Makes `id` the skill's current version, or leaves it none on null. */
export async function makeCurrent(
  tx: Database,
  workspaceId: string,
  name: string,
  id: string | null,
) {
  await tx
    .update(extensionBundles)
    .set({ current: false })
    .where(and(ofSkill(workspaceId, name), eq(extensionBundles.current, true)));
  if (id !== null) {
    await tx
      .update(extensionBundles)
      .set({ current: true })
      .where(eq(extensionBundles.id, id));
  }
}

export async function reread(tx: Database, id: string): Promise<Row> {
  const [row] = await tx
    .select()
    .from(extensionBundles)
    .where(eq(extensionBundles.id, id))
    .limit(1);
  if (!row) throw new Error("extension bundle vanished in its tx");
  return row;
}

/**
 * The skills of registered repositories, by name, and whether a new session
 * takes each: `withdrawn` once the repository is removed, `hidden` while
 * the switch of the directory the skill's source names is off. A source
 * whose directory the listing does not hold is hidden too. A name absent is
 * no repository's skill.
 */
export async function repositorySkills(
  tx: Database,
  workspaceId: string,
  name?: string,
): Promise<Map<string, SkillAvailability>> {
  const skills = new Map<string, SkillAvailability>();
  if (!UUID.test(workspaceId)) return skills;
  const rows = await tx
    .select({
      name: skillGitSources.name,
      removedAt: skillRepositories.removedAt,
      enabled: skillRepositorySkills.enabled,
    })
    .from(skillGitSources)
    .innerJoin(
      skillRepositories,
      and(
        eq(skillRepositories.id, skillGitSources.repositorySourceId),
        eq(skillRepositories.workspaceId, skillGitSources.workspaceId),
      ),
    )
    .leftJoin(
      skillRepositorySkills,
      and(
        eq(skillRepositorySkills.skillRepositoryId, skillRepositories.id),
        eq(skillRepositorySkills.path, skillGitSources.path),
      ),
    )
    .where(
      and(
        eq(skillGitSources.workspaceId, workspaceId),
        name === undefined ? undefined : eq(skillGitSources.name, name),
      ),
    );
  for (const row of rows) {
    skills.set(
      row.name,
      row.removedAt !== null
        ? "withdrawn"
        : row.enabled === true
          ? "ok"
          : "hidden",
    );
  }
  return skills;
}

/** The actor's role when it may manage bundles; otherwise why not. */
export async function managerCheck(
  tx: Database,
  workspaceId: string,
  principal: Principal,
  roles: readonly WorkspaceRole[],
  /** Also whether another manager exists, for the self-review rule. */
  others = false,
): Promise<
  { userId: string; another: boolean } | "actor_inactive" | "outranked"
> {
  const userId = principal.actor?.userId;
  if (!userId) return "actor_inactive";
  const { role, another } = others
    ? await lockedManagers(tx, workspaceId, userId, roles)
    : { role: await lockedRole(tx, workspaceId, userId), another: false };
  if (role === null) return "actor_inactive";
  return roles.includes(role) ? { userId, another } : "outranked";
}

/**
 * A version of a registered repository's skill. Content the gate passed is
 * written waiting, the pass kept with it, until a manager approves it (the
 * review below); content upstream went back to becomes the current version
 * again only where `repositoryVersionUsable` says so. What a write stands
 * on is read again here, under the locks every writer of it takes in this
 * order: the skill's name, its source row, the repository's row (shared)
 * and the listed directory's. A removal, a restore, a ref change, a check
 * taken over, the switch turned off or on again: any of them since the
 * check read GitHub, and nothing is written.
 */
export async function registerRepositoryVersion(
  tx: Database,
  input: Parameters<ExtensionBundleStore["register"]>[0],
  git: GitVersionInput,
  basis: RepositoryApprovalInput,
): Promise<RegisterExtensionBundleResult> {
  const { workspaceId, name } = input;
  const source = await lockSkill(tx, workspaceId, name);
  const [repository] = await tx
    .select()
    .from(skillRepositories)
    .where(
      and(
        eq(skillRepositories.workspaceId, workspaceId),
        eq(skillRepositories.id, basis.skillRepositoryId),
      ),
    )
    .limit(1)
    .for("share");
  if (
    !repository ||
    repository.removedAt !== null ||
    repository.generation !== basis.generation
  ) {
    return { outcome: "stale" };
  }
  if (repository.checkingToken !== basis.leaseToken) {
    return { outcome: "lease_lost" };
  }
  const [skill] = await tx
    .select()
    .from(skillRepositorySkills)
    .where(
      and(
        eq(skillRepositorySkills.skillRepositoryId, repository.id),
        eq(skillRepositorySkills.id, basis.skillId),
      ),
    )
    .limit(1)
    .for("update");
  if (
    !skill ||
    !skill.enabled ||
    skill.enableGrantId !== basis.grantId ||
    skill.path !== git.location.path
  ) {
    return { outcome: "stale" };
  }
  // What the gate found is kept only with the version it passed.
  const lastGate = (
    result: SkillRepositorySkillCheck["result"],
    versionId: string | null,
  ) =>
    skillCheckJson({
      at: git.checkedAt,
      trigger: basis.trigger,
      commit: git.location.commit,
      result,
      versionId,
      issues: [],
      blocks: [],
      warnings: result === "passed" ? (basis.gate?.warnings ?? []) : [],
      notices: result === "passed" ? (basis.gate?.notices ?? []) : [],
    });
  const checked = (
    result: SkillRepositorySkillCheck["result"],
    versionId: string | null,
  ) =>
    tx
      .update(skillRepositorySkills)
      .set({
        lastGate: lastGate(result, versionId),
        ...(result === "passed" ? { passedTreeSha: basis.treeSha } : {}),
        updatedAt: DB_NOW,
      })
      .where(eq(skillRepositorySkills.id, skill.id));

  // The name is this directory's when its source row says so, and free when
  // nothing of the workspace carries it. Anything else is another skill's:
  // an upload, a GitHub skill, another repository's or directory's.
  // So is one the engine calls by the same name: a bare `x` beside `x:x`,
  // or a version whose stored plugin name and directory are this content's
  // under another workspace name (one the migration to qualified names kept).
  const named = await tx
    .select({ version: extensionBundles.version })
    .from(extensionBundles)
    .where(ofSkill(workspaceId, name));
  const twin = engineTwinOf(name);
  const twinHeld =
    twin !== null &&
    ((
      await tx
        .select({ id: extensionBundles.id })
        .from(extensionBundles)
        .where(ofSkill(workspaceId, twin))
        .limit(1)
    ).length > 0 ||
      (
        await tx
          .select({ name: skillGitSources.name })
          .from(skillGitSources)
          .where(
            and(
              eq(skillGitSources.workspaceId, workspaceId),
              eq(skillGitSources.name, twin),
            ),
          )
          .limit(1)
      ).length > 0);
  const [existing] = await tx
    .select()
    .from(extensionBundles)
    .where(
      and(
        eq(extensionBundles.workspaceId, workspaceId),
        eq(extensionBundles.digest, input.digest),
      ),
    )
    .limit(1);
  const elsewhere =
    existing !== undefined &&
    (existing.name !== name || existing.version === null);
  const owned =
    source !== undefined &&
    source.repositorySourceId === repository.id &&
    source.path === skill.path;
  // An update of a skill this directory holds keeps its switch and current
  // version: only this content, which another name's version carries, waits.
  if (owned && elsewhere) {
    await checked("name_conflict", null);
    return { outcome: "name_conflict" };
  }
  const taken =
    elsewhere || (source === undefined ? named.length > 0 || twinHeld : !owned);
  if (taken) {
    await tx
      .update(skillRepositorySkills)
      .set({
        ...SWITCH_OFF,
        lastGate: lastGate("name_conflict", null),
        updatedAt: DB_NOW,
      })
      .where(eq(skillRepositorySkills.id, skill.id));
    await writeSucceededReceipt(tx, input.principal, {
      operation: "set_skill_repository_switch",
      resource: { kind: "workspace", id: workspaceId },
      workspaceId,
      result: {
        action: "off",
        by: "sync",
        reason: "name_conflict",
        skill_repository_id: repository.id,
        repository_id: repository.repositoryId,
        repository: repository.repository,
        generation: repository.generation,
        skill_id: skill.id,
        path: skill.path,
        name,
      },
    });
    return { outcome: "name_conflict" };
  }

  /** Whether the gate measures the version `id` (null: new content) from `baselineId` now. */
  const baselineIs = async (id: string | null, baselineId: string | null) =>
    (await baselineOf(tx, workspaceId, name, id)) === baselineId;
  const sourceChecked = (result: "created" | "unchanged", versionId: string) =>
    recordCheckInTx(tx, workspaceId, name, {
      at: git.checkedAt,
      trigger: git.trigger,
      commit: git.location.commit,
      result,
      versionId,
      issues: [],
      autoApproval: null,
    });
  const gate = basis.gate;
  // The pass a version is written waiting on, for its approval to check.
  const passed = (digest: string) =>
    gate === null
      ? null
      : gateRecordJson({
          digest,
          baselineId: gate.baselineId,
          generation: repository.generation,
          grantId: basis.grantId,
          treeSha: basis.treeSha,
          commit: git.location.commit,
          at: git.checkedAt,
          warnings: gate.warnings,
          notices: gate.notices,
        });
  /**
   * Makes `row`, one `repositoryVersionUsable` says may be, the current
   * version again: upstream went back to it. A version still waiting gives
   * way, since upstream no longer holds it.
   */
  const promote = async (row: Row) => {
    const before = await currentOf(tx, workspaceId, name);
    await makeCurrent(tx, workspaceId, name, row.id);
    const superseded = await supersedeOthers(tx, workspaceId, name, row.id);
    await writeSucceededReceipt(tx, input.principal, {
      id: randomUUID(),
      operation: "approve_extension",
      resource: { kind: "extension_bundle", id: row.id },
      workspaceId: input.principal.ownerId,
      result: {
        digest: row.digest,
        from: "approved",
        review: "approved",
        by: "sync",
        basis: "repository",
        skill_repository_id: repository.id,
        repository_id: repository.repositoryId,
        commit: git.location.commit,
        current: { from: before?.version ?? null, to: row.version },
        ...(superseded.length > 0 ? { superseded } : {}),
      },
    });
    return reread(tx, row.id);
  };
  /**
   * Leaves `row` the one version of the skill waiting, on this pass of the
   * gate. One approved that `repositoryVersionUsable` turns down waits for a
   * manager like new content.
   */
  const wait = async (row: Row) => {
    await tx
      .update(extensionBundles)
      .set({
        review: "pending",
        reviewedBy: null,
        reviewedAt: null,
        current: false,
        gate: passed(row.digest),
        gateAutoApproved: false,
      })
      .where(eq(extensionBundles.id, row.id));
    await supersedeOthers(tx, workspaceId, name, row.id);
    return reread(tx, row.id);
  };

  if (existing) {
    // What a manager rejected or archived stays out, whatever upstream holds.
    if (existing.review === "rejected" || existing.archivedAt !== null) {
      await checked("withheld", existing.id);
      await sourceChecked("unchanged", existing.id);
      return { outcome: "withheld", bundle: bundleOf(existing) };
    }
    // Already current, or an earlier version upstream went back to.
    if (repositoryVersionUsable(bundleOf(existing))) {
      const bundle = existing.current ? existing : await promote(existing);
      await checked("passed", existing.id);
      await sourceChecked("unchanged", existing.id);
      return { outcome: "already_registered", bundle: bundleOf(bundle) };
    }
    // Waiting, closed by a newer one, or approved with no manager's approval
    // over a pass of the gate: it waits again, on this gate's pass against
    // the same baseline only.
    if (gate === null || !(await baselineIs(existing.id, gate.baselineId))) {
      await checked("baseline_changed", null);
      return { outcome: "baseline_changed" };
    }
    const bundle = await wait(existing);
    await checked("passed", existing.id);
    await sourceChecked("unchanged", existing.id);
    return { outcome: "already_registered", bundle: bundleOf(bundle) };
  }

  // New content: the gate must have passed it against the version that is
  // the last approved one now.
  if (gate === null || !(await baselineIs(null, gate.baselineId))) {
    await checked("baseline_changed", null);
    return { outcome: "baseline_changed" };
  }
  const version = Math.max(0, ...named.map((row) => row.version as number)) + 1;
  // Who turned the switch on stands for the skill's first version.
  const by = skill.enabledBy ?? repository.createdBy;
  if (source === undefined) {
    await tx.insert(skillGitSources).values({
      workspaceId,
      name,
      connectionId: repository.connectionId,
      installationId: repository.installationId,
      access: repository.access,
      repositoryId: repository.repositoryId,
      repository: repository.repository,
      path: skill.path,
      ref: git.location.ref,
      // Never true for a repository's skill: the daily pass and the
      // auto-approve of a host from before repositories read this column.
      syncEnabled: false,
      repositorySourceId: repository.id,
      createdBy: by,
    });
  } else {
    // A restored repository may read through another connection, and a ref
    // change moves every skill of it.
    await tx
      .update(skillGitSources)
      .set({
        connectionId: repository.connectionId,
        installationId: repository.installationId,
        access: repository.access,
        repository: repository.repository,
        ref: git.location.ref,
        updatedAt: DB_NOW,
      })
      .where(
        and(
          eq(skillGitSources.workspaceId, workspaceId),
          eq(skillGitSources.name, name),
        ),
      );
  }
  const [inserted] = await tx
    .insert(extensionBundles)
    .values({
      id: input.id,
      workspaceId,
      name,
      digest: input.digest,
      label: input.label,
      source: input.source,
      sizeBytes: input.sizeBytes,
      manifest: input.manifest,
      registeredBy: source === undefined ? by : null,
      git: gitVersionJson(git.location, git.trigger),
      version,
      gate: passed(input.digest),
    })
    .returning();
  if (!inserted) throw new Error("extension bundle vanished in its tx");
  await writeSucceededReceipt(tx, input.principal, {
    id: input.receiptId,
    operation: "register_extension",
    resource: { kind: "extension_bundle", id: inserted.id },
    workspaceId: input.principal.ownerId,
    result: {
      name: inserted.name,
      digest: inserted.digest,
      source: inserted.source,
      size_bytes: inserted.sizeBytes,
      skills: input.manifest.skills.map((one) => one.name),
      version,
      by: "sync",
      basis: "repository",
      skill_repository_id: repository.id,
      git: gitVersionJson(git.location, git.trigger),
    },
  });
  await supersedeOthers(tx, workspaceId, name, inserted.id);
  await checked("passed", inserted.id);
  await sourceChecked("created", inserted.id);
  return {
    outcome: "registered",
    bundle: bundleOf(inserted),
    receiptId: input.receiptId,
  };
}

/**
 * A manager's approval of a registered repository's version, under the locks
 * the review took: the skill's name, its source row, the repository's row
 * (shared), the listed directory's and the version's. It is the one version
 * waiting, on a pass of the gate that holds now (`approvalRefusal`); it
 * becomes the current version, with who approved it.
 */
export async function approveRepositoryVersion(
  tx: Database,
  input: {
    receiptId: string;
    workspaceId: string;
    principal: Principal;
    checkedAt?: string;
  },
  locked: {
    actor: { userId: string };
    row: Row;
    repository?: typeof skillRepositories.$inferSelect;
    directory?: typeof skillRepositorySkills.$inferSelect;
  },
): Promise<ReviewExtensionBundleResult> {
  const { row, repository, directory } = locked;
  const [highest] = await tx
    .select({ id: extensionBundles.id })
    .from(extensionBundles)
    .where(
      and(
        ofSkill(input.workspaceId, row.name),
        eq(extensionBundles.review, "pending"),
        isNull(extensionBundles.archivedAt),
      ),
    )
    .orderBy(desc(extensionBundles.version))
    .limit(1);
  const gate = gateRecordOf(row.gate);
  const refusal = approvalRefusal({
    version: { id: row.id, digest: row.digest, review: row.review, gate },
    highestWaitingId: highest?.id ?? null,
    baselineId: await baselineOf(tx, input.workspaceId, row.name, row.id),
    ...(input.checkedAt === undefined ? {} : { checkedAt: input.checkedAt }),
    repository,
    directory,
  });
  if (refusal !== null || gate === null || repository === undefined) {
    return { outcome: refusal ?? "baseline_changed" };
  }
  const before = await currentOf(tx, input.workspaceId, row.name);
  await tx
    .update(extensionBundles)
    .set({
      review: "approved",
      reviewedBy: locked.actor.userId,
      reviewedAt: DB_NOW,
    })
    .where(eq(extensionBundles.id, row.id));
  await makeCurrent(tx, input.workspaceId, row.name, row.id);
  const superseded = await supersedeOthers(
    tx,
    input.workspaceId,
    row.name,
    row.id,
  );
  await writeSucceededReceipt(tx, input.principal, {
    id: input.receiptId,
    operation: "approve_extension",
    resource: { kind: "extension_bundle", id: row.id },
    workspaceId: input.principal.ownerId,
    result: {
      digest: row.digest,
      from: row.review,
      review: "approved",
      basis: "repository",
      skill_repository_id: repository.id,
      repository_id: repository.repositoryId,
      commit: gate.commit,
      baseline_id: gate.baselineId,
      // Rule names and how many files, never a file's content.
      warnings: gate.warnings.map((finding) => ({
        rule: finding.rule,
        paths: finding.paths.length,
      })),
      license: {
        repository: repository.license,
        skill: directory?.license ?? null,
      },
      current: { from: before?.version ?? null, to: row.version },
      ...(superseded.length > 0 ? { superseded } : {}),
    },
  });
  return {
    outcome: "reviewed",
    bundle: bundleOf(await reread(tx, row.id)),
    receiptId: input.receiptId,
    selfReview: false,
  };
}
