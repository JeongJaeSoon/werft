import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  GITHUB_CEILING_DEFAULT,
  GITHUB_CEILING_NONE,
  type GitHubCeilingInput,
} from "@werft-ai/contracts";
import { receiptActorOf } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { githubWorkspaceSettings, receipts, workspaces } from "../schema.ts";
import { idOf, newWorkspaceAdmin } from "../testing/people.ts";
import {
  createPostgresGitHubSettingsStore,
  ensureRepositoryCeilingWhenUnset,
} from "./github-settings.ts";

test("a workspace's first settings row allows the default GitHub features", async () => {
  await using client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const id = randomUUID();
  await db.insert(workspaces).values({ id, slug: "fresh", name: "Fresh" });
  await ensureRepositoryCeilingWhenUnset(db, id);
  const rows = await db
    .select({ ceiling: githubWorkspaceSettings.ceiling })
    .from(githubWorkspaceSettings);
  expect(rows).toEqual([{ ceiling: GITHUB_CEILING_DEFAULT }]);
});

test("a ceiling saved without `merge` keeps what is stored, and its receipt says so", async () => {
  await using client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const owner = await newWorkspaceAdmin(db);
  const workspaceId = owner.ownerId;
  const store = createPostgresGitHubSettingsStore(db);
  const { merge: _, ...features } = GITHUB_CEILING_NONE;
  const actor = receiptActorOf(owner);
  if (actor === null) throw new Error("the owner has no receipt actor");
  const save = async (ceiling: GitHubCeilingInput) => {
    const { revision } = await store.get(workspaceId);
    const requestId = randomUUID();
    const stored = await store.putCeiling({
      workspaceId,
      updatedBy: idOf(owner),
      actor,
      ceiling,
      revision,
      requestId,
    });
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.requestId, requestId));
    expect(stored).toMatchObject({
      outcome: "stored",
      settings: await store.get(workspaceId),
    });
    expect(receipt?.result).toMatchObject({
      after: (await store.get(workspaceId)).ceiling,
    });
    return (await store.get(workspaceId)).ceiling;
  };
  const before = (await store.get(workspaceId)).ceiling.merge;
  expect((await save(features)).merge).toBe(before);
  for (const merge of [true, false]) {
    await save({ ...features, merge });
    expect(await save({ ...features, actions: true })).toEqual({
      ...features,
      actions: true,
      merge,
    });
  }
});
