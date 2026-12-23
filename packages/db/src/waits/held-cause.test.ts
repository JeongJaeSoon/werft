import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { UserId, WaitId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresStoppedWaitStore,
  createPostgresWaitListStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { events, turns } from "../schema.ts";
import { idOf } from "../testing/people.ts";
import {
  armedWait,
  type WaitWorld,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";
import { moveWait } from "./wait-store.ts";

/** What the lists say a wait was refused, of the turns it woke. */

let client: PGlite;
let db: Database;
let world: WaitWorld;
let id: WaitId;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
  id = await armedWait(db, world);
}, 60_000);

afterEach(() => client.close());

const BUDGET = { budget_owner: "agent" };
const TEAM = { budget_owner: "team" };
const LIMIT = { session_limit: "spend" };
const PRICE = { session_limit: "unknown_price_tokens" };
type How =
  | { budget_owner: string }
  | { session_limit: string }
  | "failed"
  | "worked"
  | "over the session's limit";

let next = 2;
async function woken(how: How, sessionId = world.sessionId, method = "wait") {
  const sequence = next++;
  const [turn] = await db
    .insert(turns)
    .values({
      sessionId,
      sequence,
      message: "go on",
      status: how === "worked" ? "completed" : "failed",
      terminalReason:
        how === "over the session's limit" ? "budget_exceeded" : null,
      requesterKind: "agent",
      requesterId: world.agentId,
      requesterAuth: { method } as never,
    })
    .returning({ id: turns.id });
  if (typeof how === "string") return;
  await db.insert(events).values({
    sessionId,
    turnId: turn?.id as number,
    type: "error",
    payload: { code: "BUDGET_EXCEEDED", ...how },
  });
}

const hold = (reason: "same_failure" | "budget" = "same_failure") =>
  moveWait(db, world.workspaceId, id, {
    to: "held",
    reason,
    now: new Date(),
    nextCheckAt: null,
  });

const viewer = () => ({
  userId: idOf(world.asker) as UserId,
  apiKeyId: null,
  privateChannels: [],
});

/** As the inbox and the table have it, which never differ. */
async function cause() {
  const [stopped] = await createPostgresStoppedWaitStore(db).list({
    workspaceId: world.workspaceId,
    askedBy: idOf(world.asker) as UserId,
    viewer: viewer(),
    limit: 10,
  });
  const inTable = (
    await createPostgresWaitListStore(db).find(world.workspaceId, id)
  )?.heldCause;
  expect(inTable).toBe(stopped?.heldCause as never);
  return stopped?.heldCause;
}

test.each<[string, How[], string | null]>([
  ["the agent's month", [BUDGET, BUDGET, BUDGET], "budget"],
  ["the session's limit", [LIMIT, LIMIT, LIMIT], "session_limit"],
  [
    "a turn that ran into the session's limit by itself",
    [LIMIT, "over the session's limit", LIMIT],
    "session_limit",
  ],
  ["a model of unknown price", [PRICE, PRICE, PRICE], "unknown_price"],
  ["two of them", [BUDGET, LIMIT, BUDGET], "limits"],
  ["a budget no longer charged", [TEAM, TEAM, TEAM], "limits"],
  ["the month twice, failing last", [BUDGET, BUDGET, "failed"], "mixed"],
  ["failing first, the month twice", ["failed", BUDGET, BUDGET], "mixed"],
  ["failing alone", ["failed", "failed", "failed"], null],
  ["one that worked among them", [BUDGET, "worked", BUDGET], null],
  ["fewer than stop a wait", [BUDGET, BUDGET], null],
  ["only the last three", ["worked", BUDGET, BUDGET, BUDGET], "budget"],
])("%s", async (_, hows, expected) => {
  for (const how of hows) await woken(how);
  await hold();
  expect(await cause()).toBe(expected as never);
});

test("only turns a wait woke in its own session, before it was held", async () => {
  const other = await waitSession(db, world);
  for (const _ of [1, 2, 3]) await woken(LIMIT, other);
  for (const _ of [1, 2, 3]) await woken(BUDGET);
  await woken("worked", world.sessionId, "push_decision");
  await hold();
  expect(await cause()).toBe("budget" as never);
  for (const _ of [1, 2, 3]) await woken("worked");
  expect(await cause()).toBe("budget" as never);
});

test("a wait held for the budget, or no longer held, has none", async () => {
  for (const _ of [1, 2, 3]) await woken(BUDGET);
  await hold("budget");
  expect(await cause()).toBeNull();
});
