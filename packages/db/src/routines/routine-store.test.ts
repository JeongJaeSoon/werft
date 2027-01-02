import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type RoutineLocalDate,
  type RoutineLocalTime,
  type RoutineSkipReason,
  type RoutineTimeZone,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  type ClaimedRoutine,
  callerFor,
  emptyPermissionPolicy,
  InvalidCursorError,
  type ListChange,
  type RoutineClaimDecision,
  type RoutineMoveResult,
  type RoutineRecord,
  type RoutineRight,
  type RoutineSave,
  type RoutineStore,
  RoutineTransitionRefusedError,
  SessionServiceError,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createSessionUnitOfWorkWithoutSurface,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { endSourceDeletedSession } from "../sessions/source-deletion.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import { packagesRepository } from "../testing/package-sessions.ts";
import {
  type RoutineWorld,
  RUN_READER,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { fixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import { answering, saidInTurn } from "../testing/turn-events.ts";
import { createPostgresRoutineStore } from "./routine-store.ts";
import { ROUTINE_SKIP_REASON_VALUES } from "./schema.ts";

const DAY = 24 * 60 * 60 * 1000;

const dueOf = (routine: RoutineRecord): number => {
  if (routine.nextRunAt === null) throw new Error("routine has no next run");
  return routine.nextRunAt;
};

const startDue = ({ routine }: ClaimedRoutine): RoutineClaimDecision => ({
  start: dueOf(routine),
  skipped: null,
  nextRunAt: dueOf(routine) + DAY,
});

const skipDue =
  (reason: RoutineSkipReason, count: number) =>
  ({ routine }: ClaimedRoutine): RoutineClaimDecision => ({
    start: null,
    skipped: { at: dueOf(routine), reason, count },
    nextRunAt: dueOf(routine) + DAY,
  });

/** "accepted", "refused" for a move off the state table, or the constraint that failed. */
async function outcome(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "accepted";
  } catch (error) {
    if (error instanceof RoutineTransitionRefusedError) return "refused";
    const text = [error, (error as { cause?: unknown }).cause]
      .map((e) => (e instanceof Error ? e.message : ""))
      .join(" ");
    return /constraint "([^"]+)"/.exec(text)?.[1] ?? text;
  }
}

describe("routine store", () => {
  let client: PGlite;
  let db: Database;
  let world: RoutineWorld;
  let store: RoutineStore;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await routineWorld(db);
    store = createPostgresRoutineStore(db);
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  const created = (overrides: Parameters<typeof routineInput>[1] = {}) =>
    store.create(routineInput(world, overrides));

  /** A console move under a managing team that did not change meanwhile. */
  const moved = async (...move: Parameters<RoutineStore["moveAudited"]>) => {
    const result = await store.moveAudited(...move);
    if (result === "team_changed") throw new Error("the team changed");
    return result;
  };

  const runCount = async (routineId: string) =>
    (
      await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM routine_runs WHERE routine_id = $1",
        [routineId],
      )
    ).rows[0]?.n;

  test("a routine goes in with no thread and no run token maximum, as a channel routine that is on", async () => {
    const routine = await created();
    expect({
      threadTs: routine.threadTs,
      runTokenMax: routine.runTokenMax,
      state: routine.state,
      pausedReason: routine.pausedReason,
      consecutiveMisses: routine.consecutiveMisses,
      deletedAt: routine.deletedAt,
    }).toEqual({
      threadTs: null,
      runTokenMax: null,
      state: "on",
      pausedReason: null,
      consecutiveMisses: 0,
      deletedAt: null,
    });
    expect(await store.find(world.workspaceId, routine.id)).toEqual(routine);
  });

  test("a look-around routine keeps its places as they went in; a task routine has none", async () => {
    const sources = [
      { id: crypto.randomUUID(), kind: "code", repositoryId: "repo-a" },
      { id: crypto.randomUUID(), kind: "connector", serverId: "s-1" },
      { id: crypto.randomUUID(), kind: "past_tasks" },
    ] as const;
    const watching = await created({
      kind: "look_around",
      sources: [...sources],
    });
    const task = await created();
    expect([watching.kind, watching.sources]).toEqual([
      "look_around",
      [...sources],
    ]);
    expect(await store.find(world.workspaceId, watching.id)).toEqual(watching);
    expect([task.kind, task.sources]).toEqual(["task", null]);
  });

  test("the kind check: a look-around routine has a list of places, empty while none is chosen, and no thread; a task routine has no list", async () => {
    const place = [{ id: crypto.randomUUID(), kind: "past_tasks" as const }];
    expect([
      await outcome(created({ kind: "look_around", sources: place })),
      await outcome(created({ kind: "look_around", sources: [] })),
      await outcome(created({ kind: "look_around", sources: null })),
      await outcome(
        created({ kind: "look_around", sources: {} as typeof place }),
      ),
      await outcome(
        created({
          kind: "look_around",
          sources: place,
          threadTs: "1700000000.000100",
        }),
      ),
      await outcome(created({ kind: "task", sources: place })),
      await outcome(created({ kind: "other" as "task" })),
    ]).toEqual([
      "accepted",
      "accepted",
      "routines_kind_check",
      "routines_kind_check",
      "routines_kind_check",
      "routines_kind_check",
      "routines_kind_check",
    ]);
  });

  test("a row written without a kind, as the release before it writes one, is a task routine", async () => {
    const before = routineInput(world);
    await client.query(
      `INSERT INTO routines (id, workspace_id, agent_id, name, instructions,
        schedule, time_zone, installation_id, channel_id, state)
      VALUES ($1, $2, $3, 'r', 'i', '{"kind":"daily","time":"09:00"}',
        'UTC', $4, 'C1', 'on')`,
      [before.id, world.workspaceId, world.agentId, world.installationId],
    );
    const read = await store.find(world.workspaceId, before.id);
    expect([read?.kind, read?.sources]).toEqual(["task", null]);
  });

  test("a run token maximum of 0 or below is refused; 1 goes in", async () => {
    expect(
      await Promise.all(
        [0, -1, -5_000_000, 1].map((runTokenMax) =>
          outcome(created({ runTokenMax })),
        ),
      ),
    ).toEqual([
      "routines_run_token_max_check",
      "routines_run_token_max_check",
      "routines_run_token_max_check",
      "accepted",
    ]);
  });

  test("bigint columns hold values past 32 bits, read as text", async () => {
    const routine = await created({
      threadTs: "1700000000.000100",
      runTokenMax: 3_000_000_000,
    });
    const claim = await store.claim(startDue);
    if (claim?.run == null) throw new Error("no run");
    await store.attachRunSession(claim.run.id, {
      sessionId: world.sessionId,
      sessionTokensAtStart: 12_000_000_000,
      turnSequence: 4,
      noticeTs: "1700000000.000200",
    });
    const read = await client.query<{ max: string; start: string }>(
      `SELECT r.run_token_max::text AS max,
         u.session_tokens_at_start::text AS start
       FROM routines r JOIN routine_runs u ON u.routine_id = r.id
       WHERE r.id = $1`,
      [routine.id],
    );
    expect(read.rows).toEqual([{ max: "3000000000", start: "12000000000" }]);
    expect((await store.runs(routine.id))[0]?.sessionTokensAtStart).toBe(
      12_000_000_000,
    );
  });

  test("a thread routine's two runs can name the same session", async () => {
    const routine = await created({ threadTs: "1700000000.000100" });
    const session = {
      sessionId: world.sessionId,
      sessionTokensAtStart: 0,
      turnSequence: 2,
      noticeTs: null,
    };
    const first = await store.claim(startDue);
    if (first?.run == null) throw new Error("no first run");
    await store.attachRunSession(first.run.id, session);
    await store.finishRun(first.run.id, "ended");
    await client.query(
      "UPDATE routines SET next_run_at = now() - interval '1 minute' WHERE id = $1",
      [routine.id],
    );
    const second = await store.claim(startDue);
    if (second?.run == null) throw new Error("no second run");
    const attached = await store.attachRunSession(second.run.id, {
      ...session,
      sessionTokensAtStart: 900,
      turnSequence: 5,
    });
    expect(attached.sessionId).toBe(world.sessionId);
    expect((await store.runs(routine.id)).map((run) => run.sessionId)).toEqual([
      world.sessionId,
      world.sessionId,
    ]);
  });

  test("claim opens the due run and moves the next run time; nothing is due after", async () => {
    const routine = await created();
    const due = dueOf(routine);
    const claim = await store.claim(startDue);
    expect(claim?.run).toMatchObject({
      routineId: routine.id,
      scheduledAt: due,
      state: "open",
      reason: null,
      missedCount: 0,
      endedAt: null,
    });
    expect(claim?.routine.nextRunAt).toBe(due + DAY);
    expect(await store.claim(startDue)).toBeNull();
    expect(await runCount(routine.id)).toBe(1);
  });

  test("claim takes neither a paused nor a deleted routine, nor one not yet due", async () => {
    const paused = await created();
    await store.pause(paused.id, "person");
    const deleted = await created();
    await store.remove(deleted.id);
    await created({ nextRunAt: Date.now() + DAY });
    await created({ nextRunAt: null });
    expect(await store.claim(startDue)).toBeNull();
  });

  test("a scheduled time gets one row however often it is claimed", async () => {
    const routine = await created();
    const due = dueOf(routine);
    const first = await store.claim(startDue);
    if (first?.run == null) throw new Error("no run");
    await store.finishRun(first.run.id, "ended");
    const back = () =>
      client.query(
        "UPDATE routines SET next_run_at = to_timestamp($2::float8 / 1000) WHERE id = $1",
        [routine.id, due],
      );
    await back();
    const again = await store.claim(startDue);
    await back();
    const skippedAgain = await store.claim(skipDue("previous_run_open", 1));
    expect([again?.run, skippedAgain?.run]).toEqual([null, null]);
    expect(skippedAgain?.routine.consecutiveMisses).toBe(0);
    expect(await runCount(routine.id)).toBe(1);
  });

  test("a routine has one open run at most", async () => {
    const routine = await created();
    await store.claim(startDue);
    await client.query(
      "UPDATE routines SET next_run_at = now() - interval '1 minute' WHERE id = $1",
      [routine.id],
    );
    expect(await outcome(store.claim(startDue))).toBe("routine_runs_open_uniq");
    expect(await runCount(routine.id)).toBe(1);
  });

  test("a skip is recorded ended with its reason; only server_down keeps a missed count", async () => {
    const down = await created();
    const downClaim = await store.claim(skipDue("server_down", 3));
    const open = await created();
    const openClaim = await store.claim(skipDue("previous_run_open", 1));
    expect([downClaim?.run, openClaim?.run]).toMatchObject([
      { state: "skipped", reason: "server_down", missedCount: 3 },
      { state: "skipped", reason: "previous_run_open", missedCount: 0 },
    ]);
    expect(
      [downClaim?.run?.endedAt, openClaim?.run?.endedAt].every(
        (at) => typeof at === "number",
      ),
    ).toBe(true);
    expect([
      downClaim?.routine.consecutiveMisses,
      openClaim?.routine.consecutiveMisses,
    ]).toEqual([0, 1]);
    expect([downClaim?.routine.id, openClaim?.routine.id]).toEqual([
      down.id,
      open.id,
    ]);
  });

  test("a skip for each reason found before a run opens is recorded with that reason, and one for a reason not listed is refused", async () => {
    const reasons = [
      "agent_stopped",
      "no_agent_admin",
      "place_unreachable",
      "thread_work_stopped",
      "budget_refused",
      "membership_unconfirmed",
      "channel_shared",
      "sharing_unconfirmed",
      "unchanged",
      "source_unreadable",
      "awaited_input",
    ] as const;
    const recorded: unknown[] = [];
    for (const reason of reasons) {
      await created();
      const claim = await store.claim(skipDue(reason, 1));
      recorded.push([claim?.run?.state, claim?.run?.reason]);
      expect(claim?.run?.missedCount).toBe(0);
    }
    expect(recorded).toEqual(reasons.map((reason) => ["skipped", reason]));
    await created();
    expect(
      await outcome(store.claim(skipDue("a_later_reason" as never, 1))),
    ).toBe("routine_runs_reason_check");
  });

  test("the run rows refuse a missed count that does not fit its reason", async () => {
    const routine = await created();
    const insert = (state: string, reason: string | null, missed: number) =>
      outcome(
        client.query(
          `INSERT INTO routine_runs (id, routine_id, scheduled_at, state,
             reason, missed_count, ended_at)
           VALUES (gen_random_uuid(), $1, now() - random() * interval '1 day',
             $2, $3, $4, now())`,
          [routine.id, state, reason, missed],
        ),
      );
    expect([
      await insert("skipped", "server_down", 0),
      await insert("skipped", "previous_run_open", 2),
      await insert("ended", null, 1),
      await insert("skipped", null, 0),
      await insert("ended", "failed", 0),
      await insert("skipped", "server_down", 2),
    ]).toEqual([
      "routine_runs_missed_check",
      "routine_runs_missed_check",
      "routine_runs_missed_check",
      "routine_runs_reason_check",
      "routine_runs_reason_check",
      "accepted",
    ]);
  });

  test("the reason check holds exactly the contracts' skip reasons and the ones named as still to come", async () => {
    // Every RoutineSkipReason is listed: a new one fails typecheck here. The
    // one left out is stored as `sharing_unconfirmed`.
    const listed: [
      Exclude<
        RoutineSkipReason,
        (typeof ROUTINE_SKIP_REASON_VALUES)[number] | "channel_guests"
      >,
    ] extends [never]
      ? true
      : false = true;
    expect(listed).toBe(true);
    const def = (
      await client.query<{ def: string }>(
        "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'routine_runs_reason_check'",
      )
    ).rows[0]?.def;
    const list = /reason = ANY \(ARRAY\[([^\]]*)\]/.exec(def ?? "")?.[1] ?? "";
    const allowed = [...list.matchAll(/'([a-z_]+)'::text/g)].map(
      (m) => m[1] ?? "",
    );
    expect(allowed).toEqual([...ROUTINE_SKIP_REASON_VALUES].sort());
  });

  test("each routine move on the state table goes through", async () => {
    const routine = await created();
    await client.query(
      "UPDATE routines SET consecutive_misses = 2 WHERE id = $1",
      [routine.id],
    );
    const paused = await store.pause(routine.id, "misses");
    const next = Date.now() + DAY;
    const resumed = await store.resume(routine.id, next, true);
    const pausedAgain = await store.pause(routine.id, "person");
    const deletedFromPaused = await store.remove(routine.id);
    const deletedFromOn = await store.remove((await created()).id);
    expect([
      [paused.state, paused.pausedReason, paused.consecutiveMisses],
      [resumed.state, resumed.pausedReason, resumed.consecutiveMisses],
      [pausedAgain.state, pausedAgain.pausedReason],
      [deletedFromPaused.state, deletedFromPaused.pausedReason],
      [deletedFromOn.state, deletedFromOn.pausedReason],
    ]).toEqual([
      ["paused", "misses", 2],
      ["on", null, 0],
      ["paused", "person"],
      ["deleted", null],
      ["deleted", null],
    ]);
    expect(resumed.nextRunAt).toBe(next);
    expect(typeof deletedFromOn.deletedAt).toBe("number");
  });

  test("each routine move off the state table is refused and changes nothing", async () => {
    const on = await created();
    const paused = await created();
    await store.pause(paused.id, "person");
    const deleted = await created();
    await store.remove(deleted.id);
    const before = await client.query("SELECT * FROM routines ORDER BY id");
    expect([
      await outcome(store.resume(on.id, null, true)),
      await outcome(store.pause(paused.id, "misses")),
      await outcome(store.resume(deleted.id, null, true)),
      await outcome(store.pause(deleted.id, "person")),
      await outcome(store.remove(deleted.id)),
      await outcome(store.pause(crypto.randomUUID(), "person")),
    ]).toEqual(Array(6).fill("refused"));
    expect(
      (await client.query("SELECT * FROM routines ORDER BY id")).rows,
    ).toEqual(before.rows);
  });

  test.each([
    ["awaited_input", 1],
    ["budget_refused", 0],
  ] as const)(
    "an open run ends, clearing the misses in a row, or fails for its reason, %s adding %i",
    async (reason, added) => {
      const ending = await created();
      await client.query(
        "UPDATE routines SET consecutive_misses = 2 WHERE id = $1",
        [ending.id],
      );
      const endClaim = await store.claim(startDue);
      const failing = await created();
      const failClaim = await store.claim(startDue);
      if (endClaim?.run == null || failClaim?.run == null) {
        throw new Error("no runs");
      }
      const ended = await store.finishRun(endClaim.run.id, "ended");
      const failed = await store.finishRun(failClaim.run.id, "failed", reason);
      expect([ended.run.state, failed.run.state]).toEqual(["ended", "failed"]);
      expect([ended.run.reason, failed.run.reason]).toEqual([null, reason]);
      expect((await store.runs(failing.id)).map((r) => r.reason)).toEqual([
        reason,
      ]);
      expect([typeof ended.run.endedAt, typeof failed.run.endedAt]).toEqual([
        "number",
        "number",
      ]);
      expect([ended.stopped, failed.stopped]).toEqual([null, null]);
      expect([
        (await store.find(world.workspaceId, ending.id))?.consecutiveMisses,
        (await store.find(world.workspaceId, failing.id))?.consecutiveMisses,
      ]).toEqual([0, added]);
    },
  );

  const withMisses = async (misses: number) => {
    const routine = await created();
    await client.query(
      "UPDATE routines SET consecutive_misses = $2 WHERE id = $1",
      [routine.id, misses],
    );
    return routine;
  };
  const stateOf = async (routineId: string) => {
    const routine = await store.find(world.workspaceId, routineId);
    return [
      routine?.state,
      routine?.pausedReason,
      routine?.consecutiveMisses,
    ] as const;
  };

  test("a run that fails as the third miss in a row pauses the routine for misses in the same write; at the second it stays on", async () => {
    const second = await withMisses(1);
    const secondClaim = await store.claim(startDue);
    const third = await withMisses(2);
    const thirdClaim = await store.claim(startDue);
    if (secondClaim?.run == null || thirdClaim?.run == null) {
      throw new Error("no runs");
    }
    const atSecond = await store.finishRun(
      secondClaim.run.id,
      "failed",
      "failed",
    );
    const atThird = await store.finishRun(
      thirdClaim.run.id,
      "failed",
      "failed",
    );
    expect(atSecond.stopped).toBeNull();
    expect(atThird.stopped).toMatchObject({
      id: third.id,
      state: "paused",
      pausedReason: "misses",
      consecutiveMisses: 3,
    });
    expect([await stateOf(second.id), await stateOf(third.id)]).toEqual([
      ["on", null, 2],
      ["paused", "misses", 3],
    ]);
  });

  test("a skip that counts, as the third miss in a row, pauses the routine for misses as it is claimed; at the second it stays on", async () => {
    const second = await withMisses(1);
    const atSecond = await store.claim(skipDue("thread_work_stopped", 1));
    const third = await withMisses(2);
    const atThird = await store.claim(skipDue("thread_work_stopped", 1));
    expect([atSecond?.stopped, atThird?.stopped]).toEqual([false, true]);
    expect(atThird?.routine).toMatchObject({
      id: third.id,
      state: "paused",
      pausedReason: "misses",
      consecutiveMisses: 3,
    });
    expect([await stateOf(second.id), await stateOf(third.id)]).toEqual([
      ["on", null, 2],
      ["paused", "misses", 3],
    ]);
    // Paused, it is due no more.
    await client.query(
      "UPDATE routines SET next_run_at = now() - interval '1 minute' WHERE id = $1",
      [third.id],
    );
    expect(await store.claim(startDue, { routineId: third.id })).toBeNull();
  });

  /** A routine as a release that did not ask for its maker left it. */
  const unasked = async () => {
    const { id } = await created();
    await client.query(
      "UPDATE routines SET maker_checked = false WHERE id = $1",
      [id],
    );
    return id;
  };
  const makerChecked = async (id: string) =>
    (await store.find(world.workspaceId, id))?.makerChecked;

  test("a routine made or turned on now counts as asked for its maker", async () => {
    expect((await created()).makerChecked).toBe(true);
    const id = await unasked();
    await store.pause(id, "person");
    expect(await makerChecked(id)).toBe(false);
    await store.resume(id, Date.now() + DAY, false);
    expect(await makerChecked(id)).toBe(false);
    await store.pause(id, "person");
    await store.resume(id, Date.now() + DAY, true);
    expect(await makerChecked(id)).toBe(true);
    await store.pause(id, "person");
    await store.resume(id, Date.now() + DAY, false);
    expect(await makerChecked(id)).toBe(true);
  });

  test("a console turn-on counts the maker as asked only when the channel was", async () => {
    const id = await unasked();
    for (const asked of [false, true]) {
      await store.pause(id, "person");
      await store.moveAudited(
        world.workspaceId,
        id,
        {
          to: "on",
          nextRunAt: Date.now() + DAY,
          makerChecked: asked,
          teamChangedAt: null,
        },
        audit(),
      );
      expect(await makerChecked(id)).toBe(asked);
    }
  });

  test("a claim marks a maker found there, and pauses for misses on the first time of one not seen", async () => {
    const seen = await unasked();
    const there = await store.claim(
      (claimed) => ({ ...startDue(claimed), maker: "in" }),
      { routineId: seen },
    );
    expect([there?.stopped, there?.routine.makerChecked]).toEqual([
      false,
      true,
    ]);

    const gone = await unasked();
    const stopped = await store.claim(
      (claimed) => ({
        ...skipDue("place_unreachable", 1)(claimed),
        maker: "unseen",
      }),
      { routineId: gone },
    );
    expect(stopped?.stopped).toBe(true);
    expect(stopped?.routine).toMatchObject({
      state: "paused",
      pausedReason: "misses",
      consecutiveMisses: 1,
      makerChecked: false,
    });
  });

  test("a one-time routine whose maker is not seen is ended, and the claim says it stopped", async () => {
    const once = await created({
      schedule: {
        kind: "once",
        date: "2026-12-01" as RoutineLocalDate,
        time: "09:00" as RoutineLocalTime,
      },
    });
    await client.query(
      "UPDATE routines SET maker_checked = false WHERE id = $1",
      [once.id],
    );
    const claim = await store.claim(
      (claimed) => ({
        ...skipDue("place_unreachable", 1)(claimed),
        nextRunAt: null,
        maker: "unseen",
      }),
      { routineId: once.id },
    );
    expect([
      claim?.stopped,
      claim?.routine.state,
      claim?.routine.pausedReason,
    ]).toEqual([true, "ended", null]);
  });

  test("with three misses in a row already on an on routine: a time the server or the budget let pass keeps it on and the count as it is, a stopped thread's pauses it, a run that ends clears it", async () => {
    const down = await withMisses(3);
    const downClaim = await store.claim(skipDue("server_down", 2));
    const unpaid = await withMisses(3);
    const unpaidClaim = await store.claim(skipDue("budget_refused", 1));
    const refused = await withMisses(3);
    const refusedClaim = await store.claim(skipDue("thread_work_stopped", 1));
    const ending = await withMisses(3);
    const endClaim = await store.claim(startDue);
    if (endClaim?.run == null) throw new Error("no run");
    const ended = await store.finishRun(endClaim.run.id, "ended");
    expect([
      downClaim?.stopped,
      unpaidClaim?.stopped,
      refusedClaim?.stopped,
      ended.stopped,
    ]).toEqual([false, false, true, null]);
    expect([
      await stateOf(down.id),
      await stateOf(unpaid.id),
      await stateOf(refused.id),
      await stateOf(ending.id),
    ]).toEqual([
      ["on", null, 3],
      ["on", null, 3],
      ["paused", "misses", 4],
      ["on", null, 0],
    ]);
  });

  test("a run that fails as a third miss on a routine a person paused since adds the miss and leaves it paused by that person", async () => {
    const routine = await withMisses(2);
    const claim = await store.claim(startDue);
    if (claim?.run == null) throw new Error("no run");
    await store.pause(routine.id, "person");
    const failed = await store.finishRun(claim.run.id, "failed", "failed");
    expect(failed.stopped).toBeNull();
    expect(await stateOf(routine.id)).toEqual(["paused", "person", 3]);
  });

  test.each([
    ["server_down", 1],
    ["sharing_unconfirmed", 0],
    ["membership_unconfirmed", 0],
  ] as const)(
    "an open run skipped as %s counts %i down times, and the misses in a row stay",
    async (reason, missedCount) => {
      const routine = await created();
      await client.query(
        "UPDATE routines SET consecutive_misses = 2 WHERE id = $1",
        [routine.id],
      );
      const claim = await store.claim(startDue);
      if (claim?.run == null) throw new Error("no run");
      const skipped = await store.skipRun(claim.run.id, reason);
      expect(skipped).toMatchObject({
        state: "skipped",
        reason,
        missedCount,
        sessionId: null,
      });
      expect(typeof skipped.endedAt).toBe("number");
      expect(
        (await store.find(world.workspaceId, routine.id))?.consecutiveMisses,
      ).toBe(2);
      expect(await outcome(store.skipRun(claim.run.id, reason))).toBe(
        "refused",
      );
    },
  );

  test("a one-time routine stays on while its run is open and is ended once it is over, however it went", async () => {
    const once = () =>
      created({
        schedule: {
          kind: "once",
          date: "2026-12-01" as RoutineLocalDate,
          time: "09:00" as RoutineLocalTime,
        },
      });
    const startOnly = (claimed: ClaimedRoutine) => ({
      ...startDue(claimed),
      nextRunAt: null,
    });
    const open = async () => {
      const routine = await once();
      const claim = await store.claim(startOnly, { routineId: routine.id });
      if (claim?.run == null) throw new Error("no run");
      expect(claim.routine.state).toBe("on");
      return { id: routine.id, runId: claim.run.id };
    };
    const stateOf = async (id: string) => {
      const read = await store.find(world.workspaceId, id);
      return [read?.state, read?.pausedReason];
    };

    const ran = await open();
    await store.finishRun(ran.runId, "ended");
    const failed = await open();
    await store.finishRun(failed.runId, "failed", "failed");
    const down = await open();
    await store.skipRun(down.runId, "server_down");
    const stopped = await open();
    await store.pause(stopped.id, "person");
    await store.finishRun(stopped.runId, "ended");
    const blocked = await once();
    const claim = await store.claim(
      (claimed) => ({
        ...skipDue("place_unreachable", 1)(claimed),
        nextRunAt: null,
      }),
      { routineId: blocked.id },
    );
    expect([claim?.routine.state, claim?.stopped]).toEqual(["ended", false]);
    const deleted = await open();
    await store.remove(deleted.id);
    await store.finishRun(deleted.runId, "ended");

    expect(
      await Promise.all(
        [ran, failed, down, stopped, blocked, deleted].map(({ id }) =>
          stateOf(id),
        ),
      ),
    ).toEqual([...Array(5).fill(["ended", null]), ["deleted", null]]);
    expect([
      await outcome(store.resume(ran.id, Date.now() + DAY, true)),
      await outcome(store.pause(ran.id, "person")),
      await outcome(store.remove(ran.id)),
    ]).toEqual(["refused", "refused", "accepted"]);
  });

  test("a person's pause of an ended routine changes nothing and writes no receipt", async () => {
    const routine = await created({
      schedule: {
        kind: "once",
        date: "2026-12-01" as RoutineLocalDate,
        time: "09:00" as RoutineLocalTime,
      },
    });
    const claim = await store.claim(
      (claimed) => ({ ...startDue(claimed), nextRunAt: null }),
      { routineId: routine.id },
    );
    if (claim?.run == null) throw new Error("no run");
    await store.finishRun(claim.run.id, "ended");

    const stopped = await moved(
      world.workspaceId,
      routine.id,
      { to: "paused" },
      audit(),
    );
    expect([stopped?.routine.state, stopped?.receiptId]).toEqual([
      "ended",
      null,
    ]);

    const deleted = await moved(
      world.workspaceId,
      routine.id,
      { to: "deleted" },
      audit(),
    );
    expect([deleted?.routine.state, typeof deleted?.receiptId]).toEqual([
      "deleted",
      "string",
    ]);
  });

  test("find answers only inside the routine's own workspace", async () => {
    const routine = await created();
    expect([
      (await store.find(world.workspaceId, routine.id))?.id,
      await store.find(crypto.randomUUID(), routine.id),
    ]).toEqual([routine.id, null]);
  });

  test("claim reports a previous run open only while a run of the routine is open", async () => {
    const routine = await created();
    const seen: boolean[] = [];
    const record =
      (decide: (c: ClaimedRoutine) => RoutineClaimDecision) =>
      (claimed: ClaimedRoutine) => {
        seen.push(claimed.previousRunOpen);
        return decide(claimed);
      };
    const due = (minutes: number) =>
      client.query(
        "UPDATE routines SET next_run_at = now() - make_interval(mins => $2) WHERE id = $1",
        [routine.id, minutes],
      );
    const first = await store.claim(record(startDue));
    if (first?.run == null) throw new Error("no run");
    await due(2);
    await store.claim(record(skipDue("previous_run_open", 1)));
    await store.finishRun(first.run.id, "ended");
    await due(3);
    await store.claim(record(skipDue("server_down", 1)));
    // The last claim sees an ended run and a skipped one, and neither is open.
    expect(seen).toEqual([false, true, false]);
  });

  test("runs lists the newest scheduled time first", async () => {
    const routine = await created();
    const older = await store.claim(startDue);
    if (older?.run == null) throw new Error("no older run");
    await store.finishRun(older.run.id, "ended");
    await client.query(
      "UPDATE routines SET next_run_at = now() - interval '30 seconds' WHERE id = $1",
      [routine.id],
    );
    const newer = await store.claim(startDue);
    if (newer?.run == null) throw new Error("no newer run");
    expect(newer.run.scheduledAt).toBeGreaterThan(older.run.scheduledAt);
    expect((await store.runs(routine.id)).map((run) => run.id)).toEqual([
      newer.run.id,
      older.run.id,
    ]);
  });

  test("each run move off the state table is refused and changes nothing", async () => {
    const runOf = async (
      decide: (c: ClaimedRoutine) => RoutineClaimDecision,
    ) => {
      await created();
      const claim = await store.claim(decide);
      if (claim?.run == null) throw new Error("no run");
      return claim.run.id;
    };
    const ended = await runOf(startDue);
    await store.finishRun(ended, "ended");
    const failed = await runOf(startDue);
    await store.finishRun(failed, "failed", "failed");
    const skipped = await runOf(skipDue("server_down", 2));
    const before = await client.query("SELECT * FROM routine_runs ORDER BY id");
    const misses = await client.query(
      "SELECT id, consecutive_misses FROM routines ORDER BY id",
    );
    const session = {
      sessionId: world.sessionId,
      sessionTokensAtStart: 0,
      turnSequence: null,
      noticeTs: null,
    };
    expect([
      await outcome(store.finishRun(ended, "ended")),
      await outcome(store.finishRun(ended, "failed", "failed")),
      await outcome(store.finishRun(failed, "ended")),
      await outcome(store.finishRun(failed, "failed", "failed")),
      await outcome(store.finishRun(skipped, "ended")),
      await outcome(store.finishRun(skipped, "failed", "failed")),
      await outcome(store.attachRunSession(ended, session)),
      await outcome(store.attachRunSession(skipped, session)),
      await outcome(store.skipRun(ended, "server_down")),
      await outcome(store.skipRun(failed, "server_down")),
      await outcome(store.skipRun(skipped, "server_down")),
    ]).toEqual(Array(11).fill("refused"));
    expect(
      (await client.query("SELECT * FROM routine_runs ORDER BY id")).rows,
    ).toEqual(before.rows);
    expect(
      (
        await client.query(
          "SELECT id, consecutive_misses FROM routines ORDER BY id",
        )
      ).rows,
    ).toEqual(misses.rows);
  });

  const setTokens = (tokens: number) =>
    client.query("UPDATE sessions SET provider_tokens = $2 WHERE id = $1", [
      world.sessionId,
      tokens,
    ]);

  const openRun = async (sessionTokensAtStart: number | null) => {
    await created();
    const claim = await store.claim(startDue);
    if (claim?.run == null) throw new Error("no run");
    if (sessionTokensAtStart !== null) {
      await store.attachRunSession(claim.run.id, {
        sessionId: world.sessionId,
        sessionTokensAtStart,
        turnSequence: 1,
        noticeTs: null,
      });
    }
    return claim.run;
  };

  test("a run ending keeps its session's tokens then; one with no session keeps none", async () => {
    await setTokens(1_500);
    const withSession = await openRun(1_000);
    const without = await openRun(null);
    const { run: ended } = await store.finishRun(withSession.id, "ended");
    const { run: failed } = await store.finishRun(
      without.id,
      "failed",
      "failed",
    );
    await setTokens(9_000);
    expect([ended.sessionTokensAtEnd, failed.sessionTokensAtEnd]).toEqual([
      1_500,
      null,
    ]);
    expect(
      (await store.runs(ended.routineId)).map((r) => r.sessionTokensAtEnd),
    ).toEqual([1_500]);
  });

  test("a run page reads the session's tokens now for an open run only", async () => {
    await setTokens(4_000);
    const open = await openRun(1_000);
    const ended = await openRun(2_000);
    await store.finishRun(ended.id, "ended");
    await setTokens(7_000);
    const page = async (routineId: string) =>
      (
        await store.runPage(routineId, { viewer: RUN_READER, size: 10 })
      ).runs.map((r) => [
        r.state,
        r.sessionTokensAtStart,
        r.sessionTokensAtEnd,
        r.sessionTokensNow,
      ]);
    expect([await page(open.routineId), await page(ended.routineId)]).toEqual([
      [["open", 1_000, null, 7_000]],
      [["ended", 2_000, 4_000, null]],
    ]);
  });

  test("a run page says an open run is paused for its tokens only while its session is paused or pausing for heavy token use", async () => {
    const open = await openRun(1_000);
    const ended = await openRun(1_000);
    await store.finishRun(ended.id, "ended");
    const paused = () =>
      Promise.all(
        [open, ended].map(
          async ({ routineId }) =>
            (await store.runPage(routineId, { viewer: RUN_READER, size: 10 }))
              .runs[0]?.pausedForTokens,
        ),
      );
    const pauseAs = (admission: string, reason: string | null) =>
      client.query(
        "UPDATE sessions SET admission_state = $2, pause_reason = $3 WHERE id = $1",
        [world.sessionId, admission, reason],
      );
    expect(await paused()).toEqual([false, false]);
    await pauseAs("pausing", "heavy_token_use");
    expect(await paused()).toEqual([true, false]);
    await pauseAs("paused", "heavy_token_use");
    expect(await paused()).toEqual([true, false]);
    await pauseAs("paused", "awaiting_input");
    expect(await paused()).toEqual([false, false]);
    await pauseAs("paused", null);
    expect(await paused()).toEqual([false, false]);
  });

  const pauseSession = (admission: string, reason: string | null) =>
    client.query(
      "UPDATE sessions SET admission_state = $2, pause_reason = $3 WHERE id = $1",
      [world.sessionId, admission, reason],
    );

  /** The session's first turn is `kind`'s (a routine's by its id), and it left a request no one answered. */
  const askedAs = async (kind: "routine" | "user", requesterId: string) => {
    await client.query(
      "UPDATE turns SET requester_kind = $2, requester_id = $3 WHERE session_id = $1 AND sequence = 1",
      [world.sessionId, kind, requesterId],
    );
    await client.query(
      `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
         kind, payload, input_hash, expires_at)
       SELECT $2, $1, t.id, $3, 'permission',
         '{"kind":"permission","tool":"Bash","input":{}}'::jsonb, $4,
         now() + interval '1 hour'
       FROM turns t WHERE t.session_id = $1 AND t.sequence = 1`,
      [
        world.sessionId,
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
      ],
    );
  };

  test("a run page says an open run is paused for input only while its session is paused or pausing on a request no one answered", async () => {
    const open = await openRun(1_000);
    const ended = await openRun(1_000);
    await store.finishRun(ended.id, "ended");
    const paused = () =>
      Promise.all(
        [open, ended].map(
          async ({ routineId }) =>
            (await store.runPage(routineId, { viewer: RUN_READER, size: 10 }))
              .runs[0]?.pausedForInput,
        ),
      );
    expect(await paused()).toEqual([false, false]);
    await askedAs("routine", open.routineId);
    await pauseSession("pausing", "awaiting_input");
    expect(await paused()).toEqual([true, false]);
    await pauseSession("paused", "awaiting_input");
    expect(await paused()).toEqual([true, false]);
    await pauseSession("paused", "heavy_token_use");
    expect(await paused()).toEqual([false, false]);
    await pauseSession("paused", null);
    expect(await paused()).toEqual([false, false]);
  });

  test("a run page does not say a run is paused for input when the request a person's turn made is what waits", async () => {
    const open = await openRun(1_000);
    await askedAs("user", crypto.randomUUID());
    await pauseSession("paused", "awaiting_input");
    const paused = async () =>
      (await store.runPage(open.routineId, { viewer: RUN_READER, size: 10 }))
        .runs[0]?.pausedForInput;
    expect(await paused()).toBe(false);
    // The same wait, once it is the routine's turn that asked.
    await client.query(
      "UPDATE turns SET requester_kind = 'routine', requester_id = $2 WHERE session_id = $1 AND sequence = 1",
      [world.sessionId, open.routineId],
    );
    expect(await paused()).toBe(true);
    // And once the request is answered, nothing waits.
    await client.query(
      "UPDATE pending_requests SET resolved_at = now() WHERE session_id = $1",
      [world.sessionId],
    );
    expect(await paused()).toBe(false);
  });

  test("a run page reads a follow-up turn's request as its root's: a person's does not count after a routine's turn, a routine's does after a person's word", async () => {
    const open = await openRun(1_000);
    const person = crypto.randomUUID();
    const asker = (kind: "routine" | "user") => ({
      requester_kind: kind,
      requester_id: kind === "user" ? person : open.routineId,
    });
    await db.insert(schema.turns).values({
      sessionId: world.sessionId,
      sequence: 2,
      message: "the push was approved",
      status: "queued",
      requesterKind: "agent",
      requesterId: world.agentId,
    });
    await client.query(
      `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
         kind, payload, input_hash, expires_at)
       SELECT $2, $1, t.id, $3, 'permission',
         '{"kind":"permission","tool":"Bash","input":{}}'::jsonb, $4,
         now() + interval '1 hour'
       FROM turns t WHERE t.session_id = $1 AND t.sequence = 2`,
      [
        world.sessionId,
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
      ],
    );
    await pauseSession("paused", "awaiting_input");
    const waiting = async (
      before: "routine" | "user",
      root: "routine" | "user",
    ) => {
      const first = asker(before);
      await client.query(
        "UPDATE turns SET requester_kind = $2, requester_id = $3 WHERE session_id = $1 AND sequence = 1",
        [world.sessionId, first.requester_kind, first.requester_id],
      );
      await client.query(
        "UPDATE turns SET requester_auth = $2::jsonb WHERE session_id = $1 AND sequence = 2",
        [
          world.sessionId,
          JSON.stringify({ method: "push_decision", root: asker(root) }),
        ],
      );
      return (
        await store.runPage(open.routineId, { viewer: RUN_READER, size: 10 })
      ).runs[0]?.pausedForInput;
    };
    expect(await waiting("routine", "user")).toBe(false);
    expect(await waiting("user", "routine")).toBe(true);
  });

  test("a run whose last turn answered and was not saved ends well, and its record says so, not a later run's", async () => {
    const open = await openRun(1_000);
    const turn = { sessionId: world.sessionId, sequence: 1 };
    const requester = {
      requesterKind: "routine",
      requesterId: open.routineId,
    } as const;
    await db
      .update(schema.turns)
      .set({
        ...requester,
        status: "failed",
        terminalReason: "worker_gone",
        attemptId: "attempt-1",
      })
      .where(eq(schema.turns.sessionId, world.sessionId));
    const turnsRead = async () =>
      (await store.openRuns(10)).find(({ run }) => run.id === open.id)?.turns;
    // One with no answer failed, as before.
    expect(await turnsRead()).toEqual(["failed"]);
    await saidInTurn(db, turn, answering("Four builds failed."));
    expect(await turnsRead()).toEqual(["completed"]);

    const page = async () =>
      (
        await store.runPage(open.routineId, { viewer: RUN_READER, size: 10 })
      ).runs.map((run) => [run.state, run.reason, run.answerNotSaved]);
    expect(await page()).toEqual([["open", null, false]]);
    await store.finishRun(open.id, "ended");
    expect(await page()).toEqual([["ended", null, true]]);
    // The session's next run answered well: that is not this one's.
    await db.insert(schema.turns).values({
      ...turn,
      ...requester,
      sequence: 2,
      message: "again",
      status: "completed",
    });
    expect(await page()).toEqual([["ended", null, false]]);
    const later = await openRun(1_000);
    await client.query(
      "UPDATE routine_runs SET turn_sequence = 2 WHERE id = $1",
      [later.id],
    );
    expect(await page()).toEqual([["ended", null, true]]);
  });

  test("a run page counts the calls refused with no one to ask in the run's own turns, not in a person's nor in another run's", async () => {
    const open = await openRun(1_000);
    const minutesAgo = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000);
    const asker = {
      routine: { requesterKind: "routine", requesterId: open.routineId },
      person: { requesterKind: "user", requesterId: crypto.randomUUID() },
      agent: { requesterKind: "agent", requesterId: world.agentId },
    } as const;
    const turn = (sequence: number, who: keyof typeof asker) => ({
      sessionId: world.sessionId,
      sequence,
      message: "work",
      status: "completed" as const,
      ...asker[who],
      startedAt: minutesAgo(100 - sequence * 10),
      endedAt: minutesAgo(95 - sequence * 10),
    });
    await db
      .update(schema.turns)
      .set(turn(1, "routine"))
      .where(eq(schema.turns.sessionId, world.sessionId));
    await db
      .insert(schema.turns)
      .values([turn(2, "agent"), turn(3, "person"), turn(4, "agent")]);
    await db.insert(schema.noApproverNotices).values(
      // Two in the run, one in its own later turn, then a person's.
      [89, 88, 78, 68, 58].map((minutes) => ({
        sessionId: world.sessionId,
        requestId: crypto.randomUUID(),
        notedAt: minutesAgo(minutes),
      })),
    );
    const counted = async (routineId: string) =>
      (
        await store.runPage(routineId, { viewer: RUN_READER, size: 10 })
      ).runs.map((run) => run.unansweredCalls);
    expect(await counted(open.routineId)).toEqual([3]);
    const later = await openRun(1_000);
    await client.query(
      "UPDATE routine_runs SET turn_sequence = 2 WHERE id = $1",
      [later.id],
    );
    expect(await counted(open.routineId)).toEqual([2]);
  });

  test("a run skipped behind a run whose session waits for input keeps saying so after the answer; a skip behind a running session, or for another reason, does not", async () => {
    const routine = await created();
    const first = await store.claim(startDue);
    if (first?.run == null) throw new Error("no run");
    await store.attachRunSession(first.run.id, {
      sessionId: world.sessionId,
      sessionTokensAtStart: 0,
      turnSequence: 1,
      noticeTs: null,
    });
    const skipAt = async (
      minutes: number,
      reason: RoutineSkipReason,
    ): Promise<string> => {
      await client.query(
        "UPDATE routines SET next_run_at = now() - make_interval(mins => $2) WHERE id = $1",
        [routine.id, minutes],
      );
      const claim = await store.claim(skipDue(reason, 1));
      if (claim?.run == null) throw new Error("no run");
      return claim.run.id;
    };
    const behindRunning = await skipAt(2, "previous_run_open");
    await askedAs("routine", routine.id);
    await pauseSession("paused", "awaiting_input");
    const behindInput = await skipAt(3, "previous_run_open");
    const downWhilePaused = await skipAt(4, "server_down");
    await pauseSession("paused", null);
    const page = await store.runPage(routine.id, {
      viewer: RUN_READER,
      size: 10,
    });
    const waiting = (id: string) =>
      page.runs.find((run) => run.id === id)?.pausedForInput;
    expect({
      behindRunning: waiting(behindRunning),
      behindInput: waiting(behindInput),
      downWhilePaused: waiting(downWhilePaused),
      // Answered since: the open run's session runs again.
      open: waiting(first.run.id),
    }).toEqual({
      behindRunning: false,
      behindInput: true,
      downWhilePaused: false,
      open: false,
    });
  });

  test("a run skipped because a thread's work stopped, while the thread's session waits for input, says so", async () => {
    const routine = await created({ threadTs: "1700000000.000100" });
    const first = await store.claim(startDue);
    if (first?.run == null) throw new Error("no run");
    await store.attachRunSession(first.run.id, {
      sessionId: world.sessionId,
      sessionTokensAtStart: 0,
      turnSequence: 1,
      noticeTs: null,
    });
    await store.finishRun(first.run.id, "ended");
    await askedAs("routine", routine.id);
    await pauseSession("paused", "awaiting_input");
    await client.query(
      "UPDATE routines SET next_run_at = now() - interval '2 minutes' WHERE id = $1",
      [routine.id],
    );
    const claim = await store.claim(skipDue("thread_work_stopped", 1));
    if (claim?.run == null) throw new Error("no run");
    const page = await store.runPage(routine.id, {
      viewer: RUN_READER,
      size: 10,
    });
    expect(page.runs.find((run) => run.id === claim.run?.id)).toMatchObject({
      state: "skipped",
      reason: "thread_work_stopped",
      pausedForInput: true,
    });
  });

  test("the first run of a thread's routine, skipped because the thread's work stopped, says so with no run before it; a person's request does not", async () => {
    const threadTs = "1700000000.000100";
    await client.query(
      "UPDATE session_links SET thread_id = $2 WHERE session_id = $1",
      [world.sessionId, threadTs],
    );
    const waiting = async (requestedBy: "routine" | "user") => {
      const routine = await created({ threadTs });
      await client.query("DELETE FROM pending_requests WHERE session_id = $1", [
        world.sessionId,
      ]);
      await askedAs(
        requestedBy,
        requestedBy === "routine" ? routine.id : crypto.randomUUID(),
      );
      await pauseSession("paused", "awaiting_input");
      const claim = await store.claim(skipDue("thread_work_stopped", 1), {
        routineId: routine.id,
      });
      if (claim?.run == null) throw new Error("no run");
      expect(await runCount(routine.id)).toBe(1);
      const page = await store.runPage(routine.id, {
        viewer: RUN_READER,
        size: 10,
      });
      return page.runs[0]?.pausedForInput;
    };
    expect(await waiting("routine")).toBe(true);
    expect(await waiting("user")).toBe(false);
  });

  test("the first run of a thread's routine reads the thread's open session, not a closed link the thread had", async () => {
    const threadTs = "1700000000.000100";
    await client.query(
      "UPDATE session_links SET thread_id = $2 WHERE session_id = $1",
      [world.sessionId, threadTs],
    );
    const { sessionId: closedSessionId } = await newPartitionedSession(
      db,
      "routines",
    );
    await client.query(
      `CREATE TEMP TABLE open_link AS
         SELECT * FROM session_links WHERE session_id = $1`,
      [world.sessionId],
    );
    // The thread's first link closed; a newer open link took over.
    await client.query(
      `UPDATE session_links SET session_id = $2,
         closed_at = now(), closed_reason = 'failed'
       WHERE id = $1`,
      [
        (await client.query<{ id: string }>("SELECT id FROM open_link")).rows[0]
          ?.id,
        closedSessionId,
      ],
    );
    await client.query(
      `UPDATE open_link SET id = $1, surface_ref = surface_ref || '-2',
         opened_by_ts = opened_by_ts || '1'`,
      [crypto.randomUUID()],
    );
    await client.query("INSERT INTO session_links SELECT * FROM open_link");
    const routine = await created({ threadTs });
    await askedAs("routine", routine.id);
    await pauseSession("paused", "awaiting_input");
    const claim = await store.claim(skipDue("thread_work_stopped", 1), {
      routineId: routine.id,
    });
    if (claim?.run == null) throw new Error("no run");
    const page = await store.runPage(routine.id, {
      viewer: RUN_READER,
      size: 10,
    });
    expect(page.runs[0]?.pausedForInput).toBe(true);
  });

  test("a run page goes back by scheduled time from its cursor, and a forged cursor is refused", async () => {
    const routine = await created();
    for (let i = 0; i < 3; i++) {
      const claim = await store.claim(skipDue("previous_run_open", 0));
      if (claim?.run == null) throw new Error("no run");
      await client.query(
        "UPDATE routines SET next_run_at = now() - make_interval(secs => $2) WHERE id = $1",
        [routine.id, 10 - i],
      );
    }
    const all = (await store.runs(routine.id)).map((r) => r.id);
    const page = { viewer: RUN_READER, size: 2 };
    const first = await store.runPage(routine.id, page);
    if (first.nextCursor === null) throw new Error("no next page");
    const second = await store.runPage(routine.id, {
      ...page,
      cursor: first.nextCursor,
    });
    expect([
      ...first.runs.map((r) => r.id),
      ...second.runs.map((r) => r.id),
    ]).toEqual(all);
    expect(second.nextCursor).toBeNull();
    // The whole routine's runs, not the page's nor what is left.
    expect([first.total, second.total]).toEqual([3, 3]);
    expect((await store.runPage((await created()).id, page)).total).toBe(0);
    await expect(
      store.runPage(routine.id, { ...page, cursor: "x" }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  test("list holds the agent's routines not deleted, inside its own workspace", async () => {
    const kept = await created();
    const paused = await created();
    await store.pause(paused.id, "person");
    const gone = await created();
    await store.remove(gone.id);
    expect(
      (await store.list(world.workspaceId, world.agentId))
        .map((r) => r.id)
        .sort(),
    ).toEqual([paused.id, kept.id].sort());
    expect(await store.list(crypto.randomUUID(), world.agentId)).toEqual([]);
  });

  const audit = () => ({
    principal: { ownerId: world.workspaceId },
    receiptId: crypto.randomUUID(),
  });
  // By name: receipts of one millisecond have no order on PGlite's clock.
  const receiptsOf = async (routineId: string) =>
    (
      await client.query<{ operation: string; result: unknown }>(
        `SELECT operation, result FROM receipts
         WHERE target_ref->'resource'->>'id' = $1 ORDER BY operation`,
        [routineId],
      )
    ).rows;

  test("a routine that updates a repository takes the present one's place, and its run's session is known to update it", async () => {
    const updatesRepositoryId = await packagesRepository(
      db,
      crypto.randomUUID(),
    );
    const make = async (includesDependabotAlerts: boolean) => {
      const made = await store.createAudited(
        routineInput(world, { updatesRepositoryId, includesDependabotAlerts }),
        null,
        {
          ...audit(),
          idempotencyKey: crypto.randomUUID(),
          payloadHash: "hash",
        },
      );
      if (made.outcome !== "created") throw new Error(made.outcome);
      return made.routine;
    };
    const elsewhere = await routineWorld(db, crypto.randomUUID());
    const theirs = await store.create(
      routineInput(elsewhere, { updatesRepositoryId }),
    );
    const first = await make(true);
    const other = await created();
    const second = await make(false);
    // Another workspace's of the same repository is its own.
    expect(await store.find(elsewhere.workspaceId, theirs.id)).toMatchObject({
      state: "on",
    });
    await store.remove(theirs.id);
    expect(second.updatesRepositoryId).toBe(updatesRepositoryId);
    expect(
      (await store.list(world.workspaceId, world.agentId))
        .map(({ id }) => id)
        .sort(),
    ).toEqual([other.id, second.id].sort());
    // What its channel is told of is on record from the start.
    const included = (includes_dependabot_alerts: boolean) => ({
      operation: "create_routine",
      result: {
        updates_repository_id: updatesRepositoryId,
        includes_dependabot_alerts,
      },
    });
    expect([
      await receiptsOf(first.id),
      await receiptsOf(second.id),
    ]).toMatchObject([
      [included(true), { operation: "delete_routine" }],
      [included(false)],
    ]);

    const updated = () => db.select().from(schema.packageUpdateSessions);
    for (const [routineId, sessions] of [
      [other.id, 0],
      [second.id, 1],
    ] as const) {
      const claim = await store.claim(startDue, { routineId });
      if (claim?.run == null) throw new Error("no run");
      await store.attachRunSession(claim.run.id, {
        sessionId: world.sessionId,
        sessionTokensAtStart: 0,
        turnSequence: 1,
        noticeTs: null,
      });
      expect(await updated()).toHaveLength(sessions);
    }
    expect(await updated()).toMatchObject([
      { sessionId: world.sessionId, repositoryId: updatesRepositoryId },
    ]);
  });

  test("a run kept from a channel with guests is stored with a reason the release before reads, and told as what it is", async () => {
    const updatesRepositoryId = await packagesRepository(
      db,
      crypto.randomUUID(),
    );
    const updating = await created({ updatesRepositoryId });
    const claim = await store.claim(skipDue("channel_guests", 1), {
      routineId: updating.id,
    });
    expect(claim).toMatchObject({
      run: { state: "skipped", reason: "channel_guests" },
      routine: { state: "on", consecutiveMisses: 0 },
      stopped: false,
    });
    const at = claim?.run?.scheduledAt ?? 0;
    await db
      .update(schema.routines)
      .set({ nextRunAt: new Date(at + 60_000) })
      .where(eq(schema.routines.id, updating.id));
    const opened = await store.claim(startDue, { routineId: updating.id });
    if (opened?.run == null) throw new Error("no run");
    expect(await store.skipsBefore(opened.run)).toEqual([
      { reason: "channel_guests", count: 1 },
    ]);
    expect(await store.skipRun(opened.run.id, "channel_guests")).toMatchObject({
      state: "skipped",
      reason: "channel_guests",
    });

    // Of any other routine the stored reason is what it says.
    const other = await created();
    await store.claim(skipDue("sharing_unconfirmed", 1), {
      routineId: other.id,
    });
    const told = async (routineId: string) =>
      (
        await store.runPage(routineId, { viewer: RUN_READER, size: 10 })
      ).runs.map(({ reason }) => reason);
    expect(await told(updating.id)).toEqual([
      "channel_guests",
      "channel_guests",
    ]);
    expect(await told(other.id)).toEqual(["sharing_unconfirmed"]);
    const stored = await db
      .select({ reason: schema.routineRuns.reason })
      .from(schema.routineRuns);
    expect(stored).toEqual(Array(3).fill({ reason: "sharing_unconfirmed" }));
  });

  test("what could not be read is a miss of a look-around, and none of a routine that updates packages", async () => {
    const updatesRepositoryId = await packagesRepository(
      db,
      crypto.randomUUID(),
    );
    const misses = async (routine: RoutineRecord) => {
      const claim = await store.claim(skipDue("source_unreadable", 1), {
        routineId: routine.id,
      });
      return [claim?.run?.reason, claim?.routine.consecutiveMisses];
    };
    expect(await misses(await created({ updatesRepositoryId }))).toEqual([
      "source_unreadable",
      0,
    ]);
    const watching = await created({
      kind: "look_around",
      sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
    });
    expect(await misses(watching)).toEqual(["source_unreadable", 1]);
  });

  test("a keyed create makes one routine and its receipt; the key again answers it, with other words a conflict", async () => {
    const input = routineInput(world, { runTokenMax: 2_000_000 });
    const key = { idempotencyKey: "k-1", payloadHash: "hash-a" };
    const made = await store.createAudited(input, null, {
      ...audit(),
      ...key,
    });
    const again = await store.createAudited(
      { ...input, id: crypto.randomUUID() },
      null,
      { ...audit(), ...key },
    );
    const other = await store.createAudited(
      { ...input, id: crypto.randomUUID() },
      null,
      { ...audit(), idempotencyKey: "k-1", payloadHash: "hash-b" },
    );
    if (made.outcome !== "created" || again.outcome !== "replayed") {
      throw new Error(`${made.outcome} ${again.outcome}`);
    }
    expect([again.routine.id, again.receiptId]).toEqual([
      made.routine.id,
      made.receiptId,
    ]);
    expect(other).toEqual({ outcome: "conflict" });
    expect(
      (await store.list(world.workspaceId, world.agentId)).map((r) => r.id),
    ).toEqual([input.id]);
    expect(await receiptsOf(input.id)).toEqual([
      {
        operation: "create_routine",
        result: {
          routine_id: input.id,
          name: input.name,
          schedule_kind: "daily",
          time_zone: "Asia/Seoul",
          channel_id: "C1",
          thread_ts: null,
          run_token_max: 2_000_000,
        },
      },
    ]);
  });

  test("each console move writes its receipt; a move to where it is writes none", async () => {
    const routine = await created();
    const moves: (RoutineMoveResult | null)[] = [];
    moves.push(
      await moved(world.workspaceId, routine.id, { to: "paused" }, audit()),
      await moved(world.workspaceId, routine.id, { to: "paused" }, audit()),
      await moved(
        world.workspaceId,
        routine.id,
        {
          to: "on",
          nextRunAt: 1_900_000_000_000,
          makerChecked: true,
          teamChangedAt: null,
        },
        audit(),
      ),
      await moved(world.workspaceId, routine.id, { to: "deleted" }, audit()),
      await moved(world.workspaceId, routine.id, { to: "deleted" }, audit()),
    );
    expect(
      moves.map((m) => [
        m?.routine.state,
        m?.routine.pausedReason,
        m?.receiptId === null,
      ]),
    ).toEqual([
      ["paused", "person", false],
      ["paused", "person", true],
      ["on", null, false],
      ["deleted", null, false],
      ["deleted", null, true],
    ]);
    expect(moves[2]?.routine.nextRunAt).toBe(1_900_000_000_000);
    expect(await receiptsOf(routine.id)).toEqual([
      {
        operation: "delete_routine",
        result: { state_before: "on", state_after: "deleted" },
      },
      {
        operation: "pause_routine",
        result: { state_before: "on", state_after: "paused" },
      },
      {
        operation: "resume_routine",
        result: { state_before: "paused", state_after: "on" },
      },
    ]);
  });

  describe("[보안] a change saved with the rights its person was let make it by", () => {
    let userId: string;

    /** One more manager of the team that manages the agent. */
    const manager = async () => {
      const id = crypto.randomUUID();
      await client.query(
        "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'p')",
        [id, `${id}@example.invalid`],
      );
      await client.query(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
        [world.workspaceId, id],
      );
      await client.query(
        `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
         SELECT $1, $2, managing_team_id, $3, 'manager' FROM agents WHERE id = $4`,
        [crypto.randomUUID(), world.workspaceId, id, world.agentId],
      );
      return id;
    };

    beforeEach(async () => {
      userId = await manager();
      // The team is never left with none.
      await manager();
    });

    const by = (...rights: RoutineRight[]) => ({
      principal: callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: world.workspaceId,
          role: "member",
          scopes: [...scopesForRole("member")],
        },
        { kind: "web" },
        crypto.randomUUID(),
      ),
      receiptId: crypto.randomUUID(),
      rights,
    });
    const make = (...rights: RoutineRight[]) =>
      store.createAudited(routineInput(world), null, {
        ...by(...rights),
        idempotencyKey: crypto.randomUUID(),
        payloadHash: "hash",
      });
    const turnOn = (id: string, right: RoutineRight) =>
      store.moveAudited(
        world.workspaceId,
        id,
        {
          to: "on",
          nextRunAt: Date.now() + DAY,
          makerChecked: true,
          teamChangedAt: null,
        },
        by(right),
      );
    const edit = (id: string, right: RoutineRight) =>
      store.saveAudited(
        world.workspaceId,
        id,
        { instructions: "new" },
        { ...by(right), operation: "edit_routine", teamChangedAt: null },
      );
    const watch = (id: string, right: RoutineRight) =>
      store.setChannelsAudited(
        world.workspaceId,
        id,
        { add: ["C9"], remove: [] },
        by(right),
      );
    const runNow = (id: string, right: RoutineRight) =>
      store.runNowAudited(
        world.workspaceId,
        id,
        { block: null },
        { ...by(right), teamChangedAt: null },
      );
    const reasonOf = async (work: Promise<unknown>) => {
      try {
        await work;
        return "saved";
      } catch (error) {
        if (!(error instanceof SessionServiceError)) throw error;
        const details = error.details as { reason_code?: string } | null;
        return `${error.code} ${details?.reason_code ?? "inactive"}`;
      }
    };
    const paused = async () => {
      const routine = await created({ kind: "look_around", sources: [] });
      await store.pause(routine.id, "person");
      return routine.id;
    };
    const everyChange = async (id: string) => [
      await reasonOf(edit(id, "routine.resume")),
      await reasonOf(watch(id, "routine.manage")),
      await reasonOf(runNow(id, "routine.resume")),
      await reasonOf(turnOn(id, "routine.resume")),
    ];

    test("goes through while they hold them", async () => {
      expect(await reasonOf(make("session.submit"))).toBe("saved");
      expect(await everyChange(await paused())).toEqual(Array(4).fill("saved"));
    });

    test("is refused, nothing saved, once their role in the managing team no longer holds it", async () => {
      const id = await paused();
      const before = await store.find(world.workspaceId, id);
      await client.query(
        "UPDATE member_team_members SET role = 'member' WHERE user_id = $1",
        [userId],
      );
      expect(await everyChange(id)).toEqual(Array(4).fill("FORBIDDEN role"));
      expect(await reasonOf(make("session.submit", "workspace.manage"))).toBe(
        "FORBIDDEN role",
      );
      expect(await store.find(world.workspaceId, id)).toEqual(before);
      expect(await runCount(id)).toBe(0);
      // What a member may still do is saved.
      expect(await reasonOf(make("session.submit"))).toBe("saved");
      expect(await reasonOf(watch(id, "routine.pause"))).toBe("saved");
    });

    for (const [what, statement] of [
      [
        "their membership",
        "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      ],
      ["their account", "UPDATE users SET disabled_at = now() WHERE id = $1"],
    ] as const)
      test(`is refused, nothing saved, once ${what} is off`, async () => {
        const id = await paused();
        const before = await store.find(world.workspaceId, id);
        await client.query(statement, [userId]);
        expect(await everyChange(id)).toEqual(
          Array(4).fill("FORBIDDEN inactive"),
        );
        expect([
          await reasonOf(turnOn(id, "session.submit")),
          await reasonOf(make("session.submit")),
        ]).toEqual(Array(2).fill("FORBIDDEN inactive"));
        expect(await store.find(world.workspaceId, id)).toEqual(before);
        expect(await store.list(world.workspaceId, world.agentId)).toHaveLength(
          1,
        );
      });

    test("is refused once the workspace's permissions deny them asking", async () => {
      const id = await paused();
      await db.insert(schema.workspacePermissionPolicies).values({
        workspaceId: world.workspaceId,
        revision: 1,
        policy: {
          ...emptyPermissionPolicy(world.workspaceId),
          assignments: [
            {
              target: { kind: "user", id: userId },
              roles: [],
              permissions: [{ action: "session.submit", effect: "deny" }],
            },
          ],
        },
        changedBy: userId,
      });
      expect([
        await reasonOf(make("session.submit")),
        await reasonOf(turnOn(id, "session.submit")),
      ]).toEqual(Array(2).fill("FORBIDDEN role"));
    });
  });

  test("an edit saves what it names under the next revision, refuses an older one, and its receipt names what changed, when it ran before and runs since, and none of the words", async () => {
    const routine = await created({ nextRunAt: 1_900_000_000_000 });
    const edit = (save: Omit<RoutineSave, "instructions">, words = "new") =>
      store.saveAudited(
        world.workspaceId,
        routine.id,
        { instructions: words, ...save },
        { ...audit(), operation: "edit_routine", teamChangedAt: null },
      );
    const times = {
      schedule: { kind: "daily", time: "11:00" as RoutineLocalTime },
      timeZone: "UTC" as RoutineTimeZone,
      nextRunAt: 1_900_100_000_000,
    } as const;
    const named = await edit({ name: "weekly", revision: 0 });
    await store.pause(routine.id, "person");
    const timed = await edit({ times, revision: 1 });
    const included = await edit({ includesDependabotAlerts: true });
    // Left out, it stays.
    const last = await edit({ name: "last" });
    expect([included, last]).toMatchObject(
      Array(2).fill({ routine: { includesDependabotAlerts: true } }),
    );
    expect(await edit({ name: "late", revision: 1 }, "late")).toBe("moved");
    expect([named, timed]).toMatchObject([
      {
        routine: {
          name: "weekly",
          instructions: "new",
          schedule: routine.schedule,
          nextRunAt: 1_900_000_000_000,
          revision: 1,
        },
      },
      { routine: { name: "weekly", state: "paused", ...times, revision: 2 } },
    ]);
    expect(await store.find(world.workspaceId, routine.id)).toEqual(
      (last as { routine: RoutineRecord }).routine,
    );
    const receipts = await receiptsOf(routine.id);
    expect(receipts).toHaveLength(4);
    for (const result of [
      { changed: ["includes_dependabot_alerts"] },
      { changed: ["name", "instructions"] },
      { changed: ["name"] },
      {
        changed: ["schedule"],
        before: { schedule: routine.schedule, time_zone: routine.timeZone },
        after: { schedule: times.schedule, time_zone: "UTC" },
      },
    ]) {
      expect(receipts).toContainEqual({ operation: "edit_routine", result });
    }
  });

  test("a run a person starts opens beside the next time, on or paused, once: with one open or a block it is refused with a failed receipt and no run", async () => {
    const next = Date.now() + DAY;
    const routine = await created({ nextRunAt: next });
    await store.pause(routine.id, "person");
    const runNow = (block: RoutineSkipReason | null = null) =>
      store.runNowAudited(
        world.workspaceId,
        routine.id,
        { block, marks: [{ sourceId: "s", mark: "one" }] },
        { ...audit(), teamChangedAt: null },
      );
    const answers = await Promise.all([runNow(), runNow()]);
    const [run] = await store.runs(routine.id);
    expect(answers).toEqual([
      { runId: run?.id ?? "" },
      { block: "previous_run_open" },
    ]);
    expect([run?.manual, run?.state]).toEqual([true, "open"]);
    expect(await store.lastMarks(routine.id)).toBeNull();
    await store.finishRun(run?.id ?? "", "ended");
    // Not until what it read of its places is judged.
    expect(await store.lastMarks(routine.id)).toBeNull();
    await client.query("UPDATE routine_runs SET place_reads = '[]'");
    expect(await store.lastMarks(routine.id)).toEqual([
      { sourceId: "s", mark: "one" },
    ]);
    expect(await runNow("budget_zero")).toEqual({ block: "budget_zero" });
    expect(await runCount(routine.id)).toBe(1);
    expect(await store.find(world.workspaceId, routine.id)).toMatchObject({
      state: "paused",
      nextRunAt: next,
    });
    const { rows } = await client.query(
      `SELECT status, result FROM receipts WHERE operation = 'run_routine'
       ORDER BY result::text`,
    );
    expect(rows).toEqual([
      { status: "failed", result: { reason_code: "budget_zero" } },
      { status: "failed", result: { reason_code: "previous_run_open" } },
      { status: "succeeded", result: { run_id: run?.id } },
    ]);
    expect([
      await store.runNowAudited(
        crypto.randomUUID(),
        routine.id,
        { block: null },
        { ...audit(), teamChangedAt: null },
      ),
      await store.remove(routine.id).then(() => runNow()),
    ]).toEqual([null, null]);
  });

  test("how a run a person started ends moves nothing of its routine: neither the misses in a row, nor a one-time routine whose time is still to come", async () => {
    const daily = await created();
    const once = await created({
      nextRunAt: Date.now() + DAY,
      schedule: {
        kind: "once",
        date: "2027-12-01" as RoutineLocalDate,
        time: "09:00" as RoutineLocalTime,
      },
    });
    await client.query("UPDATE routines SET consecutive_misses = 2");
    for (const { id } of [daily, once]) {
      for (const end of ["failed", "failed", "failed", "ended"] as const) {
        const opened = await store.runNowAudited(
          world.workspaceId,
          id,
          { block: null },
          { ...audit(), teamChangedAt: null },
        );
        if (opened === null || typeof opened === "string" || "block" in opened)
          throw new Error("no run");
        const finished = await (end === "failed"
          ? store.finishRun(opened.runId, end, "failed")
          : store.finishRun(opened.runId, end));
        expect(finished.stopped).toBeNull();
      }
      expect(await store.find(world.workspaceId, id)).toMatchObject({
        state: "on",
        consecutiveMisses: 2,
      });
    }
  });

  test("a one-time routine given another time while its run is open stays on for it", async () => {
    const routine = await created({
      schedule: {
        kind: "once",
        date: "2026-12-01" as RoutineLocalDate,
        time: "09:00" as RoutineLocalTime,
      },
    });
    const claim = await store.claim(
      (claimed) => ({ ...startDue(claimed), nextRunAt: null }),
      { routineId: routine.id },
    );
    const nextRunAt = Date.now() + DAY;
    await store.saveAudited(
      world.workspaceId,
      routine.id,
      {
        instructions: "x",
        times: { ...routine, nextRunAt },
      },
      { ...audit(), operation: "edit_routine", teamChangedAt: null },
    );
    await store.finishRun(claim?.run?.id ?? "", "ended");
    expect(await store.find(world.workspaceId, routine.id)).toMatchObject({
      state: "on",
      nextRunAt,
    });
  });

  test("the channels a look-around watches are changed beside its other places, with a receipt of those before and after; what changes none writes none", async () => {
    const past = { id: crypto.randomUUID(), kind: "past_tasks" as const };
    const watching = await created({ kind: "look_around", sources: [past] });
    const task = await created();
    const send = (id: string, change: ListChange) =>
      store.setChannelsAudited(world.workspaceId, id, change, audit());
    const change = async (
      id: string,
      add: string[],
      ...remove: string[]
    ): Promise<RoutineMoveResult | null> => {
      const set = await send(id, { add, remove });
      if (set === "list_changed") throw new Error(set);
      return set;
    };
    const first = await change(watching.id, ["C2", "C3", "C2"]);
    const kept = first?.routine.sources?.[1];
    expect(first?.routine.sources).toEqual([
      past,
      { id: expect.any(String), kind: "channel", channelId: "C2" },
      { id: expect.any(String), kind: "channel", channelId: "C3" },
    ]);
    const same = await change(watching.id, ["C3"], "C9");
    // Two people, each from C2 and C3: one drops C3, the other adds C4.
    await change(watching.id, [], "C3");
    const second = await change(watching.id, ["C4"]);
    expect(second?.routine.sources).toEqual([
      past,
      kept as NonNullable<typeof kept>,
      { id: expect.any(String), kind: "channel", channelId: "C4" },
    ]);
    expect(await send(watching.id, { whole: ["C2", "C3"] })).toBe(
      "list_changed",
    );
    expect(await send(watching.id, { whole: ["C4", "C2"] })).toMatchObject({
      receiptId: null,
    });
    const none = await change(watching.id, [], "C2", "C4");
    expect(none?.routine.sources).toEqual([past]);
    expect(
      [first, same, second, none].map((set) => set?.receiptId === null),
    ).toEqual([false, true, false, false]);
    expect((await receiptsOf(watching.id)).map((one) => one.operation)).toEqual(
      Array(4).fill("set_routine_channels"),
    );
    const results = (await receiptsOf(watching.id)).map((one) => one.result);
    expect(results).toContainEqual({
      channel_ids_before: ["C2"],
      channel_ids_after: ["C2", "C4"],
    });
    await store.remove(watching.id);
    expect([
      await change(watching.id, ["C2"]),
      await change(task.id, ["C2"]),
    ]).toEqual([null, null]);
  });

  test("a console move finds no routine of another workspace, and a deleted one does not come back", async () => {
    const routine = await created();
    expect(
      await store.moveAudited(
        crypto.randomUUID(),
        routine.id,
        { to: "paused" },
        audit(),
      ),
    ).toBeNull();
    await store.remove(routine.id);
    expect(
      await outcome(
        store.moveAudited(
          world.workspaceId,
          routine.id,
          {
            to: "on",
            nextRunAt: null,
            makerChecked: true,
            teamChangedAt: null,
          },
          audit(),
        ),
      ),
    ).toBe("refused");
    expect(await receiptsOf(routine.id)).toEqual([]);
  });

  test("due lists the routines of either kind that are on and whose time has come, made in a channel or in a thread, earliest first, as many as asked", async () => {
    const now = Date.now();
    const later = await created({ nextRunAt: now - 60_000 });
    const earlier = await created({ nextRunAt: now - 120_000 });
    await created({ nextRunAt: now + 60_000 });
    await created({ nextRunAt: null });
    const inThread = await created({
      threadTs: "1700000000.000100",
      nextRunAt: now - 30_000,
    });
    const lookAround = await created({
      nextRunAt: now - 180_000,
      kind: "look_around",
      sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
    });
    const stopped = await created();
    await store.pause(stopped.id, "person");
    const deleted = await created();
    await store.remove(deleted.id);

    expect((await store.due(10)).map((routine) => routine.id)).toEqual([
      lookAround.id,
      earlier.id,
      later.id,
      inThread.id,
    ]);
    expect(await store.due(1)).toEqual([lookAround]);
  });

  test("a run that opens keeps the marks it was claimed with; lastMarks reads those of the latest run that ended with marks, none before one", async () => {
    const sourceId = crypto.randomUUID();
    const routine = await created({
      nextRunAt: Date.now() - 1_000,
      kind: "look_around",
      sources: [{ id: sourceId, kind: "past_tasks" }],
    });
    expect(await store.lastMarks(routine.id)).toBeNull();
    const claimOne = async (mark: string | null) => {
      await client.query(
        "UPDATE routines SET next_run_at = now() - interval '1 minute' WHERE id = $1",
        [routine.id],
      );
      const claim = await store.claim(
        (claimed) => ({ ...startDue(claimed), marks: [{ sourceId, mark }] }),
        { routineId: routine.id },
      );
      if (claim?.run == null) throw new Error("no run");
      return claim.run;
    };
    const first = await claimOne("one");
    // Open, not yet through: its marks are not the last run's.
    expect(await store.lastMarks(routine.id)).toBeNull();
    await store.finishRun(first.id, "ended");
    // Over, and not judged yet: what it read is not known.
    expect(await store.lastMarks(routine.id)).toBeNull();
    await client.query(
      "UPDATE routine_runs SET place_reads = '[]' WHERE id = $1",
      [first.id],
    );
    expect(await store.lastMarks(routine.id)).toEqual([
      { sourceId, mark: "one" },
    ]);

    const failed = await claimOne(null);
    await store.finishRun(failed.id, "failed", "awaited_input");
    // A run that failed did not look: the last that went through stands.
    expect(await store.lastMarks(routine.id)).toEqual([
      { sourceId, mark: "one" },
    ]);
    expect(await store.lastMarks(crypto.randomUUID())).toBeNull();
  });

  test("openedSession finds the session made under a run's own key in its workspace, and no other's", async () => {
    const run = { id: crypto.randomUUID() };
    const opened = (id = run.id, workspaceId = world.workspaceId) =>
      store.openedSession({ id }, workspaceId);
    expect(await opened()).toBeNull();
    const made = await createSessionUnitOfWorkWithoutSurface(
      db,
    ).acceptInputAtomic({
      principal: testCaller(world.workspaceId),
      idempotencyKey: run.id,
      payloadHash: crypto.randomUUID(),
      title: "morning rounds",
      titleSource: "derived",
      repository: "none",
      agentReleaseId: await fixtureRelease(db, world.workspaceId),
      model: TEST_MODEL,
      message: "look around",
      limits: { storageLimitBytes: 1e15 },
    });
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    expect(await opened()).toBe(made.response.session_id);
    expect(await opened(crypto.randomUUID())).toBeNull();
    expect(await opened(run.id, crypto.randomUUID())).toBeNull();
  });

  test("joinedSession reads a session's last turn, whether a turn of it waits on a person, and what it has spent; none for a session there is not", async () => {
    expect(await store.joinedSession(crypto.randomUUID())).toBeNull();
    expect(await store.joinedSession("no-session")).toBeNull();

    await setTokens(4_200);
    const [first] = (
      await client.query<{ status: string }>(
        "SELECT status FROM turns WHERE session_id = $1 ORDER BY sequence",
        [world.sessionId],
      )
    ).rows;
    expect(await store.joinedSession(world.sessionId)).toEqual({
      lastTurn: first?.status as never,
      awaitsInput: false,
      sourceDeleted: false,
      stoppedOnDeletedSource: false,
      providerTokens: 4_200,
    });

    // A turn that waits on a person, with a later one queued behind it.
    await client.query(
      "UPDATE turns SET status = 'needs_input' WHERE session_id = $1",
      [world.sessionId],
    );
    await client.query(
      "INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 2, 'and then', 'queued')",
      [world.sessionId],
    );
    expect(await store.joinedSession(world.sessionId)).toEqual({
      lastTurn: "queued",
      awaitsInput: true,
      sourceDeleted: false,
      stoppedOnDeletedSource: false,
      providerTokens: 4_200,
    });

    // Answered and over: the last turn alone says where the session is.
    await client.query(
      "UPDATE turns SET status = 'completed', ended_at = now() WHERE session_id = $1 AND sequence = 1",
      [world.sessionId],
    );
    await client.query(
      "UPDATE turns SET status = 'interrupted', ended_at = now() WHERE session_id = $1 AND sequence = 2",
      [world.sessionId],
    );
    expect(await store.joinedSession(world.sessionId)).toEqual({
      lastTurn: "interrupted",
      awaitsInput: false,
      sourceDeleted: false,
      stoppedOnDeletedSource: false,
      providerTokens: 4_200,
    });
  });

  /** A look-around run in the world's session, its turn as told. */
  async function lookAroundRun(turn: string) {
    const routine = await created({
      kind: "look_around",
      sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
    });
    await client.query(
      "UPDATE routines SET consecutive_misses = 2 WHERE id = $1",
      [routine.id],
    );
    const claim = await store.claim(startDue, { routineId: routine.id });
    if (claim?.run == null) throw new Error("no run");
    await store.attachRunSession(claim.run.id, {
      sessionId: world.sessionId,
      sessionTokensAtStart: 0,
      turnSequence: 1,
      noticeTs: null,
    });
    await client.query(
      `UPDATE turns SET status = $2, sources = $3,
         ended_at = CASE WHEN $2 = 'outcome_unknown' THEN now() END
       WHERE session_id = $1`,
      [world.sessionId, turn, { direct: [RESTS_ON], inherited: [] }],
    );
    if (turn === "outcome_unknown") {
      await client.query(
        "UPDATE sessions SET admission_state = 'recovery_required' WHERE id = $1",
        [world.sessionId],
      );
    }
    return { routine, runId: claim.run.id };
  }
  const RESTS_ON = { team_id: "T1", channel_id: "C0OTHER", ts: "1.000100" };
  const restsOnDeleted = async () => {
    // The fixture's session names no workspace.
    await client.query("UPDATE sessions SET workspace_id = $2 WHERE id = $1", [
      world.sessionId,
      world.workspaceId,
    ]);
    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: world.workspaceId,
      teamId: RESTS_ON.team_id,
      channelId: RESTS_ON.channel_id,
      ts: RESTS_ON.ts,
      at: new Date(),
    });
  };
  const readReason = async (routineId: string) =>
    (await store.runPage(routineId, { viewer: RUN_READER, size: 10 })).runs.map(
      ({ state, reason }) => [state, reason],
    );

  test.each(["queued", "outcome_unknown"])(
    "a look-around run whose turn is %s when a message it rests on is deleted closes for that, adds no miss, frees the next time, and its session is ended",
    async (turn) => {
      const { routine, runId } = await lookAroundRun(turn);
      expect(await store.joinedSession(world.sessionId)).toMatchObject({
        stoppedOnDeletedSource: false,
      });
      await restsOnDeleted();
      expect(await store.joinedSession(world.sessionId)).toMatchObject({
        sourceDeleted: true,
        stoppedOnDeletedSource: true,
      });
      const { stopped } = await store.finishRun(
        runId,
        "failed",
        "source_deleted",
      );
      expect(stopped).toBeNull();
      expect(await store.find(world.workspaceId, routine.id)).toMatchObject({
        state: "on",
        consecutiveMisses: 2,
      });
      expect(await readReason(routine.id)).toEqual([
        ["failed", "source_deleted"],
      ]);
      // The row itself says none, which an older release reads.
      expect((await store.runs(routine.id))[0]?.reason).toBeNull();

      const controls = createPostgresSessionControl(db);
      await endSourceDeletedSession(db, controls, world.sessionId);
      // Ended already: asked again, nothing is done.
      await endSourceDeletedSession(db, controls, world.sessionId);
      const { rows } = await client.query<{ status: string; state: string }>(
        `SELECT t.status, s.admission_state AS state FROM turns t
         JOIN sessions s ON s.id = t.session_id WHERE s.id = $1`,
        [world.sessionId],
      );
      expect(["stopped", "closed"]).toContain(rows[0]?.state as string);
      expect(rows[0]?.status).toBe(
        turn === "queued" ? "cancelled" : "outcome_unknown",
      );

      await client.query(
        "UPDATE routines SET next_run_at = now() - interval '1 minute' WHERE id = $1",
        [routine.id],
      );
      let previousRunOpen: boolean | undefined;
      await store.claim(
        (claimed) => {
          previousRunOpen = claimed.previousRunOpen;
          return startDue(claimed);
        },
        { routineId: routine.id },
      );
      expect(previousRunOpen).toBe(false);
    },
  );

  test("a session whose turn is running when a message it rests on is deleted is not told as stopped until the turn is over", async () => {
    await lookAroundRun("running");
    await restsOnDeleted();
    expect(await store.joinedSession(world.sessionId)).toMatchObject({
      sourceDeleted: true,
      stoppedOnDeletedSource: false,
    });
    await client.query(
      "UPDATE turns SET status = 'interrupted', ended_at = now() WHERE session_id = $1",
      [world.sessionId],
    );
    expect(await store.joinedSession(world.sessionId)).toMatchObject({
      sourceDeleted: true,
      stoppedOnDeletedSource: true,
    });
  });

  test("a failed run is told as closed on a deleted message only with no reason kept, and with one deleted by its end", async () => {
    const { routine, runId } = await lookAroundRun("queued");
    await store.finishRun(runId, "failed", "source_deleted");
    await restsOnDeleted();
    // Failed before reasons were kept, and before the message was deleted.
    expect(await readReason(routine.id)).toEqual([["failed", null]]);
    await client.query("UPDATE routine_runs SET ended_at = now()");
    expect(await readReason(routine.id)).toEqual([
      ["failed", "source_deleted"],
    ]);
    await client.query(
      "UPDATE routines SET kind = 'task', sources = NULL WHERE id = $1",
      [routine.id],
    );
    expect(await readReason(routine.id)).toEqual([
      ["failed", "source_deleted"],
    ]);
    await client.query("UPDATE routine_runs SET reason = 'failed'");
    expect(await readReason(routine.id)).toEqual([["failed", "failed"]]);
  });

  test("claim with a routine named holds that one alone, and none when its time has not come or it is not on", async () => {
    const earlier = await created({ nextRunAt: Date.now() - 120_000 });
    const named = await created({ nextRunAt: Date.now() - 60_000 });
    const notDue = await created({ nextRunAt: Date.now() + 60_000 });
    const stopped = await created();
    await store.pause(stopped.id, "person");

    const claim = await store.claim(startDue, { routineId: named.id });
    expect(claim?.routine.id).toBe(named.id);
    expect(claim?.run?.routineId).toBe(named.id);
    expect(await runCount(earlier.id)).toBe(0);
    expect(await store.find(world.workspaceId, earlier.id)).toEqual(earlier);

    // Its time moved on with the claim: it is no longer due.
    expect(await store.claim(startDue, { routineId: named.id })).toBeNull();
    expect(await store.claim(startDue, { routineId: notDue.id })).toBeNull();
    expect(await store.claim(startDue, { routineId: stopped.id })).toBeNull();
    expect(
      await store.claim(startDue, { routineId: crypto.randomUUID() }),
    ).toBeNull();
    expect(await runCount(named.id)).toBe(1);
  });

  test("openRuns lists the runs still open with their routine, earliest first, and carries on past a run", async () => {
    const opened: string[] = [];
    for (const minutes of [3, 2, 1]) {
      await created({ nextRunAt: Date.now() - minutes * 60_000 });
      const claim = await store.claim(startDue);
      if (claim?.run == null) throw new Error("no run");
      opened.push(claim.run.id);
    }
    await created();
    await store.claim(skipDue("previous_run_open", 1));
    const [earliest = "", ended = "", latest = ""] = opened;
    await store.finishRun(ended, "ended");

    const all = await store.openRuns(10);
    expect(all.map((open) => open.run.id)).toEqual([earliest, latest]);
    expect(all.map((open) => open.routine.id)).toEqual(
      all.map((open) => open.run.routineId),
    );
    expect(all[0]?.routine).toEqual(
      (await store.find(
        world.workspaceId,
        all[0]?.run.routineId ?? "",
      )) as never,
    );
    expect(all.map((open) => open.turns)).toEqual([[], []]);

    const [first] = await store.openRuns(1);
    expect(first?.run.id).toBe(earliest);
    expect(
      (await store.openRuns(1, first?.run)).map((open) => open.run.id),
    ).toEqual([latest]);
    expect(await store.openRuns(1, all[1]?.run)).toEqual([]);
  });

  test("an open run reads the statuses of its routine's turns in its session, from its own turn on, and no one else's", async () => {
    const routine = await created();
    const other = await created({ nextRunAt: null });
    const claim = await store.claim(startDue);
    if (claim?.run == null) throw new Error("no run");
    const asked = (kind: string, id: string) =>
      client.query(
        "UPDATE turns SET requester_kind = $1, requester_id = $2 WHERE session_id = $3",
        [kind, id, world.sessionId],
      );
    const read = async (turnSequence: number) => {
      await store.attachRunSession(claim.run?.id ?? "", {
        sessionId: world.sessionId,
        sessionTokensAtStart: 0,
        turnSequence,
        noticeTs: null,
      });
      return (await store.openRuns(10)).map((open) => open.turns);
    };
    const status = (
      await client.query<{ status: string }>(
        "SELECT status FROM turns WHERE session_id = $1",
        [world.sessionId],
      )
    ).rows.map((row) => row.status);
    expect(status.length).toBe(1);

    await asked("routine", routine.id);
    expect(await read(1)).toEqual([status as never]);
    // A turn before the run's own is not the run's.
    expect(await read(2)).toEqual([[]]);
    // Another routine's turn, and a key's that happens to bear the id.
    await asked("routine", other.id);
    expect(await read(1)).toEqual([[]]);
    await asked("api_key", routine.id);
    expect(await read(1)).toEqual([[]]);
  });

  test("a run reads whether a budget refused a model call of its routine's turns: an error event BUDGET_EXCEEDED, or a budget the turn ended on", async () => {
    const routine = await created();
    const other = await created({ nextRunAt: null });
    const claim = await store.claim(startDue);
    if (claim?.run == null) throw new Error("no run");
    const unattached = claim.run;
    expect(await store.runBudgetRefused(unattached)).toBe(false);
    const run = await store.attachRunSession(unattached.id, {
      sessionId: world.sessionId,
      sessionTokensAtStart: 0,
      turnSequence: 1,
      noticeTs: null,
    });
    const asked = (id: string) =>
      client.query(
        "UPDATE turns SET requester_kind = 'routine', requester_id = $1 WHERE session_id = $2",
        [id, world.sessionId],
      );
    const ended = (reason: string | null) =>
      client.query(
        "UPDATE turns SET status = 'failed', ended_at = now(), terminal_reason = $1 WHERE session_id = $2",
        [reason, world.sessionId],
      );
    const errorEvent = (code: string, more: Record<string, string> = {}) =>
      client.query(
        `INSERT INTO events (session_id, type, payload, turn_id)
         SELECT session_id, 'error', jsonb_build_object('code', $1::text) || $3::jsonb, id
         FROM turns WHERE session_id = $2`,
        [code, world.sessionId, JSON.stringify(more)],
      );
    await asked(routine.id);
    await ended("error");
    expect(await store.runBudgetRefused(run)).toBe(false);
    await errorEvent("INTERNAL_ERROR");
    expect(await store.runBudgetRefused(run)).toBe(false);
    await ended("budget_exceeded");
    expect(await store.runBudgetRefused(run)).toBe(true);
    await ended("error");
    // A refusal names whose budget: an account's owner or the session's limit.
    await errorEvent("BUDGET_EXCEEDED");
    expect(await store.runBudgetRefused(run)).toBe(false);
    await errorEvent("BUDGET_EXCEEDED", { session_limit: "spend" });
    expect(await store.runBudgetRefused(run)).toBe(true);
    await client.query("DELETE FROM events WHERE session_id = $1", [
      world.sessionId,
    ]);
    await errorEvent("BUDGET_EXCEEDED", { budget_owner: "team" });
    expect(await store.runBudgetRefused(run)).toBe(true);
    // Another routine's turn, and a turn before the run's own, are not its.
    await asked(other.id);
    expect(await store.runBudgetRefused(run)).toBe(false);
    await asked(routine.id);
    expect(await store.runBudgetRefused({ ...run, turnSequence: 2 })).toBe(
      false,
    );
  });

  test("a look-around with no place yet keeps a time passed as one with none to look at, which its first run is not told of", async () => {
    const routine = await store.create(
      routineInput(world, {
        kind: "look_around",
        sources: [],
        nextRunAt: Date.now() - 60_000,
      }),
    );
    expect(routine.sources).toEqual([]);
    const skipped = await store.claim(
      (claimed) => ({
        ...skipDue("unchanged", 1)(claimed),
        marks: [],
        nextRunAt: dueOf(claimed.routine) + 1_000,
      }),
      { routineId: routine.id },
    );
    expect(skipped?.routine.consecutiveMisses).toBe(0);
    const page = await store.runPage(routine.id, {
      viewer: RUN_READER,
      size: 10,
    });
    expect(page.runs.map((run) => [run.state, run.reason])).toEqual([
      ["skipped", "no_sources"],
    ]);
    const first = await store.claim(startDue, { routineId: routine.id });
    if (first?.run == null) throw new Error("no run");
    expect(await store.skipsBefore(first.run)).toEqual([]);
  });

  test("skipsBefore counts what did not run since the routine's last run that opened, by reason, a down server by its times", async () => {
    const routine = await created();
    const at = dueOf(routine);
    // Misses cleared each time: this counts skips, not the stop.
    const claimNext = async (decide: Parameters<RoutineStore["claim"]>[0]) => {
      await client.query(
        "UPDATE routines SET next_run_at = now() - interval '1 second', consecutive_misses = 0 WHERE id = $1",
        [routine.id],
      );
      const claim = await store.claim(decide, { routineId: routine.id });
      if (claim?.run == null) throw new Error("no run");
      return claim.run;
    };
    const skipAt =
      (days: number, reason: RoutineSkipReason, count: number) =>
      (): RoutineClaimDecision => ({
        start: null,
        skipped: { at: at + days * DAY, reason, count },
        nextRunAt: null,
      });
    const startAt = (days: number) => (): RoutineClaimDecision => ({
      start: at + days * DAY,
      skipped: null,
      nextRunAt: null,
    });

    // Before the last opened run: not counted.
    await claimNext(skipAt(0, "agent_stopped", 1));
    const first = await claimNext(startAt(1));
    expect(await store.skipsBefore(first)).toEqual([
      { reason: "agent_stopped", count: 1 },
    ]);
    await store.finishRun(first.id, "failed", "failed");

    await claimNext(skipAt(2, "previous_run_open", 1));
    await claimNext(skipAt(3, "server_down", 4));
    await claimNext(skipAt(7, "previous_run_open", 1));
    const second = await claimNext(startAt(8));
    // After this run: not its.
    await store.finishRun(second.id, "ended");
    await claimNext(skipAt(9, "budget_refused", 1));

    expect(await store.skipsBefore(second)).toEqual([
      { reason: "previous_run_open", count: 2 },
      { reason: "server_down", count: 4 },
    ]);
    // Another routine's skips are not this one's.
    const another = await created();
    const others = await store.claim(startDue, { routineId: another.id });
    if (others?.run == null) throw new Error("no run");
    expect(await store.skipsBefore(others.run)).toEqual([]);
  });
});
