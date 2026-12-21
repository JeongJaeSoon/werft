import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  memberships,
  memberTeams,
  receipts,
  users,
  workspaces,
} from "../schema.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { createPostgresTeamStore } from "./member-teams.ts";

describe("a team's Slack channel for its agents' announcements", () => {
  let client: PGlite;
  let db: Database;
  const teams = () => createPostgresTeamStore(db);

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const admin = await person(db, ws, "admin");
    const inTeam = await person(db, ws, "member");
    const outside = await person(db, ws, "member");
    const team = await newTeam(db, admin);
    const other = await newTeam(db, admin);
    await joinTeam(db, admin, team, inTeam);
    return { ws, admin, inTeam, outside, team, other };
  }

  const name = (
    w: { team: string },
    by: Parameters<typeof acting>[0],
    channelId: string | null,
    teamId = w.team,
  ) =>
    teams().setManagingChannel({
      actor: acting(by),
      receiptId: randomUUID(),
      teamId,
      channelId,
    });

  const channelOf = async (teamId: string) => {
    const [row] = await db
      .select({ id: memberTeams.managingSlackChannelId })
      .from(memberTeams)
      .where(eq(memberTeams.id, teamId));
    return row?.id;
  };

  test("a new team has no channel, and the one a manager names is stored with a receipt and a new revision", async () => {
    const w = await world();
    const before = await teams().get(w.ws, w.team);
    expect(before?.managingSlackChannelId).toBeNull();
    const receiptId = randomUUID();
    const result = await teams().setManagingChannel({
      actor: acting(w.admin),
      receiptId,
      teamId: w.team,
      channelId: "C0123ABCD",
    });
    expect(result).toMatchObject({
      outcome: "set",
      team: {
        managingSlackChannelId: "C0123ABCD",
        revision: (before?.revision ?? 0) + 1,
      },
    });
    expect(await channelOf(w.team)).toBe("C0123ABCD");
    const [receipt] = await db
      .select({ operation: receipts.operation, result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, receiptId));
    expect(receipt).toEqual({
      operation: "set_team_managing_channel",
      result: { from: null, to: "C0123ABCD" },
    });
  });

  test("naming the same channel again writes nothing: unchanged, no receipt, the same revision", async () => {
    const w = await world();
    await name(w, w.admin, "C0123ABCD");
    const set = await teams().get(w.ws, w.team);
    const receiptId = randomUUID();
    const again = await teams().setManagingChannel({
      actor: acting(w.admin),
      receiptId,
      teamId: w.team,
      channelId: "C0123ABCD",
    });
    expect(again).toMatchObject({
      outcome: "unchanged",
      team: { revision: set?.revision },
    });
    expect(
      await db.select().from(receipts).where(eq(receipts.id, receiptId)),
    ).toEqual([]);
  });

  test("null takes the channel off, and a team that never had one stays unchanged", async () => {
    const w = await world();
    expect(await name(w, w.admin, null)).toMatchObject({
      outcome: "unchanged",
    });
    await name(w, w.admin, "G0123ABCD");
    expect(await name(w, w.admin, null)).toMatchObject({
      outcome: "set",
      team: { managingSlackChannelId: null },
    });
    expect(await channelOf(w.team)).toBeNull();
  });

  test("a live member of the team may name it, a member of no such team may not, and an admin may name any", async () => {
    const w = await world();
    expect(await name(w, w.inTeam, "C0AAAAAAA")).toMatchObject({
      outcome: "set",
    });
    expect(await name(w, w.outside, "C0BBBBBBB")).toEqual({
      outcome: "actor_inactive",
    });
    expect(await channelOf(w.team)).toBe("C0AAAAAAA");
    // The team's member is not a member of the other one.
    expect(await name(w, w.inTeam, "C0CCCCCCC", w.other)).toEqual({
      outcome: "actor_inactive",
    });
    expect(await channelOf(w.other)).toBeNull();
    expect(await name(w, w.admin, "C0DDDDDDD", w.other)).toMatchObject({
      outcome: "set",
    });
  });

  test("a member removed from the team may not name it", async () => {
    const w = await world();
    await teams().removeMember({
      actor: acting(w.admin),
      receiptId: randomUUID(),
      teamId: w.team,
      userId: w.inTeam.actor?.userId ?? "",
    });
    expect(await name(w, w.inTeam, "C0AAAAAAA")).toEqual({
      outcome: "actor_inactive",
    });
    expect(await channelOf(w.team)).toBeNull();
  });

  test("a manager or a member whose membership or account is switched off may not name it", async () => {
    const w = await world();
    const off = await person(db, w.ws, "admin");
    const offAccount = await person(db, w.ws, "admin");
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, idOf(off)));
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, idOf(offAccount)));
    expect(await name(w, off, "C0AAAAAAA")).toEqual({
      outcome: "actor_inactive",
    });
    expect(await name(w, offAccount, "C0AAAAAAA")).toEqual({
      outcome: "actor_inactive",
    });
    expect(await channelOf(w.team)).toBeNull();
  });

  test("a manager of another workspace finds no such team, and writes nothing", async () => {
    const w = await world();
    const elsewhere = randomUUID();
    await db.insert(workspaces).values({
      id: elsewhere,
      slug: `ws-${elsewhere.slice(0, 8)}`,
      name: "elsewhere",
    });
    const stranger = await person(db, elsewhere, "admin");
    const receiptId = randomUUID();
    expect(
      await teams().setManagingChannel({
        actor: acting(stranger),
        receiptId,
        teamId: w.team,
        channelId: "C0AAAAAAA",
      }),
    ).toEqual({ outcome: "not_found" });
    expect(await channelOf(w.team)).toBeNull();
    expect(
      await db.select().from(receipts).where(eq(receipts.id, receiptId)),
    ).toEqual([]);
  });

  test("an unknown or archived team is not found", async () => {
    const w = await world();
    expect(await name(w, w.admin, "C0AAAAAAA", randomUUID())).toEqual({
      outcome: "not_found",
    });
    await db
      .update(memberTeams)
      .set({ archivedAt: new Date() })
      .where(eq(memberTeams.id, w.other));
    expect(await name(w, w.admin, "C0AAAAAAA", w.other)).toEqual({
      outcome: "not_found",
    });
  });

  test.each([
    ["a direct message", "D0123ABCD"],
    ["lower case", "c0123abcd"],
    ["a name", "general"],
    ["a bare letter", "C"],
  ])("the table refuses %s as a channel id", async (_label, value) => {
    const w = await world();
    const write = async () => {
      await db
        .update(memberTeams)
        .set({ managingSlackChannelId: value })
        .where(eq(memberTeams.id, w.team));
    };
    await expect(write()).rejects.toThrow();
    expect(await channelOf(w.team)).toBeNull();
  });
});
