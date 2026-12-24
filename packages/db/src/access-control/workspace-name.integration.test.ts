import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import { memberships, receipts, users, workspaces } from "../schema.ts";
import { createPostgresWorkspaceNameStore } from "./workspace-settings.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("workspace renames on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "workspace_name_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  test("of admins renaming at once from the same name, one wins and the rest are told", async () => {
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "Acme" });
    const names = ["A", "B", "C", "D"];
    const admins = names.map(() => randomUUID());
    await db.insert(users).values(
      admins.map((id) => ({
        id,
        email: `${id}@example.invalid`,
        displayName: "admin",
      })),
    );
    await db
      .insert(memberships)
      .values(admins.map((userId) => ({ workspaceId, userId, role: "admin" })));

    const answers = await Promise.all(
      admins.map((userId, index) =>
        createPostgresWorkspaceNameStore(db).rename({
          workspaceId,
          actorUserId: userId,
          principal: {
            ownerId: workspaceId,
            requestId: "req-1",
            actor: {
              principal: { kind: "user", id: userId },
              userId,
              workspaceId,
              apiKeyId: null,
            },
          },
          name: names[index] as string,
          expectedName: "Acme",
        }),
      ),
    );

    expect(answers.map((one) => one.outcome).sort()).toEqual([
      "renamed",
      "stale",
      "stale",
      "stale",
    ]);
    const winner =
      names[answers.findIndex((one) => one.outcome === "renamed")] ?? "";
    const [row] = await db
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    expect(row?.name).toBe(winner);
    const written = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.ownerId, workspaceId));
    expect(written).toEqual([
      { result: { name_before: "Acme", name_after: winner } },
    ]);
  }, 30_000);
});
