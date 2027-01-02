import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAuditRetention } from "../access-control/authz-decisions.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { idOf, newWorkspaceAdmin, person } from "../testing/people.ts";
import { createPostgresOutputRetentionSetting } from "./output-retention.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterAll(async () => {
  await client.close();
});

const settingsOf = async (workspaceId: string) => {
  const [row] = await db
    .select({ settings: schema.workspaces.settings })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, workspaceId));
  return row?.settings as Record<string, unknown>;
};

const by = (caller: Caller) => ({
  workspaceId: caller.ownerId,
  actorUserId: idOf(caller),
  principal: caller,
});

async function newPrimaryOwner() {
  const owner = await newWorkspaceAdmin(db);
  await db
    .update(schema.workspaces)
    .set({ primaryOwnerUserId: idOf(owner) })
    .where(eq(schema.workspaces.id, owner.ownerId));
  return owner;
}

test("the period and the audit log's window never change each other", async () => {
  const owner = await newPrimaryOwner();
  const outputs = createPostgresOutputRetentionSetting(db);
  const audit = createPostgresAuditRetention(db);
  const kept: unknown[] = [];
  for (const [outputDays, auditDays] of [
    [30, 400],
    [7, 31],
    [null, 90],
  ] as const) {
    await outputs.setOutputRetentionDays({ ...by(owner), days: outputDays });
    kept.push(await settingsOf(owner.ownerId));
    await audit.setAuditRetentionDays({
      ...by(owner),
      adminUserId: idOf(owner),
      days: auditDays,
    });
    kept.push(await settingsOf(owner.ownerId));
  }
  expect(
    kept.map((each) => {
      const settings = each as Record<string, unknown>;
      return [
        settings.output_retention_days,
        settings.audit_retention_days ?? null,
      ];
    }),
  ).toEqual([
    [30, null],
    [30, 400],
    [7, 400],
    [7, 31],
    [null, 31],
    [null, 90],
  ]);
});

test("the receipt holds the period before and after", async () => {
  const owner = await newPrimaryOwner();
  const outputs = createPostgresOutputRetentionSetting(db);
  const results: unknown[] = [];
  for (const days of [30, null, 7] as const) {
    const id = await outputs.setOutputRetentionDays({ ...by(owner), days });
    const [receipt] = await db
      .select({ result: schema.receipts.result })
      .from(schema.receipts)
      .where(eq(schema.receipts.id, id ?? ""));
    results.push(receipt?.result);
  }
  expect(results).toEqual([
    expect.objectContaining({
      output_retention_days_before: null,
      output_retention_days_after: 30,
    }),
    expect.objectContaining({
      output_retention_days_before: 30,
      output_retention_days_after: null,
    }),
    expect.objectContaining({
      output_retention_days_before: null,
      output_retention_days_after: 7,
    }),
  ]);
});

test("[보안] an owner who is not the primary owner, or no longer is, changes nothing", async () => {
  const owner = await newPrimaryOwner();
  const other = await person(db, owner.ownerId, "owner");
  const outputs = createPostgresOutputRetentionSetting(db);
  expect(
    await outputs.setOutputRetentionDays({ ...by(other), days: 7 }),
  ).toBeNull();
  await db
    .update(schema.workspaces)
    .set({ primaryOwnerUserId: idOf(other) })
    .where(eq(schema.workspaces.id, owner.ownerId));
  expect(
    await outputs.setOutputRetentionDays({ ...by(owner), days: 7 }),
  ).toBeNull();
  expect(
    (await settingsOf(owner.ownerId)).output_retention_days,
  ).toBeUndefined();
});

test("a period no one can choose is not stored", async () => {
  const owner = await newPrimaryOwner();
  await expect(
    createPostgresOutputRetentionSetting(db).setOutputRetentionDays({
      ...by(owner),
      days: 60 as 30,
    }),
  ).rejects.toThrow();
  expect(
    (await settingsOf(owner.ownerId)).output_retention_days,
  ).toBeUndefined();
});
