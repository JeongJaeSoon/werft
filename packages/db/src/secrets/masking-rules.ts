import { randomUUID } from "node:crypto";
import type { MaskingRuleFile, MaskingRuleId } from "@werft-ai/contracts";
import {
  changedRules,
  type MaskingRepositoryRecord,
  type MaskingRuleRecord,
  type MaskingRuleStore,
  type SettingListSection,
  settingsStale,
} from "@werft-ai/platform";
import { and, asc, eq, sql } from "drizzle-orm";
import { lockManager, userDisplayName } from "../access-control/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { maskingRuleSets, maskingRules, sessions } from "../schema.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";

// The masking rules of a workspace. Every change of either source moves the
// set's revision in its own transaction, under the lock of the set's row.

type SetRow = typeof maskingRuleSets.$inferSelect;

/** What a workspace nothing was written for reads as. */
const FIRST_REVISION = 1;

/** The set's row, made on the first change, held to the end of `tx`. */
export async function lockedSet(
  tx: Database,
  workspaceId: string,
): Promise<SetRow> {
  await tx
    .insert(maskingRuleSets)
    .values({ workspaceId, revision: FIRST_REVISION })
    .onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(maskingRuleSets)
    .where(eq(maskingRuleSets.workspaceId, workspaceId))
    .for("update");
  if (row === undefined) throw new Error("the masking rule set is not there");
  return row;
}

export const moveSet = (tx: Database, workspaceId: string) =>
  tx
    .update(maskingRuleSets)
    .set({ revision: sql`${maskingRuleSets.revision} + 1` })
    .where(eq(maskingRuleSets.workspaceId, workspaceId));

export function repositoryOf(
  row: SetRow | undefined,
): MaskingRepositoryRecord | null {
  if (
    row === undefined ||
    row.repositoryId === null ||
    row.repositoryOwnerId === null ||
    row.repositoryName === null ||
    row.branch === null ||
    row.state === null ||
    row.checkedAt === null
  ) {
    return null;
  }
  return {
    id: row.repositoryId,
    ownerId: row.repositoryOwnerId,
    fullName: row.repositoryName,
    branch: row.branch,
    state: row.state,
    issues: row.issues,
    checkedAt: row.checkedAt,
    file:
      row.file === null || row.fileCommit === null || row.fileAppliedAt === null
        ? null
        : {
            text: row.file,
            commit: row.fileCommit,
            appliedAt: row.fileAppliedAt,
          },
  };
}

/** A function: access-control can load this module before it is ready itself. */
const ruleColumns = () => ({
  id: maskingRules.id,
  name: maskingRules.name,
  regex: maskingRules.regex,
  blocksPush: maskingRules.blocksPush,
  revision: maskingRules.revision,
  updatedByUserId: maskingRules.updatedBy,
  updatedByName: userDisplayName(sql`${maskingRules.updatedBy}`),
  updatedAt: maskingRules.updatedAt,
});

/** The screen's rules, by name; the one rule where `id` is named. */
async function rulesOf(
  db: Database,
  workspaceId: string,
  id?: MaskingRuleId,
): Promise<MaskingRuleRecord[]> {
  const rows = await db
    .select(ruleColumns())
    .from(maskingRules)
    .where(
      and(
        eq(maskingRules.workspaceId, workspaceId),
        id === undefined ? undefined : eq(maskingRules.id, id),
      ),
    )
    .orderBy(asc(maskingRules.name));
  return rows.map(({ id, updatedByUserId, updatedByName, ...rule }) => ({
    ...rule,
    id: id as MaskingRuleId,
    updatedBy:
      updatedByUserId === null || updatedByName === null
        ? null
        : { userId: updatedByUserId, displayName: updatedByName },
  }));
}

async function savedRule(
  tx: Database,
  workspaceId: string,
  id: MaskingRuleId,
): Promise<MaskingRuleRecord> {
  const [rule] = await rulesOf(tx, workspaceId, id);
  if (rule === undefined) throw new Error("the saved rule is not readable");
  return rule;
}

/** The screen's rules as the settings file moves them; the company file moves itself. */
export const maskingRulesSection: SettingListSection<Database> = {
  list: "masking_rules",
  async hold(tx, workspaceId) {
    await lockedSet(tx, workspaceId);
  },
  read: async (tx, workspaceId) =>
    (await rulesOf(tx, workspaceId)).map(({ name, regex, blocksPush }) => ({
      id: name,
      entry: { regex, blocks_push: blocksPush } satisfies MaskingRuleFile,
      active: true,
      need: null,
    })),
  async write(tx, { principal, workspaceId, userId }, adds) {
    const store = createPostgresMaskingRuleStore(tx);
    const receipts: string[] = [];
    for (const { id: name, entry } of adds) {
      const receiptId = randomUUID();
      const added = await store.add({
        principal,
        actorUserId: userId,
        workspaceId,
        receiptId,
        setRevision: (await lockedSet(tx, workspaceId)).revision,
        id: randomUUID() as string as MaskingRuleId,
        rule: { name, ...(entry as MaskingRuleFile) },
      });
      if (added.outcome !== "saved") throw settingsStale();
      receipts.push(receiptId);
    }
    return receipts;
  },
};

export function createPostgresMaskingRuleStore(db: Database): MaskingRuleStore {
  /** A rule's receipt: its name and what of it changed, never its pattern. */
  const receipt = (
    tx: Database,
    by: Omit<Parameters<MaskingRuleStore["remove"]>[0], "ifMatch">,
    operation:
      | "create_masking_rule"
      | "update_masking_rule"
      | "delete_masking_rule",
    result: Record<string, unknown>,
  ) =>
    writeSucceededReceipt(tx, by.principal, {
      id: by.receiptId,
      operation,
      resource: { kind: "workspace", id: by.workspaceId },
      workspaceId: by.workspaceId,
      result: { masking_rule_id: by.id, ...result },
    });

  return {
    async revisionOf(owner) {
      const found = db
        .select({
          workspaceId: maskingRuleSets.workspaceId,
          revision: maskingRuleSets.revision,
        })
        .from(maskingRuleSets);
      const [set] = await ("workspaceId" in owner
        ? found.where(eq(maskingRuleSets.workspaceId, owner.workspaceId))
        : found
            .innerJoin(
              sessions,
              eq(sessions.workspaceId, maskingRuleSets.workspaceId),
            )
            .where(eq(sessions.id, owner.sessionId)));
      return set ?? null;
    },

    read: (workspaceId) =>
      db.transaction(
        async (tx) => {
          const [set] = await tx
            .select()
            .from(maskingRuleSets)
            .where(eq(maskingRuleSets.workspaceId, workspaceId));
          return {
            revision: set?.revision ?? FIRST_REVISION,
            repository: repositoryOf(set),
            rules: await rulesOf(tx, workspaceId),
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),

    add: (change) =>
      db.transaction(async (tx) => {
        const { workspaceId, actorUserId, id, rule } = change;
        if (!(await lockManager(tx, workspaceId, actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const set = await lockedSet(tx, workspaceId);
        if (set.revision !== change.setRevision) {
          return { outcome: "set_changed" as const };
        }
        const [added] = await tx
          .insert(maskingRules)
          .values({
            id,
            workspaceId,
            name: rule.name,
            regex: rule.regex,
            blocksPush: rule.blocks_push,
            updatedBy: actorUserId,
          })
          .onConflictDoNothing()
          .returning({ id: maskingRules.id });
        if (added === undefined) return { outcome: "name_taken" as const };
        await moveSet(tx, workspaceId);
        await receipt(tx, change, "create_masking_rule", {
          name: rule.name,
          blocks_push: rule.blocks_push,
        });
        return {
          outcome: "saved" as const,
          rule: await savedRule(tx, workspaceId, id),
        };
      }),

    update: (change) =>
      db.transaction(async (tx) => {
        const { workspaceId, actorUserId, id, rule } = change;
        if (!(await lockManager(tx, workspaceId, actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const set = await lockedSet(tx, workspaceId);
        const [held] = await rulesOf(tx, workspaceId, id);
        if (held === undefined) return { outcome: "not_found" as const };
        // Before the set: the rule itself having moved is what to tell.
        if (held.revision !== change.ifMatch) {
          return { outcome: "mismatch" as const, current: held.revision };
        }
        if (set.revision !== change.setRevision) {
          return { outcome: "set_changed" as const };
        }
        const changed = [
          ...(held.name === rule.name ? [] : ["name"]),
          ...(held.regex === rule.regex ? [] : ["regex"]),
          ...(held.blocksPush === rule.blocks_push ? [] : ["blocks_push"]),
        ];
        if (changed.length === 0) {
          return { outcome: "saved" as const, rule: held, changed: false };
        }
        const [taken] = await tx
          .select({ id: maskingRules.id })
          .from(maskingRules)
          .where(
            and(
              eq(maskingRules.workspaceId, workspaceId),
              eq(maskingRules.name, rule.name),
            ),
          );
        if (taken !== undefined && taken.id !== id) {
          return { outcome: "name_taken" as const };
        }
        await tx
          .update(maskingRules)
          .set({
            name: rule.name,
            regex: rule.regex,
            blocksPush: rule.blocks_push,
            revision: sql`${maskingRules.revision} + 1`,
            updatedBy: actorUserId,
            updatedAt: DB_NOW,
          })
          .where(eq(maskingRules.id, id));
        await moveSet(tx, workspaceId);
        await receipt(tx, change, "update_masking_rule", {
          name: rule.name,
          ...(held.name === rule.name ? {} : { name_before: held.name }),
          blocks_push: rule.blocks_push,
          changed,
        });
        return {
          outcome: "saved" as const,
          rule: await savedRule(tx, workspaceId, id),
          changed: true,
        };
      }),

    remove: (change) =>
      db.transaction(async (tx) => {
        const { workspaceId, actorUserId, id } = change;
        if (!(await lockManager(tx, workspaceId, actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        await lockedSet(tx, workspaceId);
        const [held] = await rulesOf(tx, workspaceId, id);
        if (held === undefined) return { outcome: "not_found" as const };
        if (held.revision !== change.ifMatch) {
          return { outcome: "mismatch" as const, current: held.revision };
        }
        await tx.delete(maskingRules).where(eq(maskingRules.id, id));
        await moveSet(tx, workspaceId);
        await receipt(tx, change, "delete_masking_rule", { name: held.name });
        return { outcome: "removed" as const };
      }),

    removeFile: (change) =>
      db.transaction(async (tx) => {
        const { workspaceId, actorUserId } = change;
        if (!(await lockManager(tx, workspaceId, actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const set = await lockedSet(tx, workspaceId);
        if (set.file === null) return { outcome: "not_found" as const };
        if (set.state !== "unreachable") return { outcome: "visible" as const };
        if (set.revision !== change.ifMatch) {
          return { outcome: "mismatch" as const, current: set.revision };
        }
        const names = changedRules(set.file, null).removed;
        await tx
          .update(maskingRuleSets)
          .set({
            repositoryId: null,
            repositoryOwnerId: null,
            repositoryName: null,
            branch: null,
            state: null,
            issues: [],
            file: null,
            fileCommit: null,
            fileAppliedAt: null,
            // The next pass looks for a company repository anew.
            checkedAt: null,
            claimedUntil: null,
          })
          .where(eq(maskingRuleSets.workspaceId, workspaceId));
        await moveSet(tx, workspaceId);
        await writeSucceededReceipt(tx, change.principal, {
          id: change.receiptId,
          operation: "delete_masking_rule_file",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            repository: set.repositoryName,
            commit: set.fileCommit,
            removed: names,
          },
        });
        return { outcome: "removed" as const, names };
      }),
  };
}
