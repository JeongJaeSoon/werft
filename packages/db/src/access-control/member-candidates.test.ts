import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createAgentAdminService,
  createAuthorizationPolicy,
  createTeamService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agents,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
} from "../schema.ts";
import {
  idOf,
  joinTeam,
  newTeam,
  newWorkspaceAdmin,
  person,
} from "../testing/people.ts";
import { createPostgresAgentAdminStore } from "./agent-admins.ts";
import { createDatabaseAgentAuthority } from "./agent-authority.ts";
import { createPostgresTeamStore } from "./member-teams.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60000);

afterEach(async () => {
  await client.close();
});

const PAGE = { limit: 50 };

/** A team with a manager, an agent they are named on, and people to pick from. */
async function world() {
  const owner = await newWorkspaceAdmin(db);
  const workspaceId = owner.ownerId;
  const manager = await person(db, workspaceId, "member");
  const plain = await person(db, workspaceId, "member");
  const team = await newTeam(db, owner);
  await joinTeam(db, owner, team, manager, "manager");
  await joinTeam(db, owner, team, plain);
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.workspaceId, workspaceId));
  if (!agent) throw new Error("no fixture agent");
  await db.insert(agentAdmins).values({
    workspaceId,
    agentId: agent.id,
    userId: idOf(manager),
    createdBy: idOf(owner),
  });
  const named = async (displayName: string | null) => {
    const who = idOf(await person(db, workspaceId, "member"));
    // No name of their own: the email they signed up with stands in for it.
    await db
      .update(users)
      .set({ displayName: displayName ?? `${who}@example.invalid` })
      .where(eq(users.id, who));
    return who;
  };
  const authorization = createAuthorizationPolicy({
    agents: createDatabaseAgentAuthority(db),
  });
  return {
    workspaceId,
    owner,
    manager,
    plain,
    team,
    agentId: agent.id,
    named,
    teams: createTeamService({
      authorization,
      store: createPostgresTeamStore(db),
    }),
    managers: createAgentAdminService({
      authorization,
      store: createPostgresAgentAdminStore(db),
    }),
  };
}

test("a manager who is no owner picks from the active members not already there, by name and never by email", async () => {
  const w = await world();
  const ada = await w.named("Ada 100%");
  const nameless = await w.named(null);
  const disabled = await w.named("Off");
  const suspended = await w.named("Suspended");
  await db
    .update(memberships)
    .set({ disabledAt: new Date() })
    .where(eq(memberships.userId, disabled));
  await db
    .update(users)
    .set({ disabledAt: new Date() })
    .where(eq(users.id, suspended));
  const left = await person(db, w.workspaceId, "member");
  await joinTeam(db, w.owner, w.team, left);
  await db
    .update(memberTeamMembers)
    .set({ removedAt: new Date() })
    .where(eq(memberTeamMembers.userId, idOf(left)));
  // Of another workspace.
  await newWorkspaceAdmin(db);
  for (const [ask, others] of [
    [
      (q?: string) =>
        w.teams.listTeamMemberCandidates(w.manager, w.team, { ...PAGE, q }),
      [idOf(w.owner)],
    ],
    [
      (q?: string) =>
        w.managers.listAgentManagerCandidates(w.manager, w.agentId, {
          ...PAGE,
          q,
        }),
      [idOf(w.owner), idOf(w.plain)],
    ],
  ] as const) {
    const all = await ask();
    expect(all.items.map((one) => one.user_id).sort()).toEqual(
      [...others, ada, nameless, idOf(left)].sort(),
    );
    expect(all.items.find((one) => one.user_id === nameless)).toEqual({
      user_id: nameless,
      display_name: null,
    });
    expect(JSON.stringify(all)).not.toContain("@");
    expect((await ask("ada 100%")).items.map((one) => one.user_id)).toEqual([
      ada,
    ]);
    for (const q of ["example.invalid", nameless, "100_"]) {
      expect((await ask(q)).items).toEqual([]);
    }
  }
});

test("whoever may not add someone is answered no candidates", async () => {
  const w = await world();
  const stranger = await person(db, w.workspaceId, "member");
  for (const who of [w.plain, stranger]) {
    await expect(
      w.teams.listTeamMemberCandidates(who, w.team, PAGE),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      w.managers.listAgentManagerCandidates(who, w.agentId, PAGE),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  }
});

test("a team or an agent that is gone, or another workspace's, has none", async () => {
  const w = await world();
  const elsewhere = await newWorkspaceAdmin(db);
  const gone = await newTeam(db, w.owner);
  await db
    .update(memberTeams)
    .set({ archivedAt: new Date() })
    .where(eq(memberTeams.id, gone));
  for (const ask of [
    () => w.teams.listTeamMemberCandidates(w.owner, gone, PAGE),
    () => w.teams.listTeamMemberCandidates(w.owner, randomUUID(), PAGE),
    () => w.teams.listTeamMemberCandidates(elsewhere, w.team, PAGE),
    () => w.managers.listAgentManagerCandidates(w.owner, randomUUID(), PAGE),
    () => w.managers.listAgentManagerCandidates(elsewhere, w.agentId, PAGE),
  ]) {
    await expect(ask()).rejects.toMatchObject({ code: "NOT_FOUND" });
  }
  await db
    .update(agents)
    .set({
      status: "archived",
      deletedAt: new Date(),
      deletedBy: idOf(w.owner),
    })
    .where(eq(agents.id, w.agentId));
  await expect(
    w.managers.listAgentManagerCandidates(w.owner, w.agentId, PAGE),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("pages name everyone once, and a cursor not of this list is refused", async () => {
  const w = await world();
  for (const name of ["One", "Two", "Three"]) await w.named(name);
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await w.teams.listTeamMemberCandidates(w.owner, w.team, {
      limit: 2,
      cursor,
    });
    seen.push(...page.items.map((one) => one.user_id));
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  expect(seen).toHaveLength(4);
  expect(new Set(seen).size).toBe(4);
  await expect(
    w.teams.listTeamMemberCandidates(w.owner, w.team, { ...PAGE, cursor: "x" }),
  ).rejects.toThrow();
});
