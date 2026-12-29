import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { PermissionPolicy } from "@werft-ai/contracts";
import {
  callerFor,
  emptyPermissionPolicy,
  permissionEffect,
  validatePermissionPolicy,
} from "@werft-ai/platform";
import {
  type FormerAction,
  judgeFormerPolicy,
} from "@werft-ai/testkit/former-permission-policy";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresPermissionStore,
  readPermissionSources,
} from "./access-control/permission-store.ts";
import { teamManagersMadeAt } from "./access-control/primary-owner.ts";
import { sessionVisibleTo } from "./access-control/session-shares.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { readCatalog } from "./schema-drift.ts";
import { migrationsWhere } from "./testing/migrations-through.ts";
import { acting } from "./testing/people.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "./testing/spec-pins.ts";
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
  "second",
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
        ["primary", "second"].includes(who) ? "admin" : "member",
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
      "workspace: second": "owner",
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

describe("a team without an enabled manager", () => {
  type World = Awaited<ReturnType<typeof before>>;
  const setRole = (w: World, who: Who, role: string) =>
    w.client.query(
      "UPDATE member_team_members SET role = $1 WHERE user_id = $2",
      [role, w.people[who]],
    );
  const receipts = async (w: World) =>
    (
      await w.client.query(
        "SELECT operation, status, target_ref, result FROM receipts",
      )
    ).rows;
  /** What the upgrade may not lose: teams, agents and who is on which team. */
  const kept = async (w: World) =>
    Promise.all(
      [
        "SELECT id, name, archived_at FROM member_teams ORDER BY id",
        "SELECT id, slug, managing_team_id, status FROM agents ORDER BY id",
        "SELECT team_id, user_id, removed_at FROM member_team_members ORDER BY team_id, user_id",
      ].map(async (sql) => (await w.client.query(sql)).rows),
    );
  const raised = (w: World, change: object) => ({
    status: "succeeded",
    target_ref: { user_id: w.people.primary, workspace_id: w.ws },
    result: {
      team_id: w.teams.held,
      team_name: "held",
      reason_code: "team_without_manager",
      ...change,
    },
  });

  test("is managed by the primary owner after the upgrade, and the audit log says so", async () => {
    const w = await before();
    await setRole(w, "heldLead", "member");
    const [teams, agents, members] = await kept(w);
    await w.up();
    expect(await w.managers(THIS_RULE)).toEqual(
      [
        ...MANAGE.filter((one) => one !== "kept: heldLead"),
        "kept: primary",
        "own: primary",
      ].sort(),
    );
    expect(await w.roles()).toMatchObject({
      "held: primary": "manager",
      "held: heldLead": "member",
      "held: heldMate": "member",
      "held: heldGone": "member",
    });
    expect(await receipts(w)).toEqual([
      { operation: "add_team_member", ...raised(w, { role: "manager" }) },
    ]);
    const after = await kept(w);
    expect(after[0]).toEqual(teams);
    expect(after[1]).toEqual(agents);
    expect(after[2]).toEqual(expect.arrayContaining(members ?? []));
    expect(after[2]).toHaveLength((members?.length ?? 0) + 1);
  }, 60_000);

  test("raises a primary owner who is already a member of it", async () => {
    const w = await before();
    await setRole(w, "heldLead", "member");
    await w.client.query(
      "INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role) VALUES (gen_random_uuid(), $1, $2, $3, 'member')",
      [w.ws, w.teams.held, w.people.primary],
    );
    const rows = await kept(w);
    await w.up();
    expect((await w.roles())["held: primary"]).toBe("manager");
    expect(await receipts(w)).toEqual([
      {
        operation: "set_team_member_role",
        ...raised(w, { from: "member", to: "manager" }),
      },
    ]);
    expect(await kept(w)).toEqual(rows);
  }, 60_000);

  test.each([
    ["disabled in the workspace", "UPDATE memberships SET disabled_at = now()"],
    ["whose account is disabled", "UPDATE users SET disabled_at = now()"],
    ["who left it", "UPDATE member_team_members SET removed_at = now()"],
  ])(
    "counts a manager %s as none",
    async (_, change) => {
      const w = await before();
      const id = change.includes(" users ") ? "id" : "user_id";
      await w.client.query(`${change} WHERE ${id} = $1`, [w.people.heldLead]);
      await w.up();
      expect((await w.roles())["held: primary"]).toBe("manager");
      expect(await receipts(w)).toHaveLength(1);
    },
    60_000,
  );

  /** The primary owner's rows of the team, the one that ended first. */
  const primarys = async (w: World) =>
    (
      await w.client.query(
        "SELECT role, removed_at IS NOT NULL AS ended FROM member_team_members WHERE team_id = $1 AND user_id = $2 ORDER BY 2 DESC",
        [w.teams.held, w.people.primary],
      )
    ).rows;
  const joined = (w: World, removedAt: string) =>
    w.client.query(
      `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role, removed_at) VALUES (gen_random_uuid(), $1, $2, $3, 'member', ${removedAt})`,
      [w.ws, w.teams.held, w.people.primary],
    );

  test("takes in a primary owner who once left it, and leaves the row of that time as it was", async () => {
    const w = await before();
    await setRole(w, "heldLead", "member");
    await joined(w, "now()");
    await w.up();
    expect(await primarys(w)).toEqual([
      { role: "member", ended: true },
      { role: "manager", ended: false },
    ]);
    expect(await receipts(w)).toEqual([
      { operation: "add_team_member", ...raised(w, { role: "manager" }) },
    ]);
  }, 60_000);

  test("raises one who left it and is back a member, once", async () => {
    const w = await before();
    await setRole(w, "heldLead", "member");
    await joined(w, "now()");
    await joined(w, "NULL");
    await w.up();
    expect(await primarys(w)).toEqual([
      { role: "member", ended: true },
      { role: "manager", ended: false },
    ]);
    expect(await receipts(w)).toEqual([
      {
        operation: "set_team_member_role",
        ...raised(w, { from: "member", to: "manager" }),
      },
    ]);
  }, 60_000);

  test("stays as it is once deleted, and so does an empty team that managed no unassigned agent", async () => {
    const w = await before();
    await w.client.query(
      "INSERT INTO member_teams (id, workspace_id, name) VALUES (gen_random_uuid(), $1, 'empty')",
      [w.ws],
    );
    await setRole(w, "heldLead", "member");
    await w.client.exec(`
      SET session_replication_role = replica;
      UPDATE member_teams SET archived_at = now() WHERE id = '${w.teams.held}';
      SET session_replication_role = origin;`);
    const rows = await kept(w);
    await w.up();
    expect(await receipts(w)).toEqual([]);
    expect(await kept(w)).toEqual(rows);
  }, 60_000);

  test("stays as it is with a manager, also one named just before the upgrade", async () => {
    const w = await before();
    await setRole(w, "heldLead", "member");
    await setRole(w, "heldMate", "lead");
    const rows = await kept(w);
    await w.up();
    expect(await w.roles()).toMatchObject({
      "held: heldLead": "member",
      "held: heldMate": "manager",
    });
    expect((await w.roles())["held: primary"]).toBeUndefined();
    expect(await receipts(w)).toEqual([]);
    expect(await kept(w)).toEqual(rows);
  }, 60_000);

  test("gets nobody in a workspace without a primary owner", async () => {
    const w = await before();
    await setRole(w, "heldLead", "member");
    // Set and never cleared since: only a workspace as old as that has none.
    await w.client.exec(`
      SET session_replication_role = replica;
      UPDATE workspaces SET primary_owner_user_id = NULL;
      SET session_replication_role = origin;`);
    const rows = await kept(w);
    await w.up();
    expect(await receipts(w)).toEqual([]);
    expect(await kept(w)).toEqual(rows);
  }, 60_000);

  test("keeps its people and agents through going back and upgrading again", async () => {
    const w = await before();
    await setRole(w, "heldLead", "member");
    const schema = await w.catalog();
    await w.up();
    const rows = await kept(w);
    await w.client.exec(wayBackFromRoles());
    expect(await w.catalog()).toEqual(schema);
    expect(await kept(w)).toEqual(rows);
    expect((await w.roles())["held: primary"]).toBe("lead");
    const { rows: known } = await w.client.query(
      "SELECT id FROM member_teams WHERE holds_unassigned",
    );
    expect(known).toEqual([{ id: w.teams.held }]);
    await w.up();
    expect(await kept(w)).toEqual(rows);
    expect(await receipts(w)).toHaveLength(1);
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
      [w.people.second],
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
    expect(await chosen(w)).toBe(w.people.second);
  }, 60_000);
});

describe("the roles an owner made, saved with groups", () => {
  const ACTIONS: FormerAction[] = [
    "audit_log.read",
    "agent.create",
    "session.submit",
    "session.control",
  ];
  type World = Awaited<ReturnType<typeof before>>;
  type Answers = Record<string, Record<string, boolean>>;
  const LIVE = PEOPLE.filter((who) => !["gone", "heldGone"].includes(who));

  async function save(w: World, revision: number, policy: unknown) {
    await w.client.query(
      "INSERT INTO workspace_permission_policies (workspace_id, revision, policy, changed_by) VALUES ($1, $2, $3, $4)",
      [w.ws, revision, JSON.stringify(policy), w.people.primary],
    );
  }
  /** What the release before answers of each person, from its own rows. */
  async function former(w: World): Promise<Answers> {
    const [policy] = (
      await w.client.query<{ policy: unknown }>(
        "SELECT policy FROM workspace_permission_policies ORDER BY revision DESC LIMIT 1",
      )
    ).rows;
    const { rows } = await w.client.query<{ user_id: string; team_id: string }>(
      "SELECT user_id, team_id FROM member_team_members WHERE removed_at IS NULL",
    );
    return Object.fromEntries(
      LIVE.map((who) => [
        who,
        judgeFormerPolicy(policy?.policy, {
          id: w.people[who],
          teams: rows
            .filter((row) => row.user_id === w.people[who])
            .map((row) => row.team_id),
          role: ["primary", "second"].includes(who) ? "owner" : "member",
          primaryOwner: who === "primary",
        }),
      ]),
    );
  }
  /** What this release answers of each person. */
  async function now(w: World): Promise<Answers> {
    const db = drizzle(w.client) as unknown as Database;
    const answers = await Promise.all(
      LIVE.map(async (who) => {
        const sources = await readPermissionSources(db, w.ws, w.people[who]);
        return [
          who,
          Object.fromEntries(
            ACTIONS.map((action) => {
              const effect = permissionEffect(action, sources);
              const base =
                ["primary", "second"].includes(who) ||
                action !== "audit_log.read";
              return [action, effect === null ? base : effect === "allow"];
            }),
          ),
        ] as const;
      }),
    );
    return Object.fromEntries(answers);
  }

  test("everyone may do what they could after the upgrade, beside a former server, and gone back", async () => {
    const w = await before();
    const [audits, stops, unused, reviewer] = [1, 2, 3, 4].map(() =>
      randomUUID(),
    );
    const allow = (action: FormerAction) => ({ action, effect: "allow" });
    const deny = (action: FormerAction) => ({ action, effect: "deny" });
    const policy = {
      version: 1,
      workspace_id: w.ws,
      groups: [
        {
          id: audits,
          name: "Audit",
          permissions: [allow("audit_log.read"), deny("session.submit")],
        },
        // The name a role has, given to a team and a person.
        { id: stops, name: "Reviewer", permissions: [deny("session.control")] },
        { id: unused, name: "Later", permissions: [deny("agent.create")] },
      ],
      roles: [
        {
          id: reviewer,
          name: "Reviewer",
          groups: [audits],
          permissions: [allow("session.submit"), deny("agent.create")],
        },
      ],
      assignments: [
        {
          target: { kind: "team", id: w.teams.managing },
          roles: [reviewer],
          groups: [],
          permissions: [],
        },
        {
          target: { kind: "team", id: w.teams.extra },
          roles: [],
          groups: [stops, audits],
          permissions: [],
        },
        {
          target: { kind: "user", id: w.people.primary },
          roles: [reviewer],
          groups: [stops],
          permissions: [],
        },
        {
          target: { kind: "user", id: w.people.second },
          roles: [],
          groups: [stops],
          permissions: [deny("audit_log.read")],
        },
      ],
    };
    await save(w, 1, policy);
    const could = await former(w);
    expect(could.lead).toEqual({
      "audit_log.read": true,
      "agent.create": false,
      "session.submit": false,
      "session.control": true,
    });
    expect(Object.values(could.primary ?? {})).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(could.second?.["audit_log.read"]).toBe(false);

    await w.up();
    expect(await now(w)).toEqual(could);

    // A save of this release's, then the one before it restored from a file.
    const db = drizzle(w.client) as unknown as Database;
    const store = createPostgresPermissionStore(db);
    const actor = acting(
      callerFor(
        {
          kind: "user",
          id: w.people.primary,
          workspace_id: w.ws,
          role: "owner",
          scopes: [],
        },
        { kind: "web" },
        randomUUID(),
      ),
    );
    const replace = (revision: number, next: PermissionPolicy) =>
      store.replace(actor, { revision, policy: next });
    const read = validatePermissionPolicy(policy, w.ws);
    const cleared = await replace(1, emptyPermissionPolicy(w.ws));
    expect(cleared.revision).toBe(2);
    expect(await former(w)).toEqual(await now(w));
    expect(await now(w)).not.toEqual(could);
    expect((await replace(2, read)).revision).toBe(3);
    expect(await now(w)).toEqual(could);
    // The row a former server beside this one reads, and one gone back to.
    expect(await former(w)).toEqual(could);
    await w.client.exec(wayBackFromRoles());
    expect(await former(w)).toEqual(could);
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
      "workspace: second": "admin",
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

  const assistant = async (w: Awaited<ReturnType<typeof before>>) => {
    const id = randomUUID();
    await w.client.query(
      "INSERT INTO agents (id, workspace_id, managing_team_id, kind, slug, name, github_enabled, packages_enabled, docker_policy) VALUES ($1, $2, NULL, 'assistant', 'assistant', 'assistant', false, false, 'blocked')",
      [id, w.ws],
    );
    return id;
  };

  test("stops and changes nothing while the assistant is there, and goes back once it is deleted", async () => {
    const w = await before();
    const schema = await w.catalog();
    await w.up();
    const id = await assistant(w);
    const [upgraded, roles] = [await w.catalog(), await w.roles()];
    await expect(w.client.exec(wayBackFromRoles())).rejects.toThrow(
      "delete the assistant before going back",
    );
    await w.client.exec("ROLLBACK");
    expect(await w.catalog()).toEqual(upgraded);
    expect(await w.roles()).toEqual(roles);

    await w.client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [id, w.people.primary],
    );
    await w.client.exec(wayBackFromRoles());
    expect(await w.catalog()).toEqual(schema);
  }, 60_000);

  test("once upgraded again the assistant can be turned on, and an agent still needs its team", async () => {
    const w = await before();
    await w.up();
    await w.client.exec(wayBackFromRoles());
    await w.up();
    const id = await assistant(w);
    const { rows } = await w.client.query(
      "SELECT 1 FROM agent_team_periods WHERE agent_id = $1",
      [id],
    );
    expect(rows).toEqual([]);
    await expect(
      w.client.query(
        "INSERT INTO agents (id, workspace_id, slug, name) VALUES (gen_random_uuid(), $1, 'none', 'none')",
        [w.ws],
      ),
    ).rejects.toThrow("agents_managing_team_id_check");
  }, 60_000);

  // The previous release's answer to which sessions every member may see.
  const FORMER_OPEN = `
    SELECT s.id FROM sessions s
    JOIN agent_releases r ON r.id = s.agent_release_id
    LEFT JOIN session_shares sh ON sh.session_id = s.id
    JOIN agent_team_periods p ON p.agent_id = r.agent_id
    JOIN member_teams t ON t.id = p.team_id AND t.holds_unassigned
    WHERE coalesce(s.handed_share_scope, sh.scope, 'workspace') = 'workspace'
      AND greatest(s.created_at, CASE WHEN sh.scope = 'workspace' AND sh.revision > 0 THEN sh.updated_at END) >= p.started_at
      AND greatest(s.created_at, CASE WHEN sh.scope = 'workspace' AND sh.revision > 0 THEN sh.updated_at END) < p.ended_at`;

  test("opens no session shared with a team to those outside it, and those in the team keep it", async () => {
    const w = await before();
    await w.up();
    const db = drizzle(w.client, { schema }) as unknown as Database;
    const agentOf = async (managing: string) => {
      const releaseId = await makeFixtureRelease(db, { workspaceId: w.ws });
      const { agentId } = await releaseAgent(db, releaseId);
      await db
        .update(schema.agents)
        .set({ managingTeamId: managing })
        .where(eq(schema.agents.id, agentId));
      return { releaseId, agentId };
    };
    const session = async (
      agentReleaseId: string,
      set: Partial<typeof schema.sessions.$inferInsert> = {},
      scope?: "private" | "workspace",
    ) => {
      const id = randomUUID();
      await db.insert(schema.sessions).values({
        id,
        ownerId: w.ws,
        workspaceId: w.ws,
        repoUrl: "https://example.invalid/r.git",
        branch: "main",
        createdByUserId: w.people.heldLead,
        agentReleaseId,
        ...sessionPinColumns(),
        ...set,
      });
      if (scope !== undefined) {
        await db
          .insert(schema.sessionShares)
          .values({ sessionId: id, ownerId: w.ws, workspaceId: w.ws, scope });
      }
      return id;
    };
    const kept = await agentOf(w.teams.held);
    const moved = await agentOf(w.teams.held);
    const other = await agentOf(w.teams.extra);
    const came = await agentOf(w.teams.extra);
    await db.insert(schema.agentAdminTeams).values({
      workspaceId: w.ws,
      agentId: kept.agentId,
      teamId: w.teams.extra,
    });
    const at = { teamId: "T0BACK", channelId: "C0BACK" };
    const installationId = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId: w.ws,
      appId: "A0BACK",
      teamId: at.teamId,
    });
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: w.ws,
      agentId: kept.agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: at.channelId,
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: ["session.read", "session.submit"],
      ceilingDisclosure: "full",
    });
    await db
      .insert(schema.channelContexts)
      .values({ id: randomUUID(), workspaceId: w.ws, ...at });
    const parentConversationId = randomUUID();
    await db.insert(schema.conversations).values({
      id: parentConversationId,
      workspaceId: w.ws,
      agentId: kept.agentId,
      kind: "channel",
      ...at,
    });
    const ids = {
      never: await session(kept.releaseId),
      shared: await session(kept.releaseId, {}, "workspace"),
      handed: await session(
        kept.releaseId,
        { handedShareScope: "workspace" },
        "private",
      ),
      private: await session(kept.releaseId, {}, "private"),
      public: await session(kept.releaseId, { parentConversationId }),
      moved: await session(moved.releaseId),
      other: await session(other.releaseId),
      came: await session(came.releaseId),
      sharedAgain: await session(came.releaseId, {}, "workspace"),
      movedLater: "",
    };
    for (const [{ agentId }, managingTeamId] of [
      [moved, w.teams.extra],
      [came, w.teams.held],
    ] as const) {
      await db
        .update(schema.agents)
        .set({ managingTeamId })
        .where(eq(schema.agents.id, agentId));
    }
    // Begun once the agent had moved, by a team added to it since.
    ids.movedLater = await session(moved.releaseId);
    await db.insert(schema.agentAdminTeams).values({
      workspaceId: w.ws,
      agentId: moved.agentId,
      teamId: w.teams.managing,
    });
    await db
      .update(schema.sessionShares)
      .set({ revision: 1, updatedAt: sql`clock_timestamp()` })
      .where(eq(schema.sessionShares.sessionId, ids.sharedAgain));
    const seenBy = async (who: Who) => {
      const rows = await db
        .select({ id: schema.sessions.id })
        .from(schema.sessions)
        .where(
          sessionVisibleTo(db, {
            userId: w.people[who],
            apiKeyId: null,
            agentIds: [kept, moved, other, came].map(({ agentId }) => agentId),
          } as never),
        );
      return Object.entries(ids).flatMap(([name, id]) =>
        rows.some((row) => row.id === id) ? [name] : [],
      );
    };
    const READERS = ["plain", "mate", "heldMate", "extra", "heldLead"] as const;
    const seen = async () =>
      Object.fromEntries(
        await Promise.all(READERS.map(async (who) => [who, await seenBy(who)])),
      );
    const now = await seen();
    expect(now).toEqual({
      plain: ["public"],
      mate: ["public", "movedLater"],
      heldMate: ["never", "shared", "handed", "public", "moved", "sharedAgain"],
      extra: [
        "never",
        "shared",
        "handed",
        "public",
        "other",
        "came",
        "movedLater",
      ],
      heldLead: Object.keys(ids),
    });

    await w.client.exec(wayBackFromRoles());
    const open = await w.client.query<{ id: string }>(FORMER_OPEN);
    expect(open.rows.map(({ id }) => id)).toEqual([ids.public]);
    // Another team's is shut there already: its share is left as it was.
    expect(
      await db
        .select()
        .from(schema.sessionShares)
        .where(eq(schema.sessionShares.sessionId, ids.other)),
    ).toEqual([]);
    // Up again, the shares are still the team's, and nobody's who had none.
    await w.up();
    expect(await seen()).toEqual(now);
  }, 60_000);
});
