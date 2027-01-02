import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  DEFAULT_ROLE,
  lastLease,
  mayArchive,
  visibleNotes,
} from "./guard-example.ts";

const caller = { id: "ann", workspaceId: "one" };

test("archives a note of the caller's workspace only", () => {
  expect(mayArchive({ ownerId: "ann", workspaceId: "one" }, caller)).toBe(true);
  expect(mayArchive({ ownerId: "ann", workspaceId: "two" }, caller)).toBe(
    false,
  );
});

test("goes through every lease", () => {
  expect(lastLease(["first", "second"])).toEqual([]);
});

test("has no role at first", () => {
  expect(DEFAULT_ROLE).toBeNull();
});

test("lists the notes of one workspace", async () => {
  const client = new PGlite();
  await client.exec(`
    create table notes (id int, workspace_id text, deleted_at timestamptz);
    insert into notes values (1, 'one', null), (2, 'two', null);
  `);
  const { rows } = await drizzle(client).execute(visibleNotes("one"));
  expect(rows).toEqual([{ id: 1 }]);
  await client.close();
});
