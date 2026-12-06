import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ViewMarkOwner } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { markViewSeen, readViewMark } from "./view-marks.ts";

describe("view marks", () => {
  let client: PGlite;
  let db: Database;
  let workspaceId: string;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    workspaceId = randomUUID();
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'W')",
      [workspaceId, `w-${workspaceId}`],
    );
  });
  afterAll(async () => {
    await client.close();
  });

  const person = async (): Promise<ViewMarkOwner> => {
    const userId = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'P')",
      [userId, `${userId}@example.com`],
    );
    return { workspaceId, userId };
  };
  const hoursAgo = (hours: number) =>
    new Date(Date.now() - hours * 60 * 60 * 1000);

  test("a view never marked reads null", async () => {
    expect(await readViewMark(db, await person(), "home")).toBeNull();
  });

  test("each person keeps their own mark for the same view", async () => {
    const ada = await person();
    const ben = await person();
    const adaSaw = hoursAgo(2);
    const benSaw = hoursAgo(5);

    await markViewSeen(db, ada, "home", adaSaw);
    await markViewSeen(db, ben, "home", benSaw);

    expect(await readViewMark(db, ada, "home")).toEqual(adaSaw);
    expect(await readViewMark(db, ben, "home")).toEqual(benSaw);
  });

  test("a time before the stored mark leaves it and answers it", async () => {
    const ada = await person();
    const later = hoursAgo(1);

    expect(await markViewSeen(db, ada, "home", later)).toEqual(later);
    expect(await markViewSeen(db, ada, "home", hoursAgo(3))).toEqual(later);
    expect(await readViewMark(db, ada, "home")).toEqual(later);
  });

  test("a later time moves the mark forward", async () => {
    const ada = await person();
    const later = hoursAgo(1);

    await markViewSeen(db, ada, "home", hoursAgo(3));
    expect(await markViewSeen(db, ada, "home", later)).toEqual(later);
  });

  test("a time ahead of the database clock is stored as the clock", async () => {
    const ada = await person();
    const before = Date.now();

    const stored = await markViewSeen(
      db,
      ada,
      "home",
      new Date(before + 24 * 60 * 60 * 1000),
    );

    expect(stored.getTime()).toBeLessThan(before + 60 * 1000);
    expect(await readViewMark(db, ada, "home")).toEqual(stored);
  });

  test("the table refuses a view the contracts do not name", async () => {
    const ada = await person();
    await expect(
      client.query(
        "INSERT INTO view_marks (workspace_id, user_id, view, seen_at) VALUES ($1, $2, 'settings', now())",
        [ada.workspaceId, ada.userId],
      ),
    ).rejects.toThrow(/view_marks_view_check/);
  });
});
