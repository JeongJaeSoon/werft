import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { parseRequestId, type RequestId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts } from "../schema.ts";
import {
  insertPrincipalReceipt,
  insertReceipt,
  insertRequestReceipt,
  insertSystemReceipt,
  insertUnlinkedReceipt,
  requestIdOf,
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
  const ids = [id(), id(), id(), id(), id(), id(), id(), id()] as const;
  const requestId = parseRequestId(crypto.randomUUID());
  await insertRequestReceipt(db, { ...common, id: ids[0], actor, requestId });
  await insertReceipt(
    db,
    requestReceipt({ ...common, id: ids[1], actor, requestId }),
  );
  await insertUnlinkedReceipt(db, {
    ...common,
    id: ids[2],
    actor,
    requestId: null,
  });
  await insertReceipt(
    db,
    unlinkedReceipt({ ...common, id: ids[3], actor, requestId: null }),
  );
  await insertSystemReceipt(db, { ...common, id: ids[4], requestId: null });
  await insertReceipt(
    db,
    systemReceipt({ ...common, id: ids[5], requestId: null }),
  );
  await insertPrincipalReceipt(
    db,
    { requestId },
    { ...common, id: ids[6], actor },
  );
  await insertPrincipalReceipt(db, {}, { ...common, id: ids[7], actor });

  const [
    request,
    requestBase,
    unlinked,
    unlinkedBase,
    system,
    systemBase,
    fromPrincipal,
    fromNoRequest,
  ] = await rowsOf(...ids);
  expect(request).toEqual(requestBase);
  expect(request).toMatchObject({ requestId, actor });
  expect(unlinked).toEqual(unlinkedBase);
  expect(unlinked).toMatchObject({ requestId: null, actor });
  expect(system).toEqual(systemBase);
  expect(system).toMatchObject({ requestId: null, actor: null });
  expect(fromPrincipal).toEqual(request);
  expect(fromNoRequest).toEqual(unlinked);
});

test("a principal's request id is what the receipt names, or null outside a request", () => {
  const requestId = crypto.randomUUID();
  expect(requestIdOf({ requestId })).toBe(parseRequestId(requestId));
  expect(requestIdOf({ requestId: null })).toBeNull();
  expect(requestIdOf({})).toBeNull();
  expect(requestIdOf(null)).toBeNull();
  expect(() => requestIdOf({ requestId: "" })).toThrow();
});

// Compiled by typecheck, never run: each line fails to compile without its
// directive, which then fails as unused.
function _kindsGuard(requestId: RequestId, text: string) {
  const values = { ...common, id: crypto.randomUUID(), actor };
  requestReceipt({ ...values, requestId });
  // @ts-expect-error a request receipt takes its request's id
  requestReceipt(values);
  // @ts-expect-error null is no request's id
  requestReceipt({ ...values, requestId: null });
  // @ts-expect-error a bare string is no request's id until it is parsed
  requestReceipt({ ...values, requestId: text });
  // @ts-expect-error an unlinked receipt says it has no request
  unlinkedReceipt(values);
  // @ts-expect-error an unlinked receipt names no request
  unlinkedReceipt({ ...values, requestId });
  // @ts-expect-error a system receipt says it has no request
  systemReceipt({ ...common, id: crypto.randomUUID() });
}
void _kindsGuard;
