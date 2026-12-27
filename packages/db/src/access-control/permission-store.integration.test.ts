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
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { createPostgresTeamStore } from "./member-teams.ts";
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
        await person(db, workspaceId, "owner"),
        await person(db, workspaceId, "owner"),
      ];
      const writes = await Promise.allSettled(
        editors.map((editor, i) =>
          store.replace(acting(editor), {
            revision: 0,
            policy: {
              ...emptyPermissionPolicy(workspaceId),
              roles: [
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

test.skipIf(!testDatabaseUrl()).each(["add", "remove"] as const)(
  "a team manager's %s and an owner's assignment to the team go one after the other",
  async (move) => {
    const database = await createTempDatabase({ prefix: "team_assignment" });
    const pool = new Pool({ connectionString: database.url, max: 3 });
    try {
      const db = drizzle(pool, { schema });
      const waiting = async () => {
        for (let i = 0; i < 250; i++) {
          const { rowCount } = await pool.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          );
          if (rowCount) return true;
          await Bun.sleep(20);
        }
        return false;
      };
      const world = async () => {
        const workspaceId = crypto.randomUUID();
        await db.insert(schema.workspaces).values({
          id: workspaceId,
          slug: `ws-${workspaceId.slice(0, 8)}`,
          name: "Test",
        });
        const owner = await person(db, workspaceId, "owner");
        const manager = await person(db, workspaceId, "member");
        const other = await person(db, workspaceId, "member");
        const teamId = await newTeam(db, owner);
        await joinTeam(db, owner, teamId, manager, "manager");
        if (move === "remove") await joinTeam(db, owner, teamId, other);
        const assign = (on: typeof db) =>
          createPostgresPermissionStore(on).replace(acting(owner), {
            revision: 0,
            policy: {
              ...emptyPermissionPolicy(workspaceId),
              assignments: [
                {
                  target: { kind: "team", id: teamId },
                  roles: [],
                  permissions: [{ action: "session.submit", effect: "deny" }],
                },
              ],
            },
          });
        const change = (on: typeof db) => {
          const teams = createPostgresTeamStore(on);
          const input = {
            actor: acting(manager),
            receiptId: crypto.randomUUID(),
            teamId,
            userId: idOf(other),
          };
          return move === "add"
            ? teams.addMember(input)
            : teams.removeMember(input);
        };
        const inTeam = async () =>
          (
            await createPostgresPermissionStore(db).sources(
              workspaceId,
              idOf(other),
            )
          ).length > 0;
        return { assign, change, inTeam };
      };

      const first = await world();
      let late: ReturnType<typeof first.change> | undefined;
      await db.transaction(async (tx) => {
        await first.assign(tx as unknown as typeof db);
        late = first.change(db);
        expect(await waiting()).toBe(true);
      });
      expect((await late)?.outcome).toBe("team_has_assignment");
      expect(await first.inTeam()).toBe(move === "remove");

      const second = await world();
      let saved: ReturnType<typeof second.assign> | undefined;
      await db.transaction(async (tx) => {
        const { outcome } = await second.change(tx as unknown as typeof db);
        expect(outcome).toBe(move === "add" ? "added" : "removed");
        saved = second.assign(db);
        expect(await waiting()).toBe(true);
      });
      expect((await saved)?.revision).toBe(1);
      expect(await second.inTeam()).toBe(move === "add");
    } finally {
      await pool.end();
      await database.drop();
    }
  },
  60000,
);
