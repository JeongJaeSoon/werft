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
import type { ConversationTopicId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { sessions, turns } from "../schema.ts";
import {
  FOLLOW_UP_ASKER,
  followUpArm,
  followUpArmInput,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "../testing/follow-ups.ts";
import { routineInput, routineWorld } from "../testing/routines.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { clockOfConversationTurn, clockOfSessionTurn } from "./turn-clock.ts";

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(async () => {
  await client.close();
});

describe("clockOfSessionTurn", () => {
  let place: { sessionId: string; workspaceId: string; agentId: string };
  let routineId: string;
  let sequence = 1;

  beforeAll(async () => {
    // No turn's row id is its sequence.
    await client.query("SELECT setval('turns_id_seq', 1000)");
    const world = await routineWorld(db);
    const releaseId = await makeFixtureRelease(db, {
      workspaceId: world.workspaceId,
    });
    const { agentId } = await releaseAgent(db, releaseId);
    await db
      .update(sessions)
      .set({ agentReleaseId: releaseId })
      .where(eq(sessions.id, world.sessionId));
    place = {
      sessionId: world.sessionId,
      workspaceId: world.workspaceId,
      agentId,
    };
    const routine = await createPostgresRoutineStore(db).create(
      routineInput(world, {
        agentId,
        timeZone: "America/Los_Angeles" as never,
      }),
    );
    routineId = routine.id;
  });

  /** The session's next turn, asked by `kind`, and the clock it is on. */
  async function clockOf(
    kind: string | null,
    id: string | null,
    more: Partial<typeof turns.$inferInsert> = {},
  ) {
    sequence += 1;
    await db.insert(turns).values({
      sessionId: place.sessionId,
      sequence,
      message: "what day is it",
      status: "queued",
      requesterKind: kind,
      requesterId: id,
      ...more,
    });
    return clockOfSessionTurn(db, {
      sessionId: place.sessionId,
      turnId: String(sequence),
    });
  }
  const person = (kind: "user" | "slack_user", id: string) => ({
    person: {
      workspaceId: place.workspaceId,
      agentId: place.agentId,
      askedBy: { kind, id },
    },
  });

  test("a routine's run, and the agent's own turn after it, is on the routine's clock", async () => {
    const zone = { timeZone: "America/Los_Angeles" };
    expect(await clockOf("routine", routineId)).toEqual(zone);
    expect(await clockOf("agent", place.agentId)).toEqual(zone);
  });

  test("a person's word in the routine's session is on the person's, and so is the agent's turn after it", async () => {
    await clockOf("routine", routineId);
    const userId = randomUUID();
    expect(await clockOf("user", userId)).toEqual(person("user", userId));
    expect(await clockOf("agent", place.agentId)).toEqual(
      person("user", userId),
    );
    expect(await clockOf("slack_user", "U0ASKER")).toEqual(
      person("slack_user", "U0ASKER"),
    );
  });

  test("a word sent from a browser is on that browser's zone, each person's on their own", async () => {
    const [here, there] = [randomUUID(), randomUUID()];
    const seoul = { timeZone: "Asia/Seoul" };
    const newYork = { timeZone: "America/New_York" };
    expect(await clockOf("user", here, seoul)).toEqual(seoul);
    expect(await clockOf("user", there, newYork)).toEqual(newYork);
    // The agent's own turn goes on with the last of them.
    expect(await clockOf("agent", place.agentId)).toEqual(newYork);
    expect(await clockOf("user", here, seoul)).toEqual(seoul);
    // They travelled.
    expect(await clockOf("user", here, newYork)).toEqual(newYork);
  });

  test("a word of theirs with no zone beside it is on the person's, whatever a browser of theirs sent before", async () => {
    const userId = randomUUID();
    await clockOf("user", userId, { timeZone: "Asia/Seoul" });
    expect(await clockOf("user", userId)).toEqual(person("user", userId));
    expect(await clockOf("agent", place.agentId)).toEqual(
      person("user", userId),
    );
  });

  test("a turn that goes on with a word, or a wait it left wakes, is on the zone sent with it", async () => {
    const userId = randomUUID();
    const seoul = { timeZone: "Asia/Seoul" };
    await clockOf("user", userId, seoul);
    const askedSequence = sequence;
    expect(await clockOf("user", userId, { askedSequence })).toEqual(seoul);
    // Someone else wrote since.
    await clockOf("user", randomUUID(), { timeZone: "America/New_York" });
    expect(
      await clockOf("agent", place.agentId, {
        requesterAuth: {
          method: "wait",
          root: { requester_kind: "user", requester_id: userId },
        },
      }),
    ).toEqual(seoul);
  });

  test("a key's turn, a routine that is gone and the agent's own with nobody's before it are on no one's; a turn that is not there is told apart", async () => {
    expect(await clockOf("api_key", randomUUID())).toBeNull();
    expect(await clockOf("routine", randomUUID())).toBeNull();
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      workspaceId: place.workspaceId,
      ownerId: place.workspaceId,
      repositoryMode: "none",
    });
    await db.insert(turns).values({
      sessionId,
      sequence: 1,
      message: "go on",
      status: "queued",
      requesterKind: "agent",
      requesterId: place.agentId,
    });
    expect(await clockOfSessionTurn(db, { sessionId, turnId: "1" })).toBeNull();
    for (const turnId of ["999999", "one"]) {
      expect(
        await clockOfSessionTurn(db, { sessionId: place.sessionId, turnId }),
      ).toBe("turn_not_found");
    }
  });
});

describe("clockOfConversationTurn", () => {
  let world: Awaited<ReturnType<typeof followUpWorld>>;
  let topicId: ConversationTopicId;
  let threads = 0;

  beforeEach(async () => {
    world = await followUpWorld(db);
    threads += 1;
    topicId = await followUpThread(db, world, `1700000000.00000${threads}`);
  });

  const clockOf = (turnId: string) => clockOfConversationTurn(db, turnId);
  const asked = (kind: "user" | "slack_user", id: string) => ({
    person: {
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      askedBy: { kind, id },
    },
  });
  /** A turn no person called: the agent's own. */
  async function uncalled() {
    const turnId = await followUpTurn(db, world, topicId);
    await db.execute(sql`UPDATE conversation_turns
      SET requester_kind = 'agent', requester_id = ${world.agentId}
      WHERE id = ${turnId}::uuid`);
    return turnId;
  }

  test("a mention's turn is on the clock of who wrote it, by the Slack user its message names", async () => {
    const turnId = await followUpTurn(db, world, topicId);
    expect(await clockOf(turnId)).toEqual(asked("slack_user", FOLLOW_UP_ASKER));
    const userId = randomUUID();
    await db.execute(sql`UPDATE conversation_turns
      SET requester_kind = 'user', requester_id = ${userId}
      WHERE id = ${turnId}::uuid`);
    expect(await clockOf(turnId)).toEqual(asked("user", userId));
    await db.execute(sql`UPDATE conversation_turns
      SET slack_subject = '{"slackUserId":"U0WRITER"}'
      WHERE id = ${turnId}::uuid`);
    expect(await clockOf(turnId)).toEqual(asked("slack_user", "U0WRITER"));
  });

  test("a turn a reminder woke is on the clock of whom the reminder is for, whoever wrote there since", async () => {
    const armedBy = await followUpTurn(db, world, topicId);
    const userId = randomUUID();
    const armed = await followUpArm(
      db,
      followUpArmInput(world, armedBy, {
        askedBy: { kind: "user", id: userId },
      }),
    );
    if (armed.outcome !== "armed") throw new Error(armed.outcome);
    await followUpTurn(db, world, topicId);
    const woken = await uncalled();
    await db.execute(sql`UPDATE conversation_follow_ups
      SET state = 'woken', note = NULL, woken_turn_id = ${woken}::uuid, ended_at = now()
      WHERE id = ${armed.followUp.id}::uuid`);
    expect(await clockOf(woken)).toEqual(asked("user", userId));
  });

  test("a turn nobody called goes by the last person its own thread answered, and by no one's where there is none", async () => {
    const alone = await uncalled();
    expect(await clockOf(alone)).toBeNull();
    await followUpTurn(db, world, topicId);
    expect(await clockOf(await uncalled())).toEqual(
      asked("slack_user", FOLLOW_UP_ASKER),
    );
    // Not one that came after it.
    expect(await clockOf(alone)).toBeNull();
    const last = await followUpTurn(db, world, topicId);
    await db.execute(sql`UPDATE conversation_turns
      SET slack_subject = '{"slackUserId":"U0LAST"}'
      WHERE id = ${last}::uuid`);
    expect(await clockOf(await uncalled())).toEqual(
      asked("slack_user", "U0LAST"),
    );
    threads += 1;
    topicId = await followUpThread(db, world, `1700000000.00000${threads}`);
    expect(await clockOf(await uncalled())).toBeNull();
  });

  test("a turn that is not there is told apart from one on no one's", async () => {
    expect(await clockOf(randomUUID())).toBe("turn_not_found");
  });
});
