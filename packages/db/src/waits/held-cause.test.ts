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
  | "over the session's limit"
  | "ended by a budget, its events gone";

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
        how === "over the session's limit" ||
        how === "ended by a budget, its events gone"
          ? "budget_exceeded"
          : null,
      requesterKind: "agent",
      requesterId: world.agentId,
      requesterAuth: { method } as never,
    })
    .returning({ id: turns.id });
  const turnId = turn?.id as number;
  if (typeof how !== "string") await refused(turnId, how, sessionId);
  if (how === "over the session's limit") {
    await refused(turnId, {}, sessionId, "text");
  }
  return turnId;
}

const refused = (
  turnId: number,
  payload: Record<string, string>,
  sessionId = world.sessionId,
  type: "error" | "text" = "error",
) =>
  db.insert(events).values({
    sessionId,
    turnId,
    type,
    payload: { code: "BUDGET_EXCEEDED", ...payload },
  });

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
  agentIds: [world.agentId],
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
  [
    "turns nothing says the limit of",
    [
      "ended by a budget, its events gone",
      "ended by a budget, its events gone",
      "ended by a budget, its events gone",
    ],
    "limits",
  ],
  ["a model of unknown price", [PRICE, PRICE, PRICE], "unknown_price"],
  ["two of them", [BUDGET, LIMIT, BUDGET], "limits"],
  ["a budget no longer charged", [TEAM, TEAM, TEAM], "limits"],
  ["the month twice, failing last", [BUDGET, BUDGET, "failed"], "mixed"],
  ["failing first, the month twice", ["failed", BUDGET, BUDGET], "mixed"],
  ["failing alone", ["failed", "failed", "failed"], null],
  ["one that worked among them", [BUDGET, "worked", BUDGET], null],
  ["checks failing a third time, after two", [BUDGET, BUDGET], "budget"],
  ["two, one of them failing", [BUDGET, "failed"], "mixed"],
  ["two, the first of which worked", ["worked", BUDGET], null],
  ["one that worked before two", ["worked", LIMIT, LIMIT], "session_limit"],
  ["one alone", [BUDGET], null],
  ["only the last three", ["worked", BUDGET, BUDGET, BUDGET], "budget"],
])("%s", async (_, hows, expected) => {
  for (const how of hows) await woken(how);
  await hold();
  expect(await cause()).toBe(expected as never);
});

test("only turns a wait woke in its own session, before it was held", async () => {
  const other = await waitSession(db, world);
  for (const _ of [1, 2, 3]) await woken(BUDGET);
  for (const _ of [1, 2, 3]) await woken(LIMIT, other);
  await woken("worked", world.sessionId, "push_decision");
  await hold();
  expect(await cause()).toBe("budget" as never);
  for (const _ of [1, 2, 3]) await woken("worked");
  expect(await cause()).toBe("budget" as never);
});

test("only a refusal that says of what, and the first of a turn's", async () => {
  for (const _ of [1, 2, 3]) {
    const turnId = await woken("failed");
    await refused(turnId, BUDGET, world.sessionId, "text");
    await refused(turnId, { ...BUDGET, code: "PROVIDER_ERROR" });
    await refused(turnId, {});
  }
  await hold();
  expect(await cause()).toBeNull();
  for (const _ of [1, 2, 3]) await refused(await woken(BUDGET), LIMIT);
  await db.execute(`UPDATE agent_waits SET held_at = now()`);
  expect(await cause()).toBe("budget");
});

test("only turns since a person last wrote there", async () => {
  const wrote = (sessionId = world.sessionId) =>
    db.insert(turns).values({
      sessionId,
      sequence: next++,
      message: "try again",
      status: "queued",
      sentByPerson: true,
    });
  await woken(BUDGET);
  await wrote();
  for (const _ of [1, 2]) await woken(LIMIT);
  await wrote(await waitSession(db, world));
  await hold();
  expect(await cause()).toBe("session_limit");
  await wrote();
  expect(await cause()).toBe("session_limit");
});

test("a wait held for the budget has none", async () => {
  for (const _ of [1, 2, 3]) await woken(BUDGET);
  await hold("budget");
  expect(await cause()).toBeNull();
});

test("a wait that went on or ended after the hold has none", async () => {
  for (const _ of [1, 2, 3]) await woken(BUDGET);
  await hold();
  const listed = async () =>
    (await createPostgresWaitListStore(db).find(world.workspaceId, id))
      ?.heldCause;
  expect(await listed()).toBe("budget");
  const now = new Date();
  await moveWait(db, world.workspaceId, id, {
    to: "waiting",
    nextCheckAt: now,
  });
  expect(await listed()).toBeNull();
  await moveWait(db, world.workspaceId, id, {
    to: "ended",
    reason: "expired",
    now,
  });
  expect(await listed()).toBeNull();
});
