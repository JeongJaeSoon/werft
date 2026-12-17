import { randomUUID } from "node:crypto";
import type { GitHubRepositoryId, WorkspaceRole } from "@werft-ai/contracts";
import type {
  BundleManifest,
  ExtensionBundleStore,
  ExtensionMode,
  Principal,
} from "@werft-ai/platform";
import { extensionSourceOf, repositoryVersionUsable } from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { lockAgentToChange } from "../../agents/agents.ts";
import { UUID } from "../../control-shared.ts";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import {
  extensionAttachments,
  extensionBundles,
  skillGitSources,
  skillRepositories,
  skillRepositorySkills,
} from "../../schema.ts";
import { liveSessionsPinning } from "../../sessions/index.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import {
  engineTwinOf,
  gitVersionOf,
  lockSkillName,
} from "../skills/skill-git-sources.ts";
import { recordSkillRefusal } from "./refusal-receipt.ts";
import {
  approveRepositoryVersion,
  bundleOf,
  currentOf,
  lockSkill,
  makeCurrent,
  managerCheck,
  ofSkill,
  previousApproved,
  type Row,
  registerRepositoryVersion,
  repositorySkills,
  reread,
  supersedeBelow,
} from "./repository-versions.ts";

export { repositorySkills } from "./repository-versions.ts";

/**
 * What the engine's plugin name is worked out from, for versions a session
 * pinned: each one's manifest plugin name and the repository it was read
 * from. A version row is never deleted, and neither column is ever updated.
 */
export async function pinnedPluginSourcesOf(
  tx: Database,
  ids: readonly string[],
): Promise<Map<string, { slug: string; source: GitHubRepositoryId | null }>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({
      id: extensionBundles.id,
      manifest: extensionBundles.manifest,
      git: extensionBundles.git,
    })
    .from(extensionBundles)
    .where(inArray(extensionBundles.id, [...ids]));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        slug: (row.manifest as BundleManifest).slug,
        source: extensionSourceOf(gitVersionOf(row.git)),
      },
    ]),
  );
}

export function createPostgresExtensionBundleStore(
  db: Database,
): ExtensionBundleStore {
  async function byId(tx: Database, workspaceId: string, id: string) {
    if (!UUID.test(id) || !UUID.test(workspaceId)) return undefined;
    const [row] = await tx
      .select()
      .from(extensionBundles)
      .where(
        and(
          eq(extensionBundles.workspaceId, workspaceId),
          eq(extensionBundles.id, id.toLowerCase()),
        ),
      )
      .limit(1);
    return row;
  }

  /**
   * How a review or an archive opens: the manager, the skill's lock when the
   * bundle is a version, then the row FOR UPDATE, which an attach of the
   * version holds FOR SHARE.
   */
  async function lockBundleForManager(
    tx: Database,
    input: {
      workspaceId: string;
      principal: Principal;
      managerRoles: readonly WorkspaceRole[];
      bundleId: string;
    },
    // A review moves the current version, which an open notice follows: its
    // directory's row is locked before the bundle, as a promotion takes them.
    withDirectory = false,
  ): Promise<
    | { outcome: "actor_inactive" | "outranked" | "not_found" }
    | {
        actor: { userId: string; another: boolean };
        row: Row;
        /** Whether the bundle is a version of a registered repository's skill. */
        repositorySkill: boolean;
        repository?: typeof skillRepositories.$inferSelect;
        directory?: typeof skillRepositorySkills.$inferSelect;
      }
  > {
    const actor = await managerCheck(
      tx,
      input.workspaceId,
      input.principal,
      input.managerRoles,
      true,
    );
    if (typeof actor === "string") return { outcome: actor };
    const found = await byId(tx, input.workspaceId, input.bundleId);
    if (!found) return { outcome: "not_found" };
    const source =
      found.version === null
        ? undefined
        : await lockSkill(tx, input.workspaceId, found.name);
    let directory: typeof skillRepositorySkills.$inferSelect | undefined;
    let repository: typeof skillRepositories.$inferSelect | undefined;
    if (withDirectory && source?.repositorySourceId) {
      [repository] = await tx
        .select()
        .from(skillRepositories)
        .where(eq(skillRepositories.id, source.repositorySourceId))
        .limit(1)
        .for("share");
      [directory] = await tx
        .select()
        .from(skillRepositorySkills)
        .where(
          and(
            eq(
              skillRepositorySkills.skillRepositoryId,
              source.repositorySourceId,
            ),
            eq(skillRepositorySkills.path, source.path),
          ),
        )
        .limit(1)
        .for("update");
    }
    const [row] = await tx
      .select()
      .from(extensionBundles)
      .where(
        and(
          eq(extensionBundles.workspaceId, input.workspaceId),
          eq(extensionBundles.id, input.bundleId.toLowerCase()),
        ),
      )
      .limit(1)
      .for("update");
    if (!row) return { outcome: "not_found" };
    return {
      actor,
      row,
      repositorySkill:
        source !== undefined && source.repositorySourceId !== null,
      ...(repository ? { repository } : {}),
      ...(directory ? { directory } : {}),
    };
  }

  return {
    async find(workspaceId, id) {
      const row = await byId(db, workspaceId, id);
      return row ? bundleOf(row) : null;
    },

    async findByDigest(workspaceId, digest) {
      const [row] = await db
        .select()
        .from(extensionBundles)
        .where(
          and(
            eq(extensionBundles.workspaceId, workspaceId),
            eq(extensionBundles.digest, digest),
          ),
        )
        .limit(1);
      return row ? bundleOf(row) : null;
    },

    async list(workspaceId) {
      const rows = await db
        .select()
        .from(extensionBundles)
        .where(eq(extensionBundles.workspaceId, workspaceId))
        .orderBy(asc(extensionBundles.registeredAt), asc(extensionBundles.id));
      return rows.map(bundleOf);
    },

    recordRefusal: (input) => recordSkillRefusal(db, input),
    async mayManage(input) {
      return db.transaction(async (tx) => {
        const actor = await managerCheck(
          tx,
          input.workspaceId,
          input.principal,
          input.managerRoles,
        );
        return typeof actor === "string" ? actor : "ok";
      });
    },

    register(input) {
      return db.transaction(async (tx) => {
        const git = input.git;
        if (git !== undefined) {
          if (input.skill !== true) {
            throw new Error("a repository skill's version is a skill version");
          }
          return registerRepositoryVersion(tx, input, git, git.repository);
        }
        const actor = await managerCheck(
          tx,
          input.workspaceId,
          input.principal,
          input.managerRoles,
        );
        if (typeof actor === "string") return { outcome: actor };
        const sameDigest = async () => {
          const [existing] = await tx
            .select()
            .from(extensionBundles)
            .where(
              and(
                eq(extensionBundles.workspaceId, input.workspaceId),
                eq(extensionBundles.digest, input.digest),
              ),
            )
            .limit(1);
          return existing;
        };
        let version: number | null = null;
        if (input.skill === true) {
          // One registration of a name at a time, so two uploads of new
          // content cannot both take the same next version. A registered
          // repository's skill takes versions from its repository's checks
          // alone (above), never an upload.
          if (await lockSkill(tx, input.workspaceId, input.name)) {
            return { outcome: "source_mismatch" };
          }
          // Nor one whose name the engine calls a repository's skill by.
          const twin = engineTwinOf(input.name);
          if (twin !== null) {
            const [held] = await tx
              .select({ name: skillGitSources.name })
              .from(skillGitSources)
              .where(
                and(
                  eq(skillGitSources.workspaceId, input.workspaceId),
                  eq(skillGitSources.name, twin),
                ),
              )
              .limit(1);
            if (held) return { outcome: "source_mismatch" };
          }
          const named = await tx
            .select({
              version: extensionBundles.version,
              source: extensionBundles.source,
            })
            .from(extensionBundles)
            .where(
              and(
                eq(extensionBundles.workspaceId, input.workspaceId),
                eq(extensionBundles.name, input.name),
              ),
            );
          if (named.some((row) => row.version === null)) {
            return { outcome: "name_taken" };
          }
          // GitHub versions with no source row are a skill registered by
          // path, removed with its source: they stay archived for the
          // sessions that pinned them, and the name is not taken again.
          if (named.some((row) => row.source === "github")) {
            return { outcome: "name_retired" };
          }
          const existing = await sameDigest();
          // The same bytes under another name are that skill's: the engine
          // calls both by the plugin name and directory they hold.
          if (existing && existing.name !== input.name) {
            return { outcome: "source_mismatch" };
          }
          if (existing) {
            return {
              outcome: "already_registered",
              bundle: bundleOf(existing),
            };
          }
          version =
            Math.max(0, ...named.map((row) => row.version as number)) + 1;
        }
        const [inserted] = await tx
          .insert(extensionBundles)
          .values({
            id: input.id,
            workspaceId: input.workspaceId,
            name: input.name,
            digest: input.digest,
            label: input.label,
            source: input.source,
            sizeBytes: input.sizeBytes,
            manifest: input.manifest,
            registeredBy: actor.userId,
            git: null,
            version,
          })
          .onConflictDoNothing()
          .returning();
        if (!inserted) {
          const existing = await sameDigest();
          if (!existing) throw new Error("extension bundle vanished in its tx");
          return { outcome: "already_registered", bundle: bundleOf(existing) };
        }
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
            skills: input.manifest.skills.map((skill) => skill.name),
            ...(version === null ? {} : { version }),
          },
        });
        return {
          outcome: "registered",
          bundle: bundleOf(inserted),
          receiptId: input.receiptId,
        };
      });
    },

    revert(input) {
      return db.transaction(async (tx) => {
        const actor = await managerCheck(
          tx,
          input.workspaceId,
          input.principal,
          input.managerRoles,
        );
        if (typeof actor === "string") return { outcome: actor };
        const source = await lockSkill(tx, input.workspaceId, input.name);
        const [any] = await tx
          .select({ id: extensionBundles.id })
          .from(extensionBundles)
          .where(ofSkill(input.workspaceId, input.name))
          .limit(1);
        if (!any) return { outcome: "not_found" };
        // Its repository decides the current version: the next check would
        // put back what a step down took away.
        if (source && source.repositorySourceId !== null) {
          return { outcome: "repository_skill" };
        }
        const from = await currentOf(tx, input.workspaceId, input.name);
        const to =
          from?.version == null
            ? undefined
            : await previousApproved(
                tx,
                input.workspaceId,
                input.name,
                from.version,
              );
        if (!from || !to) return { outcome: "no_previous_version" };
        await makeCurrent(tx, input.workspaceId, input.name, to.id);
        const superseded = await supersedeBelow(
          tx,
          input.workspaceId,
          input.name,
          to.version as number,
          actor.userId,
        );
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "revert_extension",
          resource: { kind: "extension_bundle", id: to.id },
          workspaceId: input.principal.ownerId,
          result: {
            name: input.name,
            from: { id: from.id, version: from.version, digest: from.digest },
            to: { id: to.id, version: to.version, digest: to.digest },
            ...(superseded.length > 0 ? { superseded } : {}),
          },
        });
        return {
          outcome: "reverted",
          from: bundleOf(await reread(tx, from.id)),
          to: bundleOf(await reread(tx, to.id)),
          receiptId: input.receiptId,
        };
      });
    },

    review(input) {
      return db.transaction(async (tx) => {
        const locked = await lockBundleForManager(tx, input, true);
        if ("outcome" in locked) return locked;
        const { actor, row } = locked;
        if (row.archivedAt !== null) return { outcome: "archived" };
        if (row.review === input.review) {
          return { outcome: "unchanged", bundle: bundleOf(row) };
        }
        // Any manager approves a registered repository's version, once: no
        // person registered it.
        if (locked.repositorySkill && input.review === "approved") {
          return approveRepositoryVersion(tx, input, locked);
        }
        const selfReview = row.registeredBy === actor.userId;
        if (selfReview && actor.another) return { outcome: "self_review" };
        const before =
          row.version === null
            ? undefined
            : await currentOf(tx, input.workspaceId, row.name);
        const [updated] = await tx
          .update(extensionBundles)
          .set({
            review: input.review,
            reviewedBy: actor.userId,
            reviewedAt: DB_NOW,
            current: false,
          })
          .where(eq(extensionBundles.id, row.id))
          .returning();
        if (!updated) throw new Error("extension bundle vanished in its tx");
        // The current version moves forward only to a higher approved one;
        // rejecting the current one falls back a step.
        // Undefined: no current version after this; null: unchanged.
        let after: Row | undefined | null = null;
        if (row.version !== null) {
          if (
            input.review === "approved" &&
            (before === undefined || (before.version ?? 0) < row.version)
          ) {
            after = updated;
          } else if (input.review === "rejected" && row.current) {
            after = await previousApproved(
              tx,
              input.workspaceId,
              row.name,
              row.version,
              locked.repositorySkill,
            );
          }
          if (after !== null) {
            await makeCurrent(
              tx,
              input.workspaceId,
              row.name,
              after?.id ?? null,
            );
          }
        }
        const moved = after !== null;
        const superseded =
          input.review === "approved" && row.version !== null
            ? await supersedeBelow(
                tx,
                input.workspaceId,
                row.name,
                row.version,
                actor.userId,
              )
            : [];
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "approve_extension",
          resource: { kind: "extension_bundle", id: row.id },
          workspaceId: input.principal.ownerId,
          result: {
            digest: row.digest,
            from: row.review,
            review: input.review,
            ...(selfReview ? { self_review: "sole_manager" } : {}),
            ...(moved
              ? {
                  current: {
                    from: before?.version ?? null,
                    to: after?.version ?? null,
                  },
                }
              : {}),
            ...(superseded.length > 0 ? { superseded } : {}),
          },
        });
        return {
          outcome: "reviewed",
          bundle: bundleOf(await reread(tx, row.id)),
          receiptId: input.receiptId,
          selfReview,
        };
      });
    },

    recordAttachment(input) {
      return db.transaction(async (tx) => {
        const scope = input.scope ?? "agent";
        let agentId: string | null = null;
        let userId: string;
        if (scope === "agent") {
          if (!input.agentId || !UUID.test(input.agentId)) {
            return { outcome: "agent_not_found" };
          }
          // The agent's own managers pass as well as the workspace roles.
          const locked = await lockAgentToChange(
            tx,
            {
              principal: input.principal,
              workspaceId: input.workspaceId,
              managerRoles: input.managerRoles,
            },
            input.agentId.toLowerCase(),
          );
          if ("outcome" in locked) {
            return {
              outcome:
                locked.outcome === "not_found"
                  ? "agent_not_found"
                  : locked.outcome,
            };
          }
          const actorId = input.principal.actor?.userId;
          if (!actorId) return { outcome: "actor_inactive" };
          userId = actorId;
          agentId = locked.agent.id;
        } else {
          const actor = await managerCheck(
            tx,
            input.workspaceId,
            input.principal,
            input.managerRoles,
          );
          if (typeof actor === "string") return { outcome: actor };
          userId = actor.userId;
        }
        if (!UUID.test(input.bundleId)) return { outcome: "bundle_not_found" };
        // The name's lock first, as a version's write and a skill's move to
        // another directory take it: a move never misses an attachment
        // checked against the directory it left.
        const [named] = await tx
          .select({ name: extensionBundles.name })
          .from(extensionBundles)
          .where(
            and(
              eq(extensionBundles.workspaceId, input.workspaceId),
              eq(extensionBundles.id, input.bundleId.toLowerCase()),
            ),
          )
          .limit(1);
        if (named) await lockSkillName(tx, input.workspaceId, named.name);
        // FOR SHARE: an archive of this version waits for the attach.
        const [bundle] = await tx
          .select()
          .from(extensionBundles)
          .where(
            and(
              eq(extensionBundles.workspaceId, input.workspaceId),
              eq(extensionBundles.id, input.bundleId.toLowerCase()),
            ),
          )
          .limit(1)
          .for("share");
        if (!bundle) return { outcome: "bundle_not_found" };
        const mode = input.mode ?? "required";
        const follow = input.follow === true;
        // A bundle from before skills has no current version to follow.
        if (follow && (bundle.version === null || mode === "forbidden")) {
          return { outcome: "bundle_not_found" };
        }
        let ofRepository = false;
        if (input.kind === "attach") {
          const availability = (
            await repositorySkills(tx, input.workspaceId, bundle.name)
          ).get(bundle.name);
          ofRepository = availability !== undefined;
          // Every agent would get it, chosen by no one who sets them up.
          if (scope === "workspace" && availability !== undefined) {
            return { outcome: "repository_skill_workspace" };
          }
          if (
            availability !== undefined &&
            availability !== "ok" &&
            mode !== "forbidden"
          ) {
            return { outcome: "unavailable", availability };
          }
        }
        // A GitHub version with no source row is of a skill registered by
        // path, removed with its source: archived for the sessions that
        // pinned it, and attached again by no one, following or not.
        if (input.kind === "attach" && bundle.git !== null && !ofRepository) {
          return { outcome: "archived" };
        }
        if (input.kind === "attach" && !follow) {
          if (bundle.archivedAt !== null) return { outcome: "archived" };
          // Forbidding a name needs no approved content behind it.
          if (mode !== "forbidden" && bundle.review !== "approved") {
            return { outcome: "not_approved" };
          }
          // A registered repository's version is handed to an agent anew only
          // where a manager approved it over a pass of the gate, or it is the
          // current version a gate approved before managers did.
          if (
            mode !== "forbidden" &&
            ofRepository &&
            !repositoryVersionUsable(bundleOf(bundle))
          ) {
            return { outcome: "not_approved" };
          }
        }
        const target = and(
          eq(extensionAttachments.workspaceId, input.workspaceId),
          eq(extensionAttachments.scope, scope),
          agentId === null
            ? isNull(extensionAttachments.agentId)
            : eq(extensionAttachments.agentId, agentId),
          eq(extensionAttachments.name, bundle.name),
        );
        // Delete-then-insert alone lets two attaches of one name both pass the
        // delete and collide on the unique index; serialize per target.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`extension_attachments:${input.workspaceId}:${scope}:${agentId ?? ""}:${bundle.name}`}, 0))`,
        );
        if (input.kind === "attach") {
          await tx.delete(extensionAttachments).where(target);
          await tx.insert(extensionAttachments).values({
            id: randomUUID(),
            workspaceId: input.workspaceId,
            scope,
            agentId,
            bundleId: follow ? null : bundle.id,
            follows: follow,
            name: bundle.name,
            mode,
            createdBy: userId,
          });
        } else {
          const removed = await tx
            .delete(extensionAttachments)
            .where(
              and(
                target,
                follow
                  ? eq(extensionAttachments.follows, true)
                  : eq(extensionAttachments.bundleId, bundle.id),
              ),
            )
            .returning({ id: extensionAttachments.id });
          if (removed.length === 0) return { outcome: "not_attached" };
        }
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation:
            input.kind === "attach" ? "attach_extension" : "detach_extension",
          resource:
            agentId !== null
              ? { kind: "agent", id: agentId }
              : follow
                ? { kind: "skill", id: bundle.name }
                : { kind: "extension_bundle", id: bundle.id },
          workspaceId: input.principal.ownerId,
          result: follow
            ? {
                name: bundle.name,
                follows: true,
                scope,
                ...(input.kind === "attach" ? { mode } : {}),
              }
            : {
                bundle_id: bundle.id,
                digest: bundle.digest,
                scope,
                ...(input.kind === "attach" ? { mode } : {}),
              },
        });
        return { outcome: "recorded", receiptId: input.receiptId };
      });
    },

    archive(input) {
      return db.transaction(async (tx) => {
        const locked = await lockBundleForManager(tx, input);
        if ("outcome" in locked) return locked;
        const { actor, row } = locked;
        if (row.archivedAt !== null) {
          return { outcome: "unchanged", bundle: bundleOf(row) };
        }
        if (row.registeredBy === actor.userId && actor.another) {
          return { outcome: "self_review" };
        }
        const [attached] = await tx
          .select({ id: extensionAttachments.id })
          .from(extensionAttachments)
          .where(eq(extensionAttachments.bundleId, row.id))
          .limit(1);
        if (attached) return { outcome: "attached" };
        // Following attachments point at it; revert or reject it first.
        if (row.current) return { outcome: "current" };
        // A version a session that has not ended was started with.
        const pins = await liveSessionsPinning(tx, input.workspaceId, [row.id]);
        if (pins.length > 0) {
          return { outcome: "in_use" };
        }
        const [updated] = await tx
          .update(extensionBundles)
          .set({ archivedAt: DB_NOW, archivedBy: actor.userId })
          .where(eq(extensionBundles.id, row.id))
          .returning();
        if (!updated) throw new Error("extension bundle vanished in its tx");
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "archive_extension",
          resource: { kind: "extension_bundle", id: row.id },
          workspaceId: input.principal.ownerId,
          result: {
            name: row.name,
            digest: row.digest,
            ...(row.version === null ? {} : { version: row.version }),
            ...(row.registeredBy === actor.userId
              ? { self_review: "sole_manager" }
              : {}),
          },
        });
        return {
          outcome: "archived",
          bundle: bundleOf(updated),
          receiptId: input.receiptId,
        };
      });
    },

    async listAttachments(input) {
      if (!UUID.test(input.workspaceId)) return [];
      if (input.agentId !== undefined && !UUID.test(input.agentId)) return [];
      const current = alias(extensionBundles, "current_bundle");
      const rows = await db
        .select({
          scope: extensionAttachments.scope,
          mode: extensionAttachments.mode,
          name: extensionAttachments.name,
          follows: extensionAttachments.follows,
          pinnedBeforeApproval: extensionAttachments.pinnedBeforeApproval,
          bundle: extensionBundles,
          current,
        })
        .from(extensionAttachments)
        .leftJoin(
          extensionBundles,
          eq(extensionBundles.id, extensionAttachments.bundleId),
        )
        .leftJoin(
          current,
          and(
            eq(extensionAttachments.follows, true),
            eq(current.workspaceId, extensionAttachments.workspaceId),
            eq(current.name, extensionAttachments.name),
            eq(current.current, true),
          ),
        )
        .where(
          and(
            eq(extensionAttachments.workspaceId, input.workspaceId),
            or(
              eq(extensionAttachments.scope, "workspace"),
              input.agentId === undefined
                ? undefined
                : eq(extensionAttachments.agentId, input.agentId),
            ),
          ),
        )
        .orderBy(asc(extensionAttachments.name));
      const skills = await repositorySkills(db, input.workspaceId);
      return rows.map((row) => {
        const bundle = row.follows ? row.current : row.bundle;
        return {
          scope: row.scope as "workspace" | "agent",
          mode: row.mode as ExtensionMode,
          name: row.name,
          follows: row.follows,
          bundle: bundle === null ? null : bundleOf(bundle),
          availability: skills.get(row.name) ?? "ok",
          ofRepository: skills.has(row.name),
          pinnedBeforeApproval: row.pinnedBeforeApproval,
        };
      });
    },

    repositorySkills(workspaceId) {
      return repositorySkills(db, workspaceId);
    },
  };
}
