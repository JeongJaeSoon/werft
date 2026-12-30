// The first word a person sends after a stop goes on with the work that was
// stopped: once the request of that work is deleted, what came of either goes.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { webSessionIdSchema } from "@werft-ai/contracts";
import type { Caller, ChangedOutput } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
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
import { deliverTurn, testWorkerGateway } from "../testing/gateway.ts";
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

type End = { status: "completed" | "interrupted"; reason: string | null };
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
  const { worker } = await claimLaunch(db, gateway, id);
  const owner = await person(db, stage.workspaceId, "owner");
  const scene = sessionAtWork(() => ({ db, gateway, owner }));

  let revision = -1;
  /** The turn at work writes `out/<turn>.csv` and ends. */
  const ends = async (turn: number, { status, reason }: End = DONE) => {
    const before = reason === "interrupted_before_input";
    if (!before) revision += 1;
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
  const takes = async (turn: number) =>
    expect(await deliverTurn(gateway, worker)).toBe(String(turn));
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
  const cancels = async (
    more: { restart?: true; turn?: string } = {},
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
  const running = { ...worker, sessionId: id, turnId: "2" };
  return {
    ...{ id, running, scene, stops, interrupts, cancels },
    ...{ says, takes, ends, runs, deletes, gone },
  };
}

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

test("[보안] a word taken out leaves the work to the next one", async () => {
  const at = await atWork();
  await at.stops.Slack(2);
  await at.ends(2, STOPPED);
  await at.says("go on");
  await at.runs(3);
  await at.cancels({ turn: "3" });
  await at.says("go on with the other half");
  expect(await at.gone()).toEqual([2, 3, 4]);
});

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
  ["starting over", { restart: true }],
  ["taking the message out", { turn: "2" }],
] as const)("%s leaves the next word a new request", async (_, how) => {
  const at = await atWork();
  await at.cancels(how);
  await at.ends(2, STOPPED);
  await at.says("something else");
  expect(await at.gone()).toEqual([2]);
});
