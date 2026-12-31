import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationTopicId,
  RoutineLocalDate,
  RoutineLocalTime,
  WaitId,
} from "@werft-ai/contracts";
import type { RoutineCreateInput, RoutineStore } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { createPostgresAgentStore } from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import { countRoutinesOn } from "../routines/team-change-routines.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  type FollowUpWorld,
  followUpArm,
  followUpArmInput,
  followUpPlace,
  followUpThread,
  followUpTurn,
} from "../testing/follow-ups.ts";
import { idOf } from "../testing/people.ts";
import { routineInput } from "../testing/routines.ts";
import { armedWait, type WaitWorld, waitWorld } from "../testing/waits.ts";
import { endLaterWorkOfDeletedAgents } from "./agent-later-work.ts";

// What an agent would do later on its own ends with its deletion: its
// routines, its reminders and what it watches for.

const DAY = 86_400_000;

type World = WaitWorld & FollowUpWorld & { installationId: string };

let client: PGlite;
let db: Database;
let store: RoutineStore;
let world: World;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresRoutineStore(db);
}, 60_000);

afterAll(() => client.close());

/** An agent in a Slack channel, with a person's session. */
async function made(): Promise<World> {
  const base = await waitWorld(db);
  const conversation = await createPostgresConversationStore(
    db,
  ).findOrCreateConversation({
    kind: "channel",
    workspaceId: base.workspaceId,
    agentId: base.agentId,
    teamId: FOLLOW_UP_TEAM,
    channelId: FOLLOW_UP_CHANNEL,
  });
  const at = { ...base, conversationId: conversation.id };
  // The place's app id is one per database.
  await db.execute(sql`DELETE FROM surface_bindings`);
  await db.execute(sql`DELETE FROM slack_apps`);
  await db.execute(sql`UPDATE slack_installations SET app_id = id::text`);
  // `waitWorld` published the agent.
  return { ...at, ...(await followUpPlace(db, at, { unpublished: true })) };
}

beforeEach(async () => {
  world = await made();
});

const routine = (
  overrides: Partial<RoutineCreateInput> = {},
  at: World = world,
) =>
  store.create(
    routineInput({ ...at, sessionId: at.sessionId as string }, overrides),
  );

const remove = (at: World = world) =>
  createPostgresAgentStore(db).archive({
    principal: at.asker,
    workspaceId: at.workspaceId,
    agentId: at.agentId,
    deletedBy: idOf(at.asker),
  });

/** Deleted as the release before did it: its later work left as it was. */
const removedBefore = (at: World) =>
  db
    .update(schema.agents)
    .set({
      status: "archived",
      deletedAt: new Date(),
      deletedBy: idOf(at.asker),
    })
    .where(eq(schema.agents.id, at.agentId));

const audit = (at: World = world) => ({
  principal: at.asker,
  receiptId: randomUUID(),
});

const standing = async (id: string, at: World = world) => {
  const read = await store.find(at.workspaceId, id);
  return [read?.state, read?.pausedReason, read?.nextRunAt] as unknown[];
};
const ENDED: unknown[] = ["ended", null, null];

const open = async (routineId: string, nextRunAt: number | null) => {
  const claim = await store.claim(
    ({ routine: due }) => ({ start: due.nextRunAt, skipped: null, nextRunAt }),
    { routineId },
  );
  if (claim?.run == null) throw new Error("no run opened");
  return claim.run.id;
};

async function reminder(at: World = world) {
  const topicId = await followUpThread(db, at, "1700000000.000100");
  const armed = await followUpArm(
    db,
    followUpArmInput(at, await followUpTurn(db, at, topicId)),
  );
  if (armed.outcome !== "armed") throw new Error(armed.outcome);
  return armed.followUp.id;
}

async function threadWatch(at: World = world) {
  const topicId = (await followUpThread(
    db,
    at,
    "1700000000.000900",
  )) as ConversationTopicId;
  return armedWait(db, at, {
    place: {
      topicId,
      armedTurnId: await followUpTurn(db, at, topicId),
      sourceTs: "1700000000.000900",
    },
  });
}

const reminderRow = async (id: string) =>
  rowsOf(
    await db.execute(sql`
      SELECT state, end_reason, note FROM conversation_follow_ups
      WHERE id = ${id}::uuid`),
  )[0];

const watchRow = async (id: WaitId) =>
  rowsOf(
    await db.execute(sql`
      SELECT state, end_reason, note FROM agent_waits WHERE id = ${id}::uuid`),
  )[0];

test("deleting an agent ends its routines that are on or paused, and the receipt names them: none is due, skipped or counted as on when its time comes, and the agent beside it keeps its own", async () => {
  const on = await routine();
  const paused = await routine();
  await store.pause(paused.id, "person");
  const gone = await routine();
  await store.remove(gone.id);
  const neighbour = await made();
  const theirs = await routine({}, neighbour);

  expect(await countRoutinesOn(db, world.agentId, false)).toBe(1);
  const removed = await remove();
  if (removed.outcome !== "archived") throw new Error(removed.outcome);

  expect(await standing(on.id)).toEqual(ENDED);
  expect(await standing(paused.id)).toEqual(ENDED);
  expect((await standing(gone.id))[0]).toBe("deleted");
  expect((await standing(theirs.id, neighbour))[0]).toBe("on");
  expect(await countRoutinesOn(db, world.agentId, false)).toBe(0);
  expect((await store.due(1000)).map((due) => due.id)).toEqual([theirs.id]);
  expect(
    await store.claim(
      ({ routine: due }) => ({
        start: null,
        skipped: {
          at: due.nextRunAt ?? 0,
          reason: "agent_stopped",
          count: 1,
        },
        nextRunAt: null,
      }),
      { routineId: on.id },
    ),
  ).toBeNull();
  expect(await store.runs(on.id)).toEqual([]);
  const [receipt] = await db
    .select({ result: schema.receipts.result })
    .from(schema.receipts)
    .where(eq(schema.receipts.id, removed.receiptId));
  expect(
    [...(receipt?.result as { routine_ids: string[] }).routine_ids].sort(),
  ).toEqual([on.id, paused.id].sort());
  await remove(neighbour);
});

test.each([
  ["a daily one", undefined, Date.now() + DAY],
  [
    "a one-time one",
    {
      kind: "once" as const,
      date: "2026-12-01" as RoutineLocalDate,
      time: "09:00" as RoutineLocalTime,
    },
    null,
  ],
])(
  "%s deleted with its agent while it runs is ended, and the run closes as any other",
  async (_name, schedule, next) => {
    const ran = await routine(schedule === undefined ? {} : { schedule });
    const runId = await open(ran.id, next);
    expect((await remove()).outcome).toBe("archived");
    expect(await standing(ran.id)).toEqual(ENDED);
    await store.finishRun(runId, "failed", "agent_stopped");
    expect(await standing(ran.id)).toEqual(ENDED);
    expect((await store.runs(ran.id)).map((run) => run.state)).toEqual([
      "failed",
    ]);
  },
);

test("what was judged before the deletion and written after it turns on, makes, saves and runs nothing", async () => {
  const before = await routine();
  // As the release before left it: open still.
  await removedBefore(world);
  const judged = () => ({ ...audit(), teamChangedAt: null });
  const { workspaceId } = world;
  await store.pause(before.id, "person");
  expect([
    await store.moveAudited(
      workspaceId,
      before.id,
      {
        to: "on",
        nextRunAt: Date.now() + DAY,
        makerChecked: false,
        teamChangedAt: null,
      },
      audit(),
    ),
    await store.saveAudited(
      workspaceId,
      before.id,
      { instructions: "go on", hiddenFromWriter: false },
      { ...judged(), operation: "save_routine_instructions" },
    ),
    await store.runNowAudited(
      workspaceId,
      before.id,
      { block: null },
      judged(),
    ),
    (
      await store.createAudited(
        routineInput({ ...world, sessionId: world.sessionId as string }),
        null,
        { ...audit(), idempotencyKey: randomUUID(), payloadHash: randomUUID() },
      )
    ).outcome,
  ]).toEqual(["team_changed", "team_changed", "team_changed", "team_changed"]);
  expect(await store.teamOf(before.id)).toMatchObject({ agentDeleted: true });
  await endLaterWorkOfDeletedAgents(db);
});

test("deleting an agent drops its reminders and ends what it watches for, in a session and in a thread, their notes with them", async () => {
  const kept = await made();
  const theirs = await armedWait(db, kept);
  // `made` cleared the first world's place.
  world = await made();
  const reminded = await reminder();
  const inSession = await armedWait(db, world);
  const inThread = await threadWatch();

  expect((await remove()).outcome).toBe("archived");
  expect(await reminderRow(reminded)).toEqual({
    state: "dropped",
    end_reason: "agent_stopped",
    note: null,
  });
  for (const id of [inSession, inThread]) {
    expect(await watchRow(id)).toEqual({
      state: "ended",
      end_reason: "place_gone",
      note: null,
    });
  }
  expect(await watchRow(theirs)).toMatchObject({ state: "waiting" });
});

test("a start ends the later work of agents deleted before their deletion ended it, once, and leaves a live agent's", async () => {
  const live = await routine();
  const old = await made();
  const on = await routine({}, old);
  const paused = await routine({}, old);
  await store.pause(paused.id, "misses");
  const reminded = await reminder(old);
  const watched = await threadWatch(old);
  await removedBefore(old);

  expect(await endLaterWorkOfDeletedAgents(db)).toBe(1);
  expect(await standing(on.id, old)).toEqual(ENDED);
  expect(await standing(paused.id, old)).toEqual(ENDED);
  expect(await reminderRow(reminded)).toMatchObject({ state: "dropped" });
  expect(await watchRow(watched)).toMatchObject({ state: "ended" });
  expect((await standing(live.id))[0]).toBe("on");
  expect(await endLaterWorkOfDeletedAgents(db)).toBe(0);
});
