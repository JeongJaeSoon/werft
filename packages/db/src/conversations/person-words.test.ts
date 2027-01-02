import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { placeSource, storedSourceSet } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresRoutineStore, personWordsIn } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { turnPersonFlags } from "../sessions/queue-keys.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { newPartitionedSession } from "../testing/sessions.ts";

const {
  deletedSources,
  pendingRequests,
  queueMessages,
  sessionCarriedTurns,
  sessions,
  turns,
} = schema;

let client: PGlite;
let db: Database;
let world: RoutineWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  await db.delete(queueMessages);
  await db.delete(turns);
  await db.update(sessions).set({ workspaceId: world.workspaceId });
});
afterEach(() => client.close());

const words = () => personWordsIn(db, world.sessionId);

const person = {
  requesterKind: "user",
  requesterId: randomUUID(),
  requesterAuth: { method: "web_session" } as unknown,
};

/** A turn with `message`, its flags those an input of its requester stores. */
async function turn(
  sequence: number,
  message: string,
  {
    handedOn = false,
    ...set
  }: Partial<typeof turns.$inferInsert> & { handedOn?: boolean } = person,
): Promise<number> {
  const [row] = await db
    .insert(turns)
    .values({
      sessionId: world.sessionId,
      sequence,
      message,
      status: "completed",
      ...turnPersonFlags({
        requesterKind: set.requesterKind ?? null,
        requesterAuth: set.requesterAuth,
        handedOn,
      }),
      ...set,
    })
    .returning({ id: turns.id });
  if (row === undefined) throw new Error("no turn");
  return row.id;
}

/** A question of the session that someone of `kind` answered. */
const answer = (turnId: number, kind: string, sessionId = world.sessionId) =>
  db.insert(pendingRequests).values({
    requestId: randomUUID(),
    sessionId,
    turnId,
    attemptId: randomUUID(),
    kind: "question",
    payload: {
      questions: [
        {
          question_id: "q",
          options: [
            { option_id: "a", label: "Sales folder" },
            { option_id: "b", label: "Archive folder" },
          ],
        },
      ],
    },
    answer: {
      answers: [
        {
          question_id: "q",
          selected_option_ids: ["a"],
          free_text: "the one of this year",
        },
      ],
    },
    answeredAt: new Date(),
    answeredBy: {
      principal: { kind, id: randomUUID() },
      actor_user_id: null,
      agent_id: null,
    },
    answerSurface: "web",
    answerDecisionId: randomUUID(),
    inputHash: "h",
    expiresAt: new Date(),
  });

const carried = (set: Partial<typeof sessionCarriedTurns.$inferInsert>) =>
  db.insert(sessionCarriedTurns).values({
    sessionId: world.sessionId,
    position: 0,
    fromSessionId: randomUUID(),
    answered: "Done, in Archive.",
    saidAt: new Date(),
    ...set,
  });

test("a person's messages are theirs, on the web, in Slack and on their own key", async () => {
  await turn(1, "on the web");
  await turn(2, "in Slack", {
    ...person,
    requesterAuth: { method: "slack_link" },
  });
  await turn(3, "by key", {
    ...person,
    requesterAuth: { method: "personal_key" },
  });
  expect(await words()).toEqual(["on the web", "in Slack", "by key"]);
});

test("nothing an agent, a bot or another key wrote is", async () => {
  await turn(1, "the agent's own", { requesterKind: "agent" });
  await turn(2, "a bot's", {
    requesterKind: "slack_bot",
    requesterAuth: { method: "slack_bot" },
  });
  await turn(3, "a program's", {
    requesterKind: "api_key",
    requesterAuth: { method: "service_key" },
  });
  // Handed to this agent by another, which wrote it for the person.
  await turn(4, "another agent's", {
    ...person,
    requesterAuth: { method: "web_session", via: [{ agent_id: "a" }] },
  });
  // Carried on by the platform for the person.
  await turn(5, "the platform's", {
    ...person,
    requesterAuth: { method: "web_session", carried_from: { turn: "1" } },
  });
  expect(await words()).toEqual([]);
});

test("what the platform put under a message is not", async () => {
  await turn(1, "mine\n\nheld replies", { ...person, ownMessageLength: 4 });
  expect(await words()).toEqual(["mine"]);
});

test("of a task, the request it was opened from and not the agent's first message", async () => {
  await turn(1, "Goal: a sheet in Archive", { ...person, handedOn: true });
  expect(await words()).toEqual([]);
  await db.update(sessions).set({
    taskRequest: { inputId: randomUUID(), text: "make a table" } as never,
  });
  await turn(2, "handed on later", { ...person, handedOn: true });
  expect(await words()).toEqual(["make a table", "handed on later"]);
});

test("a routine's run has the saved instructions, and no more of its input", async () => {
  const routine = await createPostgresRoutineStore(db).create(
    routineInput(world, { instructions: "a Google sheet each Monday" }),
  );
  await turn(1, "This is a scheduled run. a Google sheet each Monday", {
    requesterKind: "routine",
    requesterId: routine.id,
  });
  expect(await words()).toEqual(["a Google sheet each Monday"]);
});

test("a person's answer is theirs, by what they wrote and the option they chose", async () => {
  const turnId = await turn(1, "make a table");
  await answer(turnId, "api_key");
  expect(await words()).toEqual(["make a table"]);
  await answer(turnId, "user");
  expect(await words()).toEqual([
    "make a table",
    "the one of this year",
    "Sales folder",
  ]);
});

test("what was said in the conversation it carries on counts, its person's side alone", async () => {
  await turn(1, "go on");
  await carried({ asked: "in the folder Sales" });
  await carried({ position: 1, asked: null });
  expect(await words()).toEqual(["go on", "in the folder Sales"]);
});

test("a message that was deleted is nobody's words any more", async () => {
  const at = { teamId: "T1", channelId: "C1", ts: "1700000000.000100" };
  const sources = storedSourceSet({
    direct: [placeSource(at)],
    inherited: [],
    overflow: false,
  });
  await turn(1, "in the folder Sales", { ...person, sources } as never);
  await carried({ asked: "and before", sources: sources as never });
  expect(await words()).toHaveLength(2);
  await db.insert(deletedSources).values({
    workspaceId: world.workspaceId,
    ...at,
    deletedAt: new Date(),
  } as never);
  expect(await words()).toEqual([]);
});

test("another session's words are not this one's", async () => {
  const { sessionId } = await newPartitionedSession(db, "other");
  const turnId = await turn(7, "said there", { ...person, sessionId } as never);
  await answer(turnId, "user", sessionId);
  await carried({ sessionId, asked: "and before that" });
  expect(await words()).toEqual([]);
});
