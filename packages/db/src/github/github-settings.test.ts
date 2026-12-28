import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { GITHUB_CEILING_DEFAULT } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { githubWorkspaceSettings, workspaces } from "../schema.ts";
import { ensureRepositoryCeilingWhenUnset } from "./github-settings.ts";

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
