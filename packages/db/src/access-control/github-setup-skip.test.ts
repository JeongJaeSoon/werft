import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { callerFor } from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresGitHubSetupSkipSetting } from "./workspace-settings.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterAll(async () => {
  await client.close();
});

async function workspace() {
  const id = randomUUID();
  await db.insert(schema.workspaces).values({ id, slug: id, name: "w" });
  return id;
}

async function person(workspaceId: string, role: "admin" | "member") {
  const id = randomUUID();
  await db.insert(schema.users).values({
    id,
    email: `${id}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: role,
  });
  await db.insert(schema.memberships).values({ workspaceId, userId: id, role });
  return id;
}

const skip = (workspaceId: string, actorUserId: string, skipped = true) =>
  createPostgresGitHubSetupSkipSetting(db).setGitHubSetupSkipped({
    workspaceId,
    actorUserId,
    principal: callerFor(
      userPrincipal(actorUserId, workspaceId, "admin"),
      { kind: "web" },
      randomUUID(),
    ),
    skipped,
  });

const stored = async (id: string) =>
  (
    (
      await db
        .select({ settings: schema.workspaces.settings })
        .from(schema.workspaces)
        .where(eq(schema.workspaces.id, id))
    )[0]?.settings as { github_setup_skipped?: boolean }
  ).github_setup_skipped;

test("an owner's skip is kept on the workspace, with the value before and after", async () => {
  const id = await workspace();
  const receiptId = await skip(id, await person(id, "admin"));
  expect(await stored(id)).toBe(true);
  expect(
    await db
      .select({ id: schema.receipts.id, result: schema.receipts.result })
      .from(schema.receipts)
      .where(eq(schema.receipts.operation, "set_github_setup_skipped")),
  ).toEqual([
    {
      id: receiptId as string,
      result: {
        github_setup_skipped_before: false,
        github_setup_skipped_after: true,
      },
    },
  ]);
});

test("[보안] only an owner of that workspace changes it", async () => {
  const id = await workspace();
  const elsewhere = await workspace();
  expect(await skip(id, await person(id, "member"))).toBeNull();
  expect(await skip(id, await person(elsewhere, "admin"))).toBeNull();
  expect(await stored(id)).toBeUndefined();
});
