import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { InvalidCursorError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  lockAgentUse,
  NO_REQUESTER,
} from "../access-control/requester-locks.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  agentUsage,
  agentUsageTargets,
  memberTeamMembers,
  memberTeams,
  workspaces,
} from "../schema.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";

describe("usable agents read on in pages", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  // Five usable agents a microsecond apart, two of them at the same instant,
  // so the order needs the id to break the tie and the cursor must keep the
  // microseconds a JS Date would drop.
  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const admin = await person(db, ws, "admin");
    const at = [
      "2026-12-01 00:00:00.000001+00",
      "2026-12-01 00:00:00.000002+00",
      "2026-12-01 00:00:00.000002+00",
      "2026-12-01 00:00:00.000003+00",
      "2026-12-01 00:00:00.000004+00",
    ];
    const made: { id: string; at: string }[] = [];
    for (const when of at) {
      const releaseId = await makeFixtureRelease(db, { workspaceId: ws });
      const [row] = await db
        .update(agents)
        .set({ createdAt: sql`${when}::timestamptz` })
        .where(eq(agents.activeReleaseId, releaseId))
        .returning({ id: agents.id });
      if (!row) throw new Error("fixture agent missing");
      made.push({ id: row.id, at: when });
    }
    const order = made
      .sort((a, b) =>
        a.at === b.at ? (a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1,
      )
      .map((agent) => agent.id);
    return { ws, who: { userId: idOf(admin), keyAgentId: null }, order };
  }

  test("pages of two after each row's own position give every agent once, oldest first", async () => {
    const w = await world();
    const store = createPostgresAgentStore(db);
    const seen: string[] = [];
    const sizes: number[] = [];
    let after: string | null = null;
    for (;;) {
      const rows = await store.listUsable(w.ws, w.who, { after, size: 2 });
      sizes.push(rows.length);
      seen.push(...rows.map((row) => row.agent.id));
      const last = rows.at(-1);
      if (last === undefined || rows.length < 2) break;
      after = last.cursor;
    }
    expect(sizes).toEqual([2, 2, 1]);
    expect(seen).toEqual(w.order);
  });

  test("the row after a position that splits the tie is the other agent of that instant", async () => {
    const w = await world();
    const store = createPostgresAgentStore(db);
    const all = await store.listUsable(w.ws, w.who, { after: null, size: 10 });
    const second = all[1];
    if (!second) throw new Error("expected five rows");
    const next = await store.listUsable(w.ws, w.who, {
      after: second.cursor,
      size: 1,
    });
    expect(next.map((row) => row.agent.id)).toEqual(w.order.slice(2, 3));
  });

  test("a cursor the store did not issue throws InvalidCursorError", async () => {
    const w = await world();
    const store = createPostgresAgentStore(db);
    const forged = (cursor: object) =>
      Buffer.from(JSON.stringify(cursor)).toString("base64url");
    for (const after of [
      "forged",
      forged({ created_at: "yesterday", id: randomUUID() }),
      // Well formed, but month 13 only fails at the timestamptz cast.
      forged({ created_at: "2026-13-01 00:00:00+00", id: randomUUID() }),
    ]) {
      await expect(
        store.listUsable(w.ws, w.who, { after, size: 2 }),
      ).rejects.toBeInstanceOf(InvalidCursorError);
    }
  });

  test("a usage person lists an agent and passes its start lock, an outsider neither", async () => {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const user = idOf(await person(db, ws, "member"));
    const outsider = idOf(await person(db, ws, "member"));
    const releaseId = await makeFixtureRelease(db, { workspaceId: ws });
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.activeReleaseId, releaseId));
    if (!agent) throw new Error("fixture agent missing");
    // A usage team that does not manage the agent.
    const team = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: team, workspaceId: ws, name: "users" });
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: team,
      userId: user,
    });
    await db
      .insert(agentUsage)
      .values({ agentId: agent.id, workspaceId: ws, scope: "private" });
    await db
      .insert(agentUsageTargets)
      .values({ agentId: agent.id, workspaceId: ws, teamId: team });
    const locked = (userId: string) =>
      db.transaction((tx) =>
        lockAgentUse(
          tx,
          { ...NO_REQUESTER, userId, role: "member" },
          ws,
          releaseId,
        ),
      );
    expect([await locked(user), await locked(outsider)]).toEqual([true, false]);
    const listed = async (userId: string) =>
      (
        await createPostgresAgentStore(db).listUsable(
          ws,
          { userId, keyAgentId: null },
          { after: null, size: 10 },
        )
      ).map((row) => row.agent.id);
    expect([await listed(user), await listed(outsider)]).toEqual([
      [agent.id],
      [],
    ]);
  });

  test("a member reading pages of two never gets an agent that lists only others, on any page", async () => {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const admin = await person(db, ws, "admin");
    const member = await person(db, ws, "member");
    await joinFixtureTeam(db, ws, idOf(member));
    const outside = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: outside, workspaceId: ws, name: "outside team" });
    // A managing team must keep an admin: the workspace admin leads it.
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: outside,
      userId: idOf(admin),
      role: "lead",
    });
    // Page one (size two) is all usable for the member; the outside agents
    // sit on pages two and three, read only with a cursor.
    for (const [name, when, team] of [
      ["one", "2026-12-01 00:00:00.000001+00", null],
      ["two", "2026-12-01 00:00:00.000002+00", null],
      ["three", "2026-12-01 00:00:00.000003+00", null],
      ["four", "2026-12-01 00:00:00.000004+00", outside],
      ["five", "2026-12-01 00:00:00.000005+00", null],
      ["six", "2026-12-01 00:00:00.000006+00", outside],
      ["seven", "2026-12-01 00:00:00.000007+00", null],
    ] as const) {
      const releaseId = await makeFixtureRelease(db, { workspaceId: ws });
      const [row] = await db
        .update(agents)
        .set({
          name,
          createdAt: sql`${when}::timestamptz`,
          ...(team === null ? {} : { managingTeamId: team }),
        })
        .where(eq(agents.activeReleaseId, releaseId))
        .returning({ id: agents.id });
      if (!row) throw new Error("fixture agent missing");
      // Private with no team listed: only those inside use it.
      if (team !== null) {
        await db
          .insert(agentUsage)
          .values({ agentId: row.id, workspaceId: ws, scope: "private" });
      }
    }
    const store = createPostgresAgentStore(db);
    const names = async (caller: typeof admin) => {
      const who = { userId: idOf(caller), keyAgentId: null };
      const seen: string[] = [];
      let after: string | null = null;
      for (let guard = 0; guard < 10; guard++) {
        const rows = await store.listUsable(ws, who, { after, size: 2 });
        seen.push(...rows.map((row) => row.agent.name));
        const last = rows.at(-1);
        if (last === undefined || rows.length < 2) break;
        after = last.cursor;
      }
      return seen;
    };
    expect(await names(admin)).toEqual([
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
      "seven",
    ]);
    expect(await names(member)).toEqual([
      "one",
      "two",
      "three",
      "five",
      "seven",
    ]);
  });
});
