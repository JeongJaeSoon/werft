import { randomUUID } from "node:crypto";
import type { SkillRepositoryId } from "@werft-ai/contracts";
import type {
  ExtensionBundleReview,
  SkillRepositoryPendingVersion,
  SkillRepositoryStore,
  SourceNameHolder,
} from "@werft-ai/platform";
import {
  checkBaseline,
  repositoryVersionUsable,
  sourceKeyOf,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { unarchivedAgents } from "../../agents/index.ts";
import { DB_NOW, fromDbNow } from "../../db-clock.ts";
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
  lockSkillName,
  recordCheckInTx,
} from "./skill-git-sources.ts";
import {
  approvalRefusal,
  COMMIT_REF,
  detachMovedSkill,
  gateRecordOf,
  issuesOf,
  LEASE_FREE,
  listingOf,
  locked,
  managerOf,
  moveReader,
  ofWorkspace,
  RANK,
  type Row,
  record,
  repositoryOf,
  SWITCH_OFF,
  skillCheckJson,
  skillCheckOf,
  skillCounts,
  syncJson,
  triggerJson,
  triggerOf,
  withCount,
  writeListing,
} from "./skill-repository-rows.ts";

export function createPostgresSkillRepositoryStore(
  db: Database,
): SkillRepositoryStore {
  return {
    async list(workspaceId) {
      const rows = await db
        .select()
        .from(skillRepositories)
        .where(eq(skillRepositories.workspaceId, workspaceId))
        .orderBy(asc(skillRepositories.createdAt), asc(skillRepositories.id));
      const counts = await skillCounts(
        db,
        rows.map((row) => row.id),
      );
      return rows.map((row) => repositoryOf(row, counts.get(row.id) ?? 0));
    },

    async find(workspaceId, id) {
      const [row] = await db
        .select()
        .from(skillRepositories)
        .where(ofWorkspace(workspaceId, id))
        .limit(1);
      return row ? withCount(db, row) : null;
    },

    async skills(workspaceId, id) {
      const rows = await db
        .select({ skill: skillRepositorySkills, repository: skillRepositories })
        .from(skillRepositorySkills)
        .innerJoin(
          skillRepositories,
          eq(skillRepositories.id, skillRepositorySkills.skillRepositoryId),
        )
        .where(ofWorkspace(workspaceId, id))
        .orderBy(asc(skillRepositorySkills.path));
      // Its own source name before it: another repository's directories
      // never share a name with this one's.
      const fullOf = (skill: typeof skillRepositorySkills.$inferSelect) =>
        skill.name === null
          ? null
          : `${rows[0]?.repository.sourceName}:${skill.name}`;
      const names = [
        ...new Set(rows.flatMap(({ skill }) => fullOf(skill) ?? [])),
      ];
      const owners =
        names.length === 0
          ? []
          : await db
              .selectDistinct({
                name: extensionBundles.name,
                source: extensionBundles.source,
              })
              .from(extensionBundles)
              .where(
                and(
                  eq(extensionBundles.workspaceId, workspaceId),
                  inArray(extensionBundles.name, names),
                ),
              );
      const ownerOf = new Map(owners.map((row) => [row.name, row.source]));
      // The skills these directories are, each under the name its first
      // version took, and their current versions.
      const own = await db
        .select({ name: skillGitSources.name, path: skillGitSources.path })
        .from(skillGitSources)
        .where(
          and(
            eq(skillGitSources.workspaceId, workspaceId),
            eq(skillGitSources.repositorySourceId, id),
          ),
        );
      const versions =
        own.length === 0
          ? []
          : await db
              .select()
              .from(extensionBundles)
              .where(
                and(
                  eq(extensionBundles.workspaceId, workspaceId),
                  inArray(
                    extensionBundles.name,
                    own.map((row) => row.name),
                  ),
                ),
              );
      // A current version no session may use (`repositoryVersionUsable`) is
      // none: the next check reads its directory again and stages it.
      const current = versions.filter(
        (row) =>
          row.current &&
          repositoryVersionUsable({
            ...row,
            review: row.review as ExtensionBundleReview,
            gate: gateRecordOf(row.gate),
          }),
      );
      const skillAt = new Map(own.map((row) => [row.path, row.name]));
      // A name whose directory left the source goes to another directory of
      // this repository switched on under it (setSwitch), which is no conflict.
      const presentAt = new Map(
        rows.map(({ skill }) => [skill.path, skill.present]),
      );
      const released = new Set(
        own
          .filter((row) => presentAt.get(row.path) === false)
          .map((row) => row.name),
      );
      const pathOf = new Map(own.map((row) => [row.name, row.path]));
      const currentOf = new Map(current.map((row) => [row.name, row.id]));
      /** The skill's one version waiting for a manager, and whether it may be approved now. */
      const pendingFor = (
        skill: typeof skillRepositorySkills.$inferSelect,
        repository: typeof skillRepositories.$inferSelect,
      ): SkillRepositoryPendingVersion | null => {
        const name = skillAt.get(skill.path);
        if (name === undefined) return null;
        const named = versions.filter((row) => row.name === name);
        const waiting = named
          .filter((row) => row.review === "pending" && row.archivedAt === null)
          .sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
        const row = waiting[0];
        if (row === undefined) return null;
        const gate = gateRecordOf(row.gate);
        const baselineId = checkBaseline(named, row.id)?.id ?? null;
        const baseline = named.find((one) => one.id === gate?.baselineId);
        const current = named.find((one) => one.id === currentOf.get(name));
        const commitOf = (git: unknown) => {
          const commit = record(git).commit;
          return typeof commit === "string" ? commit : null;
        };
        return {
          versionId: row.id,
          version: row.version ?? 0,
          // The commit this pass read: a re-staged version may sit elsewhere now.
          commit: gate?.commit ?? commitOf(row.git),
          baseline:
            baseline === undefined
              ? null
              : {
                  versionId: baseline.id,
                  version: baseline.version ?? 0,
                  commit: commitOf(baseline.git),
                },
          current:
            current === undefined
              ? null
              : {
                  versionId: current.id,
                  version: current.version ?? 0,
                  commit: commitOf(current.git),
                },
          gate,
          refusal: approvalRefusal({
            version: {
              id: row.id,
              digest: row.digest,
              review: row.review,
              gate,
            },
            highestWaitingId: row.id,
            baselineId,
            repository,
            directory: skill,
          }),
        };
      };
      return rows.map(({ skill, repository }) => {
        const full = fullOf(skill);
        return {
          id: skill.id,
          path: skill.path,
          name: skill.name,
          description: skill.description,
          license: skill.license,
          treeSha: skill.treeSha,
          fileCount: skill.fileCount,
          totalBytes: skill.totalBytes,
          hasScripts: skill.hasScripts,
          issues: issuesOf(skill.listingIssues),
          present: skill.present,
          enabled: skill.enabled,
          grantId: skill.enableGrantId,
          skillName: skillAt.get(skill.path) ?? null,
          fullName: full,
          currentVersionId:
            currentOf.get(skillAt.get(skill.path) ?? "") ?? null,
          lastCheck: skillCheckOf(skill.lastGate),
          passedTreeSha: skill.passedTreeSha,
          pendingVersion: pendingFor(skill, repository),
          nameOwner:
            full === null ||
            !ownerOf.has(full) ||
            (released.has(full) && skillAt.get(skill.path) === undefined) ||
            // Gone, its name moved to another directory of this repository.
            (!skill.present && (pathOf.get(full) ?? skill.path) !== skill.path)
              ? null
              : ownerOf.get(full) === "github"
                ? "github"
                : "upload",
          // A directory gone from the source cannot be switched on to take it.
          nameShared:
            skill.present &&
            rows.some(
              ({ skill: other }) =>
                other.present &&
                other.name === skill.name &&
                other.id !== skill.id,
            ),
        };
      });
    },

    register(input) {
      return db.transaction(async (tx) => {
        const manager = await managerOf(tx, input);
        if ("outcome" in manager) return manager;
        // One registration of a GitHub repository at a time, so two cannot
        // both find no row.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`skill_repositories:${input.workspaceId}:${input.github.repositoryId}`}, 0))`,
        );
        const [existing] = await tx
          .select()
          .from(skillRepositories)
          .where(
            and(
              eq(skillRepositories.workspaceId, input.workspaceId),
              eq(skillRepositories.repositoryId, input.github.repositoryId),
            ),
          )
          .limit(1)
          .for("update");
        if (existing && existing.removedAt === null) {
          return {
            outcome: "already_registered",
            repository: await withCount(tx, existing),
          };
        }
        const read = {
          repository: input.github.repository,
          ref: input.ref,
          connectionId: input.connectionId,
          installationId: input.installationId,
          access: input.access,
          ownerId: input.github.ownerId,
          license: input.read.license,
          lastCommit: input.read.commit,
          lastSync: syncJson(
            {
              at: input.at,
              trigger: { kind: "register", userId: manager.userId },
              commit: input.read.commit,
              result: "listed",
              issues: [],
            },
            input.read,
          ),
          lastCheckedAt: input.at,
        };
        let row: Row | undefined;
        if (existing) {
          // A repository keeps the source name it took.
          [row] = await tx
            .update(skillRepositories)
            .set({
              ...read,
              ...LEASE_FREE,
              generation: existing.generation + 1,
              removedAt: null,
              removedBy: null,
              updatedAt: DB_NOW,
            })
            .where(eq(skillRepositories.id, existing.id))
            .returning();
          // A repository comes back with every switch off.
          await tx
            .update(skillRepositorySkills)
            .set({ ...SWITCH_OFF, updatedAt: DB_NOW })
            .where(eq(skillRepositorySkills.skillRepositoryId, existing.id));
        } else {
          // One new source name at a time in a workspace, so two
          // repositories of one name cannot both find it free.
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${`skill_repository_source_names:${input.workspaceId}`}, 0))`,
          );
          // Compared by key, removed repositories too: a name they keep
          // would come back with them.
          const held = await tx
            .select({
              id: skillRepositories.id,
              repository: skillRepositories.repository,
              sourceName: skillRepositories.sourceName,
            })
            .from(skillRepositories)
            .where(eq(skillRepositories.workspaceId, input.workspaceId))
            .orderBy(
              asc(skillRepositories.createdAt),
              asc(skillRepositories.id),
            );
          const holderOf = (name: string) =>
            held.find(
              (one) => sourceKeyOf(one.sourceName) === sourceKeyOf(name),
            );
          const sourceName = input.sourceNames.find(
            (one) => holderOf(one) === undefined,
          );
          if (sourceName === undefined) {
            const holders: SourceNameHolder[] = [];
            for (const name of input.sourceNames) {
              const holder = holderOf(name);
              if (holder && !holders.some((one) => one.id === holder.id)) {
                holders.push({
                  ...holder,
                  id: holder.id as SkillRepositoryId,
                });
              }
            }
            return { outcome: "source_name_taken", holders };
          }
          [row] = await tx
            .insert(skillRepositories)
            .values({
              ...read,
              id: input.id,
              sourceName,
              workspaceId: input.workspaceId,
              repositoryId: input.github.repositoryId,
              createdBy: manager.userId,
            })
            .returning();
        }
        if (!row) throw new Error("skill repository vanished in its tx");
        await writeListing(tx, row, input.read.entries, {
          at: input.at,
          trigger: { kind: "register", userId: manager.userId },
          commit: input.read.commit,
        });
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "register_skill_repository",
          resource: { kind: "workspace", id: input.workspaceId },
          workspaceId: input.workspaceId,
          result: {
            action: existing ? "restore" : "register",
            skill_repository_id: row.id,
            url: input.url,
            repository_id: row.repositoryId,
            repository: row.repository,
            source_name: row.sourceName,
            owner_id: row.ownerId,
            ref: row.ref,
            commit: input.read.commit,
            license: row.license,
            generation: row.generation,
            skills: input.read.entries.length,
          },
        });
        return {
          outcome: existing ? "restored" : "registered",
          repository: repositoryOf(row, input.read.entries.length),
          receiptId: input.receiptId,
        };
      });
    },

    remove(input) {
      return db.transaction(async (tx) => {
        const manager = await managerOf(tx, input);
        if ("outcome" in manager) return manager;
        const row = await locked(tx, input.workspaceId, input.id);
        if (!row) return { outcome: "not_found" };
        if (row.removedAt !== null) {
          return { outcome: "unchanged", repository: await withCount(tx, row) };
        }
        const [removed] = await tx
          .update(skillRepositories)
          .set({
            ...LEASE_FREE,
            generation: row.generation + 1,
            removedAt: DB_NOW,
            removedBy: manager.userId,
            updatedAt: DB_NOW,
          })
          .where(eq(skillRepositories.id, row.id))
          .returning();
        if (!removed) throw new Error("skill repository vanished in its tx");
        const repository = await withCount(tx, removed);
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "remove_skill_repository",
          resource: { kind: "workspace", id: input.workspaceId },
          workspaceId: input.workspaceId,
          result: {
            skill_repository_id: removed.id,
            repository_id: removed.repositoryId,
            repository: removed.repository,
            generation: removed.generation,
            skills: repository.skillCount,
          },
        });
        return { outcome: "removed", repository, receiptId: input.receiptId };
      });
    },

    setRef(input) {
      return db.transaction(async (tx) => {
        const manager = await managerOf(tx, input);
        if ("outcome" in manager) return manager;
        const row = await locked(tx, input.workspaceId, input.id);
        if (!row || row.removedAt !== null) return { outcome: "not_found" };
        // Ahead of `unchanged`: a call made from an older read is told so,
        // whatever the ref now is.
        if (input.ifMatch !== undefined && row.generation !== input.ifMatch) {
          return { outcome: "mismatch", current: row.generation };
        }
        if (row.ref === input.ref) {
          return { outcome: "unchanged", repository: await withCount(tx, row) };
        }
        // The ref was resolved against the row as it was then.
        if (row.generation !== input.generation) return { outcome: "changed" };
        const [updated] = await tx
          .update(skillRepositories)
          .set({
            ref: input.ref,
            generation: row.generation + 1,
            updatedAt: DB_NOW,
          })
          .where(eq(skillRepositories.id, row.id))
          .returning();
        if (!updated) throw new Error("skill repository vanished in its tx");
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "update_skill_repository_ref",
          resource: { kind: "workspace", id: input.workspaceId },
          workspaceId: input.workspaceId,
          result: {
            skill_repository_id: updated.id,
            repository_id: updated.repositoryId,
            from: row.ref,
            to: updated.ref,
            generation: updated.generation,
          },
        });
        return {
          outcome: "updated",
          repository: await withCount(tx, updated),
          receiptId: input.receiptId,
        };
      });
    },

    setAccess(input) {
      return db.transaction(async (tx) => {
        const manager = await managerOf(tx, input);
        if ("outcome" in manager) return manager;
        const row = await locked(tx, input.workspaceId, input.id);
        if (!row || row.removedAt !== null) return { outcome: "not_found" };
        if (input.ifMatch !== undefined && row.generation !== input.ifMatch) {
          return { outcome: "mismatch", current: row.generation };
        }
        if (row.access === "installation") {
          return { outcome: "unchanged", repository: await withCount(tx, row) };
        }
        // The installation was looked up against the row as it was then.
        if (row.generation !== input.generation) return { outcome: "changed" };
        const updated = await moveReader(tx, row, {
          connectionId: input.connectionId,
          installationId: input.installationId,
          access: "installation",
        });
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "update_skill_repository_access",
          resource: { kind: "workspace", id: input.workspaceId },
          workspaceId: input.workspaceId,
          result: {
            skill_repository_id: updated.id,
            repository_id: updated.repositoryId,
            from: row.access,
            to: updated.access,
            connection_id: updated.connectionId,
            installation_id: updated.installationId,
            generation: updated.generation,
          },
        });
        return {
          outcome: "updated",
          repository: await withCount(tx, updated),
          receiptId: input.receiptId,
        };
      });
    },

    moveInstallation(input) {
      return db.transaction(async (tx) => {
        const row = await locked(tx, input.workspaceId, input.id);
        if (
          !row ||
          row.removedAt !== null ||
          row.checkingToken !== input.token ||
          row.generation !== input.generation ||
          row.access !== "installation"
        ) {
          return null;
        }
        const updated = await moveReader(tx, row, {
          connectionId: row.connectionId,
          installationId: input.installationId,
          access: "installation",
        });
        return withCount(tx, updated);
      });
    },

    begin(workspaceId, id, trigger, leaseMs, ifMatch) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({
            removedAt: skillRepositories.removedAt,
            generation: skillRepositories.generation,
            busy: sql<boolean>`${skillRepositories.checkingUntil} IS NOT NULL AND ${skillRepositories.checkingUntil} > clock_timestamp()`,
            again: skillRepositories.checkAgain,
          })
          .from(skillRepositories)
          .where(ofWorkspace(workspaceId, id))
          .limit(1)
          .for("update");
        if (!row || row.removedAt !== null) {
          return { outcome: "not_found" as const };
        }
        if (ifMatch !== undefined && row.generation !== ifMatch) {
          return { outcome: "mismatch" as const, current: row.generation };
        }
        if (row.busy) {
          const kept =
            row.again === null || row.again === undefined
              ? null
              : triggerOf(row.again);
          if (kept === null || RANK[trigger.kind] >= RANK[kept.kind]) {
            await tx
              .update(skillRepositories)
              .set({ checkAgain: triggerJson(trigger) })
              .where(ofWorkspace(workspaceId, id));
          }
          return { outcome: "queued" as const };
        }
        // A trigger kept for a listing whose replica died stays, so the new
        // holder runs it once more.
        const lease = randomUUID();
        await tx
          .update(skillRepositories)
          .set({ checkingUntil: fromDbNow(leaseMs), checkingToken: lease })
          .where(ofWorkspace(workspaceId, id));
        return { outcome: "started" as const, token: lease };
      });
    },

    finish(workspaceId, id, leaseMs, lease) {
      return db.transaction(async (tx) => {
        const row = await locked(tx, workspaceId, id);
        if (!row || row.checkingToken !== lease) return null;
        const kept =
          row.checkAgain === null || row.checkAgain === undefined
            ? null
            : triggerOf(row.checkAgain);
        await tx
          .update(skillRepositories)
          .set({
            checkingUntil: kept === null ? null : fromDbNow(leaseMs),
            checkingToken: kept === null ? null : lease,
            checkAgain: null,
          })
          .where(eq(skillRepositories.id, row.id));
        return kept;
      });
    },

    record(input) {
      return db.transaction(async (tx) => {
        const row = await locked(tx, input.workspaceId, input.id);
        if (
          !row ||
          row.removedAt !== null ||
          row.checkingToken !== input.token ||
          row.generation !== input.generation
        ) {
          return false;
        }
        await tx
          .update(skillRepositories)
          .set({
            lastSync: syncJson(
              input.sync,
              input.read ?? listingOf(row.lastSync),
            ),
            lastCheckedAt: input.dayFrom ?? input.sync.at,
            ...(input.read === null
              ? {}
              : {
                  lastCommit: input.read.commit,
                  license: input.read.license,
                }),
            updatedAt: DB_NOW,
          })
          .where(eq(skillRepositories.id, row.id));
        if (input.read !== null) {
          await writeListing(tx, row, input.read.entries, input.sync);
        }
        return true;
      });
    },

    setSwitch(input) {
      return db.transaction(async (tx) => {
        const manager = await managerOf(tx, input);
        if ("outcome" in manager) return manager;
        // Turning one on may move the name to it, so the name's lock comes
        // first, then the name's source row, the repository row shared and
        // the directory's row: the order a version's write and a check's
        // record take them in, so none cross. A removal, a restore, a ref
        // change and a listing's write wait behind the shared lock.
        const [named] = input.enabled
          ? await tx
              .select({
                name: skillRepositorySkills.name,
                sourceName: skillRepositories.sourceName,
              })
              .from(skillRepositorySkills)
              .innerJoin(
                skillRepositories,
                eq(
                  skillRepositories.id,
                  skillRepositorySkills.skillRepositoryId,
                ),
              )
              .where(
                and(
                  eq(skillRepositorySkills.skillRepositoryId, input.id),
                  eq(skillRepositorySkills.id, input.skillId),
                ),
              )
              .limit(1)
          : [];
        // The workspace name it takes: `<source>:<SKILL.md name>`.
        const full = named?.name ? `${named.sourceName}:${named.name}` : null;
        if (full !== null) {
          await lockSkillName(tx, input.workspaceId, full);
        }
        const [source] =
          full !== null
            ? await tx
                .select({
                  repositorySourceId: skillGitSources.repositorySourceId,
                  path: skillGitSources.path,
                })
                .from(skillGitSources)
                .where(
                  and(
                    eq(skillGitSources.workspaceId, input.workspaceId),
                    eq(skillGitSources.name, full),
                  ),
                )
                .limit(1)
                .for("update")
            : [];
        const repository = await locked(
          tx,
          input.workspaceId,
          input.id,
          "share",
        );
        if (!repository) return { outcome: "not_found" };
        if (repository.removedAt !== null) return { outcome: "removed" };
        if (
          input.ifMatch !== undefined &&
          repository.generation !== input.ifMatch
        ) {
          return { outcome: "mismatch", current: repository.generation };
        }
        const [skill] = await tx
          .select()
          .from(skillRepositorySkills)
          .where(
            and(
              eq(skillRepositorySkills.skillRepositoryId, repository.id),
              eq(skillRepositorySkills.id, input.skillId),
            ),
          )
          .limit(1)
          .for("update");
        if (!skill) return { outcome: "not_found" };
        if (skill.enabled === input.enabled) return { outcome: "unchanged" };
        // The directory that held the name, when turning this one on moves it.
        let moved: typeof skill | undefined;
        if (input.enabled) {
          // Its name changed before the lock: the call read another row.
          if (skill.name !== (named?.name ?? null)) {
            return { outcome: "mismatch", current: repository.generation };
          }
          if (!skill.present) return { outcome: "missing" };
          if (full === null || issuesOf(skill.listingIssues).length > 0) {
            return { outcome: "unavailable" };
          }
          if (source) {
            if (
              source.repositorySourceId !== repository.id ||
              source.path !== skill.path
            ) {
              // A directory gone from this repository lets go of its name:
              // the skill moved, and this directory takes it on. Gone or
              // listed stays so under the shared lock, so only a gone one is
              // locked: two listed ones never wait on each other.
              const heldAt = and(
                eq(skillRepositorySkills.skillRepositoryId, repository.id),
                eq(skillRepositorySkills.path, source.path),
              );
              const [held] =
                source.repositorySourceId === repository.id
                  ? await tx
                      .select({ present: skillRepositorySkills.present })
                      .from(skillRepositorySkills)
                      .where(heldAt)
                      .limit(1)
                  : [];
              if (!held || held.present) {
                return { outcome: "name_conflict", owner: "github" };
              }
              // A directory that is another skill already keeps that one.
              const [other] = await tx
                .select({ name: skillGitSources.name })
                .from(skillGitSources)
                .where(
                  and(
                    eq(skillGitSources.workspaceId, input.workspaceId),
                    eq(skillGitSources.repositorySourceId, repository.id),
                    eq(skillGitSources.path, skill.path),
                  ),
                )
                .limit(1);
              if (other) return { outcome: "name_conflict", owner: "github" };
              [moved] = await tx
                .select()
                .from(skillRepositorySkills)
                .where(heldAt)
                .limit(1)
                .for("update");
            }
          } else {
            // `skills:skills` is what the engine calls an upload `skills` too.
            const twin = engineTwinOf(full);
            const [held] = await tx
              .select({ source: extensionBundles.source })
              .from(extensionBundles)
              .where(
                and(
                  eq(extensionBundles.workspaceId, input.workspaceId),
                  inArray(
                    extensionBundles.name,
                    twin === null ? [full] : [full, twin],
                  ),
                ),
              )
              .limit(1);
            if (held) {
              return {
                outcome: "name_conflict",
                owner: held.source === "github" ? "github" : "upload",
              };
            }
            if (twin !== null) {
              const [path] = await tx
                .select({ name: skillGitSources.name })
                .from(skillGitSources)
                .where(
                  and(
                    eq(skillGitSources.workspaceId, input.workspaceId),
                    eq(skillGitSources.name, twin),
                  ),
                )
                .limit(1);
              if (path) return { outcome: "name_conflict", owner: "github" };
            }
          }
        }
        await tx
          .update(skillRepositorySkills)
          .set(
            input.enabled
              ? {
                  enabled: true,
                  enabledBy: manager.userId,
                  enabledAt: DB_NOW,
                  // The receipt is the grant: a check that read the switch
                  // under another writes nothing.
                  enableGrantId: input.receiptId,
                  lastGate: null,
                  updatedAt: DB_NOW,
                }
              : { ...SWITCH_OFF, updatedAt: DB_NOW },
          )
          .where(eq(skillRepositorySkills.id, skill.id));
        // The skill moves here: its versions and name come along, the
        // directory it left stays off, and no agent is given it unasked.
        let detached: { agentId: string; mode: "required" }[] = [];
        if (moved && full !== null) {
          await tx
            .update(skillGitSources)
            .set({ path: skill.path, updatedAt: DB_NOW })
            .where(
              and(
                eq(skillGitSources.workspaceId, input.workspaceId),
                eq(skillGitSources.name, full),
              ),
            );
          await tx
            .update(skillRepositorySkills)
            .set({ ...SWITCH_OFF, updatedAt: DB_NOW })
            .where(eq(skillRepositorySkills.id, moved.id));
          detached = await detachMovedSkill(tx, input.workspaceId, full);
        }
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "set_skill_repository_switch",
          resource: { kind: "workspace", id: input.workspaceId },
          workspaceId: input.workspaceId,
          result: {
            action: input.enabled ? "on" : "off",
            skill_repository_id: repository.id,
            repository_id: repository.repositoryId,
            repository: repository.repository,
            generation: repository.generation,
            skill_id: skill.id,
            path: skill.path,
            name:
              skill.name === null
                ? null
                : `${repository.sourceName}:${skill.name}`,
            ...(input.enabled
              ? {
                  ref: repository.ref,
                  commit: repository.lastCommit,
                  tree_sha: skill.treeSha,
                  license: {
                    repository: repository.license,
                    skill: skill.license,
                  },
                }
              : {}),
            ...(moved
              ? {
                  moved_from: { skill_id: moved.id, path: moved.path },
                  // By mode, as lists of ids: a reader who may not use an
                  // agent has its id masked (RECEIPT_AGENT_REFS).
                  detached: {
                    required: detached.map((one) => one.agentId),
                  },
                }
              : {}),
          },
        });
        return { outcome: "updated", receiptId: input.receiptId, detached };
      });
    },

    recordSkillCheck(input) {
      return db.transaction(async (tx) => {
        // The skill's source row first, as a version's write takes it before
        // the repository's and the directory's.
        const [listed] = await tx
          .select({ path: skillRepositorySkills.path })
          .from(skillRepositorySkills)
          .where(
            and(
              eq(skillRepositorySkills.skillRepositoryId, input.id),
              eq(skillRepositorySkills.id, input.skillId),
            ),
          )
          .limit(1);
        if (!listed) return false;
        const [source] = await tx
          .select({ name: skillGitSources.name })
          .from(skillGitSources)
          .where(
            and(
              eq(skillGitSources.workspaceId, input.workspaceId),
              eq(skillGitSources.repositorySourceId, input.id),
              eq(skillGitSources.path, listed.path),
            ),
          )
          .limit(1)
          .for("update");
        const repository = await locked(
          tx,
          input.workspaceId,
          input.id,
          "share",
        );
        if (
          !repository ||
          repository.removedAt !== null ||
          repository.checkingToken !== input.token ||
          repository.generation !== input.generation
        ) {
          return false;
        }
        const written = await tx
          .update(skillRepositorySkills)
          .set({ lastGate: skillCheckJson(input.check), updatedAt: DB_NOW })
          .where(
            and(
              eq(skillRepositorySkills.skillRepositoryId, repository.id),
              eq(skillRepositorySkills.id, input.skillId),
              eq(skillRepositorySkills.enabled, true),
              eq(skillRepositorySkills.enableGrantId, input.grantId),
            ),
          )
          .returning({ id: skillRepositorySkills.id });
        if (written.length === 0) return false;
        if (source && input.sourceCheck !== null) {
          await recordCheckInTx(tx, input.workspaceId, source.name, {
            at: input.check.at,
            trigger: input.sourceCheck.trigger,
            commit: input.check.commit,
            result: input.sourceCheck.result,
            versionId: null,
            issues: input.sourceCheck.issues,
            autoApproval: null,
          });
        }
        return true;
      });
    },

    async repositoryOf(workspaceId, name) {
      const [row] = await db
        .select({ id: skillGitSources.repositorySourceId })
        .from(skillGitSources)
        .where(
          and(
            eq(skillGitSources.workspaceId, workspaceId),
            eq(skillGitSources.name, name),
          ),
        )
        .limit(1);
      return row?.id ?? null;
    },

    async usage(workspaceId, id) {
      const [repository] = await db
        .select({ id: skillRepositories.id })
        .from(skillRepositories)
        .where(ofWorkspace(workspaceId, id))
        .limit(1);
      if (!repository) return null;
      const listed = await db
        .select({
          id: skillRepositorySkills.id,
          path: skillRepositorySkills.path,
        })
        .from(skillRepositorySkills)
        .where(eq(skillRepositorySkills.skillRepositoryId, id))
        .orderBy(asc(skillRepositorySkills.path));
      // The workspace skills its directories are, by the name each took.
      const own = await db
        .select({ name: skillGitSources.name, path: skillGitSources.path })
        .from(skillGitSources)
        .where(
          and(
            eq(skillGitSources.workspaceId, workspaceId),
            eq(skillGitSources.repositorySourceId, id),
          ),
        );
      const names = own.map((row) => row.name);
      const agentsOf = new Map<string, Set<string>>();
      const sessionsOf = new Map<string, Set<string>>();
      const add = (to: Map<string, Set<string>>, name: string, one: string) =>
        to.set(name, (to.get(name) ?? new Set()).add(one));
      if (names.length > 0) {
        const attached = await db
          .select({
            name: extensionAttachments.name,
            agentId: extensionAttachments.agentId,
          })
          .from(extensionAttachments)
          .where(
            and(
              eq(extensionAttachments.workspaceId, workspaceId),
              eq(extensionAttachments.scope, "agent"),
              inArray(extensionAttachments.name, names),
              eq(extensionAttachments.mode, "required"),
            ),
          );
        const live = await unarchivedAgents(
          db,
          workspaceId,
          attached.flatMap((row) => row.agentId ?? []),
        );
        for (const row of attached) {
          if (row.agentId !== null && live.has(row.agentId)) {
            add(agentsOf, row.name, row.agentId);
          }
        }
        // A session keeps the versions it started with, by id.
        const versions = await db
          .select({ id: extensionBundles.id, name: extensionBundles.name })
          .from(extensionBundles)
          .where(
            and(
              eq(extensionBundles.workspaceId, workspaceId),
              inArray(extensionBundles.name, names),
            ),
          );
        const nameOf = new Map(versions.map((row) => [row.id, row.name]));
        for (const pin of await liveSessionsPinning(db, workspaceId, [
          ...nameOf.keys(),
        ])) {
          const name = nameOf.get(pin.bundleId);
          if (name !== undefined) add(sessionsOf, name, pin.sessionId);
        }
      }
      const nameAt = new Map(own.map((row) => [row.path, row.name]));
      const count = (of: Map<string, Set<string>>, path: string) =>
        of.get(nameAt.get(path) ?? "")?.size ?? 0;
      const all = (of: Map<string, Set<string>>) =>
        new Set([...of.values()].flatMap((one) => [...one])).size;
      return {
        agents: all(agentsOf),
        sessions: all(sessionsOf),
        skills: listed.map((skill) => ({
          skillId: skill.id,
          agents: count(agentsOf, skill.path),
          sessions: count(sessionsOf, skill.path),
        })),
      };
    },

    async extend(workspaceId, id, leaseMs, token) {
      const held = await db
        .update(skillRepositories)
        .set({ checkingUntil: fromDbNow(leaseMs) })
        .where(
          and(
            ofWorkspace(workspaceId, id),
            eq(skillRepositories.checkingToken, token),
          ),
        )
        .returning({ id: skillRepositories.id });
      return held.length > 0;
    },

    async due(before, limit, claimMs) {
      // Claimed as a skill's source is: the last check moves to `claimMs`
      // past `before`, so another replica's pass leaves it and one that died
      // before checking it lets it go then; a recorded check overwrites it.
      const claimed = new Date(before.getTime() + claimMs);
      const daily = and(
        sql`${skillRepositories.ref} !~ ${COMMIT_REF}`,
        or(
          isNull(skillRepositories.lastCheckedAt),
          lt(skillRepositories.lastCheckedAt, before),
        ),
      );
      // A trigger kept past its holder's hold: the process that was to run it
      // is gone. Due whenever it was last checked; its check takes a new
      // hold, so the next pass leaves it.
      const orphaned = sql<boolean>`${skillRepositories.checkAgain} IS NOT NULL AND (${skillRepositories.checkingUntil} IS NULL OR ${skillRepositories.checkingUntil} <= clock_timestamp())`;
      return db.transaction(async (tx) => {
        const rows = await tx
          .select({
            workspaceId: skillRepositories.workspaceId,
            id: skillRepositories.id,
            daily: sql<boolean>`coalesce(${daily}, false)`,
          })
          .from(skillRepositories)
          .where(and(isNull(skillRepositories.removedAt), or(daily, orphaned)))
          .orderBy(
            sql`${orphaned} DESC`,
            sql`${skillRepositories.lastCheckedAt} ASC NULLS FIRST`,
          )
          .limit(limit)
          .for("update", { skipLocked: true });
        for (const row of rows) {
          if (!row.daily) continue;
          await tx
            .update(skillRepositories)
            .set({ lastCheckedAt: claimed })
            .where(eq(skillRepositories.id, row.id));
        }
        return rows.map(({ workspaceId, id }) => ({ workspaceId, id }));
      });
    },

    async pushTargets(input) {
      if (input.connectionIds.length === 0) return [];
      const r = skillRepositories;
      const rows = await db
        .select({ workspaceId: r.workspaceId, id: r.id })
        .from(r)
        .where(
          and(
            inArray(r.connectionId, [...input.connectionIds]),
            eq(r.installationId, input.installationId),
            eq(r.repositoryId, input.repositoryId),
            eq(r.access, "installation"),
            isNull(r.removedAt),
            sql`${r.ref} !~ ${COMMIT_REF}`,
            or(
              eq(r.ref, input.ref),
              and(
                sql`${r.ref} NOT LIKE 'refs/%'`,
                or(
                  sql`'refs/heads/' || ${r.ref} = ${input.ref}`,
                  sql`'refs/tags/' || ${r.ref} = ${input.ref}`,
                ),
              ),
            ),
            // Stopped there, only a person or the daily check reads it again.
            sql`coalesce(${r.lastSync} ->> 'result', '') NOT IN ('access_lost', 'owner_changed')`,
            sql`EXISTS (SELECT 1 FROM ${skillRepositorySkills} WHERE ${skillRepositorySkills.skillRepositoryId} = ${r.id} AND ${skillRepositorySkills.enabled})`,
          ),
        );
      return rows.map((row) => ({
        workspaceId: row.workspaceId,
        id: row.id as SkillRepositoryId,
      }));
    },
  };
}
