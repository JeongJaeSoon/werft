import { describe, expect, test } from "bun:test";
import {
  type AllowCheckRequest,
  type CheckpointRef,
  createSessionResponseSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  parkDueRequests,
  pendingRequests,
  permissionGrants,
  queueMessages,
  receipts,
  turnContinuations,
  turns,
  unassignedSessions,
} from "@werft-ai/db";
import {
  confirmExecutionGone,
  launchSession,
  type TestLaunch,
} from "@werft-ai/db/testing/launches";
import type { SessionCatalog, TimedParkSettings } from "@werft-ai/platform";
import {
  FakeAgentRuntime,
  type FakeStep,
  type NativeSdkMessage,
} from "@werft-ai/runtime-claude/testing";
import type {
  AgentRun,
  CheckpointPoint,
  ReadyCheckpoint,
  WorkerCheckpointState,
} from "@werft-ai/runtime-core";
import { and, eq } from "drizzle-orm";
import { signedIn } from "../apps/control-host/src/api/test-support/bearer.ts";
import { testCatalog } from "../apps/control-host/src/testing/catalog.ts";
import type { WorkerCheckpointPort } from "../apps/worker/src/checkpoint.ts";
import { HttpWorkerGatewayClient } from "../apps/worker/src/gateway-client.ts";
import { drainOnSignals } from "../apps/worker/src/main.ts";
import { noWorkspace } from "../apps/worker/src/testing/no-workspace.ts";
import {
  inputUuid,
  WorkerHost,
  type WorkerLogger,
} from "../apps/worker/src/worker-host.ts";
import { flowHarness } from "./flow-harness.ts";
import { until } from "./until.ts";

/**
 * A drain park carried on end to end in one process: a real SIGTERM parks
 * the first worker's turn, the public API takes the person's answer, and a
 * second WorkerHost claims the session through the Worker Gateway's own
 * HTTP routes and runs the turn that carries the park on. Only the engine
 * is fake.
 */
const databaseUrl = process.env.QUEUE_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

const catalog: SessionCatalog = testCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "catalog-provider-key",
      ref: { stored: "connection:conn-1" },
    },
  },
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

function result(uuid: string): NativeSdkMessage {
  return {
    type: "result",
    subtype: "success",
    session_id: "fake-session",
    is_error: false,
    user_message_uuid: uuid,
  };
}

/**
 * A run that takes approval-wait checkpoints, as the real engine does once
 * its transcript mirror holds the turn; the fake engine keeps no mirror. Its
 * admission hold guards nothing: the parked run admits no tool after it.
 */
function approvalCheckpointing(run: AgentRun): AgentRun {
  const ready: ReadyCheckpoint = {
    status: "ready",
    checkpoint: { engine: "claude", resume: "fake-session", sdkVersion: "0" },
  };
  return new Proxy(run, {
    get(target, key) {
      if (key === "ready") {
        return async () => {
          const negotiated = await target.ready();
          return {
            ...negotiated,
            effective: { ...negotiated.effective, approvalCheckpoint: true },
          };
        };
      }
      if (key === "leaseCheckpoint") {
        return (point: CheckpointPoint) =>
          point === "approval_wait"
            ? Promise.resolve({
                lease: { release: () => {} },
                preparation: ready,
              })
            : target.leaseCheckpoint(point);
      }
      if (key === "holdAdmission") {
        return () => ({ release: () => {} });
      }
      if (key === "prepareCheckpoint") {
        return (point: CheckpointPoint) =>
          point === "approval_wait"
            ? Promise.resolve(ready)
            : target.prepareCheckpoint(point);
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * Stands in for CheckpointService: every ready preparation commits, and the
 * worker state each manifest would carry is kept.
 */
function capturing(
  states: Array<WorkerCheckpointState | undefined>,
  // The pointer the session stands at; -1 for none. Revisions start at 0,
  // as the gateway's pointer does.
  pointer: number,
  // Restores the claim's pointer, as a resume out of `paused` must report.
  restores = false,
): WorkerCheckpointPort {
  let revision = pointer;
  return {
    restorePlan: async ({ restore }) =>
      restores && restore !== null
        ? { mode: "resume", resume: "fake-session" }
        : { mode: "new" },
    capture: async (preparation, context): Promise<CheckpointRef | null> => {
      if (preparation.status !== "ready") return null;
      // An approval-wait capture is a candidate for the next revision, as
      // the turn's own capture is; only a commit moves the pointer.
      if (context.point === "approval_wait") {
        return {
          revision: revision + 1,
          manifest_ref: `manifests/${revision + 1}-approval-${crypto.randomUUID()}.json`,
          manifest_sha256: "c".repeat(64),
        };
      }
      states.push(context.workerState);
      revision += 1;
      return {
        revision,
        manifest_ref: `manifests/${revision}.json`,
        manifest_sha256: "c".repeat(64),
      };
    },
  };
}

integration(
  "a parked turn resumes on a new worker once answered, end to end",
  () => {
    // Off unless a test turns it on, so the other tests register as before.
    let timedPark: TimedParkSettings | null = null;
    // What a worker's check of an allow waits for before it is sent.
    let beforeAllowCheck: () => Promise<void> = async () => {};
    class HeldCheckClient extends HttpWorkerGatewayClient {
      override async allowCheck(request: AllowCheckRequest) {
        await beforeAllowCheck();
        return super.allowCheck(request);
      }
    }
    const flow = flowHarness({
      prefix: "park_resume_e2e",
      catalog,
      pendingRoutes: true,
      timedPark: async () => timedPark,
    });
    const { base, post } = flow;

    const silent: WorkerLogger = {
      info: () => {},
      warn: () => {},
      error: () => {},
    };

    function startHost(
      launch: TestLaunch,
      runtime: FakeAgentRuntime,
      pointer = -1,
      approvalWait = false,
    ) {
      // A timed park pauses the session, and its resume restores the pointer.
      const restores = timedPark !== null;
      const states: Array<WorkerCheckpointState | undefined> = [];
      const logger = silent;
      const host = new WorkerHost({
        checkpoints: capturing(states, pointer, restores),
        execution: {
          bootstrapNonce: launch.nonce,
          generation: launch.generation,
          id: launch.executionId,
        },
        gateway: new HeldCheckClient({
          baseUrl: base(),
          credential: launch.nonce,
          requestTimeoutMs: 5_000,
        }),
        logger,
        runtimes: {
          launcherFor: () => ({
            start: ({ runtimeConfig, principal, ...rest }) => {
              const run = runtime.run({
                claudeConfigDir: "/tmp/fake/config",
                cwd: "/tmp/fake/workspace",
                home: "/tmp/fake/home",
                model: runtimeConfig.model,
                profile: {
                  ...runtimeConfig.provider,
                  principal: { ownerScope: principal.owner_scope },
                } as Parameters<FakeAgentRuntime["run"]>[0]["profile"],
                tools: runtimeConfig.tools,
                ...rest,
              });
              // A timed park parks only on an approval-wait checkpoint.
              return approvalWait ? approvalCheckpointing(run) : run;
            },
          }),
        },
        // Production cadences: the heartbeat alone would take 10s to say anything.
        timeouts: {
          answerPollIntervalMs: 1_000,
          claimTimeoutMs: 5_000,
          drainTimeoutMs: 5_000,
          heartbeatIntervalMs: 10_000,
          idleTimeoutMs: 300,
          maxTurnMs: 60_000,
          nextInputRetryTimeoutMs: 60_000,
          nextInputWaitMs: 100,
          questionTimeoutMs: 5_000,
          requestTimeoutMs: 5_000,
          // A resumed run restores before it reads input.
          startupTimeoutMs: 10_000,
        },
        workspace: noWorkspace,
      });
      return host;
    }

    type Ask = Omit<
      Extract<FakeStep, { type: "permissions" }>["requests"][number],
      "requestId" | "toolUseId"
    >;

    // A session whose first turn asked `ask` and was parked on it by a real
    // SIGTERM through the worker's own signal wiring, or by `park`.
    async function parkedOn(
      ask: Ask,
      park: (requestId: string) => Promise<void> = async () => {
        process.kill(process.pid, "SIGTERM");
      },
    ) {
      const created = await post("/v1/sessions", {
        repository_id: "sample-app",
        message: "deploy it",
      });
      expect(created.status).toBe(201);
      const sessionId = createSessionResponseSchema.parse(
        await created.json(),
      ).session_id;
      const partition = `park-resume-e2e-${crypto.randomUUID()}`;
      await flow.db
        .update(schema.sessions)
        .set({ partition })
        .where(eq(schema.sessions.id, sessionId));
      await flow.db
        .update(unassignedSessions)
        .set({ partition })
        .where(eq(unassignedSessions.sessionId, sessionId));
      // A key's turn is not one a person asked, which parks at once; the
      // timed park is the wait of a person's turn.
      if (timedPark !== null) {
        await flow.db
          .update(turns)
          .set({ requesterKind: "user" })
          .where(eq(turns.sessionId, sessionId));
      }
      const launch = await launchSession(flow.db, { sessionId });
      const runtime = new FakeAgentRuntime([
        { type: "await-input" },
        {
          type: "permissions",
          requests: [{ ...ask, requestId: "sdk-first", toolUseId: "toolu_1" }],
        },
        {
          type: "emit",
          message: result(inputUuid(sessionId, "1", "1")),
        },
        { type: "await-input" },
      ]);
      const host = startHost(launch, runtime, -1, timedPark !== null);
      const release = drainOnSignals(host);
      try {
        const loop = host.runLoop();
        const requestId = await until(async () => {
          const [row] = await flow.db
            .select({ requestId: pendingRequests.requestId })
            .from(pendingRequests)
            .where(eq(pendingRequests.sessionId, sessionId));
          return row?.requestId;
        }, "the request to be registered");
        await park(requestId);
        const summary = await loop;
        expect(summary.turns).toEqual([
          { turnId: "1", status: "interrupted", reason: "input_wait_parked" },
        ]);
        const [row] = await flow.db
          .select()
          .from(pendingRequests)
          .where(eq(pendingRequests.requestId, requestId));
        expect(row?.parkedAt).not.toBeNull();
        await confirmExecutionGone(flow.db, launch.executionId);
        return { sessionId, requestId, parkedTurnRowId: row?.turnId ?? -1 };
      } finally {
        release();
      }
    }

    async function answer(sessionId: string, body: unknown) {
      const response = await post(`/v1/sessions/${sessionId}/answers`, body);
      expect(response.status).toBe(202);
      return (await response.json()) as {
        receipt_id: string;
        resumed?: boolean;
        waiting_for?: number;
      };
    }

    async function continuing(sessionId: string, parkedTurnRowId: number) {
      const [row] = await flow.db
        .select({ turn: turns, queueId: queueMessages.id })
        .from(turnContinuations)
        .innerJoin(turns, eq(turns.id, turnContinuations.turnId))
        .innerJoin(queueMessages, eq(queueMessages.turnId, turns.id))
        .where(
          and(
            eq(turns.sessionId, sessionId),
            eq(turnContinuations.parkedTurnId, parkedTurnRowId),
          ),
        );
      if (!row) throw new Error("no continuing turn");
      return row;
    }

    // A new worker claims the session and runs the turn that carries the park
    // on, its engine scripted by `steps` given that turn's input uuid.
    async function resume(
      sessionId: string,
      parkedTurnRowId: number,
      steps: (uuid: string) => FakeStep[],
      // Run beside the worker, as a person acting while its turn runs.
      during: () => Promise<void> = async () => {},
    ) {
      return run(
        sessionId,
        await continuing(sessionId, parkedTurnRowId),
        steps,
        during,
      );
    }

    // A new worker claims the session and runs `next`, the park before it.
    async function run(
      sessionId: string,
      next: { turn: typeof turns.$inferSelect; queueId: number },
      steps: (uuid: string) => FakeStep[],
      during: () => Promise<void>,
    ) {
      const { turn, queueId } = next;
      const launch = await launchSession(flow.db, { sessionId });
      const runtime = new FakeAgentRuntime(
        steps(inputUuid(sessionId, String(turn.sequence), String(queueId))),
      );
      // The park's own checkpoint is revision 0.
      const loop = startHost(launch, runtime, 0).runLoop();
      await during();
      return { summary: await loop, runtime, turn };
    }

    async function receiptStatus(receiptId: string) {
      const [row] = await flow.db
        .select({ status: receipts.status, error: receipts.error })
        .from(receipts)
        .where(eq(receipts.id, receiptId));
      return row;
    }

    async function pendingRows(sessionId: string) {
      return flow.db
        .select()
        .from(pendingRequests)
        .where(eq(pendingRequests.sessionId, sessionId));
    }

    // Named with its folder, as the real engine's adapter names every call.
    const DEPLOY = {
      tool: "Bash",
      input: { command: "echo deployed >> marker" },
      folder: ".",
    };

    test("an allow resumes the parked turn on a new worker, whose engine is let through for the same call exactly once", async () => {
      const parked = await parkedOn(DEPLOY);
      const answered = await answer(parked.sessionId, {
        request_id: parked.requestId,
        kind: "permission",
        action: "allow",
      });
      expect(answered).toMatchObject({ resumed: true, waiting_for: 0 });
      const { turn } = await continuing(
        parked.sessionId,
        parked.parkedTurnRowId,
      );
      expect(turn.message).toContain("Bash call: allowed");
      const [grant] = await flow.db
        .select()
        .from(permissionGrants)
        .where(eq(permissionGrants.requestId, parked.requestId));
      expect(grant?.turnId).toBe(turn.id);

      const resumed = await resume(
        parked.sessionId,
        parked.parkedTurnRowId,
        (uuid) => [
          { type: "await-input" },
          {
            type: "permissions",
            requests: [
              {
                ...DEPLOY,
                requestId: "sdk-again",
                toolUseId: "toolu_again",
              },
            ],
          },
          { type: "emit", message: result(uuid) },
          { type: "await-input" },
        ],
      );

      expect(resumed.summary.turns).toMatchObject([
        { turnId: String(turn.sequence), status: "completed" },
      ]);
      // Allowed by the grant: nobody was asked again.
      expect(resumed.runtime.permissionDecisions).toEqual([
        { behavior: "allow" },
      ]);
      const rows = await pendingRows(parked.sessionId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        settledOutcome: "answered",
        settledAnswerResult: "applied",
      });
      const [spent] = await flow.db
        .select()
        .from(permissionGrants)
        .where(eq(permissionGrants.requestId, parked.requestId));
      expect(spent?.consumedAt).not.toBeNull();
      expect(await receiptStatus(answered.receipt_id)).toEqual({
        status: "succeeded",
        error: null,
      });
    }, 60_000);

    test("an allow still being checked lets nothing through once the same call was asked beside it and denied", async () => {
      const parked = await parkedOn(DEPLOY);
      await answer(parked.sessionId, {
        request_id: parked.requestId,
        kind: "permission",
        action: "allow",
      });
      const denied = Promise.withResolvers<void>();
      beforeAllowCheck = () => denied.promise;
      try {
        const resumed = await resume(
          parked.sessionId,
          parked.parkedTurnRowId,
          (uuid) => [
            { type: "await-input" },
            {
              type: "permissions",
              requests: ["again", "beside"].map((id) => ({
                ...DEPLOY,
                requestId: `sdk-${id}`,
                toolUseId: `toolu_${id}`,
              })),
            },
            { type: "emit", message: result(uuid) },
            { type: "await-input" },
          ],
          async () => {
            const beside = await until(async () => {
              const rows = await pendingRows(parked.sessionId);
              return rows.find((row) => row.requestId !== parked.requestId);
            }, "the call beside it to be asked");
            await answer(parked.sessionId, {
              request_id: beside.requestId,
              kind: "permission",
              action: "deny",
            });
            denied.resolve();
          },
        );
        expect(resumed.summary.turns).toMatchObject([
          { turnId: String(resumed.turn.sequence), status: "interrupted" },
        ]);
        expect(resumed.runtime.permissionDecisions).not.toContainEqual({
          behavior: "allow",
        });
      } finally {
        denied.resolve();
        beforeAllowCheck = async () => {};
      }
    }, 60_000);

    test("a request nobody answers parks by the clock, and its allow lets the same call through exactly once", async () => {
      timedPark = { parkAfterMs: 60_000, parkedTtlMs: 604_800_000 };
      try {
        const parked = await parkedOn(DEPLOY, async (requestId) => {
          const [row] = await flow.db
            .select()
            .from(pendingRequests)
            .where(eq(pendingRequests.requestId, requestId));
          expect(row?.parkAt).not.toBeNull();
          // Its park time come, without waiting the minute out.
          await flow.db
            .update(pendingRequests)
            .set({ parkAt: new Date(Date.now() - 1_000) })
            .where(eq(pendingRequests.requestId, requestId));
          const opened = await parkDueRequests(flow.db, {
            limit: 10,
            dryRun: false,
          });
          expect(opened.map(String)).toEqual([String(row?.sessionId)]);
        });
        const answered = await answer(parked.sessionId, {
          request_id: parked.requestId,
          kind: "permission",
          action: "allow",
        });
        expect(answered).toMatchObject({ resumed: true, waiting_for: 0 });

        const resumed = await resume(
          parked.sessionId,
          parked.parkedTurnRowId,
          (uuid) => [
            { type: "await-input" },
            {
              type: "permissions",
              requests: [
                {
                  ...DEPLOY,
                  requestId: "sdk-again",
                  toolUseId: "toolu_again",
                },
              ],
            },
            { type: "emit", message: result(uuid) },
            { type: "await-input" },
          ],
        );
        expect(resumed.summary.turns).toMatchObject([
          { turnId: String(resumed.turn.sequence), status: "completed" },
        ]);
        expect(resumed.runtime.permissionDecisions).toEqual([
          { behavior: "allow" },
        ]);
        const [spent] = await flow.db
          .select()
          .from(permissionGrants)
          .where(eq(permissionGrants.requestId, parked.requestId));
        expect(spent?.consumedAt).not.toBeNull();
      } finally {
        timedPark = null;
      }
    }, 60_000);

    test("a denial after the worker left rests the session with no grant, and a person's word runs on, told what was refused: the same call is asked again", async () => {
      const parked = await parkedOn(DEPLOY);
      const answered = await answer(parked.sessionId, {
        request_id: parked.requestId,
        kind: "permission",
        action: "deny",
      });
      expect(answered.resumed ?? false).toBe(false);
      expect(await receiptStatus(answered.receipt_id)).toEqual({
        status: "succeeded",
        error: null,
      });
      expect(
        await flow.db
          .select()
          .from(turns)
          .where(eq(turns.sessionId, parked.sessionId)),
      ).toHaveLength(1);
      expect(
        await flow.db
          .select()
          .from(permissionGrants)
          .where(eq(permissionGrants.sessionId, parked.sessionId)),
      ).toEqual([]);

      // Signed in, as whoever denied: a key's words would wait out the rest.
      const said = await fetch(
        `${base()}/v1/sessions/${parked.sessionId}/messages`,
        {
          method: "POST",
          headers: signedIn(flow.owner, {
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          }),
          body: JSON.stringify({
            message: "deploy it after all",
            mode: "enqueue",
          }),
        },
      );
      expect(said.status).toBe(202);
      const [next] = await flow.db
        .select({ turn: turns, queueId: queueMessages.id })
        .from(turns)
        .innerJoin(queueMessages, eq(queueMessages.turnId, turns.id))
        .where(eq(turns.sessionId, parked.sessionId));
      if (!next) throw new Error("no turn for the message");

      const resumed = await run(
        parked.sessionId,
        next,
        (uuid) => [
          { type: "await-input" },
          {
            type: "permissions",
            requests: [
              { ...DEPLOY, requestId: "sdk-again", toolUseId: "toolu_again" },
            ],
          },
          { type: "emit", message: result(uuid) },
          { type: "await-input" },
        ],
        async () => {
          const again = await until(async () => {
            const rows = await pendingRows(parked.sessionId);
            return rows.find((row) => row.requestId !== parked.requestId);
          }, "the call to be asked again");
          await answer(parked.sessionId, {
            request_id: again.requestId,
            kind: "permission",
            action: "allow",
          });
        },
      );
      const told = resumed.runtime.inputs[0]?.message ?? "";
      expect(told).toContain("A person refused these calls of yours");
      expect(told).toEndWith("deploy it after all");
      expect(resumed.summary.turns).toMatchObject([
        { turnId: String(next.turn.sequence), status: "completed" },
      ]);
      expect(resumed.runtime.permissionDecisions).toEqual([
        { behavior: "allow" },
      ]);
    }, 60_000);

    test("a question's chosen option resumes the turn, which is told what was asked and chosen", async () => {
      const parked = await parkedOn({
        tool: "AskUserQuestion",
        input: {
          questions: [
            {
              header: "where",
              question: "Which environment?",
              multiSelect: false,
              options: [
                { label: "staging", description: "safe" },
                { label: "production", description: "not" },
              ],
            },
          ],
        },
      });
      const answered = await answer(parked.sessionId, {
        request_id: parked.requestId,
        kind: "question",
        answers: [{ question_id: "q0", selected_option_ids: ["q0o0"] }],
      });
      expect(answered).toMatchObject({ resumed: true, waiting_for: 0 });
      const { turn } = await continuing(
        parked.sessionId,
        parked.parkedTurnRowId,
      );
      expect(turn.message).toContain("Which environment?: staging");

      const resumed = await resume(
        parked.sessionId,
        parked.parkedTurnRowId,
        (uuid) => [
          { type: "await-input" },
          { type: "emit", message: result(uuid) },
          { type: "await-input" },
        ],
      );
      expect(resumed.summary.turns).toMatchObject([
        { turnId: String(turn.sequence), status: "completed" },
      ]);
      expect(resumed.runtime.permissionDecisions).toEqual([]);
      expect(await receiptStatus(answered.receipt_id)).toEqual({
        status: "succeeded",
        error: null,
      });
    }, 60_000);
  },
);
