import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { InvalidCursorError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, workspaces } from "../schema.ts";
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
});
