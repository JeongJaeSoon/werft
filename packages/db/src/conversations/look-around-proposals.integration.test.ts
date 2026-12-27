import { afterAll, describe, expect, test } from "bun:test";
import type { LookAroundSource, TaskProposalId } from "@werft-ai/contracts";
import type { ClaimedRoutine } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { taskProposals, turns } from "../schema.ts";
import { routineInput, routineWorld } from "../testing/routines.ts";
import { createPostgresLookAroundProposals } from "./look-around-proposals.ts";

// Two calls about one target at once, each on its own connection: the lock
// on the target is all that keeps them from opening two proposals of it.

const integration = testDatabaseUrl() ? describe : describe.skip;

const DAY = 86_400_000;
const SOURCE: LookAroundSource = {
  id: "src-issues",
  kind: "issues",
  repositoryId: crypto.randomUUID(),
};

let database: TempDatabase | undefined;
const pools: Pool[] = [];

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
  await database?.drop();
}, 60_000);

integration("a look-around run's proposals of one target at once", () => {
  test("open one row, however many calls race", async () => {
    database = await createTempDatabase({ prefix: "look_around_lock" });
    const connect = () => {
      const pool = new Pool({ connectionString: database?.url, max: 1 });
      pools.push(pool);
      return drizzle(pool, { schema }) as unknown as Database;
    };
    const db = connect();
    const world = await routineWorld(db);
    const routines = createPostgresRoutineStore(db);
    const routine = await routines.create(
      routineInput(world, { kind: "look_around", sources: [SOURCE] }),
    );
    const claim = await routines.claim(
      ({ routine: due }: ClaimedRoutine) => ({
        start: due.nextRunAt ?? Date.now(),
        skipped: null,
        nextRunAt: (due.nextRunAt ?? Date.now()) + DAY,
      }),
      { routineId: routine.id },
    );
    if (claim?.run == null) throw new Error("no run");
    await routines.attachRunSession(claim.run.id, {
      sessionId: world.sessionId,
      sessionTokensAtStart: 0,
      turnSequence: 1,
      noticeTs: null,
    });
    const attemptId = crypto.randomUUID();
    await db
      .update(turns)
      .set({
        status: "running",
        attemptId,
        startedAt: new Date(),
        requesterKind: "routine",
        requesterId: routine.id,
      })
      .where(and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 1)));

    const outcomes = await Promise.all(
      Array.from({ length: 8 }, (_, n) =>
        createPostgresLookAroundProposals(connect(), {
          openForMs: async () => DAY,
        }).propose(
          {
            sessionId: world.sessionId,
            attemptId,
            requestId: crypto.randomUUID(),
          },
          {
            proposalId: crypto.randomUUID() as TaskProposalId,
            sourceId: SOURCE.id,
            // One issue, named as an issue or a pull request: one target.
            item: { kind: n % 2 === 0 ? "issue" : "pull_request", number: 7 },
            change: { at: Date.now() - 60_000, undated: "" },
            draft: { goal: `look ${n}`, doneWhen: "done", repository: null },
            importance: "medium",
            targetState: null,
          },
        ),
      ),
    );
    expect(outcomes.filter((o) => o.outcome === "opened")).toHaveLength(1);
    expect(
      outcomes.filter((o) => o.outcome !== "opened").map((o) => o.outcome),
    ).toEqual(Array.from({ length: 7 }, () => "skipped"));
    expect(
      await db
        .select({ id: taskProposals.id })
        .from(taskProposals)
        .where(eq(taskProposals.routineRunId, claim.run.id)),
    ).toHaveLength(1);
  }, 60_000);
});
