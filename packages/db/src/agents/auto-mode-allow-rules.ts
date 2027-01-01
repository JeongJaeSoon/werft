import { randomUUID } from "node:crypto";
import {
  AUTO_MODE_ALLOW_RULE_CHANGES_MAX,
  type AutoModeAllowRule,
  autoModeAllowRuleRefusal,
  permissionModeOf,
  type ReceiptOperation,
  specSourceSchema,
} from "@werft-ai/contracts";
import type {
  AutoModeAllowRulePlace,
  AutoModeAllowRuleStore,
  Principal,
} from "@werft-ai/platform";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { lockManager, namedPeople } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  autoModeAllowRules,
  receipts,
} from "../schema.ts";
import { receiptFromRow } from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockAgent } from "./agents.ts";

type Change = AutoModeAllowRulePlace & {
  actorUserId: string;
  principal: Principal;
};

const CHANGE_OF = {
  add_auto_mode_allow_rule: "added",
  edit_auto_mode_allow_rule: "edited",
  delete_auto_mode_allow_rule: "deleted",
} as const satisfies Partial<Record<ReceiptOperation, string>>;
/** What a change's receipt keeps of the rule. */
type ChangedText = { text_before: string | null; text_after: string | null };

const ruleOf = (
  row: Pick<
    typeof autoModeAllowRules.$inferSelect,
    "id" | "text" | "updatedBy" | "updatedAt"
  >,
): AutoModeAllowRule => ({
  id: row.id,
  text: row.text,
  updated_by: row.updatedBy,
  updated_at: row.updatedAt.toISOString(),
});

const inPlace = ({ workspaceId, agentId }: AutoModeAllowRulePlace) =>
  and(
    eq(autoModeAllowRules.workspaceId, workspaceId),
    agentId === null
      ? isNull(autoModeAllowRules.agentId)
      : eq(autoModeAllowRules.agentId, agentId),
  );

const oldestFirst = [
  asc(autoModeAllowRules.createdAt),
  asc(autoModeAllowRules.id),
];

const rulesIn = (db: Database, place: AutoModeAllowRulePlace) =>
  db
    .select()
    .from(autoModeAllowRules)
    .where(inPlace(place))
    .orderBy(...oldestFirst);

/** The place's rules with no other change to them under way, or why not. */
async function lockPlace(tx: Database, change: Change) {
  if (!(await lockManager(tx, change.workspaceId, change.actorUserId))) {
    return { outcome: "actor_inactive" as const };
  }
  if (change.agentId === null) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('auto_mode_allow_rules'), hashtext(${change.workspaceId}))`,
    );
  } else if (!(await lockAgent(tx, change.workspaceId, change.agentId))) {
    return { outcome: "not_found" as const };
  }
  return { outcome: "locked" as const, rows: await rulesIn(tx, change) };
}

const receiptOf = (
  tx: Database,
  change: Change,
  operation: keyof typeof CHANGE_OF,
  result: ChangedText & { rule_id: string },
) =>
  writeSucceededReceipt(tx, change.principal, {
    operation,
    resource:
      change.agentId === null
        ? { kind: "workspace", id: change.workspaceId }
        : { kind: "agent", id: change.agentId.toLowerCase() },
    workspaceId: change.workspaceId,
    result,
  });

export function createPostgresAutoModeAllowRuleStore(
  db: Database,
): AutoModeAllowRuleStore {
  return {
    async list(place) {
      if (place.agentId !== null) {
        const [agent] = await db
          .select({ id: agents.id })
          .from(agents)
          .where(
            and(
              eq(agents.id, place.agentId),
              eq(agents.workspaceId, place.workspaceId),
              notDeleted(agents),
            ),
          );
        if (!agent) return null;
      }
      return (await rulesIn(db, place)).map(ruleOf);
    },

    people: (workspaceId, userIds) => namedPeople(db, workspaceId, userIds),

    async inAutoMode(agentId) {
      const [settings] = await db
        .select({ source: agentReleases.specSource })
        .from(agents)
        .innerJoin(agentReleases, eq(agentReleases.id, agents.activeReleaseId))
        .where(eq(agents.id, agentId));
      const source = specSourceSchema.safeParse(settings?.source);
      return source.success ? permissionModeOf(source.data) === "auto" : null;
    },

    async changes(workspaceId, agentId) {
      const rows = await db
        .select()
        .from(receipts)
        .where(
          and(
            eq(receipts.ownerId, workspaceId),
            inArray(receipts.operation, Object.keys(CHANGE_OF)),
            sql`${receipts.targetRef} -> 'resource' = ${JSON.stringify({ kind: "agent", id: agentId.toLowerCase() })}::jsonb`,
          ),
        )
        .orderBy(desc(receipts.createdAt), desc(receipts.id))
        .limit(AUTO_MODE_ALLOW_RULE_CHANGES_MAX);
      return rows.map((row) => {
        const { actor, operation, result } = receiptFromRow(row);
        const texts = result as ChangedText;
        return {
          receipt_id: row.id,
          change: CHANGE_OF[operation as keyof typeof CHANGE_OF],
          text_before: texts.text_before,
          text_after: texts.text_after,
          changed_by: actor?.actor_user_id as string,
          changed_at: row.createdAt.toISOString(),
        };
      });
    },

    add: (change) =>
      db.transaction(async (tx) => {
        const place = await lockPlace(tx, change);
        if (place.outcome !== "locked") return place;
        const refusal = autoModeAllowRuleRefusal(
          place.rows.map((row) => row.text),
          change.text,
        );
        if (refusal) return { outcome: "refused" as const, refusal };
        const now = new Date();
        const row = {
          id: randomUUID(),
          workspaceId: change.workspaceId,
          agentId: change.agentId,
          text: change.text,
          createdAt: now,
          updatedAt: now,
          updatedBy: change.actorUserId,
        };
        await tx.insert(autoModeAllowRules).values(row);
        const receiptId = await receiptOf(
          tx,
          change,
          "add_auto_mode_allow_rule",
          { rule_id: row.id, text_before: null, text_after: row.text },
        );
        return { outcome: "saved" as const, rule: ruleOf(row), receiptId };
      }),

    edit: (change) =>
      db.transaction(async (tx) => {
        const place = await lockPlace(tx, change);
        if (place.outcome !== "locked") return place;
        const ruleId = change.ruleId.toLowerCase();
        const before = place.rows.find((row) => row.id === ruleId);
        if (!before) return { outcome: "not_found" as const };
        if (before.text === change.text) {
          return {
            outcome: "saved" as const,
            rule: ruleOf(before),
            receiptId: null,
          };
        }
        const refusal = autoModeAllowRuleRefusal(
          place.rows.filter((row) => row !== before).map((row) => row.text),
          change.text,
        );
        if (refusal) return { outcome: "refused" as const, refusal };
        const after = {
          text: change.text,
          updatedAt: new Date(),
          updatedBy: change.actorUserId,
        };
        await tx
          .update(autoModeAllowRules)
          .set(after)
          .where(eq(autoModeAllowRules.id, before.id));
        const receiptId = await receiptOf(
          tx,
          change,
          "edit_auto_mode_allow_rule",
          {
            rule_id: before.id,
            text_before: before.text,
            text_after: change.text,
          },
        );
        return {
          outcome: "saved" as const,
          rule: ruleOf({ ...before, ...after }),
          receiptId,
        };
      }),

    remove: (change) =>
      db.transaction(async (tx) => {
        const place = await lockPlace(tx, change);
        if (place.outcome !== "locked") return place;
        const ruleId = change.ruleId.toLowerCase();
        const before = place.rows.find((row) => row.id === ruleId);
        if (!before) return { outcome: "not_found" as const };
        await tx
          .delete(autoModeAllowRules)
          .where(eq(autoModeAllowRules.id, before.id));
        const receiptId = await receiptOf(
          tx,
          change,
          "delete_auto_mode_allow_rule",
          { rule_id: before.id, text_before: before.text, text_after: null },
        );
        return { outcome: "deleted" as const, receiptId };
      }),
  };
}

/** What auto mode is told for one agent's session: its workspace's, then its own. */
export async function autoModeAllowRulesFor(
  db: Database,
  { workspaceId, agentId }: { workspaceId: string; agentId: string },
): Promise<string[]> {
  const rows = await db
    .select({ text: autoModeAllowRules.text })
    .from(autoModeAllowRules)
    .where(
      and(
        eq(autoModeAllowRules.workspaceId, workspaceId),
        or(
          isNull(autoModeAllowRules.agentId),
          eq(autoModeAllowRules.agentId, agentId),
        ),
      ),
    )
    .orderBy(sql`${autoModeAllowRules.agentId} IS NOT NULL`, ...oldestFirst);
  return rows.map((row) => row.text);
}
