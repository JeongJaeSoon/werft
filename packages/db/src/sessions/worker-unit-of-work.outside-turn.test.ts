import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { CheckpointRef, WorkerEvent } from "@werft-ai/contracts";
import { seatStopNoticeText, type WorkerFence } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import { createPostgresWorkerUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { attempts, checkpoints, events, sessions, turns } from "../schema.ts";
import { withoutLastTurn } from "../testing/last-turn.ts";
import { contextCoverage, contextGap } from "./context-gap.ts";
import {
  backgroundStoppedByPauseLine,
  backgroundStoppedByPersonLine,
  deliveredTurnInput,
  NEW_WORKER_LINE,
  stoppedBackgroundLine,
} from "./cut-off-input.ts";
import { eventWithNeutralFields } from "./event-payload.ts";

/*
 * The turn and attempt transitions a checkpoint outside a turn adds
 * (the turn and attempt machine): every allowed one once,
 * every refused one once, on the store that judges them.
 */

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows these transitions read; their triggers and foreign keys
  // are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const AT = new Date("2026-11-27T00:00:00.000Z");
const A = "att-a";
const B = "att-b";

const work = () => createPostgresWorkerUnitOfWork(db);

async function sessionWith(...attemptIds: string[]): Promise<string> {
  const sessionId = crypto.randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner-outside-turn",
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
  });
  for (const id of attemptIds) {
    await db.insert(attempts).values({
      id: `${id}-${sessionId}`,
      sessionId,
      executionId: `exec-${id}-${sessionId}`,
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 1,
      state: "running",
      leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
    });
  }
  return sessionId;
}

function fenceOf(sessionId: string, attempt: string, epoch = 1): WorkerFence {
  return {
    sessionId,
    attemptId: `${attempt}-${sessionId}`,
    leaseEpoch: epoch,
    executionGeneration: 1,
    authRevision: 1,
  };
}

/** A turn as it stands: `by` null and not started is one still queued. */
async function turn(
  sessionId: string,
  sequence: number,
  status: string,
  by: string | null,
) {
  const [row] = await db
    .insert(turns)
    .values({
      sessionId,
      sequence,
      message: `turn ${sequence}`,
      status,
      attemptId: by === null ? null : `${by}-${sessionId}`,
      deliveryStartedAt: by === null ? null : AT,
      startedAt: by === null ? null : AT,
      endedAt: status === "running" || status === "queued" ? null : AT,
    })
    .returning();
  if (row === undefined) throw new Error("turn not written");
  return row;
}

function ref(revision: number): CheckpointRef {
  return {
    revision,
    manifest_ref: `sessions/s/checkpoints/${revision}/manifest.json`,
    manifest_sha256: "a".repeat(64),
  };
}

function commit(fence: WorkerFence, turnId: string, revision: number) {
  return work().commitCheckpointAtomic({
    fence,
    now: AT,
    turnId,
    checkpoint: ref(revision),
  });
}

async function sessionRow(sessionId: string) {
  const [row] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (row === undefined) throw new Error("session vanished");
  return row;
}

/** Whether a new worker would start without turns no checkpoint covers. */
async function gap(sessionId: string): Promise<boolean> {
  const session = await sessionRow(sessionId);
  return contextGap(session, await contextCoverage(db, session));
}

function engineEvent(sequence: number, text: string): WorkerEvent {
  return {
    event: "assistant",
    data: { type: "assistant", message: { content: [{ type: "text", text }] } },
    source_sequence: sequence,
    occurred_at: AT.toISOString(),
  } as WorkerEvent;
}

function append(
  fence: WorkerFence,
  batch: WorkerEvent[],
  turnId: string | null = null,
) {
  return work().commitEventsAtomic({
    fence,
    turnId,
    now: AT,
    events: batch,
  });
}

/** Each event's payload as a reader is given it. */
async function read(sessionId: string): Promise<unknown[]> {
  const answer = (await db.execute(
    sql`SELECT ${eventWithNeutralFields(sql`e`)} AS payload
        FROM events e WHERE e.session_id = ${sessionId} ORDER BY e.id`,
  )) as unknown as { rows: unknown[] };
  return answer.rows;
}

async function stored(sessionId: string) {
  return db
    .select({
      sequence: events.sourceSequence,
      turnId: events.turnId,
      neutral: events.neutral,
      attemptId: events.attemptId,
    })
    .from(events)
    .where(and(eq(events.sessionId, sessionId)))
    .orderBy(asc(events.id));
}

describe("a checkpoint committed outside a turn", () => {
  test("lands on the last turn the attempt finalized: the turn stays completed, the pointer moves, the advisory reason clears and the turn is covered", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    const first = await turn(sessionId, 1, "completed", A);
    // Input that arrived since and has not started holds nothing back.
    await turn(sessionId, 2, "queued", null);
    await work().checkpointStateAtomic({
      fence,
      now: AT,
      pendingReason: "background_writer",
    });
    // An idle exit now would leave turn 1 to a recovery decision.
    expect(await gap(sessionId)).toBe(true);

    expect(await commit(fence, "1", 0)).toEqual({
      outcome: "committed",
      turnId: "1",
      revision: 0,
    });

    const [after] = await db.select().from(turns).where(eq(turns.id, first.id));
    expect(after?.status).toBe("completed");
    expect(after?.endedAt).toEqual(first.endedAt);
    const session = await sessionRow(sessionId);
    expect(session.checkpointRevision).toBe(0);
    expect(session.checkpointPendingReason).toBeNull();
    expect(session.checkpointPendingAttemptId).toBeNull();
    expect(
      await db
        .select({ revision: checkpoints.revision, turnId: checkpoints.turnId })
        .from(checkpoints)
        .where(eq(checkpoints.sessionId, sessionId)),
    ).toEqual([{ revision: 0, turnId: first.id }]);
    // The property the change exists for: no context gap at the exit.
    expect(await gap(sessionId)).toBe(false);
  });

  test("keeps the out/ files it changed, as the one that ends a turn does", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "running", A);
    const changed = (path: string) => [{ path, sha256: "b".repeat(64) }];
    const [first, second] = [changed("out/a.md"), changed("out/b.md")];
    expect(
      await work().finalizeAtomic({
        fence,
        now: AT,
        turnId: "1",
        finalizeKey: "k",
        finalSourceSequence: 0,
        terminal: {
          status: "completed",
          reason: null,
          result: null,
          usage: null,
        },
        budget: { costUsd: 1_000, tokens: null },
        checkpoint: ref(0),
        checkpointChangedOutputs: first,
      }),
    ).toMatchObject({ outcome: "finalized" });
    expect(
      await work().commitCheckpointAtomic({
        fence,
        now: AT,
        turnId: "1",
        checkpoint: ref(1),
        checkpointChangedOutputs: second,
      }),
    ).toMatchObject({ outcome: "committed" });
    expect(
      await db
        .select({ changed: checkpoints.changedOutputs })
        .from(checkpoints)
        .where(eq(checkpoints.sessionId, sessionId))
        .orderBy(asc(checkpoints.revision)),
    ).toEqual([{ changed: first }, { changed: second }] as never);
  });

  test("answers a resend of the same commit from what is stored, fenced or not", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "completed", A);
    await commit(fence, "1", 0);

    const replayed = { outcome: "replayed", turnId: "1", revision: 0 } as const;
    expect(await commit(fence, "1", 0)).toEqual(replayed);
    expect(
      await work().peekCheckpointCommitAtomic({
        fence,
        turnId: "1",
        checkpoint: ref(0),
      }),
    ).toEqual(replayed);
    expect(
      await work().peekCheckpointCommitAtomic({
        fence,
        turnId: "1",
        checkpoint: ref(1),
      }),
    ).toEqual({ outcome: "open" });
    expect(
      await db
        .select({ revision: checkpoints.revision })
        .from(checkpoints)
        .where(eq(checkpoints.sessionId, sessionId)),
    ).toHaveLength(1);
  });

  test("is refused from an attempt whose epoch has passed or whose lease has lapsed", async () => {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, "completed", A);
    await db
      .update(attempts)
      .set({ leaseExpiresAt: new Date("2020-01-01T00:00:00Z") })
      .where(eq(attempts.sessionId, sessionId));
    expect(await commit(fenceOf(sessionId, A), "1", 0)).toEqual({
      outcome: "lease_expired",
    });

    await db
      .update(sessions)
      .set({ leaseEpoch: 2 })
      .where(eq(sessions.id, sessionId));
    expect(await commit(fenceOf(sessionId, A), "1", 0)).toEqual({
      outcome: "stale_epoch",
    });

    expect((await sessionRow(sessionId)).checkpointRevision).toBeNull();
    expect(await gap(sessionId)).toBe(true);
  });

  test("is refused on a turn that is not the last the attempt finalized", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "completed", A);
    await turn(sessionId, 2, "completed", A);

    expect(await commit(fence, "1", 0)).toEqual({
      outcome: "turn_refused",
      reason: "it is not the last turn this attempt finalized",
    });
    expect((await sessionRow(sessionId)).checkpointRevision).toBeNull();
    // The last one takes it, and covers both.
    expect(await commit(fence, "2", 0)).toMatchObject({ outcome: "committed" });
    expect(await gap(sessionId)).toBe(false);
  });

  test("is refused once a later turn has started: that turn's finalize commits what covers both", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "completed", A);
    await turn(sessionId, 2, "running", A);

    expect(await commit(fence, "1", 0)).toEqual({
      outcome: "turn_refused",
      reason: "a later turn has started",
    });
    expect((await sessionRow(sessionId)).checkpointRevision).toBeNull();
  });

  test.each([
    ["running", "the turn is still open; its finalize commits its checkpoint"],
    [
      "outcome_unknown",
      "a turn that ended outcome_unknown takes no checkpoint",
    ],
    ["cancelled", "a turn that ended cancelled takes no checkpoint"],
  ])("is refused on a turn that is %s", async (status, reason) => {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, status, A);

    expect(await commit(fenceOf(sessionId, A), "1", 0)).toEqual({
      outcome: "turn_refused",
      reason,
    });
    expect((await sessionRow(sessionId)).checkpointRevision).toBeNull();
  });

  test("is refused on another attempt's turn, and on a turn the session does not have", async () => {
    const sessionId = await sessionWith(A, B);
    await turn(sessionId, 1, "completed", A);

    expect(await commit(fenceOf(sessionId, B), "1", 0)).toEqual({
      outcome: "turn_not_found",
    });
    expect(await commit(fenceOf(sessionId, A), "7", 0)).toEqual({
      outcome: "turn_not_found",
    });
    expect((await sessionRow(sessionId)).checkpointRevision).toBeNull();
  });

  test("does not clear the blocking reason of the attempt that raised it, so the pointer stays untrusted", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "completed", A);
    await work().checkpointStateAtomic({
      fence,
      now: AT,
      pendingReason: "mirror_error",
    });

    expect(await commit(fence, "1", 0)).toMatchObject({ outcome: "committed" });

    const session = await sessionRow(sessionId);
    expect(session.checkpointPendingReason).toBe("mirror_error");
    expect(session.checkpointPendingAttemptId).toBe(fence.attemptId);
    // A revision 0 row exists and names turn 1, yet no turn counts as
    // covered: a blocking reason distrusts the pointer itself.
    expect(await contextCoverage(db, session)).toEqual({
      lastRanTurn: 1,
      checkpointedTurn: null,
      unsavedTurn: null,
    });
    expect(await gap(sessionId)).toBe(true);
  });

  test("is refused when its revision is not the pointer's next", async () => {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, "completed", A);

    expect(await commit(fenceOf(sessionId, A), "1", 3)).toEqual({
      outcome: "checkpoint_conflict",
      currentRevision: null,
    });
    expect((await sessionRow(sessionId)).checkpointRevision).toBeNull();
  });

  test("is refused from the turn alone before its manifest is judged, so a verdict on the manifest is never recorded for a turn that takes none", async () => {
    const sessionId = await sessionWith(A, B);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "completed", A);
    const peek = (by: WorkerFence, turnId: string) =>
      work().peekCheckpointCommitAtomic({
        fence: by,
        turnId,
        checkpoint: ref(0),
      });

    expect(await peek(fence, "1")).toEqual({ outcome: "open" });
    expect(await peek(fenceOf(sessionId, B), "1")).toEqual({
      outcome: "turn_not_found",
    });
    await turn(sessionId, 2, "running", A);
    expect(await peek(fence, "1")).toEqual({
      outcome: "turn_refused",
      reason: "a later turn has started",
    });
    expect(await peek(fence, "2")).toEqual({
      outcome: "turn_refused",
      reason: "the turn is still open; its finalize commits its checkpoint",
    });
  });

  test("a limit its manifest reached is recorded while the turn still takes a checkpoint, and not once the next turn has started", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "completed", A);
    const limit = {
      fence,
      now: AT,
      pendingReason: "transcript_too_large" as const,
      outsideTurnId: "1",
    };
    await turn(sessionId, 2, "running", A);

    await work().checkpointStateAtomic(limit);
    expect((await sessionRow(sessionId)).checkpointPendingReason).toBeNull();

    await db
      .delete(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
    await work().checkpointStateAtomic(limit);
    expect((await sessionRow(sessionId)).checkpointPendingReason).toBe(
      "transcript_too_large",
    );
  });

  test("a resend that names another version of the manifest object is not the commit that landed", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "completed", A);
    await commit(fence, "1", 0);

    expect(
      await work().commitCheckpointAtomic({
        fence,
        now: AT,
        turnId: "1",
        checkpoint: { ...ref(0), manifest_version: "version-2" },
      }),
    ).toEqual({ outcome: "checkpoint_conflict", currentRevision: 0 });
  });
});

describe("coverage, which a commit outside a turn does not change the rules of", () => {
  test("a checkpoint that names no turn covers none, so the session still waits on a decision", async () => {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, "completed", A);
    await db.insert(checkpoints).values({
      sessionId,
      revision: 0,
      manifestRef: ref(0).manifest_ref,
      manifestSha256: ref(0).manifest_sha256,
      turnId: null,
    });
    await db
      .update(sessions)
      .set({ checkpointRevision: 0 })
      .where(eq(sessions.id, sessionId));

    const session = await sessionRow(sessionId);
    expect(await contextCoverage(db, session)).toEqual({
      lastRanTurn: 1,
      checkpointedTurn: null,
      unsavedTurn: null,
    });
    expect(await gap(sessionId)).toBe(true);
  });

  test("a commit outside a turn always names the turn it is put on", async () => {
    const sessionId = await sessionWith(A);
    const first = await turn(sessionId, 1, "failed", A);

    await commit(fenceOf(sessionId, A), "1", 0);

    const rows = await db
      .select({ turnId: checkpoints.turnId })
      .from(checkpoints)
      .where(eq(checkpoints.sessionId, sessionId));
    expect(rows).toEqual([{ turnId: first.id }]);
    expect(await gap(sessionId)).toBe(false);
  });
});

describe("events an attempt sends for no turn", () => {
  test("go on the turn it ended last, marked as after it, and a resend is the same event", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    const first = await turn(sessionId, 1, "completed", A);

    const batch = [engineEvent(1, "the build finished")];
    expect(await append(fence, batch)).toMatchObject({
      outcome: "ok",
      acceptedThrough: 1,
    });
    expect(await append(fence, batch)).toMatchObject({
      outcome: "ok",
      acceptedThrough: 1,
    });

    expect(await stored(sessionId)).toEqual([
      {
        sequence: 1,
        turnId: first.id,
        neutral: { after_turn: true },
        attemptId: fence.attemptId,
      },
    ]);
  });

  test("keep the neutral fields the codec derives beside the mark", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "completed", A);

    await work().commitEventsAtomic({
      fence,
      turnId: null,
      now: AT,
      events: [engineEvent(1, "done")],
      neutral: () => ({ text: "done" }),
    });

    expect((await stored(sessionId))[0]?.neutral).toEqual({
      text: "done",
      after_turn: true,
    });
  });

  test("stay on no turn while the attempt has one open, and a resend of an earlier one is still the same event", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    const first = await turn(sessionId, 1, "completed", A);
    await append(fence, [engineEvent(1, "after turn 1")]);
    await turn(sessionId, 2, "running", A);

    expect(
      await append(fence, [
        engineEvent(1, "after turn 1"),
        engineEvent(2, "while turn 2 runs"),
      ]),
    ).toMatchObject({ outcome: "ok", acceptedThrough: 2 });

    expect(
      (await stored(sessionId)).map(({ sequence, turnId, neutral }) => ({
        sequence,
        turnId,
        neutral,
      })),
    ).toEqual([
      { sequence: 1, turnId: first.id, neutral: { after_turn: true } },
      { sequence: 2, turnId: null, neutral: null },
    ]);
  });

  test("an event stored for a turn it named is not the same event sent again for no turn", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "running", A);
    await work().commitEventsAtomic({
      fence,
      turnId: "1",
      now: AT,
      events: [engineEvent(1, "in the turn")],
    });
    await db
      .update(turns)
      .set({ status: "completed", endedAt: AT })
      .where(eq(turns.sessionId, sessionId));

    expect(await append(fence, [engineEvent(1, "in the turn")])).toMatchObject({
      outcome: "event_conflict",
    });
  });

  test("a payload that is not an object is marked beside it all the same, so a resend is the same event, and reads as it came", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    const first = await turn(sessionId, 1, "completed", A);
    const batch = [
      {
        event: "tool_result",
        data: "plain output",
        source_sequence: 1,
        occurred_at: AT.toISOString(),
      } as WorkerEvent,
    ];

    await append(fence, batch);
    expect(await append(fence, batch)).toMatchObject({
      outcome: "ok",
      acceptedThrough: 1,
    });

    expect(await stored(sessionId)).toEqual([
      {
        sequence: 1,
        turnId: first.id,
        neutral: { after_turn: true },
        attemptId: fence.attemptId,
      },
    ]);
    expect(await read(sessionId)).toEqual([{ payload: "plain output" }]);
  });

  test("a key of the mark's name that came in a turn's own event is not read as the mark", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "running", A);
    await work().commitEventsAtomic({
      fence,
      turnId: "1",
      now: AT,
      events: [
        {
          event: "system",
          data: { type: "system", subtype: "sdk_event", after_turn: true },
          source_sequence: 1,
          occurred_at: AT.toISOString(),
        } as WorkerEvent,
      ],
    });

    expect(await read(sessionId)).toEqual([
      { payload: { type: "system", subtype: "sdk_event" } },
    ]);
  });

  test("are read with the stored mark, whatever key of that name the payload came with", async () => {
    const sessionId = await sessionWith(A);
    const fence = fenceOf(sessionId, A);
    await turn(sessionId, 1, "completed", A);
    await append(fence, [
      {
        event: "system",
        data: { type: "system", subtype: "sdk_event", after_turn: false },
        source_sequence: 1,
        occurred_at: AT.toISOString(),
      } as WorkerEvent,
    ]);

    expect(await read(sessionId)).toEqual([
      {
        payload: { type: "system", subtype: "sdk_event", after_turn: true },
      },
    ]);
  });

  test("are never put on another attempt's turn", async () => {
    const sessionId = await sessionWith(A, B);
    await turn(sessionId, 1, "completed", A);

    // B has ended no turn of its own: A's turn is not its to continue.
    expect(
      await append(fenceOf(sessionId, B), [engineEvent(1, "starting up")]),
    ).toMatchObject({ outcome: "ok" });

    expect(await stored(sessionId)).toEqual([
      {
        sequence: 1,
        turnId: null,
        neutral: null,
        attemptId: fenceOf(sessionId, B).attemptId,
      },
    ]);
  });
});

function stopped(
  sequence: number,
  commands: unknown,
  reason?: string,
): WorkerEvent {
  return {
    event: "system",
    data: {
      type: "system",
      subtype: "background_tasks_stopped",
      commands,
      ...(reason === undefined ? {} : { reason }),
    },
    source_sequence: sequence,
    occurred_at: AT.toISOString(),
  } as WorkerEvent;
}

describe("background work stopped for a reason no reader is told", () => {
  const MARK = { stop_unexplained: true };

  test.each([
    ["a new worker takes the next turn", "worker_change", false, "active", {}],
    [
      "whoever asked for it may not any more",
      "worker_change",
      true,
      "active",
      MARK,
    ],
    ["the session is paused", "session_paused", false, "pausing", {}],
    ["the session is ended", "session_paused", false, "closing", MARK],
  ] as const)(
    "%s: a worker that says %s",
    async (_, reason, asked, admissionState, mark) => {
      const sessionId = await sessionWith(A);
      await turn(sessionId, 1, "completed", A);
      await db
        .update(sessions)
        .set({ admissionState })
        .where(eq(sessions.id, sessionId));
      if (asked) {
        await db
          .update(attempts)
          .set({ stopAskedAt: AT })
          .where(eq(attempts.sessionId, sessionId));
      }

      await append(fenceOf(sessionId, A), [stopped(1, ["npm"], reason)]);

      expect((await stored(sessionId)).map(({ neutral }) => neutral)).toEqual([
        { after_turn: true, ...mark },
      ]);
    },
  );

  test("says so as well while a turn is open", async () => {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, "running", A);
    await db
      .update(sessions)
      .set({ admissionState: "closing" })
      .where(eq(sessions.id, sessionId));

    await append(
      fenceOf(sessionId, A),
      [stopped(1, ["npm"], "session_paused"), engineEvent(2, "done")],
      "1",
    );

    expect((await stored(sessionId)).map(({ neutral }) => neutral)).toEqual([
      MARK,
      null,
    ]);
  });
});

describe("the thread of a session whose idle worker stopped background work", () => {
  async function threaded(): Promise<string> {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, "completed", A);
    const [workspace, agent, install] = [0, 1, 2].map(() =>
      crypto.randomUUID(),
    );
    await client.query(
      "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name) VALUES ($1, $2, gen_random_uuid(), 'a', 'a')",
      [agent, workspace],
    );
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0SEAT', 'T0SEAT')",
      [install, workspace],
    );
    await client.query(
      "INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url) VALUES (gen_random_uuid(), $1, 'agent', $2, 'created', 'A0SEAT', '1.seat', 'https://example.test')",
      [workspace, agent],
    );
    await client.query(
      "INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id, created_by) VALUES (gen_random_uuid(), $1, 'owner', $2, $3, gen_random_uuid(), $4, 'C0SEAT', '1.000001', '1.000001', $5, 'rel', gen_random_uuid())",
      [workspace, sessionId, install, `ref-${sessionId}`, agent],
    );
    return sessionId;
  }

  const posts = async () =>
    (await db.select().from(schema.slackOutbox)).map((row) => ({
      kind: row.kind,
      threadTs: row.threadTs,
      text: (row.body as { text: string }).text,
    }));

  test("is told once that work stopped for the seat, never which", async () => {
    const sessionId = await threaded();
    const event = stopped(
      1,
      ["npm", "node", "npm run dev --port 3000"],
      "seat_handover",
    );

    await append(fenceOf(sessionId, A), [event]);
    await append(fenceOf(sessionId, A), [event]);

    expect(await posts()).toEqual([
      {
        kind: "model_notice",
        threadTs: "1.000001",
        text: seatStopNoticeText(null),
      },
    ]);
    expect((await posts())[0]?.text).not.toMatch(/npm|node|3000/);
  });

  test("is told by its progress message alone, where the whole result was told before", async () => {
    const sessionId = await threaded();
    const { attemptId } = fenceOf(sessionId, A);
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key,
         progress_key, status)
       SELECT gen_random_uuid(), l.workspace_id, l.agent_id, gen_random_uuid(),
         l.installation_id, 'progress', l.channel_id, l.thread_id,
         '{"text":"done"}', 'progress:' || l.id || ':1', 'progress:' || l.id,
         'sent' FROM session_links l WHERE l.session_id = $1`,
      [sessionId],
    );
    await client.query(
      "UPDATE session_links SET report_mode = 'progress' WHERE session_id = $1",
      [sessionId],
    );
    for (const [sequence, type, neutral] of [
      [
        1,
        "tool_use",
        {
          tool_call: {
            id: "note",
            name: "mcp__werft__update_progress",
            input: { steps: [], tell_now: true },
          },
        },
      ],
      [2, "assistant", { text: "24 tests passed." }],
      [3, "result", {}],
    ] as const) {
      await client.query(
        `INSERT INTO events (session_id, turn_id, attempt_id, source_sequence,
           type, payload, neutral)
         SELECT session_id, id, $2, $3, $4,
           '{"background": {"running": true}}', $5::jsonb
         FROM turns WHERE session_id = $1`,
        [
          sessionId,
          attemptId,
          sequence,
          type,
          JSON.stringify({ ...neutral, after_turn: true }),
        ],
      );
    }

    await append(fenceOf(sessionId, A), [stopped(4, ["npm"], "seat_handover")]);

    expect((await posts()).map(({ kind }) => kind)).toEqual(["progress"]);
  });

  test("is told that work stopped so a new worker takes the next turn", async () => {
    const sessionId = await threaded();

    await append(fenceOf(sessionId, A), [stopped(1, ["npm"], "worker_change")]);

    expect((await posts()).map((post) => post.text)).toEqual([
      seatStopNoticeText(null),
    ]);
  });

  test("is told of no seat when a person stopped the work, though a worker of an older release gives that as its reason", async () => {
    const sessionId = await threaded();
    const fence = fenceOf(sessionId, A);
    const [ended] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    await db.insert(schema.controlIntents).values({
      id: crypto.randomUUID(),
      sessionId,
      kind: "interrupt",
      targetTurnId: ended?.id,
      attemptId: fence.attemptId,
      receiptId: crypto.randomUUID(),
      issuedAt: new Date(),
    });
    const said = [
      stopped(1, ["npm"], "seat_handover"),
      engineEvent(2, "the build finished"),
    ];

    expect(await append(fence, said)).toMatchObject({ outcome: "ok" });
    // Sent again, as when its answer was lost, it is the same event.
    expect(await append(fence, said)).toMatchObject({ outcome: "ok" });

    expect(await posts()).toEqual([]);
    expect((await stored(sessionId)).map(({ neutral }) => neutral)).toEqual([
      { after_turn: true, stopped_by_person: true },
      { after_turn: true },
    ]);
    expect((await read(sessionId))[0]).toMatchObject({
      payload: { reason: "seat_handover", stopped_by_person: true },
    });
  });

  test("is told nothing of work stopped for any other reason", async () => {
    const sessionId = await threaded();

    await append(fenceOf(sessionId, A), [stopped(1, ["node"])]);

    expect(await posts()).toEqual([]);
  });
});

describe("the next turn's input after an idle worker stopped background work", () => {
  async function delivered(sessionId: string, sequence: number, by = A) {
    const next = await turn(sessionId, sequence, "queued", null);
    const { message } = await deliveredTurnInput(
      db,
      {
        turn: next,
        attemptId: `${by}-${sessionId}`,
        workspaceId: null,
        redelivery: false,
      },
      conversationSessionSourceParticipation,
    );
    return withoutLastTurn(message);
  }

  test("a new worker's first input says what the last one had and this one does not, once", async () => {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, "completed", A);

    expect(await delivered(sessionId, 2, B)).toBe(
      `${NEW_WORKER_LINE}\n\nturn 2`,
    );
    // Turn 2 is now the last one handed out, and the new worker took it.
    await db
      .update(turns)
      .set({
        status: "completed",
        attemptId: `${B}-${sessionId}`,
        deliveryStartedAt: new Date(AT.getTime() + 1_000),
      })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
    const [second] = await db
      .select()
      .from(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
    if (!second) throw new Error("no turn 2");
    // A redelivery says what the first delivery did.
    const again = await deliveredTurnInput(
      db,
      {
        turn: second,
        attemptId: `${B}-${sessionId}`,
        workspaceId: null,
        redelivery: true,
      },
      conversationSessionSourceParticipation,
    );
    expect(again.message).toBe(`${NEW_WORKER_LINE}\n\nturn 2`);
    expect(await delivered(sessionId, 3, B)).toBe("turn 3");
  });

  test("still says it when the new worker's only earlier turn never reached its engine", async () => {
    const sessionId = await sessionWith(A, B);
    await turn(sessionId, 1, "completed", A);
    const unsent = await turn(sessionId, 2, "interrupted", B);
    await db
      .update(turns)
      .set({
        terminalReason: "interrupted_before_input",
        deliveryStartedAt: new Date(AT.getTime() + 1_000),
      })
      .where(eq(turns.id, unsent.id));

    expect(await delivered(sessionId, 3, B)).toBe(
      `${NEW_WORKER_LINE}\n\nturn 3`,
    );
  });

  test("neither the same worker's next input nor a new session's first says it", async () => {
    const same = await sessionWith(A);
    await turn(same, 1, "completed", A);
    expect(await delivered(same, 2)).toBe("turn 2");

    const fresh = await sessionWith(A);
    expect(await delivered(fresh, 1)).toBe("turn 1");
  });

  test("starts with one line naming the commands, and only what is shaped like a command name", async () => {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, "completed", A);
    await append(fenceOf(sessionId, A), [
      stopped(1, ["sleep", "npm run dev --token=abc", "node"]),
    ]);

    expect(await delivered(sessionId, 2)).toBe(
      `${stoppedBackgroundLine(["sleep", "node"])}\n\nturn 2`,
    );
  });

  test("leaves asking for it to be started to the new worker's line, said ahead of it", async () => {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, "completed", A);
    await append(fenceOf(sessionId, A), [stopped(1, ["npm"])]);

    const said = await delivered(sessionId, 2, B);

    expect(said).toBe(
      `${NEW_WORKER_LINE}\n\n${stoppedBackgroundLine(["npm"], true)}\n\nturn 2`,
    );
    expect(said).not.toContain("Start it again");
  });

  test("starts with the same line when the work was stopped to give the slot to a waiting person", async () => {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, "completed", A);
    await append(fenceOf(sessionId, A), [
      stopped(1, ["npm", "tsc"], "seat_handover"),
    ]);

    expect(await delivered(sessionId, 2)).toBe(
      `${stoppedBackgroundLine(["npm", "tsc"])}\n\nturn 2`,
    );
  });

  test.each([A, B])(
    "starts with the line, on worker %s, after a turn a person stopped with the work it left running",
    async (by) => {
      const sessionId = await sessionWith(A);
      await turn(sessionId, 1, "interrupted", A);
      await append(fenceOf(sessionId, A), [
        stopped(1, ["npm"], "turn_interrupted"),
      ]);

      expect(await delivered(sessionId, 2, by)).toBe(
        by === A
          ? `${stoppedBackgroundLine(["npm"])}\n\nturn 2`
          : `${NEW_WORKER_LINE}\n\n${stoppedBackgroundLine(["npm"], true)}\n\nturn 2`,
      );
    },
  );

  test("starts with the line where the worker went with the work and said nothing", async () => {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, "completed", A);
    const { attemptId } = fenceOf(sessionId, A);
    await db
      .update(sessions)
      .set({
        executionId: `exec-${attemptId}`,
        checkpointPendingReason: "background_writer",
        checkpointPendingAttemptId: attemptId,
      })
      .where(eq(sessions.id, sessionId));
    await append(fenceOf(sessionId, A), [engineEvent(1, "still at it")]);
    await work().confirmExecutionGoneAtomic({
      executionId: `exec-${attemptId}`,
      now: AT,
    });

    expect(await delivered(sessionId, 2, B)).toBe(
      `${NEW_WORKER_LINE}\n\n${stoppedBackgroundLine([], true)}\n\nturn 2`,
    );
  });

  test("is the turn's own input when nothing was stopped, or when a turn has run since", async () => {
    const plain = await sessionWith(A);
    await turn(plain, 1, "completed", A);
    expect(await delivered(plain, 2)).toBe("turn 2");

    const since = await sessionWith(A);
    await turn(since, 1, "completed", A);
    await append(fenceOf(since, A), [stopped(1, ["sleep"])]);
    await turn(since, 2, "completed", B);
    expect(await delivered(since, 3)).toBe("turn 3");
  });

  test("finds the notice behind a long answer the engine gave to it", async () => {
    const sessionId = await sessionWith(A);
    await turn(sessionId, 1, "completed", A);
    await append(fenceOf(sessionId, A), [
      stopped(1, ["sleep"]),
      ...Array.from({ length: 201 }, (_, index) =>
        engineEvent(index + 2, "still answering"),
      ),
    ]);

    expect(await delivered(sessionId, 2)).toBe(
      `${stoppedBackgroundLine(["sleep"])}\n\nturn 2`,
    );
  });

  test("keeps the line past a delivered turn an operator abandoned", async () => {
    const sessionId = await sessionWith(A, B);
    await turn(sessionId, 1, "completed", A);
    await append(fenceOf(sessionId, A), [stopped(1, ["sleep"])]);
    await turn(sessionId, 2, "cancelled", B);

    expect(await delivered(sessionId, 3)).toBe(
      `${stoppedBackgroundLine(["sleep"])}\n\nturn 3`,
    );
  });

  test("keeps the line past a cut-off turn, however much that turn wrote", async () => {
    const sessionId = await sessionWith(A, B);
    await turn(sessionId, 1, "completed", A);
    await append(fenceOf(sessionId, A), [stopped(1, ["sleep"])]);
    const cut = await turn(sessionId, 2, "failed", B);
    await db
      .update(turns)
      .set({ terminalReason: "emergency_stopped" })
      .where(eq(turns.id, cut.id));
    await db.insert(events).values(
      Array.from({ length: 201 }, (_, index) => ({
        sessionId,
        turnId: cut.id,
        attemptId: `${B}-${sessionId}`,
        sourceSequence: index + 1,
        type: "assistant",
        payload: {},
      })),
    );

    expect(await delivered(sessionId, 3)).toContain(
      `\n\n${stoppedBackgroundLine(["sleep"])}\n\n`,
    );
  });

  test.each([A, B])(
    "says the pause stopped it, whichever worker runs the turn after the resume (%s)",
    async (by) => {
      const sessionId = await sessionWith(A);
      await turn(sessionId, 1, "completed", A);
      await append(fenceOf(sessionId, A), [
        stopped(1, ["bun", "subagent"], "session_paused"),
      ]);

      const said = await delivered(sessionId, 2, by);
      expect(said).toBe(
        `${backgroundStoppedByPauseLine(["bun", "subagent"])}\n\n${by === B ? `${NEW_WORKER_LINE}\n\n` : ""}turn 2`,
      );
      expect(said).toContain("Do not start it again unless");
    },
  );

  test("says a person stopped it, by name and ahead of the new worker's line, however the worker told of it", async () => {
    const sessionId = await sessionWith(A);
    const ended = await turn(sessionId, 1, "completed", A);
    await append(fenceOf(sessionId, A), [stopped(1, ["npm"])]);
    const receiptId = crypto.randomUUID();
    await db.insert(schema.receipts).values({
      id: receiptId,
      ownerId: "owner",
      operation: "interrupt",
      targetRef: {},
      status: "succeeded",
      result: { turn_id: "1", terminal: "completed", no_op: false },
    });
    await db.insert(schema.controlIntents).values({
      id: crypto.randomUUID(),
      sessionId,
      kind: "interrupt",
      targetTurnId: ended.id,
      attemptId: `${A}-${sessionId}`,
      receiptId,
      issuedAt: new Date(AT.getTime() + 1_000),
    });

    expect(await delivered(sessionId, 2, B)).toBe(
      `${backgroundStoppedByPersonLine(["npm"])}\n\n${NEW_WORKER_LINE}\n\nturn 2`,
    );
  });

  for (const [status, reason] of [
    ["interrupted", "interrupted_before_input"],
    ["failed", "turn_timeout_before_input"],
  ] as const) {
    test(`keeps the line past a turn that ended ${reason}, which never reached the engine`, async () => {
      const sessionId = await sessionWith(A, B);
      await turn(sessionId, 1, "completed", A);
      await append(fenceOf(sessionId, A), [stopped(1, ["sleep"])]);
      const unsent = await turn(sessionId, 2, status, B);
      await db
        .update(turns)
        .set({ terminalReason: reason })
        .where(eq(turns.id, unsent.id));

      expect(await delivered(sessionId, 3)).toBe(
        `${stoppedBackgroundLine(["sleep"])}\n\nturn 3`,
      );
    });
  }
});
