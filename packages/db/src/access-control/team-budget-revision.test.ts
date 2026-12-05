import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts, workspaces } from "../schema.ts";
import { acting, person } from "../testing/people.ts";
import { createPostgresTeamStore } from "./member-teams.ts";

let client: PGlite;
let db: Database;

// One database: each test makes its own workspace and team.
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

/** A live team its workspace's admin reads and saves the budget limit of. */
async function budgetTeam() {
  const workspaceId = randomUUID();
  const slug = `ws-${workspaceId.slice(0, 8)}`;
  await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
  const owner = await person(db, workspaceId, "admin");
  const teams = createPostgresTeamStore(db);
  const created = await teams.create({
    actor: acting(owner),
    receiptId: randomUUID(),
    teamId: randomUUID(),
    name: "payments",
  });
  if (created.outcome !== "created") throw new Error(created.outcome);
  const teamId = created.team.id;
  const read = async () => {
    const held = await teams.getBudgetLimit(workspaceId, teamId);
    if (!held) throw new Error("no team");
    return held;
  };
  const save = (
    limit: { costUsd: number | null; tokens: number | null },
    expectedRevision?: string | null,
    receiptId = randomUUID(),
  ) =>
    teams.setBudgetLimit({
      actor: acting(owner),
      receiptId,
      teamId,
      limit,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    });
  const receiptsOf = (receiptId: string) =>
    db.select().from(receipts).where(eq(receipts.id, receiptId));
  return { read, save, receiptsOf };
}

describe("a team's budget limit against its revision", () => {
  test("two tabs: A reads, B saves, A's save is refused and B's limit stays", async () => {
    const { read, save, receiptsOf } = await budgetTeam();
    await save({ costUsd: 66, tokens: null });
    const tabA = await read();
    const tabB = await read();
    expect(tabA.limit).toEqual({ costUsd: 66, tokens: null });

    const saved = await save({ costUsd: 66, tokens: 5000 }, tabB.revision);
    expect(saved.outcome).toBe("set");

    const late = randomUUID();
    expect(
      await save({ costUsd: 70, tokens: null }, tabA.revision, late),
    ).toEqual({ outcome: "revision_conflict" });
    expect(await receiptsOf(late)).toEqual([]);
    const now = await read();
    expect(now.limit).toEqual({ costUsd: 66, tokens: 5000 });
    expect(now.revision === tabA.revision).toBe(false);
    expect(saved).toMatchObject({ revision: now.revision });
  });

  test("a save without expected_revision replaces what is held, as older consoles send", async () => {
    const { read, save } = await budgetTeam();
    await save({ costUsd: 66, tokens: 5000 });
    expect(await save({ costUsd: 70, tokens: null })).toMatchObject({
      outcome: "set",
    });
    expect((await read()).limit).toEqual({ costUsd: 70, tokens: null });
  });

  test("two saves at the same revision: the second is refused", async () => {
    const { read, save } = await budgetTeam();
    await save({ costUsd: 66, tokens: null });
    const { revision } = await read();
    expect((await save({ costUsd: 67, tokens: null }, revision)).outcome).toBe(
      "set",
    );
    expect(await save({ costUsd: 68, tokens: null }, revision)).toEqual({
      outcome: "revision_conflict",
    });
    expect((await read()).limit).toEqual({ costUsd: 67, tokens: null });
  });

  test("an unchanged save writes nothing and keeps the revision", async () => {
    const { read, save, receiptsOf } = await budgetTeam();
    await save({ costUsd: 66, tokens: null });
    const before = await read();
    const again = randomUUID();
    expect(
      await save({ costUsd: 66, tokens: null }, before.revision, again),
    ).toEqual({
      outcome: "unchanged",
      limit: { costUsd: 66, tokens: null },
      revision: before.revision,
    });
    expect(await receiptsOf(again)).toEqual([]);
    expect(await read()).toEqual(before);
  });

  test("no row reads a null revision; a row made again has a new revision", async () => {
    const { read, save } = await budgetTeam();
    expect((await read()).revision).toBeNull();
    // Expecting no row once another save made one is refused.
    await save({ costUsd: 5, tokens: null });
    const first = await read();
    expect(typeof first.revision).toBe("string");
    expect(await save({ costUsd: 7, tokens: null }, null)).toEqual({
      outcome: "revision_conflict",
    });
    // Taken off, the row is gone and no row is what is held again.
    expect((await save({ costUsd: null, tokens: null })).outcome).toBe("set");
    expect(await read()).toMatchObject({
      limit: { costUsd: null, tokens: null },
      revision: null,
    });
    // The same values made again are another revision.
    expect((await save({ costUsd: 5, tokens: null }, null)).outcome).toBe(
      "set",
    );
    const remade = await read();
    expect(remade.limit).toEqual(first.limit);
    expect(remade.revision === first.revision).toBe(false);
    expect(await save({ costUsd: 9, tokens: null }, first.revision)).toEqual({
      outcome: "revision_conflict",
    });
  });
});
