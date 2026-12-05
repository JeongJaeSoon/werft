import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts } from "../schema.ts";
import {
  insertReceipt,
  insertRequestReceipt,
  insertSystemReceipt,
  insertUnlinkedReceipt,
  requestReceipt,
  systemReceipt,
  unlinkedReceipt,
} from "./receipt-writes.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const at = new Date("2026-12-05T00:00:00.000Z");
const actor = {
  principal: { kind: "user", id: "u-1" },
  actor_user_id: "u-1",
  agent_id: null,
};
const common = {
  ownerId: "ws-1",
  operation: "set_slack_secret",
  targetRef: {
    resource: { kind: "workspace", id: "ws-1" },
    workspace_id: "ws-1",
  },
  status: "succeeded" as const,
  result: { purpose: "bot_token", last4: "abcd" },
  createdAt: at,
  updatedAt: at,
};

async function rowsOf(...ids: string[]) {
  const rows = await db
    .select()
    .from(receipts)
    .where(inArray(receipts.id, ids));
  return ids.map((id) => {
    const { id: _id, ...rest } = rows.find((row) => row.id === id) ?? {};
    return rest;
  });
}

test("each kind's insert writes the row insertReceipt writes for that kind", async () => {
  const id = () => crypto.randomUUID();
  const ids = [id(), id(), id(), id(), id(), id()] as const;
  await insertRequestReceipt(db, {
    ...common,
    id: ids[0],
    actor,
    requestId: "req-1",
  });
  await insertReceipt(
    db,
    requestReceipt({ ...common, id: ids[1], actor, requestId: "req-1" }),
  );
  await insertUnlinkedReceipt(db, { ...common, id: ids[2], actor });
  await insertReceipt(db, unlinkedReceipt({ ...common, id: ids[3], actor }));
  await insertSystemReceipt(db, { ...common, id: ids[4] });
  await insertReceipt(db, systemReceipt({ ...common, id: ids[5] }));

  const [request, requestBase, unlinked, unlinkedBase, system, systemBase] =
    await rowsOf(...ids);
  expect(request).toEqual(requestBase);
  expect(request).toMatchObject({ requestId: "req-1", actor });
  expect(unlinked).toEqual(unlinkedBase);
  expect(unlinked).toMatchObject({ requestId: null, actor });
  expect(system).toEqual(systemBase);
  expect(system).toMatchObject({ requestId: null, actor: null });
});
