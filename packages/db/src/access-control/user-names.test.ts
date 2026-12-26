import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, users, workspaces } from "../schema.ts";
import { namedPeople } from "./user-names.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterAll(async () => {
  await client.close();
});

async function newWorkspace() {
  const id = randomUUID();
  await db
    .insert(workspaces)
    .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "ws" });
  return id;
}

async function member(
  workspaceId: string,
  displayName: (email: string) => string,
  disabled: { account?: Date; membership?: Date } = {},
) {
  const id = randomUUID();
  const email = `${id}@example.invalid`;
  await db.insert(users).values({
    id,
    email,
    displayName: displayName(email),
    passwordHash: "argon2id$placeholder",
    disabledAt: disabled.account ?? null,
  });
  await db.insert(memberships).values({
    workspaceId,
    userId: id,
    role: "member",
    disabledAt: disabled.membership ?? null,
  });
  return id;
}

test("[보안] a person is told by display name and whether they are active, and no email stands in for a name", async () => {
  const workspaceId = await newWorkspace();
  const at = new Date();
  const mina = await member(workspaceId, () => "Mina");
  const left = await member(workspaceId, () => "Left", { membership: at });
  const suspended = await member(workspaceId, () => "Out", { account: at });
  const blank = await member(workspaceId, () => " ");
  const byEmail = await member(workspaceId, (email) => email.toUpperCase());

  const named = await namedPeople(db, workspaceId, [
    mina,
    mina,
    null,
    left,
    suspended,
    blank,
    byEmail,
  ]);
  const byId = new Map(named.map(({ user_id, ...rest }) => [user_id, rest]));
  expect(named).toHaveLength(5);
  expect(byId.get(mina)).toEqual({ display_name: "Mina", active: true });
  expect(byId.get(left)).toEqual({ display_name: "Left", active: false });
  expect(byId.get(suspended)).toEqual({ display_name: "Out", active: false });
  expect(byId.get(blank)).toEqual({ display_name: null, active: true });
  expect(byId.get(byEmail)).toEqual({ display_name: null, active: true });
});

test("[보안] nobody of another workspace is named", async () => {
  const workspaceId = await newWorkspace();
  const stranger = await member(await newWorkspace(), () => "Stranger");
  expect(await namedPeople(db, workspaceId, [stranger, randomUUID()])).toEqual(
    [],
  );
  expect(await namedPeople(db, workspaceId, [null])).toEqual([]);
});
