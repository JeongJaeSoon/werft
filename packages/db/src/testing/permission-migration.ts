import { expect } from "bun:test";
import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { emptyPermissionPolicy } from "@werft-ai/platform";
import { asc, sql } from "drizzle-orm";
import { createPostgresPermissionStore } from "../access-control/permission-store.ts";
import { migrate } from "../migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import {
  installationConfig,
  memberships,
  memberTeamMembers,
  workspaces,
} from "../schema.ts";
import { migrationsThrough } from "./migrations-through.ts";
import { acting, idOf, joinTeam, newTeam, person } from "./people.ts";

export async function checkPermissionMigration(db: Database) {
  const migration = readJournal(MIGRATIONS_FOLDER).find(({ tag }) =>
    tag.endsWith("_workspace_permissions"),
  );
  if (!migration) throw new Error("Missing workspace permissions migration");
  const before = migrationsThrough(migration.tag, { exclusive: true });
  const through = migrationsThrough(migration.tag);
  const broken = migrationsThrough(migration.tag);
  try {
    await migrate(db, { migrationsFolder: before });
    // The people come from today's stores, whose roles this schema has yet to
    // learn the names of.
    for (const table of ["memberships", "member_team_members"])
      await db.execute(
        sql.raw(`ALTER TABLE ${table} DROP CONSTRAINT ${table}_role_check`),
      );
    const workspaceId = crypto.randomUUID();
    await db.insert(workspaces).values({
      id: workspaceId,
      name: "Test",
      slug: "permissions",
      settings: { slack_guest_enabled: true },
    });
    await db.insert(installationConfig).values([
      { key: "conversation_cells", value: 9 },
      { key: "session_cleanup_after_days", value: 30 },
      { key: "slack_channel_kind_check_interval_hours", value: 6 },
    ]);
    const admin = await person(db, workspaceId, "owner");
    const member = await person(db, workspaceId, "member");
    const team = await newTeam(db, admin);
    await joinTeam(db, admin, team, member);
    const existing = async () => ({
      installation: await db
        .select()
        .from(installationConfig)
        .orderBy(asc(installationConfig.key)),
      settings: await db
        .select({ id: workspaces.id, settings: workspaces.settings })
        .from(workspaces)
        .orderBy(asc(workspaces.id)),
      people: await db
        .select()
        .from(memberships)
        .orderBy(asc(memberships.userId)),
      teams: await db
        .select()
        .from(memberTeamMembers)
        .orderBy(asc(memberTeamMembers.id)),
    });
    const original = await existing();

    // Fail after the DDL, in the private copy, and retry the unmodified migration.
    appendFileSync(
      join(broken, `${migration.tag}.sql`),
      "\n--> statement-breakpoint\nSELECT 1 / 0;",
    );
    await expect(migrate(db, { migrationsFolder: broken })).rejects.toThrow(
      /division by zero/,
    );
    expect(await existing()).toEqual(original);
    await migrate(db, { migrationsFolder: through });
    expect(await existing()).toEqual(original);
    const store = createPostgresPermissionStore(db);
    expect((await store.directory(workspaceId)).revision).toBe(0);
    for (const caller of [admin, member])
      expect(await store.sources(workspaceId, idOf(caller))).toEqual([]);
    const empty = emptyPermissionPolicy(workspaceId);
    const saved = await store.replace(acting(admin), {
      revision: 0,
      policy: {
        ...empty,
        assignments: [
          {
            target: { kind: "team", id: team },
            groups: [],
            roles: [],
            permissions: [{ action: "session.submit", effect: "deny" }],
          },
        ],
      },
    });
    const restricted = await store.sources(workspaceId, idOf(member));
    expect(restricted).toMatchObject([
      { action: "session.submit", effect: "deny" },
    ]);
    const reverted = await store.replace(acting(admin), {
      revision: saved.revision,
      policy: empty,
    });
    expect(await store.sources(workspaceId, idOf(member))).toEqual([]);
    await store.replace(acting(admin), {
      revision: reverted.revision,
      policy: saved.policy,
    });
    expect(await store.sources(workspaceId, idOf(member))).toEqual(restricted);
    expect(await existing()).toEqual(original);
  } finally {
    for (const folder of [before, through, broken])
      rmSync(folder, { recursive: true, force: true });
  }
}
