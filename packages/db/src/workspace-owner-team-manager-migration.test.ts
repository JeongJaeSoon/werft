import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { teamManagersMadeAt } from "./access-control/primary-owner.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import { readCatalog } from "./schema-drift.ts";
import { migrationsWhere } from "./testing/migrations-through.ts";
import {
  ROLE_MIGRATIONS,
  UPGRADE_GUIDES,
  wayBackFromRoles,
} from "./testing/way-back.ts";

// The previous release's answer to who manages an agent, whichever names the
// database holds.
const FORMER_RULE = `
  SELECT aa.user_id, aa.agent_id FROM agent_admins aa
  UNION
  SELECT mm.user_id, a.id FROM agents a
  JOIN member_teams t ON t.id = a.managing_team_id AND t.archived_at IS NULL
  JOIN member_team_members mm ON mm.team_id = t.id AND mm.removed_at IS NULL
  WHERE NOT t.holds_unassigned OR mm.role = 'lead'
  UNION
  SELECT mm.user_id, at.agent_id FROM agent_admin_teams at
  JOIN member_teams t ON t.id = at.team_id AND t.archived_at IS NULL
  JOIN member_team_members mm ON mm.team_id = t.id AND mm.removed_at IS NULL`;
const THIS_RULE = `
  SELECT aa.user_id, aa.agent_id FROM agent_admins aa
  UNION
  SELECT mm.user_id, a.id FROM agents a
  JOIN member_teams t ON t.id = a.managing_team_id AND t.archived_at IS NULL
  JOIN member_team_members mm ON mm.team_id = t.id AND mm.removed_at IS NULL
  WHERE mm.role = 'manager'
  UNION
  SELECT mm.user_id, at.agent_id FROM agent_admin_teams at
  JOIN member_teams t ON t.id = at.team_id AND t.archived_at IS NULL
  JOIN member_team_members mm ON mm.team_id = t.id AND mm.removed_at IS NULL
  WHERE mm.role = 'manager'`;

const opened: PGlite[] = [];
const folders: string[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((client) => client.close()));
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
});

const PEOPLE = [
  "primary",
  "admin",
  "plain",
  "lead",
  "mate",
  "named",
  "extra",
  "gone",
  "left",
  "heldLead",
  "heldMate",
  "heldGone",
] as const;
type Who = (typeof PEOPLE)[number];

/** A database as the previous release leaves it, with each kind of person. */
async function before() {
  const folder = migrationsWhere(
    ({ tag }) => !ROLE_MIGRATIONS.some((name) => tag.endsWith(name)),
  );
  folders.push(folder);
  const client = new PGlite();
  opened.push(client);
  await migrate(drizzle(client), { migrationsFolder: folder });
  const ws = randomUUID();
  const people = Object.fromEntries(
    PEOPLE.map((who) => [who, randomUUID()]),
  ) as Record<Who, string>;
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'w', 'w')",
    [ws],
  );
  for (const who of PEOPLE) {
    await client.query(
      "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', $2)",
      [people[who], `${who.toLowerCase()}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)",
      [
        ws,
        people[who],
        ["primary", "admin"].includes(who) ? "admin" : "member",
      ],
    );
  }
  await client.query(
    "UPDATE workspaces SET primary_owner_user_id = $1 WHERE id = $2",
    [people.primary, ws],
  );
  const team = async (name: string, held: boolean, ...members: Who[]) => {
    const id = randomUUID();
    await client.query(
      "INSERT INTO member_teams (id, workspace_id, name, holds_unassigned) VALUES ($1, $2, $3, $4)",
      [id, ws, name, held],
    );
    for (const who of members) {
      await client.query(
        "INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role) VALUES (gen_random_uuid(), $1, $2, $3, $4)",
        [ws, id, people[who], /lead/i.test(who) ? "lead" : "member"],
      );
    }
    return id;
  };
  const teams = {
    managing: await team("managing", false, "lead", "mate", "gone", "left"),
    extra: await team("extra", false, "extra"),
    held: await team("held", true, "heldLead", "heldMate", "heldGone"),
  };
  const agent = async (slug: string, managing: string) => {
    const id = randomUUID();
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name) VALUES ($1, $2, $3, $4, $4)",
      [id, ws, managing, slug],
    );
    await client.query(
      "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
      [ws, id, people.named],
    );
    await client.query("COMMIT");
    return id;
  };
  const agents = {
    own: await agent("own", teams.managing),
    kept: await agent("kept", teams.held),
  };
  // The holding team is also added to an agent another team manages.
  for (const teamId of [teams.extra, teams.held]) {
    await client.query(
      "INSERT INTO agent_admin_teams (workspace_id, agent_id, team_id) VALUES ($1, $2, $3)",
      [ws, agents.own, teamId],
    );
  }
  await client.query(
    "UPDATE member_team_members SET removed_at = now() WHERE user_id = $1",
    [people.left],
  );
  for (const who of ["gone", "heldGone"] as const) {
    await client.query(
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      [people[who]],
    );
  }
  const nameOf = (id: string) => PEOPLE.find((who) => people[who] === id) ?? id;
  return {
    client,
    ws,
    people,
    teams,
    agents,
    up: () => migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER }),
    /** `agent: person` for each enabled person who manages an agent. */
    managers: async (rule: string) => {
      const { rows } = await client.query<{ user_id: string; slug: string }>(
        `SELECT held.user_id, a.slug FROM (${rule}) held
         JOIN agents a ON a.id = held.agent_id
         JOIN memberships m ON m.workspace_id = a.workspace_id
           AND m.user_id = held.user_id AND m.disabled_at IS NULL`,
      );
      return rows.map((row) => `${row.slug}: ${nameOf(row.user_id)}`).sort();
    },
    roles: async () => {
      const { rows } = await client.query<{
        user_id: string;
        place: string;
        role: string;
      }>(
        `SELECT user_id, 'workspace' AS place, role FROM memberships
         UNION ALL
         SELECT mm.user_id, t.name, mm.role FROM member_team_members mm
         JOIN member_teams t ON t.id = mm.team_id`,
      );
      return Object.fromEntries(
        rows
          .map((row) => [`${row.place}: ${nameOf(row.user_id)}`, row.role])
          .sort(([a = ""], [b = ""]) => (a < b ? -1 : 1)),
      ) as Record<string, string>;
    },
    catalog: () =>
      readCatalog(
        async (sql) => (await client.query<Record<string, unknown>>(sql)).rows,
      ),
  };
}

const MANAGE = [
  "kept: heldLead",
  "kept: named",
  "own: extra",
  "own: heldLead",
  "own: heldMate",
  "own: lead",
  "own: mate",
  "own: named",
];

describe("the roles take their new names", () => {
  test("nobody loses an agent they managed, nobody gains one, and each role is the one the guide says", async () => {
    const w = await before();
    expect(await w.managers(FORMER_RULE)).toEqual(MANAGE);
    await w.up();
    expect(await w.managers(THIS_RULE)).toEqual(MANAGE);
    expect(await w.roles()).toMatchObject({
      "workspace: primary": "owner",
      "workspace: admin": "owner",
      "workspace: plain": "member",
      "managing: lead": "manager",
      "managing: mate": "manager",
      "extra: extra": "manager",
      "held: heldLead": "manager",
      "held: heldMate": "member",
      "held: heldGone": "member",
    });
    // Named on the agent the holding team was added to; the disabled one is not.
    const { rows } = await w.client.query<{ user_id: string }>(
      "SELECT user_id FROM agent_admins WHERE agent_id = $1",
      [w.agents.own],
    );
    expect(rows.map((row) => row.user_id).sort()).toEqual(
      [w.people.named, w.people.heldMate].sort(),
    );
  }, 60_000);

  test("no setup link made for a former role is left to use", async () => {
    const w = await before();
    await w.client.query(
      "INSERT INTO setup_links (token_hash, expires_at, epoch) SELECT '\\x01', now() + interval '1 day', last_value FROM setup_link_epoch",
    );
    await w.up();
    const { rows } = await w.client.query("SELECT 1 FROM setup_links");
    expect(rows).toEqual([]);
  }, 60_000);

  test("the owners are told when it was, and not where every team has one person", async () => {
    const w = await before();
    const madeAt = (since: Date) =>
      teamManagersMadeAt(drizzle(w.client) as unknown as Database, w.ws, since);
    const started = new Date(Date.now() - 1000);
    await w.up();
    expect((await madeAt(started))?.getTime()).toBeGreaterThan(
      started.getTime(),
    );
    expect(await madeAt(new Date(Date.now() + 60_000))).toBeNull();
    expect(
      await teamManagersMadeAt(
        drizzle(w.client) as unknown as Database,
        randomUUID(),
        started,
      ),
    ).toBeNull();

    const alone = await before();
    await alone.client.query(
      "DELETE FROM member_team_members WHERE team_id = $1 AND user_id <> $2",
      [alone.teams.managing, alone.people.lead],
    );
    await alone.up();
    const { rows } = await alone.client.query(
      "SELECT settings FROM workspaces",
    );
    expect(rows).toEqual([{ settings: {} }]);
  }, 60_000);

  test("a server of the previous release left running reads nobody as more than they were, and writes no former role", async () => {
    const w = await before();
    await w.up();
    const now = await w.managers(FORMER_RULE);
    expect(MANAGE).toEqual(expect.arrayContaining(now));
    // It knows no owner: whoever it would let manage the workspace is gone.
    const { rows } = await w.client.query(
      "SELECT 1 FROM memberships WHERE role = 'admin'",
    );
    expect(rows).toEqual([]);
    for (const write of [
      "UPDATE memberships SET role = 'admin' WHERE role = 'member'",
      "UPDATE member_team_members SET role = 'lead' WHERE role = 'member'",
      'INSERT INTO invites SELECT * FROM jsonb_populate_record(null::invites, \'{"role": "admin"}\')',
    ]) {
      await expect(w.client.query(write)).rejects.toThrow();
    }
  }, 60_000);

  test("someone who would stop managing an agent stops it, and nothing is changed", async () => {
    const w = await before();
    const roles = await w.roles();
    // A person of a team that is in no way of this release's: the count is
    // taken from the rows as they end, so a write that lowers one is met.
    await w.client.exec(`
      CREATE FUNCTION lower_one() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.user_id = '${w.people.mate}' THEN NEW.role := 'member'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER lower_one BEFORE UPDATE ON member_team_members
        FOR EACH ROW EXECUTE FUNCTION lower_one();`);
    await expect(w.up()).rejects.toThrow(
      "1 people would no longer manage an agent",
    );
    expect(await w.roles()).toEqual(roles);
  }, 60_000);
});

describe("the emergency login", () => {
  const chosen = async (w: Awaited<ReturnType<typeof before>>) =>
    (
      await w.client.query<{ emergency_admin_user_id: string | null }>(
        "SELECT emergency_admin_user_id FROM login_settings",
      )
    ).rows[0]?.emergency_admin_user_id;
  const close = (w: Awaited<ReturnType<typeof before>>) =>
    w.client.query(
      "UPDATE login_settings SET password_login = 'emergency_only', emergency_admin_user_id = $1",
      [w.people.admin],
    );

  test("goes to the primary owner, who has a password", async () => {
    const w = await before();
    await close(w);
    await w.up();
    expect(await chosen(w)).toBe(w.people.primary);
  }, 60_000);

  test("stays where it was while the primary owner has none", async () => {
    const w = await before();
    await close(w);
    await w.client.query(
      "UPDATE users SET password_hash = NULL WHERE id = $1",
      [w.people.primary],
    );
    await w.up();
    expect(await chosen(w)).toBe(w.people.admin);
  }, 60_000);
});

describe("going back by the guide's SQL", () => {
  test("the guides give the same SQL in each language", () => {
    const sql = UPGRADE_GUIDES.map((guide) => wayBackFromRoles(guide));
    expect(sql).toHaveLength(3);
    expect(new Set(sql).size).toBe(1);
  });

  test("leaves the previous release's schema and roles, and upgrades again", async () => {
    const w = await before();
    const schema = await w.catalog();
    await w.up();
    // Someone of this release's own: a plain team member.
    await w.client.query(
      "INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role) VALUES (gen_random_uuid(), $1, $2, $3, 'member')",
      [w.ws, w.teams.managing, w.people.plain],
    );
    await w.client.exec(wayBackFromRoles());
    expect(await w.catalog()).toEqual(schema);
    expect(await w.roles()).toMatchObject({
      "workspace: primary": "admin",
      "workspace: admin": "admin",
      "managing: lead": "lead",
      "managing: mate": "lead",
      "managing: plain": "member",
      "held: heldLead": "lead",
      "held: heldMate": "member",
    });
    // The guide says so: a team member manages the agents again.
    expect(await w.managers(FORMER_RULE)).toEqual(
      [...MANAGE, "own: plain"].sort(),
    );

    await w.up();
    expect(await w.managers(THIS_RULE)).toEqual(
      [...MANAGE, "own: plain"].sort(),
    );
    expect((await w.roles())["workspace: primary"]).toBe("owner");
  }, 60_000);
});
