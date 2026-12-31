import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationTurnId } from "@werft-ai/contracts";
import { type RoutineRunQueueing, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { clockOfConversationTurn } from "../surface/turn-clock.ts";
import { routineInput, routineWorld } from "../testing/routines.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { createPostgresRoutineRunTurns } from "./routine-run-turns.ts";
import { updatesToldTo } from "./work-reads.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(() => client.close());

test("a run is queued only with the routine's instructions there are, and once", async () => {
  const world = await routineWorld(db);
  const update = {
    work_id: randomUUID(),
    channel_ids: ["C0TOLD"],
    told_words: true,
  };
  const routine = await createPostgresRoutineStore(db).create(
    routineInput(world, { toldUpdates: [update] }),
  );
  const conversations = createPostgresConversationStore(db);
  const place = { teamId: "T0RUNS", channelId: "C0RUNS" };
  const conversation = await conversations.findOrCreateConversation({
    kind: "channel",
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    ...place,
  });
  const topic = await conversations.findOrCreateThreadTopic(conversation.id, {
    ...place,
    threadTs: "1700000000.000100",
  });
  const [session] = await db
    .select({ releaseId: sessions.agentReleaseId })
    .from(sessions)
    .where(eq(sessions.id, world.sessionId));
  const turns = createPostgresRoutineRunTurns(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const run = (instructions: string): RoutineRunQueueing => ({
    runId,
    attempt: 1,
    routineId: routine.id,
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    releaseId: session?.releaseId ?? "",
    installationId: world.installationId,
    conversationId: conversation.id,
    topicId: topic.id,
    message: instructions,
    instructions,
    now: Date.now(),
    usableUntil: Date.now() + 60_000,
  });
  const runId = randomUUID();
  const next = "list what was merged";
  await db
    .update(schema.routines)
    .set({ instructions: next })
    .where(eq(schema.routines.id, routine.id));

  await turns.queue(run(routine.instructions));
  expect(await turns.latest(runId)).toBeNull();

  await turns.queue(run(next));
  const queued = await turns.latest(runId);
  expect(queued).toMatchObject({ attempt: 1, queued: true });
  expect(await clockOfConversationTurn(db, queued?.turnId ?? "")).toEqual({
    timeZone: routine.timeZone,
  });
  // It holds the update the routine was made of, whoever wrote what it says now.
  expect(
    await updatesToldTo(db, (queued?.turnId ?? "") as ConversationTurnId),
  ).toEqual({ channels: update.channel_ids });
  await turns.queue(run(next));
  expect((await turns.latest(runId))?.turnId).toBe(queued?.turnId ?? "");
});
