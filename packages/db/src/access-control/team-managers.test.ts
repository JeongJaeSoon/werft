import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { TeamMemberRole } from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  memberships,
  memberTeamMembers,
  memberTeams,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { createPostgresAgentAdminStore } from "./agent-admins.ts";
import { createPostgresTeamStore } from "./member-teams.ts";

// A team with people in it keeps one who manages it, who changes that team
// and no other.

const REFUSED = /would be left with no manager/;

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

async function world() {
  const ws = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
  const owner = await person(db, ws, "owner");
  const [one, two, three] = await Promise.all([
    person(db, ws, "member"),
    person(db, ws, "member"),
    person(db, ws, "member"),
  ]);
  return { ws, owner, one, two, three, team: await newTeam(db, owner) };
}

const store = () => createPostgresTeamStore(db);
const write = (by: Caller, teamId: string, who: Caller) => ({
  actor: acting(by),
  receiptId: randomUUID(),
  teamId,
  userId: idOf(who),
});
const add = async (
  by: Caller,
  team: string,
  who: Caller,
  role?: TeamMemberRole,
) => (await store().addMember({ ...write(by, team, who), role })).outcome;
const remove = async (by: Caller, team: string, who: Caller) =>
  (await store().removeMember(write(by, team, who))).outcome;
const setRole = async (
  by: Caller,
  team: string,
  who: Caller,
  role: TeamMemberRole,
) => (await store().setMemberRole({ ...write(by, team, who), role })).outcome;

const disable = (who: Caller) =>
  db
    .update(memberships)
    .set({ disabledAt: new Date() })
    .where(eq(memberships.userId, idOf(who)));

const roles = async (team: string) =>
  Object.fromEntries(
    (
      await db
        .select({ who: memberTeamMembers.userId, role: memberTeamMembers.role })
        .from(memberTeamMembers)
        .where(
          and(
            eq(memberTeamMembers.teamId, team),
            isNull(memberTeamMembers.removedAt),
          ),
        )
    ).map((row) => [row.who, row.role]),
  );

const raw = (set: string, team: string, who: Caller) =>
  client.query(
    `UPDATE member_team_members SET ${set} WHERE team_id = $1 AND user_id = $2`,
    [team, idOf(who)],
  );

describe("who manages a team", () => {
  test("whoever comes to a team nobody manages manages it, and the next is what they are added as", async () => {
    const w = await world();
    expect(await add(w.owner, w.team, w.one, "member")).toBe("added");
    expect(await add(w.owner, w.team, w.two)).toBe("added");
    expect(await add(w.owner, w.team, w.three, "manager")).toBe("added");
    expect(await roles(w.team)).toEqual({
      [idOf(w.one)]: "manager",
      [idOf(w.two)]: "member",
      [idOf(w.three)]: "manager",
    });
  });

  test("the last one neither steps down nor leaves while anyone else is in it, by the store and by the trigger", async () => {
    const w = await world();
    await joinTeam(db, w.owner, w.team, w.one, "manager");
    await joinTeam(db, w.owner, w.team, w.two);
    expect(await setRole(w.owner, w.team, w.one, "member")).toBe(
      "last_team_manager",
    );
    expect(await remove(w.owner, w.team, w.one)).toBe("last_team_manager");
    await expect(raw("role = 'member'", w.team, w.one)).rejects.toThrow(
      REFUSED,
    );
    await expect(raw("removed_at = now()", w.team, w.one)).rejects.toThrow(
      REFUSED,
    );
    expect(await setRole(w.owner, w.team, w.two, "manager")).toBe("changed");
    expect(await setRole(w.owner, w.team, w.one, "member")).toBe("changed");
    expect(await remove(w.owner, w.team, w.one)).toBe("removed");
  });

  test("alone in it, the last one leaves, and does not step down", async () => {
    const w = await world();
    await joinTeam(db, w.owner, w.team, w.one);
    expect(await setRole(w.owner, w.team, w.one, "member")).toBe(
      "last_team_manager",
    );
    expect(await remove(w.owner, w.team, w.one)).toBe("removed");
    expect(await roles(w.team)).toEqual({});
  });

  test("two managers lowering each other in one transaction leave none, and it is refused at its end", async () => {
    const w = await world();
    await joinTeam(db, w.owner, w.team, w.one, "manager");
    await joinTeam(db, w.owner, w.team, w.two, "manager");
    await expect(
      client.query(
        "UPDATE member_team_members SET role = 'member' WHERE team_id = $1",
        [w.team],
      ),
    ).rejects.toThrow(REFUSED);
    // Handing it over in one goes, whichever comes first.
    await joinTeam(db, w.owner, w.team, w.three);
    await client.transaction(async (tx) => {
      await tx.query(
        "UPDATE member_team_members SET role = 'member' WHERE team_id = $1 AND role = 'manager'",
        [w.team],
      );
      await tx.query(
        "UPDATE member_team_members SET role = 'manager' WHERE team_id = $1 AND user_id = $2",
        [w.team, idOf(w.three)],
      );
    });
    expect((await roles(w.team))[idOf(w.three)]).toBe("manager");
  });

  test("a disable is not refused; the next to come manages the team, and those disabled hold no one there", async () => {
    const w = await world();
    await joinTeam(db, w.owner, w.team, w.one, "manager");
    await joinTeam(db, w.owner, w.team, w.two);
    await disable(w.one);
    expect(await add(w.owner, w.team, w.three)).toBe("added");
    expect((await roles(w.team))[idOf(w.three)]).toBe("manager");
    // Only disabled people would be left.
    await disable(w.two);
    expect(await remove(w.owner, w.team, w.three)).toBe("removed");
  });

  test("the holding team keeps none: its last one steps down, and who comes to it is no manager", async () => {
    const w = await world();
    await joinTeam(db, w.owner, w.team, w.one, "manager");
    await db
      .update(memberTeams)
      .set({ holdsUnassigned: true })
      .where(eq(memberTeams.id, w.team));
    expect(await setRole(w.owner, w.team, w.one, "member")).toBe("changed");
    expect(await add(w.owner, w.team, w.two)).toBe("added");
    expect((await roles(w.team))[idOf(w.two)]).toBe("member");
  });
});

describe("what a team's manager changes", () => {
  test("its people, their roles and its name; not another team's", async () => {
    const w = await world();
    await joinTeam(db, w.owner, w.team, w.one, "manager");
    const other = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, other, w.two, "manager");
    expect(await add(w.one, w.team, w.three)).toBe("added");
    expect(await setRole(w.one, w.team, w.three, "manager")).toBe("changed");
    expect(await remove(w.one, w.team, w.three)).toBe("removed");
    const rename = async (team: string) =>
      (
        await store().rename({
          actor: acting(w.one),
          receiptId: randomUUID(),
          teamId: team,
          name: `n-${randomUUID()}`,
        })
      ).outcome;
    expect(await rename(w.team)).toBe("renamed");
    for (const outcome of [
      await add(w.one, other, w.three),
      await setRole(w.one, other, w.two, "member"),
      await remove(w.one, other, w.two),
      await rename(other),
      // A team there is none of answers the same: they learn nothing of it.
      await rename(randomUUID()),
    ]) {
      expect(outcome).toBe("actor_inactive");
    }
  });

  test("a plain member and a manager since lowered or disabled change none of it", async () => {
    const w = await world();
    await joinTeam(db, w.owner, w.team, w.one, "manager");
    await joinTeam(db, w.owner, w.team, w.two);
    expect(await add(w.two, w.team, w.three)).toBe("actor_inactive");
    await setRole(w.owner, w.team, w.two, "manager");
    await setRole(w.owner, w.team, w.one, "member");
    expect(await add(w.one, w.team, w.three)).toBe("actor_inactive");
    await disable(w.two);
    expect(await add(w.two, w.team, w.three)).toBe("actor_inactive");
  });

  test("teams are made and deleted by a live owner alone, and a disabled one changes none", async () => {
    const w = await world();
    await joinTeam(db, w.owner, w.team, w.one, "manager");
    const changes = async (by: Caller) => [
      (
        await store().create({
          actor: acting(by),
          receiptId: randomUUID(),
          teamId: randomUUID(),
          name: `n-${randomUUID()}`,
        })
      ).outcome,
      await add(by, w.team, w.two),
      (
        await store().delete({
          actor: acting(by),
          receiptId: randomUUID(),
          teamId: w.team,
        })
      ).outcome,
    ];
    const gone = await person(db, w.ws, "owner");
    await disable(gone);
    expect(await changes(gone)).toEqual(Array(3).fill("actor_inactive"));
    expect(await changes(w.one)).toEqual([
      "actor_inactive",
      "added",
      "actor_inactive",
    ]);
  });

  test("they add no one from outside the workspace", async () => {
    const w = await world();
    const elsewhere = await world();
    await joinTeam(db, w.owner, w.team, w.one, "manager");
    expect(await add(w.one, w.team, elsewhere.one)).toBe("not_member");
    const gone = await person(db, w.ws, "member");
    await disable(gone);
    expect(await add(w.one, w.team, gone)).toBe("not_member");
  });
});

const managedBy = async (ws: string, team: string) => {
  const id = randomUUID();
  return fixtureAgent(db, {
    id,
    workspaceId: ws,
    managingTeamId: team,
    slug: `a-${id.slice(0, 8)}`,
    name: "agent",
  });
};

test("an agent's managers are changed by a live person who may, who alone is told there is no such agent", async () => {
  const w = await world();
  await joinTeam(db, w.owner, w.team, w.one, "manager");
  const agentId = await managedBy(w.ws, w.team);
  const name = async (by: Caller, agent: string) =>
    (
      await createPostgresAgentAdminStore(db).add({
        actor: acting(by),
        receiptId: randomUUID(),
        agentId: agent,
        subject: { kind: "user", id: idOf(w.three) },
      })
    ).outcome;
  const gone = await person(db, w.ws, "owner");
  await disable(gone);
  expect([
    await name(gone, agentId),
    await name(w.two, randomUUID()),
    await name(w.owner, randomUUID()),
    await name(w.one, agentId),
  ]).toEqual(["actor_inactive", "actor_inactive", "not_found", "added"]);
});

test("of an agent's teams, those who manage them are named and not the rest", async () => {
  const w = await world();
  const added = await newTeam(db, w.owner);
  for (const team of [w.team, added]) {
    await joinTeam(db, w.owner, team, w.one, "manager");
    await joinTeam(db, w.owner, team, w.owner);
  }
  const agentId = await managedBy(w.ws, w.team);
  const agents = createPostgresAgentAdminStore(db);
  await agents.add({
    actor: acting(w.owner),
    receiptId: randomUUID(),
    agentId,
    subject: { kind: "team", id: added },
  });
  const listed = await agents.list(w.ws, agentId);
  // `person` names each after their role.
  expect(listed?.managingTeam.managerNames).toEqual(["member"]);
  expect(
    listed?.teams.find(({ teamId }) => teamId === added)?.managerNames,
  ).toEqual(["member"]);
});

test("the holding team is not given to an agent nobody manages", async () => {
  const w = await world();
  const agentId = await managedBy(w.ws, w.team);
  const held = await newTeam(db, w.owner);
  await joinTeam(db, w.owner, held, w.one, "manager");
  await db
    .update(memberTeams)
    .set({ holdsUnassigned: true })
    .where(eq(memberTeams.id, held));
  expect(
    await createPostgresAgentAdminStore(db).assignOwnerless({
      actor: acting(w.owner),
      receiptId: randomUUID(),
      agentId,
      subject: { kind: "team", id: held },
    }),
  ).toEqual({ outcome: "team_holding" });
});

test("the holding team is not added to an agent; one it already has stays and is taken off", async () => {
  const w = await world();
  await joinTeam(db, w.owner, w.team, w.one, "manager");
  const held = await newTeam(db, w.owner);
  await db
    .update(memberTeams)
    .set({ holdsUnassigned: true })
    .where(eq(memberTeams.id, held));
  const agentId = await managedBy(w.ws, w.team);
  const agents = createPostgresAgentAdminStore(db);
  const change = {
    actor: acting(w.owner),
    receiptId: randomUUID(),
    agentId,
    subject: { kind: "team" as const, id: held },
  };
  expect(await agents.add(change)).toEqual({ outcome: "team_holding" });
  await client.query(
    "INSERT INTO agent_admin_teams (workspace_id, agent_id, team_id) VALUES ($1, $2, $3)",
    [w.ws, agentId, held],
  );
  expect(await agents.remove(change)).toMatchObject({ outcome: "removed" });
});
