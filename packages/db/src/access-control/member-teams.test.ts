import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, users, workspaces } from "../schema.ts";
import { acting, idOf, person } from "../testing/people.ts";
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
