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
import { createPostgresTeamStore } from "./member-teams.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

describe("a team's member_count", () => {
  test("counts the active people only, in the list and in the team read; the team read still names every one", async () => {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const owner = await person(db, workspaceId, "admin");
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

describe("a team's leads in the list", () => {
  type Person = Awaited<ReturnType<typeof person>>;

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
      ).items.map((team) => [team.id, team.leads]),
    );

  test("names the active leads by the time they were added; no member, removed or inactive person, none for a team without a lead", async () => {
    const workspaceId = await workspace();
    const owner = await person(db, workspaceId, "admin");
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
    await joinTeam(db, owner, team, second, "lead");
    await joinTeam(db, owner, team, first, "lead");
    await joinTeam(db, owner, team, plain);
    for (const who of [removed, offHere, suspended]) {
      await joinTeam(db, owner, team, who, "lead");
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
    const owner = await person(db, workspaceId, "admin");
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
      await joinTeam(db, owner, team, who, "lead");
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
    const ownerA = await person(db, a, "admin");
    const ownerB = await person(db, b, "admin");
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
      await joinTeam(db, ownerA, teamA, who, "lead");
    }
    await joinTeam(db, ownerB, teamB, offInA, "lead");
    await joinTeam(db, ownerB, teamB, inBoth, "lead");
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
