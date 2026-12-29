import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { PermissionAssignment } from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  type CommitNotice,
  sendNoticesAfterCommit,
} from "../commit-notices.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberTeamMembers, workspaces } from "../schema.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { createPostgresTeamStore } from "./member-teams.ts";
import { createPostgresPermissionStore } from "./permission-store.ts";

// A team that has a role or a permission assigned: its people are the owners'
// to add and remove, and everything else its managers change stays theirs.

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

type Given = Pick<PermissionAssignment, "roles" | "permissions">;
const ROLES = {
  allows: randomUUID(),
  denies: randomUUID(),
  empty: randomUUID(),
};
const role = (id: string): Given => ({ roles: [id], permissions: [] });
const rule = (effect: "allow" | "deny"): Given => ({
  roles: [],
  permissions: [{ action: "audit_log.read", effect }],
});

async function world() {
  const ws = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
  const owner = await person(db, ws, "owner");
  const otherOwner = await person(db, ws, "owner");
  const manager = await person(db, ws, "member");
  const second = await person(db, ws, "member");
  const plain = await person(db, ws, "member");
  const outsider = await person(db, ws, "member");
  const team = await newTeam(db, owner);
  await joinTeam(db, owner, team, manager, "manager");
  await joinTeam(db, owner, team, second, "manager");
  await joinTeam(db, owner, team, plain);

  const permissions = createPostgresPermissionStore(db);
  const save = async (assignments: PermissionAssignment[]) => {
    const { revision, policy } = await permissions.directory(ws);
    await permissions.replace(acting(owner) as never, {
      revision,
      policy: {
        ...policy,
        roles: [
          {
            id: ROLES.allows,
            name: "allows",
            permissions: [{ action: "audit_log.read", effect: "allow" }],
          },
          {
            id: ROLES.denies,
            name: "denies",
            permissions: [{ action: "session.submit", effect: "deny" }],
          },
          { id: ROLES.empty, name: "empty", permissions: [] },
        ],
        assignments,
      },
    });
  };
  const teams = createPostgresTeamStore(db);
  const on = (by: Caller, who: Caller, teamId = team) => ({
    actor: acting(by),
    receiptId: randomUUID(),
    teamId,
    userId: idOf(who),
  });
  return {
    ws,
    owner,
    otherOwner,
    manager,
    second,
    plain,
    outsider,
    team,
    teams,
    save,
    give: (given: Given) =>
      save([{ target: { kind: "team", id: team }, ...given }]),
    add: async (by: Caller, who: Caller) =>
      (await teams.addMember(on(by, who))).outcome,
    remove: async (by: Caller, who: Caller) =>
      (await teams.removeMember(on(by, who))).outcome,
    lower: async (by: Caller, who: Caller) =>
      (await teams.setMemberRole({ ...on(by, who), role: "member" })).outcome,
    rename: async (by: Caller) =>
      (
        await teams.rename({
          actor: acting(by),
          receiptId: randomUUID(),
          teamId: team,
          name: `team-${randomUUID()}`,
        })
      ).outcome,
    people: async () =>
      (
        await db
          .select({ id: memberTeamMembers.userId })
          .from(memberTeamMembers)
          .where(
            and(
              eq(memberTeamMembers.teamId, team),
              isNull(memberTeamMembers.removedAt),
            ),
          )
      )
        .map((row) => row.id)
        .sort(),
  };
}

test.each([
  ["a role that allows", role(ROLES.allows)],
  ["a role that denies", role(ROLES.denies)],
  ["a role that says nothing yet", role(ROLES.empty)],
  ["a permission of its own that allows", rule("allow")],
  ["a permission of its own that denies", rule("deny")],
])(
  "the people of a team with %s are an owner's alone to add and remove",
  async (_, given) => {
    const w = await world();
    await w.give(given);
    const before = await w.people();
    for (const who of [w.outsider, w.otherOwner, w.plain])
      expect(await w.add(w.manager, who)).toBe("team_has_assignment");
    for (const who of [w.manager, w.second, w.plain])
      expect(await w.remove(w.manager, who)).toBe("team_has_assignment");
    expect(await w.people()).toEqual(before);
    expect(await w.add(w.owner, w.outsider)).toBe("added");
    expect(await w.remove(w.owner, w.plain)).toBe("removed");
  },
);

test("its managers still choose who manages it and its name", async () => {
  const w = await world();
  await w.give(role(ROLES.denies));
  expect(await w.lower(w.manager, w.second)).toBe("changed");
  expect(await w.rename(w.manager)).toBe("renamed");
});

test("whoever does not manage the team is not told that it has one", async () => {
  const w = await world();
  await w.give(role(ROLES.allows));
  for (const by of [w.plain, w.outsider]) {
    expect(await w.add(by, w.outsider)).toBe("actor_inactive");
    expect(await w.remove(by, w.plain)).toBe("actor_inactive");
  }
});

test("a team without one is its managers', whatever a person, another team or an older save has", async () => {
  const w = await world();
  // A person by the very id of the team: only the kind tells them apart.
  await person(db, w.ws, "member", w.team);
  const other = await newTeam(db, w.owner);
  await w.give(role(ROLES.denies));
  expect(await w.add(w.manager, w.outsider)).toBe("team_has_assignment");
  await w.save([
    { target: { kind: "team", id: other }, ...role(ROLES.denies) },
    { target: { kind: "user", id: w.team }, ...role(ROLES.denies) },
  ]);
  expect(await w.add(w.manager, w.outsider)).toBe("added");
  expect(await w.remove(w.manager, w.plain)).toBe("removed");
  expect(await w.remove(w.manager, w.manager)).toBe("removed");
});

test("the team and the permissions tell whether it has one and whom it reaches", async () => {
  const w = await world();
  const has = async () => (await w.teams.get(w.ws, w.team))?.hasAssignment;
  expect(await has()).toBe(false);
  await w.give(rule("deny"));
  expect(await has()).toBe(true);

  const gone = await person(db, w.ws, "member");
  const closed = await person(db, w.ws, "member");
  const left = await person(db, w.ws, "member");
  for (const who of [gone, closed, left])
    await joinTeam(db, w.owner, w.team, who);
  expect(await w.remove(w.owner, left)).toBe("removed");
  const at = new Date();
  await db
    .update(schema.memberships)
    .set({ disabledAt: at })
    .where(eq(schema.memberships.userId, idOf(gone)));
  await db
    .update(schema.users)
    .set({ disabledAt: at })
    .where(eq(schema.users.id, idOf(closed)));
  const empty = await newTeam(db, w.owner);
  const { teams } = await createPostgresPermissionStore(db).directory(w.ws);
  const reached = (id: string) =>
    [...(teams.find((team) => team.id === id)?.member_ids ?? ["none"])].sort();
  expect(reached(w.team)).toEqual(
    [w.manager, w.second, w.plain].map(idOf).sort(),
  );
  expect(reached(empty)).toEqual([]);
});

test("open screens hear that someone became a team's manager or stopped being one", async () => {
  const w = await world();
  const notices: CommitNotice[] = [];
  sendNoticesAfterCommit(db, { send: (batch) => notices.push(...batch) });
  expect(await w.lower(w.manager, w.second)).toBe("changed");
  expect(notices).toEqual([["session_events", `permissions:${w.ws}`]]);
  expect(await w.lower(w.manager, w.second)).toBe("unchanged");
  expect(notices).toHaveLength(1);
});
