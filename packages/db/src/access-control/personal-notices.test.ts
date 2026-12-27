import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ReceiptOperation } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts, users, workspaces } from "../schema.ts";
import { noticesEndedByOthers, primaryOwnerGivenBy } from "./primary-owner.ts";

let client: PGlite;
let db: Database;
let workspaceId: string;
let park: string;
let kim: string;

const at = (day: number) => new Date(Date.UTC(2026, 11, day, 3, 5));
const SINCE = at(10);

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

async function person(displayName: string) {
  const id = randomUUID();
  await db.insert(users).values({
    id,
    email: `${id}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName,
  });
  return id;
}

beforeEach(async () => {
  workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "Acme" });
  park = await person("Park");
  kim = await person("Kim");
});

const receipt = (
  operation: ReceiptOperation,
  day: number,
  result: Record<string, unknown>,
  by: string | null = null,
  ownerId = workspaceId,
) =>
  db.insert(receipts).values({
    id: randomUUID(),
    ownerId,
    operation,
    targetRef: {},
    status: "succeeded",
    result,
    ...(by !== null && { actor: { actor_user_id: by, agent_id: null } }),
    createdAt: at(day),
  });

describe("a transfer of the primary owner role", () => {
  const given = (userId: string) =>
    primaryOwnerGivenBy(db, workspaceId, userId, SINCE);
  const transfer = (day: number, from: string, to: string, owner?: string) =>
    receipt(
      "transfer_primary_owner",
      day,
      { user_id: to, previous_user_id: from },
      from,
      owner,
    );

  test("is told to who gave it, the latest one", async () => {
    await transfer(12, park, kim);
    expect(await given(park)).toEqual({
      at: at(12),
      toName: "Kim",
      hasPassword: true,
    });
    expect(await given(kim)).toBeNull();
    await transfer(13, kim, park);
    await transfer(14, park, kim);
    expect((await given(park))?.at).toEqual(at(14));
    expect((await given(kim))?.at).toEqual(at(13));
  });

  test("is not one from before, of another workspace, or the operator's", async () => {
    await transfer(9, park, kim);
    await transfer(12, park, kim, randomUUID());
    await receipt("set_primary_owner", 12, {
      user_id: kim,
      previous_user_id: park,
      via: "operator_cli",
    });
    expect(await given(park)).toBeNull();
  });

  test("says when the person has no password", async () => {
    await db
      .update(users)
      .set({ passwordHash: null })
      .where(eq(users.id, park));
    await transfer(12, park, kim);
    expect((await given(park))?.hasPassword).toBe(false);
  });
});

describe("the end of the Slack app's notices", () => {
  const ended = (userId: string) =>
    noticesEndedByOthers(db, workspaceId, userId, SINCE);

  test("names who took the app out, and is no news to them", async () => {
    await receipt("disconnect_slack_system_app", 12, {}, kim);
    expect(await ended(park)).toEqual({ at: at(12), byName: "Kim" });
    expect(await ended(kim)).toBeNull();
  });

  test("names nobody when Slack ended the app's token", async () => {
    await receipt("disconnect_slack_system_app", 12, { via: "slack" });
    expect(await ended(park)).toEqual({ at: at(12), byName: null });
  });

  test("is a deleted app only when it sent notices until then", async () => {
    await receipt("delete_slack_app", 12, { kind: "agent" }, kim);
    expect(await ended(park)).toBeNull();
    await receipt(
      "delete_slack_app",
      13,
      { kind: "link", notices_ended: true },
      kim,
    );
    expect(await ended(park)).toEqual({ at: at(13), byName: "Kim" });
  });

  test("is not one from before, or of another workspace", async () => {
    await receipt("disconnect_slack_system_app", 9, {}, kim);
    await receipt("disconnect_slack_system_app", 12, {}, kim, randomUUID());
    expect(await ended(park)).toBeNull();
  });
});
