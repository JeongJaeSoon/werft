import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  events,
  receipts,
  sessionLinks,
  sessions,
  turns,
  users,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { claimedSession, newPartitionedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { recordLookAroundInterjected } from "./look-around-interjection.ts";

// A person's turn in a look-around run's session: the session stops reading
// only, with one line on its stream and one receipt.

let client: PGlite;
let db: Database;
let world: RoutineWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

async function person(): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .insert(users)
    .values({ id, email: `${id}@x`, displayName: "A person" });
  return id;
}

const routine = (kind: "look_around" | "task") =>
  createPostgresRoutineStore(db).create(
    routineInput(world, {
      kind,
      sources:
        kind === "look_around"
          ? [{ id: crypto.randomUUID(), kind: "past_tasks" }]
          : null,
    }),
  );

/**
 * Ends whatever runs and starts the turn at `sequence`, as the next-input
 * does, on a worker of its own unless one is named.
 */
async function starts(
  sequence: number,
  requester: { kind: string; id: string },
  attemptId: string = crypto.randomUUID(),
): Promise<void> {
  await db
    .update(turns)
    .set({ status: "completed" })
    .where(
      and(eq(turns.sessionId, world.sessionId), eq(turns.status, "running")),
    );
  const running = {
    status: "running" as const,
    attemptId,
    startedAt: new Date(),
    requesterKind: requester.kind,
    requesterId: requester.id,
  };
  const [turn] = await db
    .insert(turns)
    .values({
      sessionId: world.sessionId,
      sequence,
      message: `turn ${sequence}`,
      ...running,
    })
    .onConflictDoUpdate({
      target: [turns.sessionId, turns.sequence],
      set: running,
    })
    .returning({ id: turns.id });
  if (turn === undefined) throw new Error("no turn");
  await recordLookAroundInterjected(
    db,
    { sessionId: world.sessionId, attemptId },
    { id: turn.id, sequence, requesterKind: requester.kind },
    new Date(),
  );
}

const lines = async (sessionId = world.sessionId) =>
  (
    await db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.sessionId, sessionId),
          sql`${events.payload}->>'subtype' = 'look_around_interjected'`,
        ),
      )
  ).map((row) => row.payload);

const receiptsOf = async () =>
  db
    .select({
      targetRef: receipts.targetRef,
      result: receipts.result,
      status: receipts.status,
    })
    .from(receipts)
    .where(eq(receipts.operation, "interject_look_around"));

const readsOnly = async () => {
  const [session] = await db
    .select({ ownerId: sessions.ownerId })
    .from(sessions)
    .where(eq(sessions.id, world.sessionId));
  if (session === undefined) throw new Error("no session");
  const detail = await createPostgresSessionReader(db).getSession(
    session.ownerId,
    world.sessionId,
  );
  return detail?.reads_only;
};

const agentTurn = () => ({ kind: "agent", id: world.agentId });

describe("a turn that comes into a look-around run's session", () => {
  beforeEach(async () => {
    world = await routineWorld(db);
  });

  test.each([
    ["user", person],
    ["slack_bot", async () => crypto.randomUUID()],
    ["api_key", async () => crypto.randomUUID()],
  ] as const)(
    "of a %s, after the agent's own turn, writes one line and one receipt once, and the session reads only no more",
    async (kind, id) => {
      const lookAround = await routine("look_around");
      await starts(1, { kind: "routine", id: lookAround.id });
      expect(await readsOnly()).toBe(true);
      await starts(2, agentTurn());
      expect(await readsOnly()).toBe(true);
      expect(await lines()).toEqual([]);

      await starts(3, { kind, id: await id() });
      expect(await lines()).toEqual([
        {
          type: "system",
          subtype: "look_around_interjected",
          routine_id: lookAround.id,
          requester_kind: kind,
        },
      ]);
      expect(await receiptsOf()).toEqual([
        {
          targetRef: {
            session_id: world.sessionId,
            turn_id: "3",
            request_id: null,
          },
          result: { routine_id: lookAround.id, requester_kind: kind },
          status: "succeeded",
        },
      ]);
      expect(await readsOnly()).toBe(false);

      // The session is an ordinary one now: nothing more is written.
      await starts(4, agentTurn());
      await starts(5, { kind: "user", id: await person() });
      expect(await lines()).toHaveLength(1);
      expect(await receiptsOf()).toHaveLength(1);
      expect(await readsOnly()).toBe(false);
    },
  );

  test("writes nothing after a task routine's turn, for a session's first turn, or while the look-around turn is only queued", async () => {
    const task = await routine("task");
    await starts(1, { kind: "routine", id: task.id });
    await starts(2, { kind: "user", id: await person() });
    expect(await readsOnly()).toBe(false);

    const lookAround = await routine("look_around");
    // A look-around turn queued after the person's has not started.
    await db.insert(turns).values({
      sessionId: world.sessionId,
      sequence: 3,
      message: "turn 3",
      status: "queued",
      requesterKind: "routine",
      requesterId: lookAround.id,
    });
    expect(await readsOnly()).toBe(false);
    await starts(4, { kind: "user", id: await person() });
    expect(await lines()).toEqual([]);
    expect(await receiptsOf()).toEqual([]);
  });

  test("on the worker that reads only writes nothing; the first on a new worker does, once", async () => {
    const lookAround = await routine("look_around");
    const reader = crypto.randomUUID();
    await starts(1, { kind: "routine", id: lookAround.id }, reader);
    await starts(2, { kind: "user", id: await person() }, reader);
    await starts(3, agentTurn(), reader);
    expect(await lines()).toEqual([]);
    expect(await receiptsOf()).toEqual([]);

    const writer = crypto.randomUUID();
    await starts(4, { kind: "user", id: await person() }, writer);
    expect(await lines()).toEqual([
      expect.objectContaining({ routine_id: lookAround.id }),
    ]);
    expect((await receiptsOf()).map(({ targetRef }) => targetRef)).toEqual([
      expect.objectContaining({ turn_id: "4" }),
    ]);
    await starts(5, { kind: "user", id: await person() }, writer);
    await starts(6, { kind: "user", id: await person() });
    expect(await lines()).toHaveLength(1);
  });

  test("the line names the look-around run the worker ran last", async () => {
    const [earlier, later] = [
      await routine("look_around"),
      await routine("look_around"),
    ];
    const reader = crypto.randomUUID();
    await starts(1, { kind: "routine", id: earlier.id }, reader);
    await starts(2, { kind: "routine", id: later.id }, reader);
    await starts(3, { kind: "user", id: await person() }, reader);
    await starts(4, { kind: "user", id: await person() });
    expect(await lines()).toEqual([
      expect.objectContaining({ routine_id: later.id }),
    ]);
  });

  test("the agent's own turn first on the new worker leaves the line to the next person's, once", async () => {
    const lookAround = await routine("look_around");
    const [reader, writer] = [crypto.randomUUID(), crypto.randomUUID()];
    await starts(1, { kind: "routine", id: lookAround.id }, reader);
    await starts(2, { kind: "user", id: await person() }, reader);
    await starts(3, agentTurn(), writer);
    expect(await lines()).toEqual([]);

    await starts(4, { kind: "user", id: await person() }, writer);
    expect(await lines()).toEqual([
      expect.objectContaining({ routine_id: lookAround.id }),
    ]);
    expect((await receiptsOf()).map(({ targetRef }) => targetRef)).toEqual([
      expect.objectContaining({ turn_id: "4" }),
    ]);

    await starts(5, { kind: "user", id: await person() }, writer);
    await starts(6, agentTurn());
    await starts(7, { kind: "user", id: await person() });
    expect(await lines()).toHaveLength(1);
    expect(await receiptsOf()).toHaveLength(1);
  });

  test("a person's turn cancelled before it started leaves the line to the next one", async () => {
    const lookAround = await routine("look_around");
    await starts(1, { kind: "routine", id: lookAround.id });
    await db.insert(turns).values({
      sessionId: world.sessionId,
      sequence: 2,
      message: "turn 2",
      status: "cancelled",
      requesterKind: "user",
      requesterId: await person(),
    });
    await starts(3, { kind: "user", id: await person() });
    expect(await lines()).toEqual([
      expect.objectContaining({ routine_id: lookAround.id }),
    ]);
    await starts(4, { kind: "user", id: await person() });
    expect(await lines()).toHaveLength(1);
    expect(await receiptsOf()).toHaveLength(1);
  });

  test("a look-around run after the line is written gets a line of its own", async () => {
    const [earlier, later] = [
      await routine("look_around"),
      await routine("look_around"),
    ];
    await starts(1, { kind: "routine", id: earlier.id });
    const worker = crypto.randomUUID();
    await starts(2, { kind: "user", id: await person() }, worker);
    await starts(3, { kind: "routine", id: later.id }, worker);
    await starts(4, { kind: "user", id: await person() }, worker);
    expect(await lines()).toHaveLength(1);
    await starts(5, { kind: "user", id: await person() });
    expect(await lines()).toEqual([
      expect.objectContaining({ routine_id: earlier.id }),
      expect.objectContaining({ routine_id: later.id }),
    ]);
    // One that ran on a worker of its own does too.
    await starts(6, { kind: "routine", id: earlier.id });
    await starts(7, { kind: "user", id: await person() });
    expect(await lines()).toHaveLength(3);
  });

  test("a task routine's first turn on a new worker writes nothing, and the next person's writes the line", async () => {
    await starts(1, {
      kind: "routine",
      id: (await routine("look_around")).id,
    });
    await starts(2, { kind: "routine", id: (await routine("task")).id });
    expect(await lines()).toEqual([]);
    expect(await receiptsOf()).toEqual([]);
    await starts(3, { kind: "user", id: await person() });
    expect(await lines()).toHaveLength(1);
  });

  test("a look-around run in another session writes nothing here", async () => {
    const [here, lookAround, task] = [
      world,
      await routine("look_around"),
      await routine("task"),
    ];
    world = { ...here, ...(await newPartitionedSession(db, "elsewhere")) };
    await starts(1, { kind: "routine", id: lookAround.id });
    world = here;
    await starts(1, { kind: "routine", id: task.id });
    await starts(2, { kind: "user", id: await person() });
    expect(await lines()).toEqual([]);
    expect(await receiptsOf()).toEqual([]);
  });

  test("a person's first turn of a session writes nothing", async () => {
    await starts(1, { kind: "user", id: await person() });
    expect(await lines()).toEqual([]);
    expect(await readsOnly()).toBe(false);
  });
});

describe("the worker's next input", () => {
  test("that starts a person's turn after a look-around turn writes the line", async () => {
    const gateway = testWorkerGateway(
      db,
      testSessionCatalog({
        provider: {
          kind: "litellm",
          endpoint: "https://litellm.invalid",
          auth: {
            kind: "api_key",
            value: crypto.randomUUID(),
            ref: { stored: "connection:test-connection" },
          },
        },
        models: ["claude-sonnet-5"],
        repositories: {
          "sample-app": {
            url: "https://example.invalid/app.git",
            branch: "main",
            auth: { kind: "github_app", registered: true },
          },
        },
      }),
    );
    const worker = await claimedSession(
      db,
      gateway,
      testCaller(crypto.randomUUID()),
    );
    // The claimed session's own agent and thread, for its look-around routine.
    const { linkId } = await fixtureSessionThread(db, worker.sessionId);
    const [link] = await db
      .select({
        workspaceId: sessionLinks.workspaceId,
        agentId: sessionLinks.agentId,
        installationId: sessionLinks.installationId,
      })
      .from(sessionLinks)
      .where(eq(sessionLinks.id, linkId));
    if (link === undefined) throw new Error("no link");
    const lookAround = await createPostgresRoutineStore(db).create(
      routineInput(
        { ...link, sessionId: worker.sessionId },
        {
          kind: "look_around",
          sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
        },
      ),
    );
    await db.insert(turns).values({
      sessionId: worker.sessionId,
      sequence: 0,
      message: "turn 0",
      status: "completed",
      requesterKind: "routine",
      requesterId: lookAround.id,
    });
    // The queued first input is an API key's.
    await db
      .update(turns)
      .set({ requesterKind: "api_key", requesterId: crypto.randomUUID() })
      .where(
        and(eq(turns.sessionId, worker.sessionId), eq(turns.status, "queued")),
      );
    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next.input).toBeDefined();
    expect(await lines(worker.sessionId)).toEqual([
      expect.objectContaining({
        subtype: "look_around_interjected",
        routine_id: lookAround.id,
        requester_kind: "api_key",
      }),
    ]);
  });
});
