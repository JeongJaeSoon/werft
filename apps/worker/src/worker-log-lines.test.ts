import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { conversationRuntimeIdSchema } from "@werft-ai/contracts";
import type {
  EngineMessage,
  ScriptedStep,
} from "@werft-ai/runtime-core/testing";
import { installedRuntimes } from "@werft-ai/runtime-registry";
import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import { createConsoleLogger } from "./console-logger.ts";
import { HttpConversationTurnSource } from "./conversation/turn-source.ts";
import { HttpWorkerGatewayClient } from "./gateway-client.ts";
import { loggedMessageOf } from "./message-of.ts";
import { SecretScrubber, scrubbingLogger } from "./secret-scrubber.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import {
  SCRIPTED_KIND,
  scriptedRuntime,
  startScripted,
} from "./testing/scripted-engine.ts";
import { committedOn, resultMessage } from "./testing/sdk-messages.ts";
import { WorkerHost, type WorkerRunSummary } from "./worker-host.ts";
import { check, runGit, type WorkspacePreparer } from "./workspace.ts";

const SESSION_ID = crypto.randomUUID();

const codec = installedRuntimes.find(
  (runtime) => runtime.descriptor.kind === SCRIPTED_KIND,
)?.eventCodec;

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 1_000,
  heartbeatIntervalMs: 10_000,
  idleTimeoutMs: 30,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 5_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

/** An ordinary sentence no one else writes, made for one test. */
const sentence = () => `the quiet harbour of ${crypto.randomUUID()}`;

const said = (message: EngineMessage): ScriptedStep => ({
  type: "emit",
  message: {
    parent_tool_use_id: null,
    session_id: "fake-session",
    ...message,
  },
});

/** Runs a session and answers all the worker wrote, at every level. */
async function linesOf(
  steps: ScriptedStep[],
  overrides: {
    checkpoints?: (gateway: FakeWorkerGateway) => WorkerCheckpointPort;
    input?: string;
    workspace?: WorkspacePreparer;
  } = {},
): Promise<{
  gateway: FakeWorkerGateway;
  log: string;
  summary: WorkerRunSummary;
}> {
  const lines: string[] = [];
  const gateway = new FakeWorkerGateway({ sessionId: SESSION_ID });
  const runtime = scriptedRuntime(steps);
  const host = new WorkerHost({
    checkpoints: (overrides.checkpoints ?? committedOn)(gateway),
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: scrubbingLogger(
      createConsoleLogger({
        level: "debug",
        write: (line) => lines.push(line),
      }),
      () => new SecretScrubber([]),
    ),
    runtimes: {
      launcherFor: () => ({
        start: (launch) => startScripted(runtime, launch),
      }),
    },
    timeouts,
    workspace: overrides.workspace ?? noWorkspace,
    eventCodecFor: () => codec,
  });
  gateway.enqueue(overrides.input ?? "go on");
  const summary = await host.runLoop();
  return { gateway, log: lines.join("\n"), summary };
}

test("a turn's input, answer, tool call and tool result are in no log line", async () => {
  const marker = sentence();
  const { gateway, log } = await linesOf(
    [
      { type: "await-input" },
      said({
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: marker },
            {
              type: "tool_use",
              id: "tool-1",
              name: "Bash",
              input: { command: `echo ${marker}` },
            },
          ],
        },
      }),
      said({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-1",
              is_error: true,
              content: marker,
            },
          ],
        },
      }),
      { type: "emit", message: resultMessage(SESSION_ID, 1) },
      { type: "await-input" },
    ],
    { input: marker },
  );

  expect(JSON.stringify(gateway.events)).toContain(marker);
  expect(log).toContain("worker.turn.finalized");
  expect(log).not.toContain(marker);
});

test("an engine that fails is logged by its kind", async () => {
  const marker = sentence();
  const { log } = await linesOf([
    { type: "await-input" },
    { type: "error", error: new TypeError(`the provider said: ${marker}`) },
  ]);

  expect(log).toContain("The engine failed (TypeError)");
  expect(log).not.toContain(marker);
});

test("a transcript batch the engine gives up on is told to the server and logged without its words", async () => {
  const marker = sentence();
  const { gateway, log } = await linesOf(
    [
      { type: "await-input" },
      said({ type: "system", subtype: "mirror_error", error: marker }),
      { type: "emit", message: resultMessage(SESSION_ID, 1) },
      { type: "await-input" },
    ],
    {
      checkpoints: (on) => ({
        ...committedOn(on),
        mirror: () => ({ persistedAt: null }),
      }),
    },
  );

  expect(
    gateway.heartbeats.some((beat) =>
      beat.transcript?.mirror_error?.includes(marker),
    ),
  ).toBe(true);
  expect(log).toContain("Transcript mirror dropped a batch");
  expect(log).not.toContain(marker);
});

test("a git command that fails is logged by its step and exit code", async () => {
  const marker = sentence();
  const { log, summary } = await linesOf([{ type: "await-input" }], {
    workspace: {
      ...noWorkspace,
      prepare: async () => {
        await check(
          runGit(["show", marker], {
            cwd: import.meta.dir,
            network: null,
            overrides: [],
            redact: (text) => text,
            signal: new AbortController().signal,
          }),
          "show",
        );
        return "reuse";
      },
    },
  });

  expect(summary.reason).toContain(marker);
  expect(log).toContain("git show failed (exit 128)");
  expect(log).toContain("worker.failed");
  expect(log).not.toContain(marker);
});

test("an answer that is not JSON is named so, by both runtimes", async () => {
  // One word, as a parser names the word it stopped at.
  const marker = `harbour${crypto.randomUUID().replaceAll("-", "")}`;
  const fetch = async () => new Response(marker);
  const gateway = new HttpWorkerGatewayClient({
    baseUrl: "http://gateway.internal/",
    credential: "none",
    requestTimeoutMs: 1_000,
    fetch,
  });
  const source = new HttpConversationTurnSource({
    baseUrl: "http://api:3000/",
    token: "none",
    runtimeId: conversationRuntimeIdSchema.parse(crypto.randomUUID()),
    waitMs: 1_000,
    requestTimeoutMs: 1_000,
    turnsAtOnce: 1,
    fetch,
  });

  for (const asked of [
    gateway.protectedCommits({
      session_id: SESSION_ID,
      turn_id: null,
      attempt_id: "att_fake",
      lease_epoch: 1,
      execution_generation: 1,
      auth_revision: 1,
    }),
    source.next(new AbortController().signal),
  ]) {
    const refused = await asked.then(
      () => undefined,
      (error: unknown) => loggedMessageOf(error),
    );
    expect(refused).toContain("not JSON");
    expect(refused).not.toContain(marker);
  }
});

test.each(["main.ts", "conversation/main.ts"])(
  "a process %s runs ends on an engine error with its kind and its places",
  async (entry) => {
    const marker = sentence();
    const at = (path: string) => JSON.stringify(join(import.meta.dir, path));
    const script = `
      import { startProcess } from "@werft-ai/observability";
      import { uncaughtLog } from ${at(entry)};
      import { ScriptedRun } from ${at("testing/scripted-run.ts")};
      startProcess({ service: "werft-worker" }, uncaughtLog(process.env, () => undefined));
      const said = process.env.SAID;
      const run = new ScriptedRun();
      run.closing = () => Promise.reject(new TypeError(
        said + "\\n    at " + said + " (" + said.replaceAll(" ", "-") + ":1:2)",
        { cause: new Error(said) },
      ));
      void run.close();
      setTimeout(() => {}, 10_000);
    `;
    const child = Bun.spawn([process.execPath, "-e", script], {
      cwd: import.meta.dir,
      // At debug a line has the most in it.
      env: { PATH: process.env.PATH ?? "", LOG_LEVEL: "debug", SAID: marker },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    expect(code).toBe(1);
    expect(JSON.parse(err)).toMatchObject({
      event: "process.unhandled_rejection",
      error: { kind: "TypeError", message: "No words of its own" },
      fields: { at: [expect.stringMatching(/:\d+$/), expect.anything()] },
    });
    // The last word of the sentence is the one no other text has.
    expect(out + err).not.toContain(marker.split(" ").at(-1) as string);
  },
  20_000,
);

/** The text of every call to a logger in `source`, arguments and all. */
function logCalls(source: string): string[] {
  const calls: string[] = [];
  const opening = /\b(?:\w*[lL]og(?:ger)?\??\.(?:info|warn|error)|warn)\(/g;
  for (const { index, 0: head } of source.matchAll(opening)) {
    let end = index + head.length;
    for (let depth = 1; depth > 0 && end < source.length; end += 1) {
      if (source[end] === "(") depth += 1;
      if (source[end] === ")") depth -= 1;
    }
    calls.push(source.slice(index, end));
  }
  return calls;
}

test("every log call words an error through loggedMessageOf", () => {
  const quoting = /\b(?:describe|messageOf)\(/;
  expect(logCalls("log.warn('x', { reason: describe(error) })")).toEqual([
    "log.warn('x', { reason: describe(error) })",
  ]);
  const found: string[] = [];
  let calls = 0;
  for (const path of new Bun.Glob("**/*.ts").scanSync(import.meta.dir)) {
    if (path.endsWith(".test.ts") || path.startsWith("testing/")) continue;
    for (const call of logCalls(
      readFileSync(join(import.meta.dir, path), "utf8"),
    )) {
      calls += 1;
      if (quoting.test(call)) found.push(`${path}: ${call}`);
    }
  }
  expect(calls).toBeGreaterThan(100);
  expect(found).toEqual([]);
});
