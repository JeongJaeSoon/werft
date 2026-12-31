import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor, type TeamActor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import {
  createPostgresAchievementRuleStore,
  insertBuiltinAchievementTypes,
} from "./achievement-rules.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let workspaceId: string;

const store = () => createPostgresAchievementRuleStore(db);

async function owner(): Promise<TeamActor> {
  const userId = randomUUID();
  await db.insert(schema.users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    displayName: "owner",
  });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId, role: "owner" });
  return {
    principal: callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      randomUUID(),
    ),
    workspaceId,
    userId,
  };
}

const receiptOf = async (id: string) =>
  (
    await db
      .select({ result: schema.receipts.result })
      .from(schema.receipts)
      .where(eq(schema.receipts.id, id))
  )[0]?.result;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  workspaceId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  await insertBuiltinAchievementTypes(db, workspaceId);
}, 60_000);

afterEach(async () => {
  await client.close();
});

test("two owners change a value each of the judge's settings: both stay, and each receipt names the one changed", async () => {
  const [first, second] = [await owner(), await owner()];
  const before = await store().getJudge(workspaceId);
  if (before === null) throw new Error("no settings");
  const receipts = [randomUUID(), randomUUID()] as const;
  const max = before.max_per_session + 1;

  await store().setJudge({
    actor: first,
    receiptId: receipts[0],
    change: { on_idle: !before.on_idle },
  });
  const saved = await store().setJudge({
    actor: second,
    receiptId: receipts[1],
    change: { max_per_session: max },
  });

  const after = { ...before, on_idle: !before.on_idle, max_per_session: max };
  expect(saved).toEqual({ outcome: "set", settings: after });
  expect(await store().getJudge(workspaceId)).toEqual(after);
  expect(await receiptOf(receipts[0])).toEqual({
    on_idle_before: before.on_idle,
    on_idle_after: !before.on_idle,
  });
  expect(await receiptOf(receipts[1])).toEqual({
    max_per_session_before: before.max_per_session,
    max_per_session_after: max,
  });
});

test("two owners edit a rule from the same version: the later is refused, and so is one that names no version", async () => {
  const [first, second] = [await owner(), await owner()];
  const category = await store().createCategory({
    actor: first,
    receiptId: randomUUID(),
    name: "Delivery",
  });
  if (category.outcome !== "created") throw new Error(category.outcome);
  const [type] = await store().listTypes(workspaceId);
  if (type === undefined) throw new Error("no type");
  const ruleOf = (title: string) => ({
    category_id: category.category.id,
    title,
    type_id: type.id,
    definition: "Counts as it appears.",
    judge: "always" as const,
    agent_ids: null,
  });
  const made = await store().createRule({
    actor: first,
    receiptId: randomUUID(),
    rule: ruleOf("Counted"),
  });
  if (made.outcome !== "created") throw new Error(made.outcome);
  const edit = async (
    actor: TeamActor,
    title: string,
    expectedVersion: number | undefined,
  ) =>
    (
      await store().createRuleVersion({
        actor,
        receiptId: randomUUID(),
        familyId: made.rule.family_id,
        expectedVersion,
        rule: ruleOf(title),
      })
    ).outcome;

  expect([
    await edit(first, "First", 1),
    await edit(second, "Second", 1),
    await edit(second, "Unseen", undefined),
  ]).toEqual(["created", "rule_changed", "rule_changed"]);
  expect(await store().listRules(workspaceId)).toMatchObject([
    { title: "First", version: 2 },
  ]);
  expect(await edit(second, "Second", 2)).toBe("created");
});
