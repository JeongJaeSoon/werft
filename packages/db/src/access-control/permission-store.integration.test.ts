import { expect, test } from "bun:test";
import { emptyPermissionPolicy } from "@werft-ai/platform";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import { acting, person } from "../testing/people.ts";
import { createPostgresPermissionStore } from "./permission-store.ts";

test.skipIf(!testDatabaseUrl())(
  "two editors racing to create the first policy commit exactly one revision and one receipt",
  async () => {
    const database = await createTempDatabase({ prefix: "permission_editors" });
    const pool = new Pool({ connectionString: database.url, max: 2 });
    try {
      const db = drizzle(pool, { schema });
      const store = createPostgresPermissionStore(db);
      const workspaceId = crypto.randomUUID();
      await db
        .insert(schema.workspaces)
        .values({ id: workspaceId, slug: "test", name: "Test" });
      const editors = [
        await person(db, workspaceId, "admin"),
        await person(db, workspaceId, "admin"),
      ];
      const writes = await Promise.allSettled(
        editors.map((editor, i) =>
          store.replace(acting(editor), {
            revision: 0,
            policy: {
              ...emptyPermissionPolicy(workspaceId),
              groups: [
                {
                  id: crypto.randomUUID(),
                  name: `Group ${i}`,
                  permissions: [],
                },
              ],
            },
          }),
        ),
      );
      expect(writes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(writes.find((r) => r.status === "rejected")?.reason).toMatchObject(
        { code: "REVISION_CONFLICT" },
      );
      const saved = writes.find((r) => r.status === "fulfilled")?.value;
      expect(saved).toEqual({
        revision: 1,
        policy: (await store.directory(workspaceId)).policy,
      });
      expect(
        await db
          .select()
          .from(schema.receipts)
          .where(eq(schema.receipts.operation, "set_workspace_permissions")),
      ).toHaveLength(1);
    } finally {
      await pool.end();
      await database.drop();
    }
  },
  60000,
);
