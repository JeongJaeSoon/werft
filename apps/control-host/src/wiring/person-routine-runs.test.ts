import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  parseUserId,
  type RoutineLocalTime,
  type RoutineTimeZone,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  makeFixtureRelease,
  releaseAgent,
} from "@werft-ai/db/testing/spec-pins";
import { setWaitBudget } from "@werft-ai/db/testing/waits";
import { SecretKey, SessionServiceError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { withPersonRoutineRuns } from "./person-routine-runs.ts";

// Whether a run opens, judged by the policy, the membership and the budget the
// slack role reads. Opening the session itself is the session service's.

const workspaceId = randomUUID();
const people = { stays: randomUUID(), leaves: randomUUID() };
let client: PGlite;
let db: schema.Database;
let agentId: string;
let pass: ReturnType<typeof withPersonRoutineRuns<void>>;
/** Who a session was asked for as, in the order asked. */
let asked: (string | null | undefined)[] = [];

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  const release = await makeFixtureRelease(db, {
    workspaceId,
    assistant: true,
    card: { capabilities: { mcp: null } },
  });
  ({ agentId } = await releaseAgent(db, release));
  await setWaitBudget(db, { workspaceId, agentId } as never, 100);
  for (const id of Object.values(people)) {
    await db
      .insert(schema.users)
      .values({ id, email: `${id}@example.test`, displayName: "member" });
    await db
      .insert(schema.memberships)
      .values({ workspaceId, userId: id, role: "member" });
  }
  pass = withPersonRoutineRuns(
    {
      db,
      secretKey: SecretKey.fromHex(
        Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"),
        "TEST_KEY",
      ),
      outbox: {
        enqueue: () => Promise.reject(new Error("nobody here has Slack")),
      },
      authorization: databasePolicy(db, {
        conversations: schema.createPostgresConversationAccess(db, {
          members: { subject: async () => null },
          channelMembers: { isMember: async () => false },
        }),
      }),
      sessions: {
        createSession: async (caller) => {
          asked.push(caller.actor?.userId);
          throw new SessionServiceError("NOT_FOUND", "no sessions here");
        },
      },
      botApi: {
        openDirectMessage: () =>
          Promise.reject(new Error("nobody here has Slack")),
      },
      logger: { info() {}, warn() {} },
    },
    async () => {},
  );
}, 60_000);
afterAll(() => client.close());

const personOf = (who: keyof typeof people) => ({
  workspaceId,
  agentId,
  userId: parseUserId(people[who]),
});
const actorOf = (userId: string) => ({
  ownerId: workspaceId,
  actor: {
    principal: { kind: "user" as const, id: userId },
    userId,
    workspaceId,
    apiKeyId: null,
    webSessionId: randomUUID() as never,
  },
});
const store = () => schema.createPostgresPersonRoutineStore(db);
async function routineOf(who: keyof typeof people) {
  const made = await store().create(
    personOf(who),
    {
      id: randomUUID(),
      name: who,
      instructions: "The words.",
      schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
      timeZone: "Asia/Seoul" as RoutineTimeZone,
      nextRunAt: Date.now() - 1_000,
    },
    {
      principal: actorOf(people[who]),
      receiptId: randomUUID(),
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
    },
  );
  if ("refused" in made) throw new Error(made.refused);
  return made.routine.id;
}
const run = async () => {
  asked = [];
  await pass({ limit: 10, deadline: Date.now() + 60_000 });
  return asked;
};
const stateOf = async (who: keyof typeof people, id: string) => {
  const found = await store().find(personOf(who), id);
  return found && [found.routine.state, found.routine.pausedReason];
};
const membership = (disabledAt: Date | null) =>
  db
    .update(schema.memberships)
    .set({ disabledAt })
    .where(eq(schema.memberships.userId, people.leaves));

test("a member who was deactivated gets no run, and none by itself once they are back", async () => {
  const [stays, leaves] = [await routineOf("stays"), await routineOf("leaves")];
  await membership(new Date());
  expect(await run()).toEqual([people.stays]);
  expect(await stateOf("stays", stays)).toEqual(["on", null]);
  expect(await stateOf("leaves", leaves)).toEqual(["paused", "unable"]);
  await membership(null);
  expect(await run()).toEqual([]);
  expect(await stateOf("leaves", leaves)).toEqual(["paused", "unable"]);
});

test("one who may no longer use the assistant gets none either", async () => {
  const id = await routineOf("stays");
  await db
    .insert(schema.agentUsage)
    .values({ workspaceId, agentId, scope: "private" });
  expect(await run()).toEqual([]);
  expect(await stateOf("stays", id)).toEqual(["paused", "unable"]);
  await db
    .delete(schema.agentUsage)
    .where(eq(schema.agentUsage.agentId, agentId));
});

test("the assistant deleted, its people's routines are over", async () => {
  const id = await routineOf("stays");
  await db
    .update(schema.memberships)
    .set({ role: "owner" })
    .where(eq(schema.memberships.userId, people.leaves));
  const deleted = await schema.createPostgresAgentStore(db).archive({
    principal: actorOf(people.leaves),
    workspaceId,
    agentId,
    deletedBy: people.leaves,
  });
  expect(deleted.outcome).toBe("archived");
  expect(await run()).toEqual([]);
  expect(await stateOf("stays", id)).toEqual(["ended", null]);
});
