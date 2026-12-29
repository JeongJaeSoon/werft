import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { thinkingSignature } from "@werft-ai/testkit/scripted-messages";
import { docker } from "../conformance/docker.ts";
import { scriptId } from "../conformance/engine.ts";
import { engineFromEnv } from "../conformance/engines.ts";
import { Api, e2eStack } from "../e2e/client.ts";

/**
 * One stage of the upgrade tests/compat/run.sh walks a stack through.
 * Session A lives
 * through all four; what a stage learned for the next is kept in
 * COMPAT_STATE.
 *
 *   1  the old release: A's turn 1 completes and is checkpointed
 *   2  the new schema under the old control-host: A's turn 2 completes and
 *      is checkpointed, then A is paused and its worker goes away. With
 *      COMPAT_STOPS_FIRST the schema is still the old one: run.sh stops the
 *      old servers after this and only then migrates
 *   3  the new proxy: a new session P completes turn 1 on the old worker
 *   4  the new control-host with the old worker image: new sessions B (text)
 *      and T (a command) complete turn 1 on the old worker, and A resumes on
 *      a new old worker whose turn 3 sees turns 1 and 2 in its history
 *
 * run.sh runs 3 and 4 in the order CHANGELOG.md tells, so either may find
 * the other's part still old.
 *
 * Only with a new worker image (COMPAT_NEW_WORKER), the image the release
 * ships, which names the old one's build as one it resumes:
 *
 *   5  still on the old worker: session R's turn 1 thinks and runs a tool, is
 *      checkpointed, and R is paused
 *   6  every launch on the new worker image: R resumes on it, and its turn 2,
 *      which thinks and runs a tool on the new engine, sends the model turn
 *      1's thinking, tool call and result as the old engine got them
 */
const stage = process.env.COMPAT_STAGE;
const statePath = process.env.COMPAT_STATE;
const oldWorker = process.env.COMPAT_OLD_WORKER;
const newWorker = process.env.COMPAT_NEW_WORKER;
if (
  !statePath ||
  !oldWorker ||
  !["1", "2", "3", "4", "5", "6"].includes(stage ?? "") ||
  (Number(stage) > 4 && !newWorker)
) {
  throw new Error(
    "COMPAT_STAGE (1-6), COMPAT_STATE, COMPAT_OLD_WORKER and, from stage 5, COMPAT_NEW_WORKER are set by tests/compat/run.sh",
  );
}

type State = {
  sessionA: string;
  scripts: string[];
  generation?: number | undefined;
  sessionR?: string;
  scriptR?: string;
  generationR?: number | undefined;
};
const readState = (): State => JSON.parse(readFileSync(statePath, "utf8"));
const writeState = (state: State) =>
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);

const engine = engineFromEnv();
// No recovery scope: no stage recovers a session, and from stage 2 the old
// release reads the first owner as an admin, whom it grants none.
const api = new Api(
  await e2eStack({
    needsMessages: false,
    connectionId: engine.connectionId,
    recover: false,
  }),
);
const TIMEOUT = 600_000;

/** The session's worker containers, stopped ones included, newest first. */
async function workers(
  sessionId: string,
): Promise<{ id: string; generation: number; running: boolean }[]> {
  const text = await docker([
    "ps",
    "-a",
    "--filter",
    `label=werft.session-id=${sessionId}`,
    "--format",
    '{{.ID}} {{.Label "werft.generation"}} {{.State}}',
  ]);
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [id = "", generation = "", state = ""] = line.trim().split(" ");
      return {
        id,
        generation: Number(generation),
        running: state === "running",
      };
    })
    .sort((a, b) => b.generation - a.generation);
}

/** The image a container was started from, as the daemon's image id. */
async function imageOf(container: string): Promise<string> {
  return (
    await docker(["inspect", "--format", "{{.Image}}", container])
  ).trim();
}

async function imageId(image: string | undefined): Promise<string> {
  return (
    await docker(["image", "inspect", "--format", "{{.Id}}", image ?? ""])
  ).trim();
}
const oldWorkerImageId = () => imageId(oldWorker);

/** A turn that thinks and runs one command before its answer. */
const toolTurn = (script: string) =>
  engine.prompt({
    id: script,
    commands: [`echo ${script}`],
    final: script,
    thinking: true,
  });

/** Pauses the session and waits until no worker of it runs. */
async function pausedWithoutWorker(sessionId: string): Promise<void> {
  const session = await api.session(sessionId);
  const pause = await api.control(sessionId, "pause", {
    expected_revision: session.revision,
    reason: "worker compatibility",
  });
  expect(pause.status).toBe(202);
  await api.sessionUntil(
    sessionId,
    "is paused",
    (s) => s.admission_state === "paused",
  );
  // The resume must start a worker of its own.
  const deadline = Date.now() + 120_000;
  while ((await workers(sessionId)).some((w) => w.running)) {
    if (Date.now() > deadline) {
      throw new Error(`${sessionId}'s worker is still running after the pause`);
    }
    await Bun.sleep(1_000);
  }
}

/** Sends the next scripted turn and waits until it is checkpointed. */
async function checkpointedTurn(
  sessionId: string,
  script: string,
  turnId: string,
  prompt = engine.prompt({ id: script, commands: [], final: script }),
): Promise<void> {
  const sent = await api.send(sessionId, prompt);
  expect(sent.turn_id).toBe(turnId);
  expect((await api.settledTurn(sessionId, turnId)).status).toBe("completed");
  await api.sessionUntil(
    sessionId,
    `has checkpointed turn ${turnId}`,
    (s) => s.durability.last_checkpointed_turn_id === turnId,
  );
}

/** A new session whose first turn completes on a worker of the old image. */
async function firstTurnOnOldWorker(
  name: string,
  prompt = (script: string) =>
    engine.prompt({ id: script, commands: [], final: script }),
  /** One per command's result, after the first. */
  modelCalls = 1,
): Promise<void> {
  const script = scriptId(name);
  const created = await api.createSession(
    prompt(script),
    undefined,
    engine.repositoryId,
  );
  expect(created.status).toBe(201);
  const sessionId = created.body.session_id;
  expect((await api.settledTurn(sessionId, "1")).status).toBe("completed");
  // A turn that answered without running its command would complete too.
  expect((await engine.modelCalls(script)).length).toBeGreaterThanOrEqual(
    modelCalls,
  );
  const [worker] = await workers(sessionId);
  expect(worker).toBeDefined();
  expect(await imageOf(worker?.id ?? "")).toBe(await oldWorkerImageId());
}

describe(`upgrade stage ${stage} on ${engine.runtimeKind}`, () => {
  if (stage === "1") {
    test(
      "the old release completes and checkpoints session A's first turn",
      async () => {
        const script = scriptId("compat-1");
        const created = await api.createSession(
          engine.prompt({ id: script, commands: [], final: script }),
          undefined,
          engine.repositoryId,
        );
        expect(created.status).toBe(201);
        const sessionA = created.body.session_id;
        expect((await api.settledTurn(sessionA, "1")).status).toBe("completed");
        await api.sessionUntil(
          sessionA,
          "has checkpointed turn 1",
          (s) => s.durability.last_checkpointed_turn_id === "1",
        );
        writeState({ sessionA, scripts: [script] });
      },
      TIMEOUT,
    );
  }

  if (stage === "2") {
    test(
      `the old control-host on the ${process.env.COMPAT_STOPS_FIRST ? "old" : "new"} schema completes turn 2, then pauses session A`,
      async () => {
        const state = readState();
        const script = scriptId("compat-2");
        await checkpointedTurn(state.sessionA, script, "2");
        const [current] = await workers(state.sessionA);
        expect(current).toBeDefined();
        await pausedWithoutWorker(state.sessionA);
        writeState({
          ...state,
          scripts: [...state.scripts, script],
          generation: current?.generation,
        });
      },
      TIMEOUT,
    );
  }

  if (stage === "3") {
    test(
      "a new session's first turn completes on the old worker through the new proxy",
      () => firstTurnOnOldWorker("compat-p"),
      TIMEOUT,
    );
  }

  // The mixed scenes of the v0.6.9 release check, named as there: (a) the
  // old worker under the new control-host, a text turn, a tool turn and a
  // turn that continues a session the old release made. Its (b), a new worker
  // under the old control-host, is an order CHANGELOG.md rules out (the
  // worker image never before the api), so no stage makes it.
  if (stage === "4") {
    test(
      "(a) old worker × new control-host, text: a new session's first turn completes",
      () => firstTurnOnOldWorker("compat-b"),
      TIMEOUT,
    );

    test(
      "(a) old worker × new control-host, tool: a new session's turn runs a command and completes",
      () =>
        firstTurnOnOldWorker(
          "compat-t",
          (script) =>
            engine.prompt({
              id: script,
              commands: [`echo ${script}`],
              final: script,
            }),
          2,
        ),
      TIMEOUT,
    );

    test(
      "(a) old worker × new control-host, continued: session A resumes from its checkpoint on a new old worker and continues the conversation",
      async () => {
        const state = readState();
        const resume = await api.control(state.sessionA, "resume", {
          expected_revision: (await api.session(state.sessionA)).revision,
        });
        expect(resume.status).toBe(202);
        await api.sessionUntil(
          state.sessionA,
          "is active again",
          (s) => s.admission_state === "active",
        );
        const script = scriptId("compat-3");
        await checkpointedTurn(state.sessionA, script, "3");

        // A worker that survived the pause would answer from memory.
        const [worker] = await workers(state.sessionA);
        expect(worker?.generation).toBeGreaterThan(state.generation ?? 0);
        expect(await imageOf(worker?.id ?? "")).toBe(await oldWorkerImageId());

        const calls = await engine.modelCalls(script);
        expect(calls.length).toBeGreaterThan(0);
        for (const call of calls) {
          for (const earlier of state.scripts) {
            expect(call.history).toContain(earlier);
          }
        }
      },
      TIMEOUT,
    );
  }

  if (stage === "5") {
    test(
      "the old worker checkpoints a turn that thinks and runs a tool, then session R is paused",
      async () => {
        const state = readState();
        const script = scriptId("compat-r-1");
        const created = await api.createSession(
          toolTurn(script),
          undefined,
          engine.repositoryId,
        );
        expect(created.status).toBe(201);
        const sessionR = created.body.session_id;
        expect((await api.settledTurn(sessionR, "1")).status).toBe("completed");
        await api.sessionUntil(
          sessionR,
          "has checkpointed turn 1",
          (s) => s.durability.last_checkpointed_turn_id === "1",
        );
        const [worker] = await workers(sessionR);
        expect(await imageOf(worker?.id ?? "")).toBe(await oldWorkerImageId());
        await pausedWithoutWorker(sessionR);
        writeState({
          ...state,
          sessionR,
          scriptR: script,
          generationR: worker?.generation,
        });
      },
      TIMEOUT,
    );
  }

  if (stage === "6") {
    test(
      "session R resumes on the new worker image, which sends the old engine's thinking, tool call and result back and runs a tool of its own",
      async () => {
        const state = readState();
        const sessionR = state.sessionR ?? "";
        const earlier = state.scriptR ?? "";
        const resume = await api.control(sessionR, "resume", {
          expected_revision: (await api.session(sessionR)).revision,
        });
        expect(resume.status).toBe(202);
        await api.sessionUntil(
          sessionR,
          "is active again",
          (s) => s.admission_state === "active",
        );
        const script = scriptId("compat-r-2");
        await checkpointedTurn(sessionR, script, "2", toolTurn(script));

        const [worker] = await workers(sessionR);
        expect(worker?.generation).toBeGreaterThan(state.generationR ?? 0);
        expect(await imageOf(worker?.id ?? "")).toBe(await imageId(newWorker));

        // Turn 1 as the old engine got it: both thinking blocks byte for
        // byte, its tool call and that call's result.
        const turn1 = {
          signatures: [0, 1].map((step) => thinkingSignature(earlier, step)),
          call: `toolu_gate_${earlier}_0`,
        };
        // The engine's own calls, not a side request it makes without tools.
        const calls = (await engine.modelCalls(script)).filter((call) =>
          call.tools.includes("Bash"),
        );
        expect(calls.map((call) => call.step)).toEqual(
          expect.arrayContaining([0, 1]),
        );
        for (const call of calls) {
          expect(call.history).toContain(earlier);
          expect(call.carried?.signatures).toEqual(
            expect.arrayContaining(turn1.signatures),
          );
          expect(call.carried?.tool_uses).toContain(turn1.call);
          expect(call.carried?.tool_results).toContain(turn1.call);
        }
        // The new engine ran turn 2's command and sent its own thinking
        // and the result back.
        const after = calls.find((call) => call.step === 1);
        expect(after?.carried?.signatures).toContain(
          thinkingSignature(script, 0),
        );
        expect(after?.carried?.tool_results).toContain(
          `toolu_gate_${script}_0`,
        );
      },
      TIMEOUT,
    );
  }
});
