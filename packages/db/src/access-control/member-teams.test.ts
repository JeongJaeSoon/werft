import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  memberships,
  memberTeamMembers,
  users,
  workspaces,
} from "../schema.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { createPostgresInviteStore } from "./invites.ts";
import { createPostgresTeamStore } from "./member-teams.ts";

type Person = Awaited<ReturnType<typeof person>>;

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

test("the lists count every match in the workspace, whatever page is read", async () => {
  const [here, elsewhere] = [randomUUID(), randomUUID()];
  for (const id of [here, elsewhere]) {
    await db.insert(workspaces).values({ id, slug: id, name: "w" });
  }
  const admin = await person(db, here, "owner");
  const other = await person(db, elsewhere, "owner");
  const some = await person(db, here, "member");
  await person(db, here, "member");
  await newTeam(db, other);
  const teamIds = [await newTeam(db, admin), await newTeam(db, admin)];
  const teams = createPostgresTeamStore(db);
  const members = createPostgresInviteStore(db);

  const page = await teams.list(here, { limit: 1 });
  expect(page).toMatchObject({ items: [{}], total: 2 });
  expect(
    await teams.list(here, { limit: 1, cursor: page.nextCursor ?? "" }),
  ).toMatchObject({ items: [{}], nextCursor: null, total: 2 });
  const [first] = page.items;
  expect(
    await teams.list(here, { limit: 5, q: first?.name ?? "" }),
  ).toMatchObject({ total: 1 });
  await teams.delete({
    actor: acting(admin),
    receiptId: randomUUID(),
    teamId: teamIds[0] ?? "",
  });
  expect((await teams.list(here, { limit: 5 })).total).toBe(1);

  const people = await members.listMembers(here, { limit: 1 });
  expect(people).toMatchObject({ items: [{}], total: 3 });
  expect(
    await members.listMembers(here, {
      limit: 1,
      cursor: people.next_cursor ?? "",
    }),
  ).toMatchObject({ total: 3 });
  expect(
    await members.listMembers(here, { limit: 1, q: idOf(some) }),
  ).toMatchObject({ total: 1 });
  expect(
    await members.listMembers(here, {
      limit: 1,
      user_ids: [idOf(some), idOf(admin), idOf(other)],
    }),
  ).toMatchObject({ total: 2 });
});

describe("a team's member_count", () => {
  test("counts the active people only, in the list and in the team read; the team read still names every one", async () => {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const owner = await person(db, workspaceId, "owner");
    const active = await person(db, workspaceId, "member");
    const offHere = await person(db, workspaceId, "member");
    const suspended = await person(db, workspaceId, "member");
    const teams = createPostgresTeamStore(db);
    const created = await teams.create({
      actor: acting(owner),
      receiptId: randomUUID(),
      teamId: randomUUID(),
      name: "research",
    });
    if (created.outcome !== "created") throw new Error(created.outcome);
    const teamId = created.team.id;
    for (const who of [active, offHere, suspended]) {
      const added = await teams.addMember({
        actor: acting(owner),
        receiptId: randomUUID(),
        teamId,
        userId: idOf(who),
      });
      expect(added.outcome).toBe("added");
    }
    const counts = async () => [
      (await teams.list(workspaceId, { limit: 50 })).items.map(
        (team) => team.memberCount,
      ),
      (await teams.get(workspaceId, teamId))?.memberCount,
    ];
    expect(await counts()).toEqual([[3], 3]);

    // Off in this workspace, and suspended account-wide: each leaves the count.
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, idOf(offHere)));
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, idOf(suspended)));
    expect(await counts()).toEqual([[1], 1]);

    // PGlite's clock is ms-grained, so two adds may share added_at.
    const read = await teams.get(workspaceId, teamId);
    expect(
      new Map(
        read?.members.map((member) => [
          member.userId,
          member.disabledAt !== null,
        ]),
      ),
    ).toEqual(
      new Map([
        [idOf(active), false],
        [idOf(offHere), true],
        [idOf(suspended), true],
      ]),
    );
  });
});

describe("a team's managers in the list", () => {
  async function workspace() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    return workspaceId;
  }

  const called = (who: Person, displayName: string) =>
    db
      .update(users)
      .set({ displayName })
      .where(eq(users.id, idOf(who)));

  const addedOn = (teamId: string, who: Person, day: number) =>
    db
      .update(memberTeamMembers)
      .set({ addedAt: new Date(Date.UTC(2026, 10, day)) })
      .where(
        and(
          eq(memberTeamMembers.teamId, teamId),
          eq(memberTeamMembers.userId, idOf(who)),
        ),
      );

  const leadsByTeam = async (workspaceId: string) =>
    new Map(
      (
        await createPostgresTeamStore(db).list(workspaceId, { limit: 50 })
      ).items.map((team) => [team.id, team.managers]),
    );

  test("names the active leads by the time they were added; no member, removed or inactive person, none for a team without a lead", async () => {
    const workspaceId = await workspace();
    const owner = await person(db, workspaceId, "owner");
    const [first, second, plain, removed, offHere, suspended] =
      await Promise.all(
        Array.from({ length: 6 }, () => person(db, workspaceId, "member")),
      );
    if (!first || !second || !plain || !removed || !offHere || !suspended) {
      throw new Error("no people");
    }
    const team = await newTeam(db, owner);
    const empty = await newTeam(db, owner);
    await called(first, "가");
    await called(second, "나");
    // The second lead joins before the first: the order is the added time.
    await joinTeam(db, owner, team, second, "manager");
    await joinTeam(db, owner, team, first, "manager");
    await joinTeam(db, owner, team, plain);
    for (const who of [removed, offHere, suspended]) {
      await joinTeam(db, owner, team, who, "manager");
    }
    const left = await createPostgresTeamStore(db).removeMember({
      actor: acting(owner),
      receiptId: randomUUID(),
      teamId: team,
      userId: idOf(removed),
    });
    expect(left.outcome).toBe("removed");
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, idOf(offHere)));
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, idOf(suspended)));
    // Those who would come first if they were let through.
    for (const [who, day] of [
      [removed, 1],
      [offHere, 2],
      [suspended, 3],
      [first, 4],
      [second, 5],
      [plain, 6],
    ] as const) {
      await addedOn(team, who, day);
    }

    const leads = await leadsByTeam(workspaceId);
    expect(leads.get(team)).toEqual([
      { userId: idOf(first), displayName: "가" },
      { userId: idOf(second), displayName: "나" },
    ]);
    expect(leads.get(empty)).toEqual([]);
  });

  test("orders leads added at the same time by user id", async () => {
    const workspaceId = await workspace();
    const owner = await person(db, workspaceId, "owner");
    const people = await Promise.all(
      Array.from({ length: 4 }, () => person(db, workspaceId, "member")),
    );
    const byIdDescending = [...people].sort((a, b) =>
      idOf(a) < idOf(b) ? 1 : -1,
    );
    const team = await newTeam(db, owner);
    // Joined from the largest id down, so the insert order is the reverse of
    // the expected one.
    for (const who of byIdDescending) {
      await joinTeam(db, owner, team, who, "manager");
      await called(who, `lead-${idOf(who).slice(0, 8)}`);
    }
    await db
      .update(memberTeamMembers)
      .set({ addedAt: new Date(Date.UTC(2026, 10, 1)) })
      .where(eq(memberTeamMembers.teamId, team));

    // An index scan or a merge join would hand the rows back in user id order
    // by itself; a heap scan into nested loops hands them back in insert
    // order, so only the sort decides.
    const planners = [
      "enable_indexscan",
      "enable_bitmapscan",
      "enable_mergejoin",
      "enable_hashjoin",
    ];
    await client.exec(
      `${planners.map((name) => `SET ${name} = off`).join(";")}; SET enable_seqscan = on`,
    );
    try {
      const leads = (await leadsByTeam(workspaceId)).get(team);
      expect(leads?.map((lead) => lead.userId)).toEqual(
        [...byIdDescending].reverse().map(idOf),
      );
    } finally {
      await client.exec(
        [...planners, "enable_seqscan"]
          .map((name) => `RESET ${name}`)
          .join(";"),
      );
    }
  });

  test("reads a lead's standing in the listed workspace only, and lists no other workspace's team", async () => {
    const a = await workspace();
    const b = await workspace();
    const ownerA = await person(db, a, "owner");
    const ownerB = await person(db, b, "owner");
    const offInA = await person(db, a, "member");
    const inBoth = await person(db, a, "member");
    await called(offInA, "다");
    await called(inBoth, "라");
    for (const who of [offInA, inBoth]) {
      await db
        .insert(memberships)
        .values({ workspaceId: b, userId: idOf(who), role: "member" });
    }
    const teamA = await newTeam(db, ownerA);
    const teamB = await newTeam(db, ownerB);
    for (const who of [offInA, inBoth]) {
      await joinTeam(db, ownerA, teamA, who, "manager");
    }
    await joinTeam(db, ownerB, teamB, offInA, "manager");
    await joinTeam(db, ownerB, teamB, inBoth, "manager");
    await addedOn(teamB, offInA, 1);
    await addedOn(teamB, inBoth, 2);
    // Off in A only: still on in B, where they are leads too.
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(
        and(
          eq(memberships.workspaceId, a),
          eq(memberships.userId, idOf(offInA)),
        ),
      );

    const inA = await leadsByTeam(a);
    expect([...inA.keys()]).toEqual([teamA]);
    expect(inA.get(teamA)).toEqual([
      { userId: idOf(inBoth), displayName: "라" },
    ]);
    const inB = await leadsByTeam(b);
    expect([...inB.keys()]).toEqual([teamB]);
    expect(inB.get(teamB)).toEqual([
      { userId: idOf(offInA), displayName: "다" },
      { userId: idOf(inBoth), displayName: "라" },
    ]);
  });
});

describe("a member's teams in the member list", () => {
  test("names every live team the member is in, by name; none for a team left, deleted or of another workspace", async () => {
    const workspaceOf = async () => {
      const id = randomUUID();
      const slug = `ws-${id.slice(0, 8)}`;
      await db.insert(workspaces).values({ id, slug, name: slug });
      return id;
    };
    const [here, elsewhere] = [await workspaceOf(), await workspaceOf()];
    const owner = await person(db, here, "owner");
    const otherOwner = await person(db, elsewhere, "owner");
    const inTwo = await person(db, here, "member");
    const inNone = await person(db, here, "member");
    await db.insert(memberships).values({
      workspaceId: elsewhere,
      userId: idOf(inTwo),
      role: "member",
    });
    const teams = createPostgresTeamStore(db);
    const made = async (by: Person, name: string, ...people: Person[]) => {
      const created = await teams.create({
        actor: acting(by),
        receiptId: randomUUID(),
        teamId: randomUUID(),
        name,
      });
      if (created.outcome !== "created") throw new Error(created.outcome);
      for (const who of people) await joinTeam(db, by, created.team.id, who);
      return { id: created.team.id, name };
    };
    // Joined in the reverse of the expected order.
    const platform = await made(owner, "Platform", inTwo);
    const docs = await made(owner, "Docs", inTwo);
    const left = await made(owner, "Left", inNone, inTwo);
    const deleted = await made(owner, "Deleted", inNone, inTwo);
    await made(otherOwner, "Elsewhere", inTwo);
    for (const who of [inTwo, inNone]) {
      const result = await teams.removeMember({
        actor: acting(owner),
        receiptId: randomUUID(),
        teamId: left.id,
        userId: idOf(who),
      });
      expect(result.outcome).toBe("removed");
    }
    const gone = await teams.delete({
      actor: acting(owner),
      receiptId: randomUUID(),
      teamId: deleted.id,
    });
    expect(gone.outcome).toBe("deleted");

    const listed = await createPostgresInviteStore(db).listMembers(here, {
      limit: 50,
    });
    const teamsBy = new Map(
      listed.items.map((member) => [member.userId, member.teams]),
    );
    expect(teamsBy.get(idOf(inTwo))).toEqual([docs, platform]);
    expect(teamsBy.get(idOf(inNone))).toEqual([]);
  });
});
