import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { TaskProposalId } from "@werft-ai/contracts";
import type { ClaimedRoutine, SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresTaskProposalStore } from "../conversations/task-proposals.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { providerUsage, taskProposals, users } from "../schema.ts";
import {
  lookAroundPostKey,
  lookAroundProposalKey,
} from "../surface/look-around-posts.ts";
import { cameToItsTeam } from "../testing/fixture-team.ts";
import {
  type RoutineWorld,
  RUN_READER,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import {
  createPostgresLookAroundStops,
  createPostgresRoutineStore,
} from "./routine-store.ts";

// How a look-around routine's runs and their proposals stand: as the console
// reads them, since it last came on, and the pause for ignored runs that
// holds only while it was not turned on since.

let client: PGlite;
let db: Database;
let world: RoutineWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const DAY = 86_400_000;
// Each claim opens one more run at a time still past.
const nextRun = ({ routine }: ClaimedRoutine) => ({
  start: routine.nextRunAt ?? Date.now(),
  skipped: null,
  nextRunAt: (routine.nextRunAt ?? Date.now()) + 1_000,
});

async function lookAround(kind: "look_around" | "task" = "look_around") {
  return createPostgresRoutineStore(db).create(
    routineInput(world, {
      kind,
      sources:
        kind === "look_around"
          ? [{ id: crypto.randomUUID(), kind: "past_tasks" }]
          : null,
      nextRunAt: Date.now() - DAY,
    }),
  );
}

async function run(routineId: string): Promise<string> {
  const store = createPostgresRoutineStore(db);
  const claim = await store.claim(nextRun, { routineId });
  if (claim?.run == null) throw new Error("no run");
  await store.finishRun(claim.run.id, "ended");
  return claim.run.id;
}

async function person(): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      email: `${crypto.randomUUID()}@x`,
      displayName: "A person",
    })
    .returning({ id: users.id });
  if (row === undefined) throw new Error("no user");
  return row.id;
}

type Send = "sent" | "pending" | "sending" | "failed" | "uncertain";

async function outboxRow(
  kind: "look_around_post" | "look_around_proposal",
  dedupeKey: string,
  status: Send,
) {
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       status, slack_ts, claim_token, lease_expires_at)
     SELECT $1, $2, a.agent_id, a.id, $4, $5, 'C1', '',
       '{"text":"x"}', $6, $7, $8,
       CASE WHEN $7 = 'sending' THEN gen_random_uuid() END,
       CASE WHEN $7 = 'sending' THEN now() + interval '1 minute' END
     FROM slack_apps a WHERE a.agent_id = $3`,
    [
      crypto.randomUUID(),
      world.workspaceId,
      world.agentId,
      world.installationId,
      kind,
      dedupeKey,
      status,
      status === "sent" ? "100.000300" : null,
    ],
  );
}

/** `card` is how its card's send stands; null when none was ever written. */
async function propose(
  runId: string,
  state: "open" | "started" | "expired" | "withdrawn",
  card: Send | null = "sent",
) {
  const ended = state === "expired" || state === "withdrawn";
  const id = crypto.randomUUID() as TaskProposalId;
  if (card !== null) {
    await outboxRow("look_around_proposal", lookAroundProposalKey(id), card);
  }
  await db.insert(taskProposals).values({
    id,
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    draft: { goal: "g", doneWhen: "d", repository: null },
    sourceKind: "look_around",
    routineRunId: runId,
    targetKey: `t-${crypto.randomUUID()}` as never,
    state,
    expiresAt: new Date(Date.now() + DAY),
    ...(state === "started"
      ? { startedByUserId: await person(), startedAt: new Date() }
      : {}),
    ...(ended ? { endedAt: new Date() } : {}),
  });
  return id;
}

describe("look-around runs as the console reads them", () => {
  test("each run counts its own proposals by how they stand, one open past its time as expired", async () => {
    const routine = await lookAround();
    const quiet = await run(routine.id);
    const busy = await run(routine.id);
    for (const state of [
      "open",
      "open",
      "open",
      "started",
      "started",
      "expired",
      "withdrawn",
    ] as const) {
      await propose(busy, state);
    }
    await client.query(
      `UPDATE task_proposals SET opened_at = now() - interval '2 days',
         expires_at = now() - interval '1 minute'
       WHERE id = (SELECT id FROM task_proposals WHERE state = 'open' LIMIT 1)`,
    );
    const page = await createPostgresRoutineStore(db).runPage(routine.id, {
      viewer: RUN_READER,
      size: 10,
    });
    expect(page.runs.map((r) => [r.id, r.proposals])).toMatchObject([
      [busy, { open: 2, started: 2, expired: 2, withdrawn: 1, unposted: 0 }],
      [quiet, { open: 0, started: 0, expired: 0, withdrawn: 0, unposted: 0 }],
    ]);
  });

  test("a run counts the proposals that never went up and will not, and none still being sent or to be sent", async () => {
    const routine = await lookAround();
    const unposted = async (
      proposals: readonly (readonly [
        "open" | "started" | "expired" | "withdrawn",
        Send | null,
      ])[],
      post: Send | null = null,
    ) => {
      const runId = await run(routine.id);
      if (post !== null) {
        await outboxRow("look_around_post", lookAroundPostKey(runId), post);
      }
      for (const [state, card] of proposals) await propose(runId, state, card);
      const page = await createPostgresRoutineStore(db).runPage(routine.id, {
        viewer: RUN_READER,
        size: 1,
      });
      // None was held back for who shares the channel.
      expect(page.runs[0]).toMatchObject({
        id: runId,
        proposals: {
          unposted_channel_shared: 0,
          unposted_sharing_unconfirmed: 0,
        },
      });
      return page.runs[0]?.proposals.unposted;
    };
    // By the card's own send, the post it goes under being up.
    expect(
      await unposted(
        [
          ["open", "sent"],
          ["expired", "sent"],
        ],
        "sent",
      ),
    ).toBe(0);
    expect(
      await unposted(
        [
          ["open", "sent"],
          ["open", "failed"],
          ["withdrawn", "uncertain"],
          ["open", "pending"],
          ["open", "sending"],
          ["open", null],
        ],
        "sent",
      ),
    ).toBe(2);
    // With no card: by the post its cards wait for, or by its time.
    for (const [post, count] of [
      ["pending", 0],
      ["sending", 0],
      ["failed", 2],
      ["uncertain", 2],
    ] as const) {
      expect([
        post,
        await unposted(
          [
            ["open", null],
            ["open", null],
          ],
          post,
        ),
      ]).toEqual([post, count]);
    }
    expect(
      await unposted([
        ["open", null],
        ["expired", null],
        ["started", null],
        ["withdrawn", null],
      ]),
    ).toBe(1);
    await client.query(
      `UPDATE task_proposals SET opened_at = now() - interval '2 days',
         expires_at = now() - interval '1 minute'`,
    );
    const [last] = (
      await createPostgresRoutineStore(db).runPage(routine.id, {
        viewer: RUN_READER,
        size: 1,
      })
    ).runs;
    expect(last?.proposals.unposted).toBe(2);
  });

  test("a run counts apart the proposals taken back because Slack did not take them: they went to nobody, whatever took back the rest", async () => {
    const routine = await lookAround();
    const runId = await run(routine.id);
    await propose(runId, "withdrawn", "sent");
    const refused = await propose(runId, "withdrawn", "failed");
    await client.query(
      "UPDATE task_proposals SET withdrawn_reason = 'unposted' WHERE id = $1",
      [refused],
    );
    const page = await createPostgresRoutineStore(db).runPage(routine.id, {
      viewer: RUN_READER,
      size: 1,
    });
    expect(page.runs[0]?.proposals).toMatchObject({
      withdrawn: 2,
      unposted: 1,
      unposted_refused: 1,
    });
    const standing =
      await createPostgresLookAroundStops(db).standingsOfRun(runId);
    expect(standing?.runs.map((r) => r.standings)).toEqual([
      ["withdrawn", "withdrawn"],
    ]);
  });

  test.each(["emergency_stopped", "not_addressed"])(
    "a proposal whose card Werft closed itself (%s) counts as not up, and not as one Slack did not take",
    async (code) => {
      const routine = await lookAround();
      const id = await propose(await run(routine.id), "withdrawn", "failed");
      await client.query(
        "UPDATE task_proposals SET withdrawn_reason = 'unposted' WHERE id = $1",
        [id],
      );
      await client.query("UPDATE slack_outbox SET error_code = $1", [code]);
      const page = await createPostgresRoutineStore(db).runPage(routine.id, {
        viewer: RUN_READER,
        size: 1,
      });
      expect(page.runs[0]?.proposals).toMatchObject({
        unposted: 1,
        unposted_refused: 0,
      });
    },
  );

  test("the next run compares with no marks when Slack did not take one of the latest run's proposals: not with an older run's, nor for longer than that run is the latest", async () => {
    const routine = await lookAround();
    const lastMarks = () =>
      createPostgresRoutineStore(db).lastMarks(routine.id);
    const runMarked = async (mark: string) => {
      const runId = await run(routine.id);
      const marks = [{ sourceId: "s", mark }];
      await client.query(
        "UPDATE routine_runs SET marks = $2, place_reads = '[]' WHERE id = $1",
        [runId, JSON.stringify(marks)],
      );
      return { runId, marks };
    };
    await runMarked("older");
    const latest = await runMarked("latest");
    await propose(latest.runId, "open", "sent");
    const other = await propose(latest.runId, "withdrawn", "failed");
    // Taken back for another reason, it asks for nothing.
    expect(await lastMarks()).toEqual(latest.marks);
    await client.query(
      "UPDATE task_proposals SET withdrawn_reason = 'unposted' WHERE id = $1",
      [other],
    );
    expect(await lastMarks()).toBeNull();
    const next = await runMarked("next");
    expect(await lastMarks()).toEqual(next.marks);
  });

  test("the sums take the routine's runs from the time told, their proposals, and each of their sessions' cost once", async () => {
    const routine = await lookAround();
    const before = await run(routine.id);
    await propose(before, "started");
    const first = await run(routine.id);
    const second = await run(routine.id);
    await propose(first, "started");
    await propose(first, "expired");
    await propose(second, "open");
    const other = await run((await lookAround()).id);
    await propose(other, "started");
    await client.query("UPDATE sessions SET cost_usd = 0.42 WHERE id = $1", [
      world.sessionId,
    ]);
    const since = Date.now() - 60_000;
    await client.query(
      "UPDATE routine_runs SET scheduled_at = to_timestamp($2) WHERE id = $1",
      [first, since / 1000],
    );
    await client.query(
      "UPDATE routine_runs SET scheduled_at = to_timestamp($2) WHERE id = ANY($1)",
      [[second, other], since / 1000 + 1],
    );
    const store = createPostgresRoutineStore(db);
    expect(await store.runSums(routine.id, since)).toEqual({
      teamSince: null,
      runs: 2,
      proposals: 3,
      started: 1,
      costUsd: "0",
    });
    await client.query(
      "UPDATE routine_runs SET session_id = $1 WHERE id = ANY($2)",
      [world.sessionId, [first, second]],
    );
    const { costUsd } = await store.runSums(routine.id, since);
    expect(Number(costUsd)).toBe(0.42);
  });

  test("the sums begin with the time of the agent's managing team, and say when that was", async () => {
    const routine = await lookAround();
    const [before, after] = [await run(routine.id), await run(routine.id)];
    await propose(before, "started");
    await propose(after, "open");
    const hour = 3_600_000;
    const now = Date.now();
    const [first, changed] = [now - 5 * hour, new Date(now - 3 * hour)];
    const at = (id: string, when: number | Date) =>
      client.query("UPDATE routine_runs SET scheduled_at = $2 WHERE id = $1", [
        id,
        new Date(when),
      ]);
    await at(before, now - 4 * hour);
    // Of the very moment of the change, the present team's.
    await at(after, changed);
    await client.query(
      "UPDATE routine_runs SET session_id = $1 WHERE id = $2",
      [world.sessionId, before],
    );
    await client.query(
      "UPDATE sessions SET cost_usd = 5, created_at = $2 WHERE id = $1",
      [world.sessionId, new Date(now - 4 * hour)],
    );
    // The session went on after the change: 3 of its 5.
    await client.exec("SET session_replication_role = replica");
    for (const [costUsd, recordedAt] of [
      [2, now - 4 * hour],
      [3, now - hour],
    ] as const) {
      await db.insert(providerUsage).values({
        exchangeId: crypto.randomUUID(),
        sessionId: world.sessionId as never,
        attemptId: crypto.randomUUID(),
        model: "model-a",
        inputTokens: 1,
        outputTokens: 1,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheCreation1hInputTokens: 0,
        estimated: false,
        costUsd,
        pricedBy: "table",
        recordedAt: new Date(recordedAt),
      });
    }
    await client.exec("SET session_replication_role = origin");
    const store = createPostgresRoutineStore(db);
    const sums = async (since: number) => {
      const { costUsd, ...counts } = await store.runSums(routine.id, since);
      return { ...counts, cost: Number(costUsd) };
    };
    const all = { runs: 2, proposals: 2, started: 1, cost: 5 };
    expect(await sums(first)).toEqual({ teamSince: null, ...all });

    await cameToItsTeam(db, world.agentId, changed);
    const own = { runs: 1, proposals: 1, started: 0, cost: 3 };
    expect(await sums(first)).toEqual({ teamSince: changed, ...own });
    // A month that begins with the change is whole, and its runs' alone.
    expect(await sums(changed.getTime())).toEqual({
      teamSince: null,
      ...own,
      cost: 0,
    });
  });

  test("a run page says what a run's own session cost to who is told that session's cost, and nothing for one it shares", async () => {
    const routine = await lookAround();
    const [first, second] = [await run(routine.id), await run(routine.id)];
    await client.query("UPDATE sessions SET cost_usd = 0.42 WHERE id = $1", [
      world.sessionId,
    ]);
    const setRun = (id: string, sessionId: string | null, tokens: number) =>
      client.query(
        "UPDATE routine_runs SET session_id = $2, session_tokens_at_start = $3 WHERE id = $1",
        [id, sessionId, tokens],
      );
    // A session of no workspace tells its cost to anyone.
    await client.query("UPDATE sessions SET workspace_id = $2 WHERE id = $1", [
      world.sessionId,
      world.workspaceId,
    ]);
    const runsFor = async (viewer: SessionViewer) =>
      (
        await createPostgresRoutineStore(db).runPage(routine.id, {
          viewer,
          size: 10,
        })
      ).runs;
    const costs = async () => {
      const runs = await runsFor({ ...RUN_READER, keyAgentId: world.agentId });
      return [first, second].map((id) => {
        const cost = runs.find((one) => one.id === id)?.costUsd;
        return cost == null ? cost : Number(cost);
      });
    };
    await setRun(first, world.sessionId, 0);
    expect(await costs()).toEqual([0.42, null]);
    // Work was in the session before the run.
    await setRun(first, world.sessionId, 100);
    expect(await costs()).toEqual([null, null]);
    // Another run went on in the same session.
    await setRun(first, world.sessionId, 0);
    await setRun(second, world.sessionId, 500);
    expect(await costs()).toEqual([null, null]);
    // Shared with people named alone, the session is not the reader's to see.
    await setRun(second, null, 0);
    expect(await costs()).toEqual([0.42, null]);
    await client.query(
      "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope) SELECT id, owner_id, workspace_id, 'people' FROM sessions WHERE id = $1",
      [world.sessionId],
    );
    expect(await costs()).toEqual([null, null]);
    // Someone it is shared with opens it from the run, and is told no cost.
    const named = { ...RUN_READER, userId: await person() };
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [world.workspaceId, named.userId],
    );
    await client.query(
      "INSERT INTO session_share_targets (id, workspace_id, session_id, user_id) VALUES ($1, $2, $3, $4)",
      [crypto.randomUUID(), world.workspaceId, world.sessionId, named.userId],
    );
    const shared = await runsFor(named);
    expect(shared.find((one) => one.id === first)).toMatchObject({
      sessionId: world.sessionId,
      costUsd: null,
    });
  });
});

describe("look-around standings", () => {
  test("each run since it came on, oldest first, with its proposals read as ignored when expired and as they are otherwise", async () => {
    const routine = await lookAround();
    const first = await run(routine.id);
    const second = await run(routine.id);
    const quiet = await run(routine.id);
    // One a person started counts for nothing here.
    const store = createPostgresRoutineStore(db);
    const own = await store.runNowAudited(
      world.workspaceId,
      routine.id,
      { block: null },
      {
        principal: { ownerId: world.workspaceId },
        receiptId: crypto.randomUUID(),
        teamChangedAt: null,
      },
    );
    if (own === null || typeof own === "string" || "block" in own)
      throw new Error("no run");
    await store.finishRun(own.runId, "ended");
    await propose(own.runId, "expired");
    await propose(first, "expired");
    await propose(first, "withdrawn");
    await propose(second, "started");
    await propose(second, "open");
    const stops = createPostgresLookAroundStops(db);
    const standing = await stops.standingsOfRun(second);
    expect(standing?.routine.id).toBe(routine.id);
    expect(standing?.resumedAt).toBeNull();
    expect(
      standing?.runs.map((r) => [r.run.id, [...r.standings].sort()]),
    ).toEqual([
      [first, ["ignored", "withdrawn"]],
      [second, ["open", "started"]],
      [quiet, []],
    ]);
  });

  test("a proposal whose card never went up is not ignored: a run of none that did counts for nothing, one partly up counts those that did", async () => {
    const routine = await lookAround();
    const unseen = await run(routine.id);
    for (const card of [null, "pending", "failed", "uncertain"] as const) {
      await propose(unseen, "expired", card);
    }
    const partly = await run(routine.id);
    await propose(partly, "expired", "failed");
    await propose(partly, "expired");
    // Still to go up, it may be answered yet.
    const waiting = await run(routine.id);
    await propose(waiting, "open", "pending");
    const standing =
      await createPostgresLookAroundStops(db).standingsOfRun(partly);
    expect(standing?.runs.map((r) => [r.run.id, r.standings])).toEqual([
      [unseen, []],
      [partly, ["ignored"]],
      [waiting, ["open"]],
    ]);
  });

  test("one pressed while it was open is not ignored once its time goes by; a press after that, or through another agent, changes nothing", async () => {
    const routine = await lookAround();
    const proposals = createPostgresTaskProposalStore(db);
    const note = (proposalId: TaskProposalId, agentId = world.agentId) =>
      proposals.notePress({ proposalId, agentId });
    const pressed = await run(routine.id);
    await note(await propose(pressed, "open"));
    const elsewhere = await run(routine.id);
    await note(await propose(elsewhere, "open"), crypto.randomUUID());
    await client.query(
      "UPDATE task_proposals SET state = 'expired', ended_at = now()",
    );
    const late = await run(routine.id);
    await note(await propose(late, "expired"));
    const standing =
      await createPostgresLookAroundStops(db).standingsOfRun(late);
    expect(standing?.runs.map((r) => [r.run.id, r.standings])).toEqual([
      [pressed, ["expired"]],
      [elsewhere, ["ignored"]],
      [late, ["ignored"]],
    ]);
  });

  test("a turn back on counts only the runs after it", async () => {
    const routine = await lookAround();
    const before = await run(routine.id);
    await propose(before, "expired");
    const store = createPostgresRoutineStore(db);
    await store.pause(routine.id, "person");
    await store.resume(routine.id, Date.now() - DAY, true);
    const after = await run(routine.id);
    const standing =
      await createPostgresLookAroundStops(db).standingsOfRun(after);
    expect(standing?.resumedAt).not.toBeNull();
    expect(standing?.runs.map((r) => r.run.id)).toEqual([after]);
    // The run before still names its routine, which is judged the same way.
    expect(
      (
        await createPostgresLookAroundStops(db).standingsOfRun(before)
      )?.runs.map((r) => r.run.id),
    ).toEqual([after]);
  });

  test("a task routine, and a look-around routine not on, has no standings", async () => {
    const task = await lookAround("task");
    const taskRun = await run(task.id);
    const paused = await lookAround();
    const pausedRun = await run(paused.id);
    await createPostgresRoutineStore(db).pause(paused.id, "person");
    const stops = createPostgresLookAroundStops(db);
    expect(await stops.standingsOfRun(taskRun)).toBeNull();
    expect(await stops.standingsOfRun(pausedRun)).toBeNull();
    expect(await stops.standingsOfRun(crypto.randomUUID())).toBeNull();
  });
});

describe("the pause for ignored runs", () => {
  test("pauses an on look-around routine as ignored, once", async () => {
    const routine = await lookAround();
    const stops = createPostgresLookAroundStops(db);
    const paused = await stops.pauseIgnored(routine.id, null);
    expect([paused?.state, paused?.pausedReason]).toEqual([
      "paused",
      "ignored",
    ]);
    expect(await stops.pauseIgnored(routine.id, null)).toBeNull();
  });

  test("a routine turned on again since its standings were read is left on", async () => {
    const routine = await lookAround();
    await run(routine.id);
    const stops = createPostgresLookAroundStops(db);
    const read = await stops.standingsOfRun(
      (await createPostgresRoutineStore(db).runs(routine.id))[0]?.id ?? "",
    );
    const store = createPostgresRoutineStore(db);
    await store.pause(routine.id, "person");
    await store.resume(routine.id, Date.now() + DAY, true);
    expect(
      await stops.pauseIgnored(routine.id, read?.resumedAt ?? null),
    ).toBeNull();
    const now = await stops.standingsOfRun(
      (await store.runs(routine.id))[0]?.id ?? "",
    );
    // Read again, the stamp it carries pauses it.
    expect(now?.resumedAt).not.toBeNull();
    expect(
      (await stops.pauseIgnored(routine.id, now?.resumedAt ?? null))?.state,
    ).toBe("paused");
  });

  test("only a look-around routine may be paused as ignored", async () => {
    const task = await lookAround("task");
    expect(
      await createPostgresLookAroundStops(db).pauseIgnored(task.id, null),
    ).toBeNull();
    await expect(
      client.query(
        "UPDATE routines SET state = 'paused', paused_reason = 'ignored' WHERE id = $1",
        [task.id],
      ),
    ).rejects.toThrow(/routines_state_check/);
  });

  test("a turn back on stamps resumed_at", async () => {
    const routine = await lookAround();
    const store = createPostgresRoutineStore(db);
    await store.pause(routine.id, "person");
    const at = async () =>
      (
        await client.query<{ resumed_at: Date | null }>(
          "SELECT resumed_at FROM routines WHERE id = $1",
          [routine.id],
        )
      ).rows[0]?.resumed_at;
    expect(await at()).toBeNull();
    await store.resume(routine.id, Date.now() + DAY, true);
    expect(await at()).toBeInstanceOf(Date);
  });
});
