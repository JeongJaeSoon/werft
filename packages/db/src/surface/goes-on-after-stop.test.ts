// The first word a person sends after a stop goes on with the work that was
// stopped: once the request of that work is deleted, what came of either goes.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  TURN_PERMISSION_REVOKED_REASON,
  TURN_REQUEST_DENIED_REASON,
  TURN_REQUESTER_DISABLED_REASON,
  TURN_SOURCE_DELETED_REASON,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import {
  type Caller,
  type ChangedOutput,
  receiptActorOf,
  type StopQueuedInput,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionStops,
  createPostgresSessionUnitOfWork,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
  createWithheldFilesReader,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { CUT_TURN_RETRY_SINCE_KEY } from "../sessions/cut-turn-retry-since.ts";
import { interruptTurn } from "../sessions/interrupt-control.ts";
import { deliverTurn, testWorkerGateway } from "../testing/gateway.ts";
import { workerLeaves } from "../testing/launches.ts";
import { person } from "../testing/people.ts";
import { BY_ROUTINE, sessionAtWork } from "../testing/session-at-work.ts";
import { claimLaunch, sampleAppCatalog } from "../testing/sessions.ts";
import {
  FIRST_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  slackAcceptanceStage,
  slackOriginAt,
  slackReply,
  slackStart,
} from "../testing/slack-acceptance.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";
import { judgedTurnsOf, withoutWithheldCalls } from "./withheld-files.ts";

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

/** Since when a host marked what a turn let out: only then is it run again. */
const marksSince = (value: SQL) =>
  db
    .insert(schema.installationConfig)
    .values({ key: CUT_TURN_RETRY_SINCE_KEY, value })
    .onConflictDoUpdate({
      target: schema.installationConfig.key,
      set: { value },
    });
const marksTraces = () =>
  marksSince(sql`to_jsonb(clock_timestamp() - interval '1 hour')`);
const marksNoTraces = () =>
  marksSince(sql`to_jsonb(clock_timestamp() + interval '1 hour')`);

type End = {
  status: "completed" | "interrupted" | "failed";
  reason: string | null;
};
const DONE: End = { status: "completed", reason: null };
const STOPPED: End = { status: "interrupted", reason: "interrupted" };

/** A thread whose first request is done, and whose second is at work. */
async function atWork() {
  const stage = await slackAcceptanceStage(db);
  const { actor } = stage.caller;
  if (!actor) throw new Error("no actor");
  const onTheWeb = {
    ...stage.caller,
    subject: { ...stage.caller.subject, surface: { kind: "web" } },
    actor: {
      userId: actor.userId,
      webSessionId: webSessionIdSchema.parse(randomUUID()),
    },
  } as Caller;
  const work = createPostgresSessionUnitOfWork(db);
  let made: ChangedOutput[] = [];
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]), {
    pending: createPostgresWorkerPendingStore(db),
    checkpoints: {
      verify: async () => ({ status: "verified", changedOutputs: made }),
    },
  });
  const started = await work.acceptInputAtomic(slackStart(stage));
  if (started.outcome !== "accepted") throw new Error(started.outcome);
  const id = started.response.session_id;
  let { worker } = await claimLaunch(db, gateway, id);
  const owner = await person(db, stage.workspaceId, "owner");
  const scene = sessionAtWork(() => ({ db, gateway, owner }));
  let away = false;
  /** The worker goes, and what it was at is lost: the next turn has another. */
  const loses = async () => {
    await workerLeaves(db, id);
    away = true;
  };

  /** The turn at work writes `out/<turn>.csv` and ends. */
  const ends = async (turn: number, { status, reason }: End = DONE) => {
    const before = reason === "interrupted_before_input";
    const [saved] = await db
      .select({ revision: schema.sessions.checkpointRevision })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, id));
    const revision = (saved?.revision ?? -1) + 1;
    made = [{ path: `out/${turn}.csv`, sha256: null }];
    await gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: String(turn),
      finalize_key: `${worker.scope.attempt_id}:${turn}`,
      final_source_sequence: 0,
      terminal: { status, reason, result: null, usage: null },
      checkpoint: before
        ? null
        : {
            revision,
            manifest_ref: `manifests/${id}/${revision}`,
            manifest_sha256: "c".repeat(64),
          },
    });
  };
  const takes = async (turn: number) => {
    if (away) {
      // It is not to wait out what a lost worker costs.
      await db
        .update(schema.sessions)
        .set({ restoreRetryAt: null })
        .where(eq(schema.sessions.id, id));
      const { worker: next } = await claimLaunch(db, gateway, id, {
        egress_start_bind: true,
        workspace_restore: true,
      });
      worker = next;
      away = false;
    }
    expect(await deliverTurn(gateway, worker)).toBe(String(turn));
  };
  const runs = async (turn: number, end?: End) => {
    await takes(turn);
    await ends(turn, end);
  };
  let said = 1;
  const tsOf = (nth: number) => FIRST_TS.replace(/100$/, `${nth}00`);
  /** A person writes in the thread, where the first request is the 1st. */
  const says = async (message: string) => {
    said += 1;
    const ts = tsOf(said);
    const sent = await work.appendInputAtomic(
      slackReply(stage, id, {
        idempotencyKey: `${SLACK_TEAM}:${SLACK_CHANNEL}:${ts}`,
        origin: slackOriginAt(ts, {
          topic: { topicId: stage.topicId, engagement: "bound" },
        }),
        message,
      }),
    );
    expect(sent.outcome).toBe("accepted");
  };
  const interrupts = async (turn: number, key: string = randomUUID()) => {
    const { outcome } = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: onTheWeb,
      sessionId: id,
      idempotencyKey: key,
      payloadHash: key,
      targetTurnId: String(turn),
    });
    expect(outcome).toBe("accepted");
  };
  /** A person goes on with the lost turn by [Continue]. */
  const continues = async (turn: number) => {
    const webSessionId = webSessionIdSchema.parse(randomUUID());
    const signedIn = owner.actor;
    if (!signedIn) throw new Error("no owner");
    const sent = await work.appendInputAtomic({
      principal: { ...owner, actor: { ...signedIn, webSessionId } },
      sessionId: id,
      idempotencyKey: randomUUID(),
      payloadHash: "continue",
      message: "",
      continueTurn: turn,
      limits: { storageLimitBytes: 1e15 },
    });
    expect(sent.outcome).toBe("accepted");
  };
  const cancels = async (
    more: Partial<StopQueuedInput> = {},
    key: string = randomUUID(),
  ) => {
    const { outcome } = await createPostgresSessionStops(db).cancelQueued({
      principal: stage.caller,
      sessionId: id,
      idempotencyKey: key,
      ...more,
    });
    expect(outcome).toBe("cancelled");
  };
  /** Starts the session over: [Start over] and `!restart` ask the same. */
  const startsOver = async () => {
    const key = randomUUID();
    await cancels({ restart: true }, key);
    // The new context is another worker's.
    await loses();
  };
  /**
   * The stops of the session as rows from before `held_by` have them: an
   * interrupt by its receipt alone, and one in a thread from when its
   * transaction began, to the microsecond: `sooner` than it settled what
   * waited, or in the same millisecond.
   */
  const asKeptBefore = async (sooner = 3) => {
    await db.execute(sql`DELETE FROM session_stops
      WHERE session_id = ${id}::uuid AND kind = 'interrupt'`);
    await db.execute(sql`UPDATE session_stops SET held_by = NULL,
        created_at = created_at - ${sooner} * interval '1 millisecond'
          + interval '400 microseconds'
      WHERE session_id = ${id}::uuid`);
  };
  /** The two places a person stops the work in, as each asks the store. */
  const stops = {
    web: (turn: number) => interrupts(turn),
    Slack: async (turn: number) => {
      const key = randomUUID();
      await cancels({}, key);
      await interrupts(turn, key);
    },
  };
  const deletes = (nth = 2) =>
    createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: stage.workspaceId,
      teamId: SLACK_TEAM,
      channelId: SLACK_CHANNEL,
      ts: tsOf(nth),
      at: new Date(),
    });
  /** The turns whose work goes, once the person's `nth` message is deleted. */
  const gone = async (nth = 2) => {
    expect((await judgedTurnsOf(db, id)).turns).toEqual(new Set());
    await deletes(nth);
    return [...(await judgedTurnsOf(db, id)).turns].sort((a, b) => a - b);
  };

  await runs(1);
  await says("make the table");
  await takes(2);
  await scene.bind(worker.scope.attempt_id);
  const running = { ...worker, sessionId: id, turnId: "2" };
  return {
    ...{ id, stage, running, scene, stops, interrupts, cancels, startsOver },
    ...{ says, takes, ends, runs, deletes, gone },
    ...{ loses, continues, asKeptBefore },
  };
}
type AtWork = Awaited<ReturnType<typeof atWork>>;

/** The second request waits for an answer. */
const waits = async (at: AtWork) => {
  const asked = await at.scene.asks(at.running);
  await at.scene.parks(at.running, asked);
  return asked;
};

/** Of the turns: whose file, answer's files, tool record, message are not given. */
async function withheld(id: string, turns: readonly number[]) {
  const files = await createWithheldFilesReader(db).withheldFiles(id);
  const calls = await Promise.all(
    turns.map(async (turn) =>
      JSON.stringify(
        await withoutWithheldCalls(db, id, [
          {
            event: "tool_use",
            data: {
              turn_id: String(turn),
              data: { name: "Write", input: { text: "row" }, tool_use_id: "t" },
            },
          } as never,
        ]),
      ),
    ),
  );
  return {
    files: turns.filter((turn) => files.output(`out/${turn}.csv`) !== null),
    answers: turns.filter((turn) => files.turn(turn) !== null),
    calls: turns.filter((_, index) => !calls[index]?.includes("row")),
    messages: turns.filter((turn) => files.message(turn) !== null),
  };
}

const PLACES = ["web", "Slack"] as const;

test.each(PLACES)(
  "[보안] stopped in %s, the work goes on with the first word since, and what is asked once that is done is new",
  async (place) => {
    const at = await atWork();
    await at.stops[place](2);
    await at.ends(2, STOPPED);
    await at.says("go on");
    await at.runs(3);
    await at.says("something else");
    await at.runs(4);
    const turns = [1, 2, 3, 4];
    expect(await withheld(at.id, turns)).toEqual({
      files: [],
      answers: [],
      calls: [],
      messages: [],
    });
    await at.deletes();
    expect(await withheld(at.id, turns)).toEqual({
      files: [2, 3],
      answers: [2, 3],
      calls: [2, 3],
      // What the person wrote since is their own.
      messages: [2],
    });
  },
);

test.each(PLACES)(
  "[보안] stopped in %s once more, the work goes on with the next word",
  async (place) => {
    const at = await atWork();
    await at.stops[place](2);
    await at.ends(2, STOPPED);
    await at.says("go on");
    await at.takes(3);
    await at.stops[place](3);
    await at.ends(3, STOPPED);
    await at.says("go on again");
    await at.runs(4);
    await at.says("something else");
    await at.runs(5);
    expect(await at.gone()).toEqual([2, 3, 4]);
  },
);

test.each(PLACES)(
  "[보안] work that waited for an answer when it was stopped in %s goes on with the first word since",
  async (place) => {
    const at = await atWork();
    await at.scene.parks(at.running, await at.scene.asks(at.running));
    await (place === "web" ? at.interrupts(2) : at.cancels());
    await at.says("go on");
    expect(await at.gone()).toEqual([2, 3]);
  },
);

test("[보안] a run that was to go on with the work is stopped with it", async () => {
  const at = await atWork();
  await at.ends(2);
  await at.cancels();
  await at.says("and the chart");
  await at.takes(3);
  const running = { ...at.running, turnId: "3" };
  const asked = await at.scene.asks(running);
  await at.scene.parks(running, asked);
  await at.scene.answers(running, asked, "allow");
  expect(await at.scene.queued(at.id)).toHaveLength(1);
  await at.cancels();
  await at.says("go on");
  expect(await at.gone(3)).toEqual([3, 4, 5]);
});

test("a stop with no turn at work leaves the next word a new request", async () => {
  const at = await atWork();
  const asked = await at.scene.asks(at.running);
  await at.scene.answers(at.running, asked, "allow");
  await at.ends(2);
  await at.cancels();
  await at.says("something else");
  expect(await at.gone()).toEqual([2]);
});

test("a message a stop took back before its turn leaves the next one a new request", async () => {
  const at = await atWork();
  await at.ends(2);
  await at.says("and this");
  await at.cancels();
  await at.says("something else");
  expect(await at.gone(3)).toEqual([3]);
});

test("[보안] a message a stop took back goes with the turn that was told of it", async () => {
  const at = await atWork();
  await at.ends(2);
  await at.says("and this");
  await at.cancels();
  await at.says("something else");
  await at.takes(4);
  expect(await at.gone(3)).toEqual([3, 4]);
});

test("a turn that was done all the same leaves the next word a new request", async () => {
  const at = await atWork();
  await at.stops.web(2);
  await at.ends(2);
  await at.says("something else");
  expect(await at.gone()).toEqual([2]);
});

test("[보안] a routine's run since the stop is no word: the first person's is", async () => {
  const at = await atWork();
  await at.stops.Slack(2);
  await at.ends(2, STOPPED);
  await at.scene.sends(at.id, "the weekly report", {
    ...BY_ROUTINE,
    channel: "api",
  });
  await at.says("go on");
  expect(await at.gone()).toEqual([2, 4]);
});

test("[보안] a word taken out at work leaves the work to the next one", async () => {
  const at = await atWork();
  await at.stops.Slack(2);
  await at.ends(2, STOPPED);
  await at.says("go on");
  await at.takes(3);
  await at.cancels({ turn: "3" });
  await at.ends(3, STOPPED);
  await at.says("go on with the other half");
  expect(await at.gone()).toEqual([2, 3, 4]);
});

test("a word taken out once it was done took the work on: the next is a new request", async () => {
  const at = await atWork();
  await at.stops.Slack(2);
  await at.ends(2, STOPPED);
  await at.says("go on");
  await at.runs(3);
  await at.says("something else");
  await at.runs(4);
  await at.cancels({ turn: "3" });
  expect(await at.gone()).toEqual([2, 3]);
});

test("a word that waited for an answer and went on to its end took the work on, taken out after or not", async () => {
  const at = await atWork();
  await at.stops.Slack(2);
  await at.ends(2, STOPPED);
  await at.says("go on");
  await at.takes(3);
  const running = { ...at.running, turnId: "3" };
  const asked = await at.scene.asks(running);
  await at.scene.parks(running, asked);
  await at.loses();
  await at.scene.answers(running, asked, "allow");
  await at.runs(4);
  await at.says("something else");
  await at.runs(5);
  await at.cancels({ turn: "3" });
  expect(await at.gone()).toEqual([2, 3, 4]);
});

describe.each(PLACES)("stopped in %s", (place) => {
  test("[보안] with the interrupt kept by its receipt alone, the work goes on with the first word since", async () => {
    const at = await atWork();
    await at.stops[place](2);
    await at.ends(2, STOPPED);
    await at.asKeptBefore();
    await at.says("go on");
    await at.runs(3);
    await at.says("something else");
    expect(await at.gone()).toEqual([2, 3]);
  });

  test.each([0, 3])(
    "[보안] as it waited for an answer, with no hold kept (%d ms sooner), the work goes on with the first word since",
    async (sooner) => {
      const at = await atWork();
      await waits(at);
      await (place === "web" ? at.interrupts(2) : at.cancels());
      await at.asKeptBefore(sooner);
      await at.says("go on");
      expect(await at.gone()).toEqual([2, 3]);
    },
  );

  test("and then started over, the next word is a new request, and what the stopped work made is still withheld", async () => {
    const at = await atWork();
    await at.stops[place](2);
    await at.ends(2, STOPPED);
    await at.startsOver();
    await at.says("something else");
    await at.runs(3);
    await at.deletes();
    expect((await withheld(at.id, [1, 2, 3])).files).toEqual([2]);
  });

  test("[보안] and started over after a word, that word went on with the work", async () => {
    const at = await atWork();
    await at.stops[place](2);
    await at.ends(2, STOPPED);
    await at.says("go on");
    await at.takes(3);
    await at.stops[place](3);
    await at.ends(3, STOPPED);
    await at.startsOver();
    await at.says("something else");
    expect(await at.gone()).toEqual([2, 3]);
  });

  test("[보안] started over before the stop, the work goes on with the first word since", async () => {
    const at = await atWork();
    await at.ends(2);
    await at.startsOver();
    await at.says("another table");
    await at.takes(3);
    await at.stops[place](3);
    await at.ends(3, STOPPED);
    await at.says("go on");
    expect(await at.gone(3)).toEqual([3, 4]);
  });

  test("[보안] a word sent before the stop and run again since is no word since", async () => {
    await marksTraces();
    const at = await atWork();
    await at.says("and this");
    // In a thread, a stop takes back what waits.
    const key = randomUUID();
    if (place === "Slack") await at.interrupts(2, key);
    else await at.stops.web(2);
    await at.ends(2, STOPPED);
    await at.takes(3);
    await at.loses();
    await at.runs(4);
    await at.says("go on");
    expect(await at.gone()).toEqual([2, 5]);
  });

  test.each([
    ["the platform ran again", false],
    ["a person continued", true],
  ])(
    "a word lost with its worker, which %s to its end, took the work on: the next is a new request",
    async (_, byPerson) => {
      if (!byPerson) await marksTraces();
      else await marksNoTraces();
      const at = await atWork();
      await at.stops[place](2);
      await at.ends(2, STOPPED);
      await at.says("go on");
      await at.takes(3);
      await at.loses();
      if (byPerson) await at.continues(3);
      await at.runs(4);
      await at.says("something else");
      expect(await at.gone()).toEqual([2, 3, 4]);
    },
  );
});

test("[보안] a word that came between the two halves of a stop in Slack goes on with the work", async () => {
  const at = await atWork();
  const key = randomUUID();
  await at.cancels({}, key);
  await at.says("go on");
  await at.interrupts(2, key);
  await at.ends(2, STOPPED);
  expect(await at.gone()).toEqual([2, 3]);
});

/** A member who may stop the turn at work, and not control the session. */
const memberOf = async ({ stage: { workspaceId, agentId } }: AtWork) => {
  const scope = "workspace" as const;
  await db
    .insert(schema.agentUsage)
    .values({ agentId, workspaceId, scope })
    .onConflictDoUpdate({ target: schema.agentUsage.agentId, set: { scope } });
  return person(db, workspaceId, "member");
};

describe("a stop in Slack that named the turn at work", () => {
  test.each([
    ["lost with its worker", (at: AtWork) => at.loses()],
    [
      "failed",
      (at: AtWork) => at.ends(2, { status: "failed", reason: "model_error" }),
    ],
    [
      "out of time",
      (at: AtWork) =>
        at.ends(2, { status: "interrupted", reason: "turn_timeout" }),
    ],
    ["left waiting for an answer", (at: AtWork) => waits(at)],
  ])(
    "[보안] is one, though that was %s before the interrupt came",
    async (_, ended) => {
      const at = await atWork();
      const key = randomUUID();
      await at.cancels({}, key);
      await ended(at);
      await at.interrupts(2, key);
      await at.says("go on");
      expect(await at.gone()).toEqual([2, 3]);
    },
  );

  test("[보안] is one, though the interrupt never came", async () => {
    const at = await atWork();
    await at.cancels();
    await at.loses();
    await at.says("go on");
    expect(await at.gone()).toEqual([2, 3]);
  });

  test("[보안] is one of a person's who may stop no more than that turn", async () => {
    const at = await atWork();
    await at.cancels({ principal: await memberOf(at) });
    await at.loses();
    await at.says("go on");
    expect(await at.gone()).toEqual([2, 3]);
  });

  test("is none where that turn was done all the same", async () => {
    const at = await atWork();
    await at.cancels();
    await at.ends(2);
    await at.says("something else");
    expect(await at.gone()).toEqual([2]);
  });
});

test.each([
  ["starting over", () => ({ restart: true as const })],
  ["taking the message out", () => ({ turn: "2" })],
  [
    "a code channel archived",
    (at: AtWork) => ({
      principal: { ownerId: at.stage.workspaceId } as Caller,
      archived: { bySlackUserId: null },
    }),
  ],
])(
  "%s is no stop where the turn it named was lost before an interrupt came",
  async (_, how) => {
    const at = await atWork();
    await at.cancels(how(at));
    await at.loses();
    await at.says("something else");
    expect(await at.gone()).toEqual([2]);
  },
);

test("an interrupt of a turn that had failed is no stop of it, though another's request lapsed with it", async () => {
  const at = await atWork();
  await at.ends(2, { status: "failed", reason: "model_error" });
  await at.says("and the chart");
  await at.takes(3);
  const running = { ...at.running, turnId: "3" };
  const asked = await at.scene.asks(running);
  await at.scene.parks(running, asked);
  const { pendingRequests } = schema;
  await db
    .update(pendingRequests)
    .set({ expiresAt: sql`now() - interval '1 second'` })
    .where(eq(pendingRequests.requestId, asked));
  await at.stops.web(2);
  await at.says("something else");
  expect(await at.gone()).toEqual([2]);
});

/** What the platform interrupts a turn for, as each of its own ways asks. */
test.each([
  ["a denied call", TURN_REQUEST_DENIED_REASON, true],
  ["a right taken back", TURN_PERMISSION_REVOKED_REASON, false],
  ["a person who left", TURN_REQUESTER_DISABLED_REASON, true],
  ["a source deleted", TURN_SOURCE_DELETED_REASON, false],
] as const)(
  "%s is no stop: the next word is a new request",
  async (_, reason, byPerson) => {
    const at = await atWork();
    await db.transaction(async (tx) => {
      const [session] = await tx
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.id, at.id));
      const [turn] = await tx
        .select()
        .from(schema.turns)
        .where(
          and(eq(schema.turns.sessionId, at.id), eq(schema.turns.sequence, 2)),
        );
      if (!session || !turn) throw new Error("no turn at work");
      await interruptTurn(
        tx as unknown as Database,
        {
          session,
          turn,
          principal: {},
          ownerId: session.ownerId,
          actor: byPerson ? receiptActorOf(at.stage.caller) : null,
          at: new Date(),
          reason,
        },
        {} as never,
      );
    });
    await at.ends(2, STOPPED);
    await at.says("something else");
    expect(await at.gone()).toEqual([2]);
  },
);

test("a call denied as it waited is no stop: the next word is a new request", async () => {
  const at = await atWork();
  await at.scene.denies(at.running, await waits(at));
  await at.says("something else");
  expect(await at.gone()).toEqual([2]);
});

test("a stop in Slack once that call was denied is of the turn at work alone", async () => {
  const at = await atWork();
  await at.scene.denies(at.running, await waits(at));
  await at.says("something else");
  await at.takes(3);
  await at.stops.Slack(3);
  await at.ends(3, STOPPED);
  await at.says("go on");
  expect(await at.gone()).toEqual([2]);
});

test.each([
  ["at work", false],
  ["waiting for an answer", true],
])(
  "a code channel archived with the work %s leaves the next word a new request",
  async (_, waiting) => {
    const at = await atWork();
    if (waiting) await waits(at);
    await at.cancels({
      principal: { ownerId: at.stage.workspaceId } as Caller,
      archived: { bySlackUserId: null },
    });
    if (!waiting) await at.ends(2, STOPPED);
    await at.says("something else");
    expect(await at.gone()).toEqual([2]);
  },
);

test("an interrupt that came once the turn had failed stopped nothing", async () => {
  const at = await atWork();
  await at.ends(2, { status: "failed", reason: "model_error" });
  await at.stops.web(2);
  await at.says("something else");
  expect(await at.gone()).toEqual([2]);
});

/** Stops that are not of the work that waits for an answer. */
test.each([
  ["another turn", (at: AtWork) => at.stops.web(3)],
  ["another message", (at: AtWork) => at.cancels({ turn: "3" })],
  [
    "a member's own input",
    async (at: AtWork) => at.cancels({ principal: await memberOf(at) }),
  ],
])(
  "a stop of %s is none of the work that waits: denied later, it leaves the next word a new request",
  async (_, stop) => {
    const at = await atWork();
    const asked = await waits(at);
    await at.says("and this");
    await at.takes(3);
    await stop(at);
    await at.scene.denies(at.running, asked);
    await at.ends(3, STOPPED);
    await at.says("something else");
    expect(await at.gone()).toEqual([2]);
  },
);

test("[보안] a word the agent never got leaves the work to the next one", async () => {
  const at = await atWork();
  await at.stops.Slack(2);
  await at.ends(2, STOPPED);
  await at.says("go on");
  await at.cancels();
  await at.says("go on after all");
  expect(await at.gone()).toEqual([2, 3, 4]);
});

test("a word sent before the stop is a request of its own", async () => {
  const at = await atWork();
  await at.says("and this");
  await at.stops.web(2);
  await at.ends(2, STOPPED);
  await at.runs(3);
  await at.says("go on");
  expect(await at.gone()).toEqual([2, 4]);
});

test("stopping the same turn twice is one stop", async () => {
  const at = await atWork();
  await at.stops.web(2);
  await at.says("go on");
  await at.stops.web(2);
  await at.ends(2, STOPPED);
  await at.runs(3);
  await at.says("something else");
  expect(await at.gone()).toEqual([2, 3]);
});

test.each([
  ["starting over", { restart: true }, false],
  ["taking the message out", { turn: "2" }, false],
  ["starting over as it waits for an answer", { restart: true }, true],
  ["taking the message out as it waits for an answer", { turn: "2" }, true],
] as const)(
  "%s leaves the next word a new request",
  async (_, how, waiting) => {
    const at = await atWork();
    const key = randomUUID();
    if (waiting) await waits(at);
    await at.cancels(how, key);
    if (!waiting) {
      await at.interrupts(2, key);
      await at.ends(2, STOPPED);
    }
    await at.says("something else");
    expect(await at.gone()).toEqual([2]);
  },
);
