import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { createPostgresSessionReader } from "../index.ts";
import { routines, sessions, turns } from "../schema.ts";
import { recordingDatabase } from "../testing/a2-statements.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { createPostgresRoutineStore } from "./routine-store.ts";

/*
 * The routine a turn names, as the turn list and a turn's detail show it:
 * its name now, read in the statement that reads the turns.
 */

let client: PGlite;
let recording: ReturnType<typeof recordingDatabase>;

beforeEach(async () => {
  client = await migratedPGlite();
  recording = recordingDatabase(client);
});

afterEach(async () => {
  await client.close();
});

const reader = () => createPostgresSessionReader(recording.db);

/** The routine world, its session placed in the workspace as a new one is. */
async function newWorld(): Promise<RoutineWorld> {
  const world = await routineWorld(recording.db);
  await recording.db
    .update(sessions)
    .set({ workspaceId: world.workspaceId })
    .where(eq(sessions.id, world.sessionId));
  return world;
}

async function routineIn(world: RoutineWorld, name: string): Promise<string> {
  const input = routineInput(world, { name });
  await createPostgresRoutineStore(recording.db).create(input);
  return input.id;
}

async function ownerOf(sessionId: string): Promise<string> {
  const [row] = await recording.db
    .select({ ownerId: sessions.ownerId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return row?.ownerId ?? "";
}

/** The session's turns, recorded as asked by `kind` `id`. */
async function askedBy(
  sessionId: string,
  requester: { kind: string; id: string },
) {
  await recording.db
    .update(turns)
    .set({ requesterKind: requester.kind, requesterId: requester.id })
    .where(eq(turns.sessionId, sessionId));
}

const QUERY = { limit: 10 } as never;

const routineOf = async (world: RoutineWorld) => {
  const page = await reader().listTurns(
    await ownerOf(world.sessionId),
    world.sessionId,
    QUERY,
  );
  return page?.items[0]?.routine;
};

describe("a turn's routine", () => {
  test("a routine turn names its routine, and a rename shows at once", async () => {
    const world = await newWorld();
    const id = await routineIn(world, "monday pull requests");
    await askedBy(world.sessionId, { kind: "routine", id });
    expect(await routineOf(world)).toEqual({
      id,
      name: "monday pull requests",
    });
    await recording.db
      .update(routines)
      .set({ name: "weekly pull requests" })
      .where(eq(routines.id, id));
    expect(await routineOf(world)).toEqual({
      id,
      name: "weekly pull requests",
    });
  });

  test("a deleted routine keeps its name", async () => {
    const world = await newWorld();
    const id = await routineIn(world, "nightly build");
    await askedBy(world.sessionId, { kind: "routine", id });
    await recording.db
      .update(routines)
      .set({ state: "deleted", deletedAt: new Date() })
      .where(eq(routines.id, id));
    expect(await routineOf(world)).toEqual({ id, name: "nightly build" });
  });

  test("a routine of another workspace is not named", async () => {
    const world = await newWorld();
    // A workspace of its own would need an agent and an install of its own;
    // the routine's foreign keys are left unchecked instead.
    await client.exec("SET session_replication_role = replica");
    const id = await routineIn(
      { ...world, workspaceId: crypto.randomUUID() },
      "someone else's routine",
    );
    await client.exec("SET session_replication_role = DEFAULT");
    await askedBy(world.sessionId, { kind: "routine", id });
    expect(await routineOf(world)).toBeNull();
  });

  test("a turn not from a routine has none, even when its id is one", async () => {
    const world = await newWorld();
    const id = await routineIn(world, "monday pull requests");
    await askedBy(world.sessionId, { kind: "user", id });
    expect(await routineOf(world)).toBeNull();
    await askedBy(world.sessionId, { kind: "routine", id: "not-a-uuid" });
    expect(await routineOf(world)).toBeNull();
  });

  test("a reader who may not see the session's agent is shown none", async () => {
    const world = await newWorld();
    const id = await routineIn(world, "monday pull requests");
    await askedBy(world.sessionId, { kind: "routine", id });
    const owner = await ownerOf(world.sessionId);
    const outsider = {
      userId: crypto.randomUUID(),
      apiKeyId: null,
      keyAgentId: null,
    };
    const page = await reader().listTurns(
      owner,
      world.sessionId,
      QUERY,
      outsider,
    );
    expect(page?.items[0]?.routine).toBeNull();
    const detail = await reader().getTurn(
      owner,
      world.sessionId,
      "1",
      outsider,
    );
    expect(detail?.routine).toBeNull();
    // A key of the agent itself sees it.
    const insider = { ...outsider, userId: null, keyAgentId: world.agentId };
    const inside = await reader().getTurn(owner, world.sessionId, "1", insider);
    expect(inside?.routine?.name).toBe("monday pull requests");
    // An internal read has no viewer to hide it from.
    const internal = await reader().getTurn(owner, world.sessionId, "1");
    expect(internal?.routine).toEqual({ id, name: "monday pull requests" });
  });

  test("a page of routine turns costs the statements one costs", async () => {
    const world = await newWorld();
    const id = await routineIn(world, "monday pull requests");
    await askedBy(world.sessionId, { kind: "routine", id });
    const owner = await ownerOf(world.sessionId);
    const list = () =>
      recording.record(() => reader().listTurns(owner, world.sessionId, QUERY));
    const one = await list();
    await recording.db.insert(turns).values(
      [2, 3, 4, 5].map((sequence) => ({
        sessionId: world.sessionId,
        sequence,
        message: "again",
        status: "completed",
        requesterKind: "routine",
        requesterId: id,
      })),
    );
    const five = await list();
    expect(five).toHaveLength(one.length);
    const page = await reader().listTurns(owner, world.sessionId, QUERY);
    expect(page?.items.map((turn) => turn.routine?.name)).toEqual(
      Array(5).fill("monday pull requests"),
    );
  });
});
