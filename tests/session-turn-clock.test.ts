/**
 * The time a session's turn is told, from the row the database hands out to
 * what the worker gives the engine: the api's own wiring and gateway, and the
 * worker's own host. Only Slack and the engine are stand-ins.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { RoutineLocalTime, RoutineTimeZone } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { FOLLOW_UP_CHANNEL } from "@werft-ai/db/testing/follow-ups";
import { finishTurn, testWorkerGateway } from "@werft-ai/db/testing/gateway";
import { idOf } from "@werft-ai/db/testing/people";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
  sendInput,
} from "@werft-ai/db/testing/sessions";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import {
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../apps/control-host/src/testing/woken-turns.ts";
import { wireSlackTurns } from "../apps/control-host/src/wiring/worker-turns.ts";
import { FakeWorkerGateway } from "../apps/worker/src/testing/fake-gateway.ts";
import { noWorkspace } from "../apps/worker/src/testing/no-workspace.ts";
import { ScriptedRun } from "../apps/worker/src/testing/scripted-run.ts";
import { WorkerHost } from "../apps/worker/src/worker-host.ts";

let client: Awaited<ReturnType<typeof migratedPGlite>>;
let w: WokenTurnWorld;
beforeAll(async () => {
  client = await migratedPGlite();
  w = await wokenTurnWorld(client);
}, 60_000);
afterAll(async () => {
  await client.close();
});

const routineIn = async (timeZone: string) =>
  (
    await schema.createPostgresRoutineStore(w.db).create({
      id: randomUUID(),
      workspaceId: w.world.workspaceId,
      agentId: w.world.agentId,
      createdByUserId: null,
      name: `morning report ${timeZone}`,
      instructions: "report on the day",
      schedule: { kind: "daily", time: "07:00" as RoutineLocalTime },
      timeZone: timeZone as RoutineTimeZone,
      installationId: w.place.installationId,
      channelId: FOLLOW_UP_CHANNEL,
      threadTs: null,
      talk: null,
      runTokenMax: null,
      kind: "task",
      sources: null,
      nextRunAt: Date.now(),
    })
  ).id;

/** The notes the worker's engine gets with inputs handed out as these were. */
async function givenToEngine(
  handed: readonly { message: string; clock_note?: string | undefined }[],
) {
  const gateway = new FakeWorkerGateway();
  for (const { message, clock_note } of handed) {
    gateway.enqueue(
      message,
      clock_note === undefined ? {} : { clockNote: clock_note },
    );
  }
  const run = new ScriptedRun();
  run.onSend = (sent) =>
    run.push({
      type: "turn.ended",
      turn: {
        isError: false,
        abortedByStop: false,
        budgetExceeded: false,
        engineResult: { outcome: "done" },
        cost: { countRestarted: false, unknown: true },
        inputs: [sent.uuid],
      },
    });
  await new WorkerHost({
    checkpoints: { restorePlan: async () => ({ mode: "new" }) } as never,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: { info() {}, warn() {}, error() {} },
    runtimes: { launcherFor: () => ({ start: () => run }) },
    timeouts: {
      answerPollIntervalMs: 2,
      claimTimeoutMs: 200,
      drainTimeoutMs: 50,
      heartbeatIntervalMs: 10_000,
      idleTimeoutMs: 60,
      maxTurnMs: 60_000,
      nextInputRetryTimeoutMs: 60_000,
      nextInputWaitMs: 15,
      questionTimeoutMs: 2_000,
      requestTimeoutMs: 1_000,
      startupTimeoutMs: 60_000,
    },
    workspace: noWorkspace,
  }).runLoop();
  return run.inputs.map(({ note }) => note);
}

test("each turn's engine is told the day of its routine, of the browser it was asked from or of its person, a new day past midnight, and UTC by name where nobody's zone is known", async () => {
  // As in an installation with other sessions: no turn's row id is its sequence.
  await client.query("SELECT setval('turns_id_seq', 1000)");
  // Each session's asker, and its turns: handed out when, and told what.
  const asked = [
    {
      // 07:00 on Monday in Tokyo, Sunday still in UTC.
      asker: ["routine", await routineIn("Asia/Tokyo")],
      turns: [
        ["2026-12-27T22:00:00Z", "Monday, 2026-12-28 07:00 (Asia/Tokyo)"],
      ],
    },
    {
      asker: ["routine", await routineIn("America/Los_Angeles")],
      turns: [
        [
          "2026-12-28T07:00:00Z",
          "Sunday, 2026-12-27 23:00 (America/Los_Angeles)",
        ],
      ],
    },
    {
      // Who asks in Slack is this user too, by their linked account.
      asker: ["user", w.person.userId],
      turns: [
        ["2026-12-28T14:59:00Z", "Monday, 2026-12-28 23:59 (Asia/Seoul)"],
        ["2026-12-28T15:00:00Z", "Tuesday, 2026-12-29 00:00 (Asia/Seoul)"],
      ],
    },
    {
      // Linked to no Slack account.
      asker: ["user", idOf(w.admin)],
      turns: [["2026-12-28T15:00:00Z", "Monday, 2026-12-28 15:00 (UTC)"]],
    },
    {
      // From a browser in Tokyo, before 09:00 there: over the Slack profile's.
      asker: ["user", w.person.userId],
      sentFrom: "Asia/Tokyo",
      turns: [
        ["2026-12-27T23:59:00Z", "Monday, 2026-12-28 08:59 (Asia/Tokyo)"],
      ],
    },
    {
      // And with no Slack account to ask.
      asker: ["user", idOf(w.admin)],
      sentFrom: "Asia/Tokyo",
      turns: [
        ["2026-12-27T23:59:00Z", "Monday, 2026-12-28 08:59 (Asia/Tokyo)"],
      ],
    },
  ] as const;

  let now = new Date();
  const botToken = randomBytes(8).toString("hex");
  const warned: unknown[] = [];
  const { gateway: slackTurns } = wireSlackTurns(
    {
      db: w.db,
      appStore: {
        findForAgent: async () => ({
          installation: { status: "verified" },
          app: { status: "active" },
        }),
      },
      secrets: () => ({ get: async () => botToken }),
      slack: { timeZoneOf: async () => "Asia/Seoul" },
      logger: { warn: (...line: unknown[]) => warned.push(line) },
      now: () => now,
    } as unknown as Parameters<typeof wireSlackTurns>[0],
    { readOutputs: async () => null } as never,
    undefined,
  );
  const gateway = testWorkerGateway(w.db, sampleAppCatalog([TEST_MODEL]), {
    clockNote: slackTurns.clockNote,
  });
  for (const { asker, turns, ...from } of asked) {
    const sessionId = await queuedSession(w.db, {
      principal: w.admin,
      agentReleaseId: await activeRelease(),
    });
    for (const _ of turns.slice(1)) {
      await sendInput(w.db, w.admin, sessionId, "what day is it");
    }
    const rows = await w.db
      .update(schema.turns)
      .set({
        requesterKind: asker[0],
        requesterId: asker[1],
        timeZone: "sentFrom" in from ? from.sentFrom : null,
      })
      .where(eq(schema.turns.sessionId, sessionId))
      .returning({ id: schema.turns.id, sequence: schema.turns.sequence });
    expect(rows.filter(({ id, sequence }) => id === sequence)).toEqual([]);
    const { worker } = await claimLaunch(w.db, gateway, sessionId);
    const handed = [];
    for (const [at] of turns) {
      now = new Date(at);
      const { input } = await gateway.nextInput(worker.principal, worker.scope);
      if (!input) throw new Error(`no input handed out for ${asker[0]}`);
      handed.push(input);
      await finishTurn(gateway, worker, input.turn_id);
    }
    const notes = await givenToEngine(handed);
    expect(
      notes.map((note) => note?.match(/^It is now (.+?\))\. /)?.[1]),
    ).toEqual(turns.map(([, told]) => told));
  }
  expect(warned).toEqual([]);
}, 60_000);

async function activeRelease(): Promise<string> {
  const [agent] = await w.db
    .select({ releaseId: schema.agents.activeReleaseId })
    .from(schema.agents)
    .where(eq(schema.agents.id, w.world.agentId));
  if (!agent?.releaseId) throw new Error("the agent has no release");
  return agent.releaseId;
}
