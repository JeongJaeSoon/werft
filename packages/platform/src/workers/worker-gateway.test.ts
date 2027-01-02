import { describe, expect, test } from "bun:test";
import {
  bootstrapClaimResponseSchema,
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  githubPermissionsFor,
  runtimeConfigSchema,
  WAITS_FOR_SESSION_REASON,
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_LEASE_SAFETY_MARGIN_MS,
} from "@werft-ai/contracts";
import { ForgeCredentialError } from "../action/ports/forge.ts";
import type { SessionAttributionRecord } from "../action/ports/session-attribution.ts";
import { repositoryBinding } from "../catalog/bindings.ts";
import type { CatalogRepository, SessionCatalog } from "../catalog/catalog.ts";
import { conversationCallGates } from "../conversations/conversation-call-gates.ts";
import type { ConversationCallStore } from "../conversations/ports/conversation-call-store.ts";
import {
  type GitHubConnection,
  type GitHubGate,
  GitHubGateError,
  type GitHubGateReceipt,
  type GitHubGrant,
  type GitHubSessionContext,
  type GitHubWork,
} from "../github/ports/github-gate.ts";
import type { GitHubConnectionResolver } from "../github/service/github-connection-resolver.ts";
import { createGitHubGate } from "../github/service/github-gate.ts";
import {
  type ModelRateBook,
  storedModelRates,
} from "../limits/model-prices.ts";
import {
  TEST_CONNECTION_ID,
  testBinding,
  testCatalog,
  testConnection,
  testSpecSource,
} from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import { releasePolicy } from "../testing/github-fakes.ts";
import type {
  ClaimInput,
  EgressAuthorization,
  FailResumeInput,
  NextInputInput,
  ReadyInput,
  RestoreBaseInput,
  RestoreBaseResult,
  WorkerUnitOfWork,
} from "./ports/worker-unit-of-work.ts";
import { runtimeConfigOfSpec } from "./runtime-config-of-spec.ts";
import { withSettingsNamedFor } from "./settings-named-for.ts";
import {
  type CheckpointProtocol,
  createWorkerGateway,
  hashWorkerToken,
  WorkerGatewayError,
} from "./worker-gateway.ts";
import {
  DEFAULT_LEASE_TTL_MS,
  RESTART_LEASE_TTL_MS,
} from "./worker-gateway-lease.ts";

const scope = {
  session_id: "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
  turn_id: null,
  attempt_id: "att_1",
  lease_epoch: 1,
  execution_generation: 1,
  auth_revision: 0,
};
const fingerprint = {
  engine: "claude",
  sdk_version: "0.3.270",
  cli_version: "2.1.270",
  profile_sha256: "c".repeat(64),
};
const principal = {
  kind: "session",
  attemptId: "att_1",
  sessionId: scope.session_id,
  leaseEpoch: scope.lease_epoch,
  executionGeneration: scope.execution_generation,
  authRevision: scope.auth_revision,
} as const;
// A heartbeat carries its bearer to the statement that judges it.
const BEARER = crypto.randomUUID();

function unimplemented(): never {
  throw new Error("not reached");
}

function work(overrides: Partial<WorkerUnitOfWork>): WorkerUnitOfWork {
  return {
    recordLaunch: async () => {},
    claimAtomic: unimplemented,
    resolveCredential: unimplemented,
    authorizeEgressAtomic: unimplemented,
    recordModelCutAtomic: unimplemented,
    recordProviderUsageAtomic: unimplemented,
    nextInputAtomic: unimplemented,
    heartbeatAtomic: unimplemented,
    commitEventsAtomic: unimplemented,
    // Whatever a fake leaves out: every re-read is the fenced one, as before
    // the lock-free question existed.
    nextInputPending: async () => true,
    peekFinalizeAtomic: async () => ({ outcome: "open" }),
    finalizeAtomic: unimplemented,
    peekCheckpointCommitAtomic: async () => ({ outcome: "open" }),
    commitCheckpointAtomic: unimplemented,
    checkpointStateAtomic: unimplemented,
    extensionsStateAtomic: unimplemented,
    recordRestoreBaseAtomic: unimplemented,
    releaseAtomic: unimplemented,
    readyAtomic: unimplemented,
    failResumeAtomic: unimplemented,
    confirmExecutionGoneAtomic: unimplemented,
    ...overrides,
  };
}

function gateway(
  overrides: Partial<WorkerUnitOfWork>,
  clock: { now: Date } = { now: new Date("2026-09-22T00:00:00Z") },
  options: Partial<Parameters<typeof createWorkerGateway>[0]["options"]> = {},
  holdUntil?: Parameters<typeof createWorkerGateway>[0]["holdUntil"],
) {
  const slept: number[] = [];
  const instance = createWorkerGateway({
    work: work(overrides),
    holdUntil,
    catalog: { connections: {}, repositories: {} },
    checkpoints: acceptAllCheckpoints,
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
      maxWaitMs: 1_000,
      pollIntervalMs: 100,
      now: () => clock.now,
      ...options,
      sleep: async (ms) => {
        slept.push(ms);
        clock.now = new Date(clock.now.getTime() + ms);
      },
    },
  });
  return { instance, slept };
}
type Gateway = ReturnType<typeof gateway>["instance"];

const TRACEPARENT = "00-49195af5635b4ac7af24c52c73de7491-b7ad6b7169203331-01";

const SOON = new Date("2026-09-22T00:20:00.000Z");

const GO = (at: Date) => ({
  turnId: "1",
  inputId: "7",
  message: "go",
  deliveryStartedAt: at,
  actorId: null,
  traceContext: null,
  memoryAccess: "off" as const,
});

/**
 * A gateway with a wakeup, on a clock that stands still: a wait ends only on
 * a notification (`waiters[n].wake()`) or an abort, never by itself.
 */
function notified(stopWaiting?: AbortSignal) {
  const at = new Date("2026-09-22T00:00:00.000Z");
  const harness = {
    order: [] as string[],
    naps: [] as number[],
    waiters: [] as { sessionId: string; signal: AbortSignal; wake(): void }[],
    queued: false,
    /** What the next fenced reads say of a seat handover, one each. */
    handover: [] as (
      | { handoverUnread: true }
      | { stopBackground: true; workerChange?: true }
    )[],
    listening: true,
    async napping(count: number) {
      for (let tries = 0; harness.naps.length < count; tries += 1) {
        if (tries > 200) throw new Error(`only ${harness.naps.length} waits`);
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    },
  };
  const onAbort = (signal: AbortSignal | undefined, resolve: () => void) =>
    signal?.addEventListener("abort", () => resolve(), { once: true });
  const instance = createWorkerGateway({
    work: work({
      async nextInputAtomic(input) {
        harness.order.push("fenced");
        return {
          outcome: "ok",
          leaseExpiresAt: new Date(input.now.getTime() + 30_000),
          input: harness.queued ? GO(input.now) : null,
          ...harness.handover.shift(),
        };
      },
      async nextInputPending() {
        harness.order.push("asked");
        return harness.queued;
      },
    }),
    wakeup: {
      get listening() {
        return harness.listening;
      },
      wait(sessionId, signal) {
        harness.order.push("armed");
        return new Promise<void>((resolve) => {
          harness.waiters.push({ sessionId, signal, wake: resolve });
          onAbort(signal, resolve);
        });
      },
    },
    catalog: { connections: {}, repositories: {} },
    checkpoints: acceptAllCheckpoints,
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
      ...(stopWaiting === undefined ? {} : { stopWaiting }),
      now: () => at,
      sleep: (ms, signal) =>
        new Promise<void>((resolve) => {
          harness.naps.push(ms);
          onAbort(signal, resolve);
        }),
    },
  });
  return Object.assign(harness, { instance });
}

describe("WorkerGateway", () => {
  test("nextInput polls until input arrives and caps wait_ms at maxWaitMs", async () => {
    let calls = 0;
    const seen: NextInputInput[] = [];
    const { instance, slept } = gateway({
      async nextInputAtomic(input) {
        seen.push(input);
        calls += 1;
        return {
          outcome: "ok",
          leaseExpiresAt: new Date(input.now.getTime() + 30_000),
          input:
            calls === 3
              ? {
                  turnId: "1",
                  inputId: "7",
                  message: "go",
                  deliveryStartedAt: input.now,
                  actorId: null,
                  traceContext: TRACEPARENT,
                  queuedAt: new Date(input.now.getTime() - 5_000),
                  memoryAccess: "read_only",
                }
              : null,
        };
      },
    });
    const response = await instance.nextInput(principal, {
      ...scope,
      wait_ms: 60_000,
    });
    expect(response.input?.turn_id).toBe("1");
    // When the turn was queued goes out beside when it was handed out.
    expect(
      Date.parse(response.input?.delivery_started_at ?? "") -
        Date.parse(response.input?.queued_at ?? ""),
    ).toBe(5_000);
    // The stored traceparent goes out as is; platform never parses it.
    expect(response.input?.trace_context).toBe(TRACEPARENT);
    // What the turn's row says of the memory folder goes out with it.
    expect(response.input?.memory_access).toBe("read_only");
    expect(slept).toEqual([100, 100]);
    expect(seen[0]?.fence).toEqual({
      sessionId: scope.session_id,
      attemptId: "att_1",
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 0,
    });

    calls = 0;
    const empty = gateway({
      async nextInputAtomic(input) {
        calls += 1;
        return {
          outcome: "ok",
          input: null,
          leaseExpiresAt: new Date(input.now.getTime() + 30_000),
        };
      },
    });
    const none = await empty.instance.nextInput(principal, {
      ...scope,
      wait_ms: 60_000,
    });
    expect(none.input).toBeNull();
    // 1s cap at 100ms per poll: ten sleeps, eleven attempts.
    expect(empty.slept).toHaveLength(10);
    expect(calls).toBe(11);
  });

  test("nextInput names the turn's requester as co-author, not the starter (94S-1304)", async () => {
    const links: Record<string, { id: string; login: string }> = {
      "user-a": { id: "583231", login: "octocat" },
    };
    const recorded: (string | null)[] = [];
    const ask = async (actorId: string | null, attribution = true) => {
      const instance = createWorkerGateway({
        work: work({
          async nextInputAtomic(input) {
            return {
              outcome: "ok",
              leaseExpiresAt: new Date(input.now.getTime() + 30_000),
              input: {
                turnId: "2",
                inputId: "9",
                message: "go",
                deliveryStartedAt: input.now,
                actorId,
                traceContext: null,
                memoryAccess: "off",
              },
            };
          },
        }),
        catalog: { connections: {}, repositories: {} },
        checkpoints: acceptAllCheckpoints,
        ...(attribution
          ? {
              attribution: {
                store: {
                  attribution: async () => null,
                  githubLinkOf: async (_sessionId: string, userId: string) =>
                    links[userId] ?? null,
                },
                ledger: {
                  record: async () => {},
                  recordTurnCoAuthor: async (
                    _sessionId: string,
                    coAuthor: { name: string } | null,
                  ) => {
                    recorded.push(coAuthor?.name ?? null);
                  },
                  list: async () => [],
                },
                consoleOrigin: null,
              },
            }
          : {}),
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      });
      return (await instance.nextInput(principal, scope)).input;
    };
    expect((await ask("user-a"))?.co_author).toEqual({
      name: "octocat",
      email: "583231+octocat@users.noreply.github.com",
    });
    // A requester without a link, and a turn nobody asked: no co-author.
    expect((await ask("user-b"))?.co_author).toBeNull();
    expect((await ask(null))?.co_author).toBeNull();
    expect(recorded).toEqual(["octocat", null, null]);
    // A control host without attribution leaves the claim's value in force.
    expect("co_author" in ((await ask("user-a", false)) ?? {})).toBe(false);
    // A turn queued without a traced request omits the field, so an older
    // worker sees the response it always saw.
    expect("trace_context" in ((await ask("user-a")) ?? {})).toBe(false);
    // Likewise a redelivery, which carries no queued time on the wire.
    const wire = JSON.parse(JSON.stringify((await ask("user-a")) ?? {}));
    expect("queued_at" in wire).toBe(false);
  });

  test("nextInput does not hand out a co-author the ledger has not recorded", async () => {
    const instance = createWorkerGateway({
      work: work({
        async nextInputAtomic(input) {
          return {
            outcome: "ok",
            leaseExpiresAt: new Date(input.now.getTime() + 30_000),
            input: {
              turnId: "2",
              inputId: "9",
              message: "go",
              deliveryStartedAt: input.now,
              actorId: "user-a",
              traceContext: null,
              memoryAccess: "off",
            },
          };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      attribution: {
        store: {
          attribution: async () => null,
          githubLinkOf: async () => ({ id: "583231", login: "octocat" }),
        },
        ledger: {
          record: async () => {},
          recordTurnCoAuthor: async () => {
            throw new Error("ledger down");
          },
          list: async () => [],
        },
        consoleOrigin: null,
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    await expect(instance.nextInput(principal, scope)).rejects.toThrow(
      "ledger down",
    );
  });

  test("nextInput hands each input the stall time read then, and none while the setting is not wired", async () => {
    let fenced = 0;
    const handing: Partial<WorkerUnitOfWork> = {
      async nextInputAtomic(input) {
        fenced += 1;
        return {
          outcome: "ok",
          leaseExpiresAt: new Date(input.now.getTime() + 30_000),
          input: GO(input.now),
        };
      },
    };
    let stallAfterSec = 1800;
    const wired = gateway(handing, undefined, {
      turnStallAfterSec: async () => stallAfterSec,
    });
    expect(
      (await wired.instance.nextInput(principal, scope)).input?.stall_after_sec,
    ).toBe(1800);
    // A save reaches the next input, with no new launch.
    stallAfterSec = 600;
    expect(
      (await wired.instance.nextInput(principal, scope)).input?.stall_after_sec,
    ).toBe(600);
    const unwired = gateway(handing);
    expect(
      (await unwired.instance.nextInput(principal, scope)).input,
    ).not.toHaveProperty("stall_after_sec");
    expect(fenced).toBe(3);
  });

  test("nextInput tells each turn the time as it is handed out, and nothing on a quiet poll", async () => {
    const asked: string[] = [];
    let quiet = false;
    const instance = createWorkerGateway({
      work: work({
        async nextInputAtomic(input) {
          return {
            outcome: "ok",
            leaseExpiresAt: new Date(input.now.getTime() + 30_000),
            input: quiet ? null : GO(input.now),
          };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      clockNote: async (sessionId, turnId) => {
        asked.push(`${sessionId} ${turnId}`);
        return `note ${asked.length}`;
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    const next = async () => (await instance.nextInput(principal, scope)).input;
    expect((await next())?.clock_note).toBe("note 1");
    // The same session past midnight: read again, never kept.
    expect((await next())?.clock_note).toBe("note 2");
    quiet = true;
    expect(await next()).toBeNull();
    expect(asked).toEqual([`${scope.session_id} 1`, `${scope.session_id} 1`]);
  });

  test("[보안] nextInput names what was in files of threads deleted since, and nothing where there are none", async () => {
    let erased = ["a".repeat(64)];
    const instance = createWorkerGateway({
      work: work({
        nextInputAtomic: async (input) => ({
          outcome: "ok",
          leaseExpiresAt: new Date(input.now.getTime() + 30_000),
          input: GO(input.now),
        }),
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      sessionFiles: {
        upToTurn: async () => [],
        erased: async () => erased,
        noteStored: async () => {},
      } as never,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    const next = async () => (await instance.nextInput(principal, scope)).input;
    expect((await next())?.erased_files).toEqual(erased);
    erased = [];
    expect(await next()).not.toHaveProperty("erased_files");
  });

  test("nextInput that cannot read the stall time hands out nothing and answers a retryable 503", async () => {
    let fenced = 0;
    const { instance } = gateway(
      {
        async nextInputAtomic(input) {
          fenced += 1;
          return {
            outcome: "ok",
            leaseExpiresAt: new Date(input.now.getTime() + 30_000),
            input: GO(input.now),
          };
        },
      },
      undefined,
      {
        turnStallAfterSec: async () => {
          throw new Error("the installation settings could not be read");
        },
      },
    );
    await expect(instance.nextInput(principal, scope)).rejects.toMatchObject({
      status: 503,
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
    expect(fenced).toBe(0);
  });

  test("nextInput judges the session's slot with the seat settings read then, and with none while they are not wired", async () => {
    const seen: unknown[] = [];
    const handing: Partial<WorkerUnitOfWork> = {
      async nextInputAtomic(input) {
        seen.push(input.seats);
        return {
          outcome: "ok",
          leaseExpiresAt: new Date(input.now.getTime() + 30_000),
          input: GO(input.now),
        };
      },
    };
    const long = { longTurnSec: 60 };
    const seats = {
      slotLimit: 8,
      ownerSharePercent: 25,
      slotHoldSec: 45,
      ...long,
    };
    const wired = gateway(handing, undefined, {
      seats: async () => ({ ...seats }),
    });
    await wired.instance.nextInput(principal, scope);
    // A save reaches the next turn's end.
    seats.slotHoldSec = 0;
    seats.longTurnSec = 900;
    await wired.instance.nextInput(principal, scope);
    await gateway(handing).instance.nextInput(principal, scope);
    expect(seen).toEqual([
      { slotLimit: 8, ownerSharePercent: 25, slotHoldSec: 45, ...long },
      {
        slotLimit: 8,
        ownerSharePercent: 25,
        slotHoldSec: 0,
        longTurnSec: 900,
      },
      undefined,
    ]);
  });

  test("nextInput that cannot read the seat settings hands out nothing and answers a retryable 503", async () => {
    let fenced = 0;
    const { instance } = gateway(
      {
        async nextInputAtomic(input) {
          fenced += 1;
          return {
            outcome: "ok",
            leaseExpiresAt: new Date(input.now.getTime() + 30_000),
            input: GO(input.now),
          };
        },
      },
      undefined,
      {
        seats: async () => {
          throw new Error("the installation settings could not be read");
        },
      },
    );
    await expect(instance.nextInput(principal, scope)).rejects.toMatchObject({
      status: 503,
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
    expect(fenced).toBe(0);
  });

  test("nextInput without wait_ms asks once", async () => {
    let calls = 0;
    const { instance, slept } = gateway({
      async nextInputAtomic(input) {
        calls += 1;
        return {
          outcome: "ok",
          input: null,
          leaseExpiresAt: new Date(input.now.getTime() + 30_000),
        };
      },
    });
    await instance.nextInput(principal, scope);
    expect(calls).toBe(1);
    expect(slept).toEqual([]);
  });

  test("nextInput tells the start lines of the session's repositories", async () => {
    const tell = async (starts: string[]) => {
      const instance = createWorkerGateway({
        work: work({
          startCommands: async () => starts,
          async nextInputAtomic(input) {
            return {
              outcome: "ok",
              input: null,
              leaseExpiresAt: new Date(input.now.getTime() + 30_000),
            };
          },
        }),
        catalog: { connections: {}, repositories: {} },
        checkpoints: acceptAllCheckpoints,
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      });
      return instance.nextInput(principal, { ...scope });
    };

    expect((await tell(["bun dev"])).start_commands).toEqual(["bun dev"]);
    expect(await tell([])).not.toHaveProperty("start_commands");
  });

  test("nextInput stops waiting once stopWaiting aborts and answers with no input", async () => {
    const stop = new AbortController();
    let calls = 0;
    const slept: number[] = [];
    let at = new Date("2026-09-22T00:00:00.000Z");
    const instance = createWorkerGateway({
      work: work({
        async nextInputAtomic(input) {
          calls += 1;
          if (calls === 2) stop.abort();
          return {
            outcome: "ok",
            input: null,
            leaseExpiresAt: new Date(input.now.getTime() + 30_000),
          };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
        maxWaitMs: 25_000,
        pollIntervalMs: 100,
        stopWaiting: stop.signal,
        now: () => at,
        sleep: async (ms: number) => {
          slept.push(ms);
          at = new Date(at.getTime() + ms);
        },
      },
    });
    const response = await instance.nextInput(principal, {
      ...scope,
      wait_ms: 20_000,
    });
    expect(response).toEqual({
      input: null,
      lease_expires_at: "2026-09-22T00:00:30.100Z",
    });
    expect(calls).toBe(2);
    expect(slept).toEqual([100]);

    calls = 0;
    slept.length = 0;
    await instance.nextInput(principal, { ...scope, wait_ms: 20_000 });
    expect(calls).toBe(1);
    expect(slept).toEqual([]);
  });

  test("a waiting nextInput asks without the lock, and reads under the fence only when told to or at its deadline (94S-2243)", async () => {
    let fencedReads = 0;
    const asked: unknown[] = [];
    const answers = [false, false, true];
    const { instance, slept } = gateway({
      async nextInputAtomic(input) {
        fencedReads += 1;
        return {
          outcome: "ok",
          leaseExpiresAt: new Date(input.now.getTime() + 30_000),
          input: fencedReads === 2 ? GO(input.now) : null,
        };
      },
      async nextInputPending(input) {
        asked.push(input);
        return answers.shift() ?? false;
      },
    });
    const response = await instance.nextInput(principal, {
      ...scope,
      wait_ms: 60_000,
    });
    expect(response.input?.turn_id).toBe("1");
    // One fenced read to start, one once the question said yes.
    expect(fencedReads).toBe(2);
    expect(asked).toEqual(
      Array.from({ length: 3 }, () => ({
        fence: {
          sessionId: scope.session_id,
          attemptId: "att_1",
          leaseEpoch: 1,
          executionGeneration: 1,
          authRevision: 0,
        },
        budget: { costUsd: 1_000, tokens: null },
      })),
    );
    expect(slept).toEqual([100, 100]);

    // Nothing ever pending: the answer at the deadline is still a fenced
    // read's, so its lease is the one the database holds now.
    fencedReads = 0;
    const idle = gateway({
      async nextInputAtomic(input) {
        fencedReads += 1;
        return {
          outcome: "ok",
          input: null,
          leaseExpiresAt: new Date(input.now.getTime() + 30_000),
        };
      },
      nextInputPending: async () => false,
    });
    const none = await idle.instance.nextInput(principal, {
      ...scope,
      wait_ms: 60_000,
    });
    expect(none).toEqual({
      input: null,
      lease_expires_at: "2026-09-22T00:00:31.000Z",
    });
    expect(fencedReads).toBe(2);
    expect(idle.slept).toHaveLength(10);
  });

  test("a person's stop is told at once to a poll that waits, and two seconds later to one that finds it", async () => {
    let asked = false;
    const { instance, slept } = gateway(
      {
        nextInputAtomic: async ({ now }) => ({
          outcome: "ok",
          input: null,
          leaseExpiresAt: now,
          ...(asked ? { stopBackground: true, stoppedByPerson: true } : {}),
        }),
        nextInputPending: async () => {
          const was = asked;
          asked = true;
          return was;
        },
      },
      undefined,
      { maxWaitMs: 25_000 },
    );
    const poll = () =>
      instance.nextInput(principal, { ...scope, wait_ms: 60_000 });
    const told = { stop_background: true, stopped_by_person: true };
    expect(await poll()).toMatchObject(told);
    expect(slept).toEqual([100]);
    // A worker of an older release asks again with no pause.
    expect(await poll()).toMatchObject(told);
    expect(slept.slice(1)).toEqual([2_000]);
  });

  test.each([
    ["no input and a wait", false, SOON, SOON.toISOString()],
    ["no input and no wait", false, null, undefined],
    ["an input", true, SOON, undefined],
  ])(
    "a poll answered with %s tells the worker how long to stay, or nothing",
    async (_, queued, until, told) => {
      const asked: string[] = [];
      const { instance } = gateway(
        {
          nextInputAtomic: async ({ now }) => ({
            outcome: "ok",
            input: queued ? GO(now) : null,
            leaseExpiresAt: now,
          }),
        },
        undefined,
        undefined,
        async (sessionId) => {
          asked.push(sessionId);
          return until;
        },
      );
      const answer = await instance.nextInput(principal, {
        ...scope,
        wait_ms: 0,
      });
      expect(answer.input === null).toBe(!queued);
      expect(answer.hold_until).toBe(told);
      expect(asked).toEqual(queued ? [] : [scope.session_id]);
    },
  );

  test("a fence that stopped holding while the poll waited is refused, not waited out", async () => {
    let fencedReads = 0;
    const { instance } = gateway({
      async nextInputAtomic(input) {
        fencedReads += 1;
        return fencedReads === 1
          ? {
              outcome: "ok",
              input: null,
              leaseExpiresAt: new Date(input.now.getTime() + 30_000),
            }
          : { outcome: "stale_epoch" };
      },
      // What the lock-free read answers for a fence it cannot vouch for.
      nextInputPending: async () => true,
    });
    await expect(
      instance.nextInput(principal, { ...scope, wait_ms: 60_000 }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_EPOCH" });
    expect(fencedReads).toBe(2);
  });

  test("with a wakeup, a notification ends the wait and the interval is only the slow fallback", async () => {
    const poll = notified();
    const polling = poll.instance.nextInput(principal, {
      ...scope,
      wait_ms: 20_000,
    });
    await poll.napping(1);
    // The waiter is armed before the read it guards; nothing being queued,
    // the wait is the long one.
    expect(poll.order).toEqual(["armed", "fenced", "asked"]);
    expect(poll.naps).toEqual([5_000]);
    expect(poll.waiters[0]?.sessionId).toBe(scope.session_id);

    // A notification that brought no input: asked without the lock, and the
    // poll goes back to waiting on a waiter of its own.
    poll.waiters[0]?.wake();
    await poll.napping(2);
    expect(poll.order).toEqual(["armed", "fenced", "asked", "armed", "asked"]);
    expect(poll.waiters[0]?.signal.aborted).toBe(true);

    poll.queued = true;
    poll.waiters[1]?.wake();
    expect((await polling).input?.turn_id).toBe("1");
    expect(poll.order).toEqual([
      "armed",
      "fenced",
      "asked",
      "armed",
      "asked",
      "armed",
      "asked",
      "fenced",
    ]);
    // Every waiter is given back, the last one too.
    expect(poll.waiters.map((waiter) => waiter.signal.aborted)).toEqual([
      true,
      true,
      true,
    ]);
  });

  test("a worker asked to go for a new one is told so at once, and what for", async () => {
    const poll = notified();
    poll.handover.push({ stopBackground: true, workerChange: true });
    expect(
      await poll.instance.nextInput(principal, { ...scope, wait_ms: 20_000 }),
    ).toEqual({
      input: null,
      lease_expires_at: "2026-09-22T00:00:30.000Z",
      stop_background: true,
      stop_background_for: "worker_change",
    });
    expect(poll.naps).toEqual([]);
  });

  test("a fenced read that found a seat handover's launch row held is made again at the poll's next wake, the short interval on, and tells the worker once the row is free", async () => {
    const poll = notified();
    poll.handover.push(
      { handoverUnread: true },
      { handoverUnread: true },
      { stopBackground: true },
    );
    const polling = poll.instance.nextInput(principal, {
      ...scope,
      wait_ms: 20_000,
    });
    await poll.napping(1);
    // Nothing is handed out, and the wait is not the 5 s of a poll nothing
    // is queued for: the lock-free question is not even asked.
    expect(poll.naps).toEqual([250]);
    expect(poll.order).toEqual(["armed", "fenced"]);

    // The wait over (a wake stands in for the 250 ms), the fenced read is
    // made again without the lock-free question, which knows of no miss.
    poll.waiters[0]?.wake();
    await poll.napping(2);
    expect(poll.naps).toEqual([250, 250]);
    expect(poll.order).toEqual(["armed", "fenced", "armed", "fenced"]);

    poll.waiters[1]?.wake();
    expect(await polling).toEqual({
      input: null,
      lease_expires_at: "2026-09-22T00:00:30.000Z",
      stop_background: true,
    });
    expect(poll.naps).toEqual([250, 250]);
    expect(poll.order).toEqual([
      "armed",
      "fenced",
      "armed",
      "fenced",
      "armed",
      "fenced",
    ]);
  });

  test("while the wakeup is not listening, the poll asks again every 250 ms as before", async () => {
    const poll = notified();
    poll.listening = false;
    const polling = poll.instance.nextInput(principal, {
      ...scope,
      wait_ms: 20_000,
    });
    polling.catch(() => {});
    await poll.napping(1);
    expect(poll.naps).toEqual([250]);
    // Listening again by the next wait: back to the slow fallback.
    poll.listening = true;
    poll.waiters[0]?.wake();
    await poll.napping(2);
    expect(poll.naps).toEqual([250, 5_000]);
    poll.queued = true;
    poll.waiters[1]?.wake();
    expect((await polling).input?.turn_id).toBe("1");
  });

  test("stopWaiting ends a notified wait at once, on a fenced read", async () => {
    const stop = new AbortController();
    const poll = notified(stop.signal);
    const polling = poll.instance.nextInput(principal, {
      ...scope,
      wait_ms: 20_000,
    });
    await poll.napping(1);
    stop.abort();
    expect(await polling).toEqual({
      input: null,
      lease_expires_at: "2026-09-22T00:00:30.000Z",
    });
    expect(poll.order).toEqual(["armed", "fenced", "asked", "armed", "fenced"]);
  });

  test("a poll whose caller left hands out nothing more: input queued as it left is not read under the fence", async () => {
    const poll = notified();
    const gone = new AbortController();
    const polling = poll.instance.nextInput(
      principal,
      { ...scope, wait_ms: 20_000 },
      gone.signal,
    );
    polling.catch(() => {});
    await poll.napping(1);
    // Input and the leaving together: the worker died as it was queued.
    poll.queued = true;
    poll.waiters[0]?.wake();
    gone.abort();
    await expect(polling).rejects.toBe(gone.signal.reason);
    expect(poll.order).toEqual(["armed", "fenced", "asked", "armed"]);

    // A poll that arrives after its caller left reads nothing either.
    await expect(
      poll.instance.nextInput(
        principal,
        { ...scope, wait_ms: 20_000 },
        gone.signal,
      ),
    ).rejects.toBe(gone.signal.reason);
    expect(poll.order).toEqual(["armed", "fenced", "asked", "armed", "armed"]);
  });

  test("something queued that the fenced read holds back is read every 250 ms, as it always was", async () => {
    // A turn is queued and the session may not be given it (a takeover,
    // say), then it may: the third fenced read. No notification ever comes.
    let at = new Date("2026-09-22T00:00:00.000Z");
    const slept: number[] = [];
    let fencedReads = 0;
    const instance = createWorkerGateway({
      work: work({
        async nextInputAtomic(input) {
          fencedReads += 1;
          return {
            outcome: "ok",
            leaseExpiresAt: new Date(input.now.getTime() + 30_000),
            input: fencedReads === 3 ? GO(input.now) : null,
          };
        },
        nextInputPending: async () => true,
      }),
      wakeup: {
        listening: true,
        wait: (_sessionId, signal) =>
          new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true });
          }),
      },
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
        now: () => at,
        sleep: async (ms) => {
          slept.push(ms);
          at = new Date(at.getTime() + ms);
        },
      },
    });
    const response = await instance.nextInput(principal, {
      ...scope,
      wait_ms: 20_000,
    });
    expect(response.input?.turn_id).toBe("1");
    // Not the 5 s of a poll with nothing queued.
    expect(slept).toEqual([250, 250]);
  });

  test("a heartbeat reads nothing before its statement, which gets the bearer's hash", async () => {
    const seen: Uint8Array[] = [];
    const { instance } = gateway({
      async heartbeatAtomic(input) {
        seen.push(input.tokenHash);
        return { outcome: "stale_epoch" };
      },
    });
    await expect(
      instance.heartbeat(BEARER, { ...scope, attempt_state: "running" }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_EPOCH" });
    expect(seen).toEqual([hashWorkerToken(BEARER)]);
  });

  test("a heartbeat's token refusal is the one any other call gets for that token", async () => {
    const others = {
      unauthorized: (g: Gateway) => g.authenticate(null),
      bootstrap: (g: Gateway) => g.nextInput({ kind: "bootstrap" }, scope),
      other_binding: (g: Gateway) =>
        g.nextInput({ ...principal, attemptId: "att_2" }, scope),
      behind: (g: Gateway) =>
        g.nextInput({ ...principal, leaseEpoch: 2 }, scope),
      ahead: (g: Gateway) =>
        g.nextInput({ ...principal, leaseEpoch: 0 }, scope),
    };
    const caught = (call: Promise<unknown>) =>
      call.then(
        () => undefined,
        (error: WorkerGatewayError) => [
          error.status,
          error.code,
          error.message,
        ],
      );
    for (const [refusal, other] of Object.entries(others)) {
      const { instance } = gateway({
        heartbeatAtomic: async () => ({
          outcome: "token_refused",
          refusal: refusal as keyof typeof others,
        }),
      });
      const beat = await caught(
        instance.heartbeat(BEARER, { ...scope, attempt_state: "running" }),
      );
      expect(beat).toBeDefined();
      expect(beat).toEqual(await caught(other(instance)));
    }
  });

  test("a session token is refused for another session's scope that names its attempt", async () => {
    const { instance } = gateway({});
    await expect(
      instance.nextInput(principal, {
        ...scope,
        session_id: crypto.randomUUID(),
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });

  test("a heartbeat that is not written is refused by its token, then its binding, then its state", async () => {
    const unknown = gateway({ resolveCredential: async () => null }).instance;
    for (const token of [BEARER, null]) {
      await expect(
        unknown.heartbeat(token, { ...scope, attempt_state: "allocated" }),
      ).rejects.toMatchObject({ status: 401, code: "UNAUTHORIZED" });
    }
    await expect(
      unknown.heartbeat(null, { ...scope, attempt_state: "running" }),
    ).rejects.toMatchObject({ status: 401, code: "UNAUTHORIZED" });
    const live = gateway({ resolveCredential: async () => principal }).instance;
    await expect(
      live.heartbeat(BEARER, {
        ...scope,
        attempt_id: "att_2",
        attempt_state: "allocated",
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    await expect(
      live.heartbeat(BEARER, { ...scope, attempt_state: "allocated" }),
    ).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
  });

  test("fence rejections map to 409 LEASE_EXPIRED / STALE_EPOCH", async () => {
    const { instance } = gateway({
      async heartbeatAtomic() {
        return { outcome: "lease_expired" };
      },
      async commitEventsAtomic() {
        return { outcome: "stale_epoch" };
      },
    });
    await expect(
      instance.heartbeat(BEARER, { ...scope, attempt_state: "running" }),
    ).rejects.toMatchObject({ status: 409, code: "LEASE_EXPIRED" });
    await expect(
      instance.appendEvents(principal, {
        ...scope,
        batch_key: "b",
        events: [
          {
            event: "status",
            data: { phase: "running" },
            source_sequence: 1,
            occurred_at: "2026-09-22T00:00:00.000Z",
          },
        ],
      }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_EPOCH" });
  });

  test("appended events are stored as sent, the session runtime's neutral fields beside them", async () => {
    const committed: unknown[] = [];
    const neutral: unknown[] = [];
    const asked: Array<string | null> = [];
    const instance = createWorkerGateway({
      work: work({
        async commitEventsAtomic(input) {
          committed.push(...input.events);
          neutral.push(...input.events.map((event) => input.neutral?.(event)));
          return { outcome: "ok", acceptedThrough: 2, cursor: "ev_2" };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      neutralize: (runtimeKind, event) => {
        asked.push(runtimeKind);
        return event.event === "assistant"
          ? { ...event, data: { ...event.data, text: "neutral" } }
          : event;
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
        maxWaitMs: 1_000,
        pollIntervalMs: 100,
      },
    });
    const events = [
      {
        event: "assistant" as const,
        data: { type: "assistant" as const, message: { content: [] } },
        source_sequence: 1,
        occurred_at: "2026-09-22T00:00:00.000Z",
      },
      {
        event: "status" as const,
        data: { phase: "running" as const },
        source_sequence: 2,
        occurred_at: "2026-09-22T00:00:00.000Z",
      },
    ];
    await instance.appendEvents(
      { ...principal, runtimeKind: "claude_agent_sdk" },
      { ...scope, batch_key: "b", events },
    );
    expect(committed).toEqual(events);
    expect(neutral).toEqual([{ text: "neutral" }, null]);
    expect(asked).toEqual(["claude_agent_sdk", "claude_agent_sdk"]);
  });

  test("finalize consults the checkpoint verifier before the transaction", async () => {
    let committed = 0;
    // The verifier has to be able to prove the manifest belongs to *this*
    // attempt, so it gets the whole fence and the turn, not just the session.
    const asked: unknown[] = [];
    const instance = createWorkerGateway({
      work: work({
        async finalizeAtomic() {
          committed += 1;
          return unimplemented();
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: {
        async verify(input) {
          asked.push(input);
          return { status: "rejected", reason: "sha mismatch" };
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    await expect(
      instance.finalize(principal, {
        ...scope,
        turn_id: "1",
        finalize_key: "f",
        final_source_sequence: 0,
        terminal: {
          status: "completed",
          reason: null,
          result: null,
          usage: null,
        },
        checkpoint: {
          revision: 1,
          manifest_ref: "ref",
          manifest_sha256: "0".repeat(64),
        },
      }),
    ).rejects.toMatchObject({ status: 409, code: "CHECKPOINT_UNAVAILABLE" });
    expect(committed).toBe(0);
    expect(asked).toEqual([
      {
        fence: {
          sessionId: scope.session_id,
          attemptId: scope.attempt_id,
          leaseEpoch: scope.lease_epoch,
          executionGeneration: scope.execution_generation,
          authRevision: scope.auth_revision,
        },
        turnId: "1",
        checkpoint: {
          revision: 1,
          manifest_ref: "ref",
          manifest_sha256: "0".repeat(64),
        },
        at: expect.any(Date),
      },
    ]);
  });

  test("a manifest past the transcript limits is recorded on the session before finalize refuses it", async () => {
    const recorded: unknown[] = [];
    let committed = 0;
    const instance = createWorkerGateway({
      work: work({
        async checkpointStateAtomic(input) {
          recorded.push(input.pendingReason);
          return {
            outcome: "ok",
            pointer: null,
            restorable: false,
            pendingReason: input.pendingReason ?? null,
          };
        },
        async finalizeAtomic() {
          committed += 1;
          throw new Error("not reached");
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: {
        async verify() {
          return {
            status: "rejected",
            reason: "the transcript is 9 bytes, over the 8-byte limit",
            limit: "transcript_too_large",
          };
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    await expect(
      instance.finalize(principal, {
        ...scope,
        turn_id: "1",
        finalize_key: "f",
        final_source_sequence: 0,
        terminal: {
          status: "completed",
          reason: null,
          result: null,
          usage: null,
        },
        checkpoint: {
          revision: 1,
          manifest_ref: "ref",
          manifest_sha256: "0".repeat(64),
        },
      }),
    ).rejects.toMatchObject({ status: 409, code: "CHECKPOINT_UNAVAILABLE" });
    expect(recorded).toEqual(["transcript_too_large"]);
    expect(committed).toBe(0);
  });

  test("a checkpoint for a turn that takes none any more is refused before its manifest is judged, so no verdict on it is recorded", async () => {
    const recorded: unknown[] = [];
    let verified = 0;
    const instance = createWorkerGateway({
      work: work({
        async peekCheckpointCommitAtomic() {
          return {
            outcome: "turn_refused",
            reason: "a later turn has started",
          };
        },
        async checkpointStateAtomic(input) {
          recorded.push(input.pendingReason);
          return {
            outcome: "ok",
            pointer: null,
            restorable: false,
            pendingReason: input.pendingReason ?? null,
          };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: {
        async verify() {
          verified += 1;
          return {
            status: "rejected",
            reason: "the transcript is 9 bytes, over the 8-byte limit",
            limit: "transcript_too_large",
          };
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    await expect(
      instance.commitCheckpoint(principal, {
        ...scope,
        turn_id: "1",
        checkpoint: {
          revision: 1,
          manifest_ref: "ref",
          manifest_sha256: "0".repeat(64),
        },
      }),
    ).rejects.toMatchObject({ status: 409, code: "REQUEST_STALE" });
    expect(verified).toBe(0);
    expect(recorded).toEqual([]);
  });

  test("a limit verdict on a checkpoint outside a turn is handed to the store with its turn, which records it only while that turn still takes one", async () => {
    const recorded: unknown[] = [];
    const instance = createWorkerGateway({
      work: work({
        async checkpointStateAtomic(input) {
          recorded.push([input.pendingReason, input.outsideTurnId]);
          return {
            outcome: "ok",
            pointer: null,
            restorable: false,
            pendingReason: null,
          };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: {
        async verify() {
          return {
            status: "rejected",
            reason: "the transcript is 9 bytes, over the 8-byte limit",
            limit: "transcript_too_large",
          };
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    await expect(
      instance.commitCheckpoint(principal, {
        ...scope,
        turn_id: "1",
        checkpoint: {
          revision: 1,
          manifest_ref: "ref",
          manifest_sha256: "0".repeat(64),
        },
      }),
    ).rejects.toMatchObject({ status: 409, code: "CHECKPOINT_UNAVAILABLE" });
    expect(recorded).toEqual([["transcript_too_large", "1"]]);
  });

  test("finalize hands the verified transcript size to the commit", async () => {
    const seen: unknown[] = [];
    const instance = createWorkerGateway({
      work: work({
        async finalizeAtomic(input) {
          seen.push(input.checkpointTranscriptBytes);
          return {
            outcome: "finalized",
            result: { turnId: "1", status: "completed", checkpointRevision: 1 },
          };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: {
        async verify() {
          return { status: "verified", transcriptBytes: 1234 };
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    await instance.finalize(principal, {
      ...scope,
      turn_id: "1",
      finalize_key: "f",
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: {
        revision: 1,
        manifest_ref: "ref",
        manifest_sha256: "0".repeat(64),
      },
    });
    expect(seen).toEqual([1234]);
  });

  test("a committed finalize replays without asking the verifier again", async () => {
    let verified = 0;
    let committed = 0;
    const instance = createWorkerGateway({
      work: work({
        async peekFinalizeAtomic() {
          return {
            outcome: "replayed",
            result: {
              turnId: "1",
              status: "completed",
              checkpointRevision: 3,
            },
          };
        },
        async finalizeAtomic() {
          committed += 1;
          throw new Error("not reached");
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: {
        async verify() {
          verified += 1;
          return { status: "rejected", reason: "storage is unreachable" };
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    // The turn is already terminal, so a verifier that happens to be down
    // must not hide a result the worker has no other way to learn.
    expect(
      await instance.finalize(principal, {
        ...scope,
        turn_id: "1",
        finalize_key: "f",
        final_source_sequence: 0,
        terminal: {
          status: "completed",
          reason: null,
          result: null,
          usage: null,
        },
        checkpoint: {
          revision: 3,
          manifest_ref: "ref",
          manifest_sha256: "0".repeat(64),
        },
      }),
    ).toEqual({ turn_id: "1", status: "completed", checkpoint_revision: 3 });
    expect([verified, committed]).toEqual([0, 0]);
  });

  test("a short wait_ms is not rounded up to a whole poll interval", async () => {
    const slept: number[] = [];
    let at = new Date("2026-09-22T00:00:00.000Z");
    const instance = createWorkerGateway({
      work: work({
        async nextInputAtomic() {
          return {
            outcome: "ok",
            input: null,
            leaseExpiresAt: new Date(at.getTime() + 30_000),
          };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: {
        async verify() {
          return { status: "verified" };
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
        pollIntervalMs: 250,
        now: () => at,
        sleep: async (ms: number) => {
          slept.push(ms);
          at = new Date(at.getTime() + ms);
        },
      },
    });
    await instance.nextInput(principal, { ...scope, wait_ms: 1 });
    expect(slept).toEqual([1]);
  });

  test("authenticate hashes the bearer token and rejects unknown ones", async () => {
    const seen: Uint8Array[] = [];
    const { instance } = gateway({
      async resolveCredential(hash) {
        seen.push(hash);
        return null;
      },
    });
    await expect(instance.authenticate("wsc_x")).rejects.toBeInstanceOf(
      WorkerGatewayError,
    );
    await expect(instance.authenticate(null)).rejects.toMatchObject({
      status: 401,
    });
    expect(seen).toEqual([hashWorkerToken("wsc_x")]);
  });

  test("bootstrapClaim answers the row's repository and the session's own spec", async () => {
    const spec = testSpecSource({
      permission_mode: "auto",
      project_settings: { claude_md: true },
    });
    const binding = testBinding({
      sessionId: scope.session_id,
      spec,
      repository: {
        id: "gone-from-catalog",
        url: "https://example.invalid/team/app.git",
        branch: "release",
      },
      costUsd: 250.5,
    });
    const provider = testConnection({
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.invalid",
        auth: {
          kind: "api_key",
          value: "provider-key",
          ref: { stored: "connection:conn-1" },
        },
      },
    });
    const runnable: ClaimInput["runnable"][] = [];
    const issued: ClaimInput["egress"][] = [];
    const instance = createWorkerGateway({
      work: work({
        claimAtomic: async (input) => {
          runnable.push(input.runnable);
          issued.push(input.egress);
          return { outcome: "claimed", binding };
        },
      }),
      catalog: testCatalog({
        connections: { [TEST_CONNECTION_ID]: provider },
        repositories: {
          "sample-app": {
            url: "https://example.invalid/app.git",
            branch: "main",
            auth: { kind: "github_app", registered: true },
          },
          docs: {
            url: "https://example.invalid/docs.git",
            branch: "trunk",
            auth: { kind: "github_app", registered: true },
          },
        },
      }),
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
        workspaceEnforce: "fail",
      },
    });
    const request = {
      execution_id: "e",
      execution_generation: 1,
      credential: { kind: "launch_nonce" as const, nonce: "n" },
    };
    const claimed = await instance.bootstrapClaim(
      { kind: "bootstrap" },
      request,
    );
    // The repository comes from the row, with the attempt's token for the
    // proxy's read-only route beside it — never a credential for the host.
    expect(claimed.workspace).toEqual({
      repository: {
        id: "gone-from-catalog",
        url: "https://example.invalid/team/app.git",
        branch: "release",
        access: { kind: "egress_token", token: expect.stringMatching(/^wer_/) },
      },
    });
    // The worker tracks the remainder the store measured, not the deadline.
    expect(claimed.lease_remaining_ms).toBe(29_950);
    // The claim may bind only what this host runs: each connection with its
    // models, each repository at the URL and branch it registers now.
    expect(runnable).toEqual([
      {
        connections: [{ id: TEST_CONNECTION_ID, models: ["claude-sonnet-5"] }],
        repositories: [
          {
            repositoryId: "sample-app",
            url: "https://example.invalid/app.git",
            branch: "main",
          },
          {
            repositoryId: "docs",
            url: "https://example.invalid/docs.git",
            branch: "trunk",
          },
        ],
        runtimeVersions: null,
      },
    ]);
    // The row's owner partition, not anything from the shared catalog: it is
    // the checkpoint principal the worker hashes.
    expect(claimed.principal).toEqual({ owner_scope: "owner-a" });
    expect(claimed.runtime).toEqual({
      kind: "claude_agent_sdk",
      version: "0.3.270",
      connection_id: TEST_CONNECTION_ID,
    });
    expect(claimed.spec_digest).toBe(binding.specDigest);
    // Neither the provider key nor where the catalog found it rides
    // the worker gets the upstream to name and a token for the
    // proxy, whose hash is what the claim stored.
    expect(claimed.runtime_config).toEqual({
      model: "claude-sonnet-5",
      tools: ["Read"],
      permission_mode: "auto",
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.invalid",
        auth: { kind: "egress_token", token: expect.stringMatching(/^wep_/) },
      },
      project_settings: { claude_md: true },
    });
    expect(JSON.stringify(claimed)).not.toContain("provider-key");
    const [egress] = issued;
    if (!egress) throw new Error("claim was not asked to issue egress tokens");
    expect(egress.providerHash).toEqual(
      hashWorkerToken(claimed.runtime_config.provider.auth.token),
    );
    expect(egress.repositoryHash).toEqual(
      hashWorkerToken(claimed.workspace.repository?.access?.token ?? ""),
    );
    expect(egress.objectStoreHash).toEqual(
      hashWorkerToken(claimed.object_store.access.token),
    );
    expect(claimed.object_store.access.token).toMatch(/^weo_/);
    expect(egress.packagesHash).toEqual(
      hashWorkerToken(claimed.packages?.access.token ?? ""),
    );
    expect(claimed.packages?.access.token).toMatch(/^wek_/);
    expect(
      egress.bindingsOf({
        id: "s-1",
        connectionId: TEST_CONNECTION_ID,
        specDigest: binding.specDigest,
        model: "claude-sonnet-5",
        repositoryMode: "repository",
        githubPolicySource: "release",
        repositoryId: "sample-app",
      }),
    ).toEqual({
      object_store: "sessions/s-1/",
      packages: "public",
      provider: binding.specDigest,
      repository: repositoryBinding("sample-app", {
        url: "https://example.invalid/app.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      }),
    });
    // The engine's own budget is what the session has left.
    expect(claimed.remaining_budget_usd).toBe(749.5);
    expect(claimed.workspace_enforce).toBe("fail");
    // Off leaves the field out, so the answer is one a worker built before it
    // still reads: its schema was this one without the field, and strict.
    const beforeTheField = bootstrapClaimResponseSchema.extend({
      runtime_config: runtimeConfigSchema.omit({ project_settings: true }),
    });
    expect(beforeTheField.safeParse(claimed).success).toBe(false);
    const off = createWorkerGateway({
      work: work({
        claimAtomic: async () => ({
          outcome: "claimed",
          binding: testBinding({
            ...binding,
            spec: { ...spec, project_settings: { claude_md: false } },
          }),
        }),
      }),
      catalog: testCatalog(),
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    const offClaim = await off.bootstrapClaim({ kind: "bootstrap" }, request);
    expect("project_settings" in offClaim.runtime_config).toBe(false);
    expect(
      beforeTheField.safeParse(bootstrapClaimResponseSchema.parse(offClaim))
        .success,
    ).toBe(true);
    // A replay does not check the budget, so a session that spent past it
    // in between is answered with nothing left rather than a negative.
    const spent = createWorkerGateway({
      work: work({
        claimAtomic: async () => ({
          outcome: "replayed",
          binding: { ...binding, costUsd: 1_000.25 },
        }),
      }),
      catalog: testCatalog(),
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    const spentClaim = await spent.bootstrapClaim(
      { kind: "bootstrap" },
      request,
    );
    expect(spentClaim.remaining_budget_usd).toBe(0);
    expect(bootstrapClaimResponseSchema.safeParse(spentClaim).success).toBe(
      true,
    );
    expect("git" in spentClaim).toBe(false);

    // The commit trailers: the linked starter as co-author, then a session
    // no person started, which names only itself.
    const asked: string[] = [];
    const recordedBundles: unknown[] = [];
    let starter: SessionAttributionRecord["starter"] = {
      userId: "user-1",
      github: { id: "583231", login: "octocat" },
    };
    let authorApp: SessionAttributionRecord["authorApp"] = {
      slug: "werft-dev",
      apiBase: "https://api.github.com",
    };
    const attributed = createWorkerGateway({
      work: work({
        claimAtomic: async () => ({ outcome: "claimed", binding }),
      }),
      catalog: testCatalog(),
      checkpoints: acceptAllCheckpoints,
      attribution: {
        store: {
          githubLinkOf: async () => null,
          attribution: async (sessionId) => {
            asked.push(sessionId);
            return {
              ownerId: "owner-a",
              trigger: starter === null ? "agent_key" : "web",
              agentId: null,
              agentReleaseId: null,
              agent:
                starter === null
                  ? null
                  : {
                      name: "Dev\nhelper",
                      character: { kind: "gull", color: "red" },
                    },
              starter,
              authorApp,
              authorPinned: true,
            };
          },
        },
        // Earlier turns were issued these co-authors besides the starter's.
        ledger: {
          record: async (_sessionId: string, bundle: unknown) => {
            recordedBundles.push(bundle);
          },
          recordTurnCoAuthor: async () => {},
          list: async () => {
            const author = { name: "werft-dev[bot]", email: "1+bot@x.invalid" };
            const agentSession = "https://c/s/1";
            return [
              { author, coAuthor: null, agentSession },
              {
                author,
                coAuthor: {
                  name: "octocat",
                  email: "583231+octocat@users.noreply.github.com",
                },
                agentSession,
              },
              {
                author,
                coAuthor: {
                  name: "grace",
                  email: "2+grace@users.noreply.github.com",
                },
                agentSession,
              },
            ];
          },
        },
        // No bot found: the image's author is the one issued.
        appBotUserId: async () => null,
        consoleOrigin: "https://console.example.com",
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    const sessionUrl = `https://console.example.com/sessions/${scope.session_id}`;
    const linked = bootstrapClaimResponseSchema.parse(
      await attributed.bootstrapClaim({ kind: "bootstrap" }, request),
    );
    expect(linked.git).toEqual({
      co_author: {
        name: "octocat",
        email: "583231+octocat@users.noreply.github.com",
      },
      session_url: sessionUrl,
    });
    expect(linked.git_strip).toEqual(["noreply@anthropic.com"]);
    expect(linked.git_agent).toBe("Dev helper");
    // The claim's author is also issued with each earlier turn's co-author.
    const claimAuthor = (recordedBundles[0] as { author: unknown }).author;
    expect(recordedBundles).toContainEqual({
      author: claimAuthor,
      coAuthor: { name: "grace", email: "2+grace@users.noreply.github.com" },
      agentSession: `https://console.example.com/sessions/${scope.session_id}`,
    });
    // So is a turn nobody's link named.
    expect(recordedBundles).toContainEqual({
      author: claimAuthor,
      coAuthor: null,
      agentSession: `https://console.example.com/sessions/${scope.session_id}`,
    });
    // Every ledger bundle goes, an unlinked requester's (no co-author) too.
    const issuedAuthor = { name: "werft-dev[bot]", email: "1+bot@x.invalid" };
    expect(linked.git_issued).toEqual([
      { author: issuedAuthor, co_author: null, agent_session: "https://c/s/1" },
      {
        author: issuedAuthor,
        co_author: {
          name: "octocat",
          email: "583231+octocat@users.noreply.github.com",
        },
        agent_session: "https://c/s/1",
      },
      {
        author: issuedAuthor,
        co_author: {
          name: "grace",
          email: "2+grace@users.noreply.github.com",
        },
        agent_session: "https://c/s/1",
      },
    ]);
    starter = null;
    const agentKey = await attributed.bootstrapClaim(
      { kind: "bootstrap" },
      request,
    );
    expect(agentKey.git).toEqual({ co_author: null, session_url: sessionUrl });
    expect(asked).toEqual([scope.session_id, scope.session_id]);

    // No bot found: the claim leaves the image's author alone.
    expect(linked.git_author ?? null).toBeNull();

    // The commit author: the console App's bot, only for a repository on
    // that App, and only once GitHub named the bot's id.
    const looked: { slug: string; apiBase: string }[] = [];
    const ledgerRows: [string, unknown][] = [];
    let ledgerDown = false;
    let botUserId: string | null = "41898282";
    let repositories: Parameters<
      typeof createWorkerGateway
    >[0]["catalog"]["repositories"] = {
      "gone-from-catalog": {
        url: "https://github.com/team/app.git",
        branch: "release",
        auth: { kind: "github_app", registered: true },
      } as never,
    };
    const authored = () =>
      createWorkerGateway({
        work: work({
          claimAtomic: async () => ({ outcome: "claimed", binding }),
        }),
        catalog: testCatalog({ repositories }),
        checkpoints: acceptAllCheckpoints,
        attribution: {
          store: {
            githubLinkOf: async () => null,
            attribution: async () => ({
              ownerId: "owner-a",
              trigger: "personal_key",
              agentId: null,
              agentReleaseId: null,
              agent: null,
              starter,
              authorApp,
              authorPinned: true,
            }),
          },
          ledger: {
            record: async (sessionId, expectation) => {
              if (ledgerDown) throw new Error("database down");
              ledgerRows.push([sessionId, expectation]);
            },
            recordTurnCoAuthor: async () => {},
            list: async () => [],
          },
          consoleOrigin: null,
          appBotUserId: async (app) => {
            looked.push(app);
            return botUserId;
          },
        },
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      });
    const claimOf = async () =>
      bootstrapClaimResponseSchema.parse(
        await authored().bootstrapClaim({ kind: "bootstrap" }, request),
      );
    const bot = await claimOf();
    expect(bot.git_author).toEqual({
      name: "werft-dev[bot]",
      email: "41898282+werft-dev[bot]@users.noreply.github.com",
    });
    expect(bot.git).toEqual({ co_author: null, session_url: null });
    expect(looked).toEqual([
      { slug: "werft-dev", apiBase: "https://api.github.com" },
    ]);
    // What the claim asked for is kept, for the push's check.
    expect(ledgerRows).toEqual([
      [
        scope.session_id,
        {
          author: bot.git_author,
          coAuthor: null,
          agentSession: scope.session_id,
        },
      ],
    ]);

    botUserId = null;
    expect((await claimOf()).git_author).toBeNull();
    // A claim that names no bot expects the image's author.
    expect(ledgerRows.at(-1)).toEqual([
      scope.session_id,
      {
        author: { name: "Werft", email: "noreply@werft.invalid" },
        coAuthor: null,
        agentSession: scope.session_id,
      },
    ]);
    botUserId = "41898282";
    authorApp = null;
    expect((await claimOf()).git_author).toBeNull();
    authorApp = { slug: "werft-dev", apiBase: "https://api.github.com" };
    repositories = {
      "gone-from-catalog": {
        url: "https://github.com/team/app.git",
        branch: "release",
      } as never,
    };
    expect((await claimOf()).git_author).toBeNull();
    repositories = {};
    expect((await claimOf()).git_author).toBeNull();
    expect(looked).toHaveLength(2);
    // A ledger that cannot write fails the claim, so the worker asks again
    // instead of running a session no push could be judged for.
    ledgerDown = true;
    await expect(claimOf()).rejects.toThrow("database down");
    ledgerDown = false;
    expect((await claimOf()).git_author).toBeNull();

    // No author pin on the primary repository yet: the claim
    // pins it the way a token issue would, then reads the App back through
    // the pin. Anything that stops the pin leaves the image's author.
    repositories = {
      "gone-from-catalog": {
        url: "https://github.com/team/app.git",
        branch: "release",
        auth: { kind: "github_app", registered: true },
      } as never,
    };
    type Choice = Awaited<ReturnType<GitHubConnectionResolver["resolve"]>>;
    let pinned = false;
    let answer: () => Promise<Choice> = async () => {
      pinned = true;
      return {
        kind: "connection",
        connection: {} as never,
        connectionId: "conn-1",
        pinnedBy: "claim",
      };
    };
    const resolved: unknown[] = [];
    const failures: unknown[] = [];
    const pinning = () =>
      createWorkerGateway({
        work: work({
          claimAtomic: async () => ({ outcome: "claimed", binding }),
        }),
        catalog: testCatalog({ repositories }),
        checkpoints: acceptAllCheckpoints,
        attribution: {
          store: {
            githubLinkOf: async () => null,
            attribution: async () => ({
              ownerId: "owner-a",
              trigger: "web",
              agentId: null,
              agentReleaseId: null,
              agent: null,
              starter: null,
              authorApp: pinned
                ? { slug: "pinned-app", apiBase: "https://api.github.com" }
                : null,
              authorPinned: pinned,
            }),
          },
          consoleOrigin: null,
          appBotUserId: async () => "41898282",
          commitPin: {
            resolver: {
              resolve: async (...args) => {
                resolved.push(args);
                return answer();
              },
            },
            onFailed: (failure) => failures.push(failure),
          },
        },
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      });
    const pinClaim = async () =>
      bootstrapClaimResponseSchema.parse(
        await pinning().bootstrapClaim({ kind: "bootstrap" }, request),
      );
    expect((await pinClaim()).git_author).toEqual({
      name: "pinned-app[bot]",
      email: "41898282+pinned-app[bot]@users.noreply.github.com",
    });
    expect(resolved).toEqual([
      [
        "gone-from-catalog",
        "author",
        { owner: "team", name: "app" },
        {
          pin: true,
          claim: { sessionId: scope.session_id, receiptId: expect.any(String) },
        },
      ],
    ]);
    // Held now: the next claim reads the pin and resolves nothing.
    await pinClaim();
    expect(resolved).toHaveLength(1);
    expect(failures).toEqual([]);

    pinned = false;
    for (const [choice, reason] of [
      [
        {
          kind: "refused",
          reason: "ambiguous_app",
          candidateConnectionIds: ["a", "b"],
        },
        "ambiguous_app",
      ],
      [
        { kind: "unreachable", pinState: "lookup_failed", connectionId: null },
        "lookup_failed",
      ],
      [{ kind: "none" }, "no_author_app"],
    ] as const) {
      answer = async () => choice as Choice;
      failures.length = 0;
      expect((await pinClaim()).git_author).toBeNull();
      expect(failures).toEqual([
        {
          sessionId: scope.session_id,
          repositoryId: "gone-from-catalog",
          reason,
        },
      ]);
    }
    // The pin store failing (or a connection replaced between the choice
    // and the pin, which leaves no pin): the claim is still issued.
    answer = async () => {
      throw new TypeError("connection reset");
    };
    failures.length = 0;
    const failed = await pinClaim();
    expect(failed.git_author).toBeNull();
    expect(failed.session_id).toBe(scope.session_id);
    expect(failures).toEqual([
      {
        sessionId: scope.session_id,
        repositoryId: "gone-from-catalog",
        reason: "TypeError",
      },
    ]);
    answer = async () => ({
      kind: "connection",
      connection: {} as never,
      connectionId: "conn-1",
      pinnedBy: null,
    });
    failures.length = 0;
    expect((await pinClaim()).git_author).toBeNull();
    expect(failures).toEqual([
      {
        sessionId: scope.session_id,
        repositoryId: "gone-from-catalog",
        reason: "not_pinned",
      },
    ]);
  });

  test("the claim lists the other repositories the gate allows, on the attempt's repository token", async () => {
    const asked: unknown[] = [];
    const instance = createWorkerGateway({
      work: work({
        claimAtomic: async () => ({
          outcome: "claimed",
          binding: testBinding({
            sessionId: scope.session_id,
            attemptId: "att_1",
            leaseEpoch: 1,
            executionGeneration: 1,
            authRevision: 0,
            leaseExpiresAt: new Date("2026-09-22T00:00:30Z"),
            leaseRemainingMs: 29_950,
            unmetered: false,
            ownerScope: "owner-a",
            repository: {
              id: "app",
              url: "https://example.invalid/app.git",
              branch: "main",
            },
            restore: null,
            costUsd: 0,
            providerTokens: 0,
          }),
        }),
      }),
      catalog: testCatalog({
        repositories: {
          app: {
            url: "https://example.invalid/app.git",
            branch: "main",
            auth: { kind: "github_app", registered: true } as const,
          },
          docs: {
            url: "https://example.invalid/docs.git",
            branch: "trunk",
            auth: { kind: "github_app", registered: true } as const,
          },
        },
      }),
      github: {
        grant: async () => null,
        additionalRepositories: async (sessionId) => {
          asked.push(sessionId);
          return ["docs", "gone-from-catalog"];
        },
      },
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    const claimed = await instance.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: "e",
        execution_generation: 1,
        credential: { kind: "launch_nonce", nonce: "n" },
      },
    );
    const token = claimed.workspace.repository?.access?.token;
    expect(token).toMatch(/^wer_/);
    expect(claimed.workspace.additional_repositories).toEqual([
      {
        id: "docs",
        url: "https://example.invalid/docs.git",
        branch: "trunk",
        access: { kind: "egress_token", token: token ?? "" },
      },
    ]);
    expect(asked).toEqual([scope.session_id]);
  });

  test("bootstrapClaim names the project settings switch repository_instructions only for a worker that announced it", async () => {
    const binding = testBinding({
      spec: testSpecSource({ project_settings: { claude_md: true } }),
      repository: {
        id: "app",
        url: "https://example.invalid/team/app.git",
        branch: "main",
      },
    });
    const claimWith = (capabilities?: { repository_instructions: true }) =>
      createWorkerGateway({
        work: work({
          claimAtomic: async () => ({ outcome: "claimed", binding }),
        }),
        catalog: testCatalog(),
        checkpoints: acceptAllCheckpoints,
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      }).bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: "e",
          execution_generation: 1,
          credential: { kind: "launch_nonce", nonce: "n" },
          ...(capabilities === undefined ? {} : { capabilities }),
        },
      );
    const older = await claimWith();
    const newer = await claimWith({ repository_instructions: true });
    expect(older.runtime_config.project_settings).toEqual({ claude_md: true });
    expect(newer.runtime_config.project_settings).toEqual({
      repository_instructions: true,
    });
    expect(bootstrapClaimResponseSchema.safeParse(older).success).toBe(true);
    expect(bootstrapClaimResponseSchema.safeParse(newer).success).toBe(true);
  });

  test("bootstrapClaim names the switch in every restore config for either kind of worker, and gives them the run's MCP servers in order", async () => {
    const docs = {
      releaseId: "rel-1",
      serverId: "6f9a2d4e-1b3c-4d5e-8f70-123456789abc",
      name: "docs",
      url: "https://docs.example.test/mcp",
      tools: ["mcp__docs__search"],
    };
    // Recorded as default and claimed as auto, so one restore config differs
    // from the running one in its mode alone.
    const binding = testBinding({
      spec: testSpecSource({
        permission_mode: "default",
        project_settings: { claude_md: true },
      }),
      repository: {
        id: "app",
        url: "https://example.invalid/team/app.git",
        branch: "main",
      },
      restore: {
        revision: 1,
        manifest_ref: "m",
        manifest_sha256: "0".repeat(64),
      },
      workspaceMcp: [docs],
      githubMcp: {
        releaseId: "rel-1",
        tools: ["mcp__github__open_pull_request"],
      },
    });
    const claimWith = async (neutral: boolean) => {
      const response = await createWorkerGateway({
        work: work({
          claimAtomic: async () => ({ outcome: "claimed", binding }),
        }),
        catalog: testCatalog(),
        checkpoints: acceptAllCheckpoints,
        werftMcp: {
          grantKey: async () => new Uint8Array(32).fill(7),
          tools: [],
        },
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      }).bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: "e",
          execution_generation: 1,
          credential: { kind: "launch_nonce", nonce: "n" },
          capabilities: {
            platform_tool_trust: true,
            workspace_mcp: true,
            werft_mcp: true,
            ...(neutral ? { repository_instructions: true as const } : {}),
          },
        },
      );
      expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(
        true,
      );
      return response;
    };
    const restored: unknown[] = [];
    for (const neutral of [false, true]) {
      const response = await claimWith(neutral);
      const settings = neutral
        ? { repository_instructions: true }
        : { claude_md: true };
      const running = response.runtime_config.mcp_servers ?? [];
      expect(running.map((server) => server.name)).toEqual([
        "docs",
        "github",
        "werft",
      ]);
      const restores = response.restore_runtime_configs ?? [];
      expect(response.runtime_config.project_settings).toEqual(settings);
      expect(restores.map((config) => config.project_settings)).toEqual(
        restores.map(() => settings),
      );
      // `werft` is in no checkpoint fingerprint, so no restore config names it.
      expect(
        restores.find((config) => config.permission_mode === "default")
          ?.mcp_servers,
      ).toEqual(running.filter((server) => server.name !== "werft"));
      restored.push(
        restores.map((config) => [
          config.permission_mode,
          config.mcp_servers?.map((server) => [server.name, server.binding]),
        ]),
      );
    }
    expect(restored[1]).toEqual(restored[0]);
  });

  test("withSettingsNamedFor renames only the switch, keeps its value, and leaves a config without one alone", () => {
    const without = runtimeConfigOfSpec(testSpecSource({}), "egress", true);
    const config = { ...without, project_settings: { claude_md: false } };
    expect(withSettingsNamedFor(config, false)).toBe(config);
    expect(withSettingsNamedFor(config, true)).toEqual({
      ...without,
      project_settings: { repository_instructions: false },
    });
    expect(withSettingsNamedFor(without, true)).toBe(without);
  });

  test("a session without a repository is claimed with no workspace repository token and no CLAUDE.md", async () => {
    const binding = testBinding({
      spec: testSpecSource({ project_settings: { claude_md: true } }),
    });
    const issued: ClaimInput["egress"][] = [];
    const claimed = await createWorkerGateway({
      work: work({
        claimAtomic: async (input) => {
          issued.push(input.egress);
          return { outcome: "claimed", binding };
        },
      }),
      catalog: testCatalog(),
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    }).bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: "e",
        execution_generation: 1,
        credential: { kind: "launch_nonce", nonce: "n" },
      },
    );
    expect(claimed.workspace).toEqual({ repository: null });
    expect(claimed.runtime_config).not.toHaveProperty("project_settings");
    expect(claimed.repository_access?.token).toStartWith("wer_");
    expect(claimed.object_prefix).toBe(`sessions/${claimed.session_id}/`);
    expect(bootstrapClaimResponseSchema.safeParse(claimed).success).toBe(true);
    const [egress] = issued;
    if (!egress) throw new Error("claim was not asked to issue egress tokens");
    const session = {
      id: "s-1",
      connectionId: TEST_CONNECTION_ID,
      specDigest: binding.specDigest,
      model: "claude-sonnet-5",
      repositoryMode: "none" as const,
      githubPolicySource: "release",
      repositoryId: null,
    };
    // The provider token is held to the session's spec; the repository
    // token only reaches what the session attaches.
    expect(egress.bindingsOf(session)).toEqual({
      provider: binding.specDigest,
      repository: "attached-only",
      object_store: "sessions/s-1/",
      packages: "public",
    });
    expect(() =>
      egress.bindingsOf({ ...session, connectionId: "gone" }),
    ).toThrow("not in this host's catalog");
  });

  test("a claim whose session's connection left the catalog is refused as retryable, not failed", async () => {
    // The store asks for the bindings inside the claim's transaction, after
    // it picked the session; the connection went from the catalog between.
    const { instance } = gateway({
      claimAtomic: async (input) => {
        input.egress.bindingsOf({
          id: "s-1",
          connectionId: "removed-connection",
          specDigest: "sha256:spec",
          model: "gpt-5",
          repositoryMode: "none",
          githubPolicySource: "release",
          repositoryId: null,
        });
        throw new Error("the claim went on without its connection");
      },
    });
    const refused = instance.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: "exec-1",
        execution_generation: 1,
        credential: { kind: "launch_nonce", nonce: "nonce" },
      },
    );
    await expect(refused).rejects.toBeInstanceOf(WorkerGatewayError);
    await expect(refused).rejects.toMatchObject({
      status: 503,
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
  });

  test("bootstrapClaim answers a launch whose session was failed for a catalog mismatch with a final 409", async () => {
    const { instance } = gateway({
      claimAtomic: async () => ({ outcome: "catalog_mismatch" }),
    });
    await expect(
      instance.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: "exec-1",
          execution_generation: 1,
          credential: { kind: "launch_nonce", nonce: "nonce" },
        },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "CATALOG_MISMATCH",
      retryable: false,
    });
  });

  test("only a worker started ahead of a session is told to wait for one", async () => {
    const answered = async (outcome: "no_session" | "waits_for_session") =>
      gateway({ claimAtomic: async () => ({ outcome }) })
        .instance.bootstrapClaim(
          { kind: "bootstrap" },
          {
            execution_id: "exec-1",
            execution_generation: 0,
            credential: { kind: "launch_nonce", nonce: "nonce" },
          },
        )
        .then(
          () => null,
          (error: WorkerGatewayError) => error,
        );
    const nothing = { status: 404, code: "NOT_FOUND", retryable: true };
    const unlaunched = await answered("no_session");
    expect(unlaunched).toMatchObject(nothing);
    expect(unlaunched?.reasonCode).toBeUndefined();
    expect(await answered("waits_for_session")).toMatchObject({
      ...nothing,
      reasonCode: WAITS_FOR_SESSION_REASON,
    });
  });

  test("bootstrapClaim refuses workload_identity and non-bootstrap principals", async () => {
    const { instance } = gateway({});
    await expect(
      instance.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: "e",
          execution_generation: 1,
          credential: { kind: "workload_identity", launch: "0".repeat(64) },
        },
      ),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    await expect(
      instance.bootstrapClaim(principal, {
        execution_id: "e",
        execution_generation: 1,
        credential: { kind: "launch_nonce", nonce: "n" },
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });

  test("requestCheckpoint records the runtime's durable refusal, then answers from the fenced pointer", async () => {
    const stateCalls: unknown[] = [];
    const protocolCalls: unknown[] = [];
    const pointer = {
      committedAt: new Date("2026-09-22T00:00:00Z"),
      manifestRef: "sessions/s/checkpoints/0000000003/att_1/manifest.json",
      manifestSha256: "a".repeat(64),
      revision: 3,
      turnId: "4",
    };
    const instance = createWorkerGateway({
      work: work({
        async checkpointStateAtomic(input) {
          stateCalls.push(input);
          return {
            outcome: "ok",
            pointer,
            restorable: true,
            pendingReason: null,
          };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      checkpointProtocol: {
        async requestCheckpoint(input) {
          protocolCalls.push(input);
          return {
            status: "ready",
            endedOutputs: ["e".repeat(64)],
            request: {
              manifestRef:
                "sessions/s/checkpoints/0000000004/att_1/manifest.json",
              revision: 4,
              sessionId: input.sessionId,
            },
          };
        },
        async getRestorePlan() {
          return unimplemented();
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    expect(
      await instance.requestCheckpoint(principal, {
        ...scope,
        preparation: { status: "ready" },
      }),
    ).toEqual({
      status: "ready",
      revision: 4,
      manifest_ref: "sessions/s/checkpoints/0000000004/att_1/manifest.json",
      checkpoint_workspace_limit_bytes: 10 * 1024 ** 3,
      leave_out_remote: true,
      takes_cause: true,
      ended_outputs: ["e".repeat(64)],
    });
    // The pointer the protocol sees is the one the fenced read returned.
    expect(protocolCalls).toEqual([
      {
        attemptId: "att_1",
        preparation: { status: "ready" },
        sessionId: scope.session_id,
        pointer,
      },
    ]);
    // A ready preparation records nothing.
    expect(stateCalls).toHaveLength(1);
    expect(stateCalls[0]).not.toHaveProperty("pendingReason");

    // A mirror failure is the one refusal that outlives the turn: it is
    // written before the answer, so a crash in between cannot lose it.
    expect(
      await instance.requestCheckpoint(principal, {
        ...scope,
        preparation: {
          status: "rejected",
          reason: "mirror_error",
          detail: "batch 7 dropped",
        },
      }),
    ).toEqual({
      status: "blocked",
      reason: "mirror_error",
      detail: "batch 7 dropped",
    });
    expect(stateCalls[1]).toMatchObject({ pendingReason: "mirror_error" });
    // A turn in flight is an ordinary state and leaves nothing behind.
    await instance.requestCheckpoint(principal, {
      ...scope,
      preparation: {
        status: "rejected",
        reason: "turn_in_flight",
        detail: "input pending",
      },
    });
    expect(stateCalls[2]).not.toHaveProperty("pendingReason");
    expect(stateCalls[1]).not.toHaveProperty("workspaceLimitBytes");
    // A workspace over the limit is recorded with the limit the thread hears.
    await instance.requestCheckpoint(principal, {
      ...scope,
      preparation: {
        status: "rejected",
        reason: "workspace_too_large",
        detail: "the checkpoint would pin 11 bytes",
      },
    });
    expect(stateCalls[3]).toMatchObject({
      pendingReason: "workspace_too_large",
      workspaceLimitBytes: 10 * 1024 ** 3,
    });
    // The worker's own words go along, for the thread to be told what went
    // over.
    expect(stateCalls[3]).toMatchObject({
      preparation: {
        status: "rejected",
        reason: "workspace_too_large",
        detail: "the checkpoint would pin 11 bytes",
      },
    });
    // The protocol was consulted for the ready request only: a refusal is
    // answered without reading the pointer.
    expect(protocolCalls).toHaveLength(1);
  });

  const readyToSave = (options: {
    checkpointWorkspaceLimitBytes?: () => Promise<number>;
  }) => {
    const instance = createWorkerGateway({
      work: work({
        async checkpointStateAtomic() {
          return {
            outcome: "ok",
            pointer: null,
            restorable: true,
            pendingReason: null,
          };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      checkpointProtocol: {
        async requestCheckpoint(input) {
          return {
            status: "ready",
            request: {
              manifestRef:
                "sessions/s/checkpoints/0000000000/att_1/manifest.json",
              revision: 0,
              sessionId: input.sessionId,
            },
          };
        },
        async getRestorePlan() {
          return unimplemented();
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        ...options,
        leaseTtlMs: 30_000,
      },
    });
    return () =>
      instance.requestCheckpoint(principal, {
        ...scope,
        preparation: { status: "ready" },
      });
  };

  test("a ready checkpoint answer asks for a light one, by the name the releases before do not listen for", async () => {
    const answer = await readyToSave({})();
    expect(answer).toMatchObject({ status: "ready", leave_out_remote: true });
    expect(answer).not.toHaveProperty("light_checkpoint");
    expect(answer).not.toHaveProperty("remote_base");
  });

  test("each ready checkpoint answer carries the workspace limit as saved now, not as the claim read it", async () => {
    let workspaceLimit = 10 * 1024 ** 3;
    const ask = readyToSave({
      checkpointWorkspaceLimitBytes: async () => workspaceLimit,
    });
    expect(await ask()).toMatchObject({
      checkpoint_workspace_limit_bytes: 10 * 1024 ** 3,
    });
    workspaceLimit = 20 * 1024 ** 3;
    expect(await ask()).toMatchObject({
      checkpoint_workspace_limit_bytes: 20 * 1024 ** 3,
    });
  });

  describe("protectedCommits", () => {
    const build = (
      protocol: Parameters<typeof createWorkerGateway>[0]["checkpointProtocol"],
      state: "ok" | "stale_epoch" = "ok",
    ) =>
      createWorkerGateway({
        work: work({
          async checkpointStateAtomic() {
            return state === "ok"
              ? {
                  outcome: "ok",
                  pointer: null,
                  restorable: false,
                  pendingReason: null,
                }
              : { outcome: "stale_epoch" };
          },
        }),
        catalog: { connections: {}, repositories: {} },
        checkpoints: acceptAllCheckpoints,
        ...(protocol === undefined ? {} : { checkpointProtocol: protocol }),
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      });

    test("lists what the protocol protects, for the fenced session", async () => {
      const asked: unknown[] = [];
      const instance = build({
        requestCheckpoint: unimplemented,
        getRestorePlan: unimplemented,
        protectedCommits: async (input) => {
          asked.push(input);
          return ["a".repeat(40)];
        },
      });
      expect(await instance.protectedCommits(principal, scope)).toEqual({
        commits: ["a".repeat(40)],
      });
      expect(asked).toEqual([{ sessionId: scope.session_id, pointer: null }]);
    });

    test("a stale attempt, a missing object store and a protocol that cannot list are refused, never answered with nothing protected", async () => {
      await expect(
        build(
          {
            requestCheckpoint: unimplemented,
            getRestorePlan: unimplemented,
            protectedCommits: async () => [],
          },
          "stale_epoch",
        ).protectedCommits(principal, scope),
      ).rejects.toMatchObject({ status: 409, code: "STALE_EPOCH" });
      await expect(
        build(undefined).protectedCommits(principal, scope),
      ).rejects.toMatchObject({ status: 409, code: "CHECKPOINT_UNAVAILABLE" });
      await expect(
        build({
          requestCheckpoint: unimplemented,
          getRestorePlan: unimplemented,
        }).protectedCommits(principal, scope),
      ).rejects.toMatchObject({ status: 409, code: "CHECKPOINT_UNAVAILABLE" });
    });
  });

  test("checkpoint protocol calls are fenced and refused outright without an object store", async () => {
    const fenced = createWorkerGateway({
      work: work({
        async checkpointStateAtomic() {
          return { outcome: "stale_epoch" };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      checkpointProtocol: {
        requestCheckpoint: unimplemented,
        getRestorePlan: unimplemented,
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    await expect(
      fenced.requestCheckpoint(principal, {
        ...scope,
        preparation: { status: "ready" },
      }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_EPOCH" });
    await expect(
      fenced.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_EPOCH" });

    const { instance } = gateway({});
    for (const call of [
      () =>
        instance.requestCheckpoint(principal, {
          ...scope,
          preparation: { status: "ready" },
        }),
      () => instance.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ]) {
      await expect(call()).rejects.toMatchObject({
        status: 409,
        code: "CHECKPOINT_UNAVAILABLE",
      });
    }
  });

  test("restorePlan never plans a restore from a pointer that is not a restore point", async () => {
    // A start_fresh decision retired this pointer: the claim handed out no
    // restore, and a worker asking anyway must not be given the old engine
    // session's transcript either.
    const seen: unknown[] = [];
    const instance = createWorkerGateway({
      work: work({
        async checkpointStateAtomic() {
          return {
            outcome: "ok",
            pointer: {
              committedAt: new Date("2026-09-23T00:00:00Z"),
              manifestRef: "sessions/s/checkpoints/0000000000/att_1/m.json",
              manifestSha256: "a".repeat(64),
              revision: 0,
              turnId: "1",
            },
            restorable: false,
            pendingReason: null,
          };
        },
        // The refusal a missing plan leads to reaches the resume check,
        // which leaves a session that is not resuming alone.
        async failResumeAtomic() {
          return { outcome: "ok", failed: false };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      checkpointProtocol: {
        requestCheckpoint: unimplemented,
        async getRestorePlan(input) {
          seen.push(input.pointer);
          return { status: "none" };
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    expect(
      await instance.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ).toEqual({ status: "none" });
    expect(seen).toEqual([null]);
  });

  test("restorePlan for a workspace alone plans the pointer a restart kept, and none where the session keeps none", async () => {
    const pointer = {
      committedAt: new Date("2026-09-23T00:00:00Z"),
      manifestRef: "sessions/s/checkpoints/0000000000/att_1/m.json",
      manifestSha256: "a".repeat(64),
      revision: 0,
      turnId: "1",
    };
    const seen: unknown[] = [];
    const gatewayOver = (kept: boolean) =>
      createWorkerGateway({
        work: work({
          async checkpointStateAtomic() {
            return {
              outcome: "ok",
              pointer,
              // Retired: no conversation is restored from it.
              restorable: false,
              ...(kept ? { workspaceRestore: true as const } : {}),
              pendingReason: null,
            };
          },
          // A workspace plan is no resume: nothing of one is failed or
          // recorded for it.
          failResumeAtomic: unimplemented,
          recordRestoreBaseAtomic: unimplemented,
        }),
        catalog: { connections: {}, repositories: {} },
        checkpoints: acceptAllCheckpoints,
        checkpointProtocol: {
          requestCheckpoint: unimplemented,
          async getRestorePlan(input) {
            seen.push({
              pointer: input.pointer?.revision ?? null,
              workspaceOnly: input.workspaceOnly,
            });
            return { status: "none" };
          },
        },
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      });
    const asked = {
      ...scope,
      runtime: fingerprint,
      workspace_only: true as const,
    };

    await gatewayOver(true).restorePlan(principal, asked);
    await gatewayOver(false).restorePlan(principal, asked);

    expect(seen).toEqual([
      { pointer: 0, workspaceOnly: true },
      { pointer: null, workspaceOnly: true },
    ]);
  });

  test("restorePlan judges with the earlier builds the configured images of the worker's build name", async () => {
    const asked: unknown[] = [];
    const builds: unknown[] = [];
    const earlier = { sdkVersion: "0.3.260", cliVersion: "2.1.260" };
    const make = (
      restorableRuntimes?: Parameters<
        typeof createWorkerGateway
      >[0]["restorableRuntimes"],
    ) =>
      createWorkerGateway({
        work: work({
          async checkpointStateAtomic() {
            return {
              outcome: "ok",
              pointer: null,
              restorable: false,
              pendingReason: null,
            };
          },
          async failResumeAtomic() {
            return { outcome: "ok", failed: false };
          },
        }),
        catalog: { connections: {}, repositories: {} },
        checkpoints: acceptAllCheckpoints,
        checkpointProtocol: {
          requestCheckpoint: unimplemented,
          async getRestorePlan(input) {
            asked.push(input.restorableRuntimes);
            return { status: "none" };
          },
        },
        ...(restorableRuntimes === undefined ? {} : { restorableRuntimes }),
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      });
    await make((build) => {
      builds.push(build);
      return [earlier];
    }).restorePlan(principal, { ...scope, runtime: fingerprint });
    await make().restorePlan(principal, { ...scope, runtime: fingerprint });
    expect(builds).toEqual([
      expect.objectContaining({
        engine: "claude",
        sdkVersion: "0.3.270",
        cliVersion: "2.1.270",
      }),
    ]);
    expect(asked).toEqual([[earlier], undefined]);
  });

  test("bootstrapClaim names the earlier builds the worker's image resumes, and only when there are some", async () => {
    const earlier = { sdkVersion: "0.3.270", cliVersion: "2.1.270" };
    const builds: unknown[] = [];
    const claimWith = (restorable: (typeof earlier)[]) =>
      createWorkerGateway({
        work: work({
          claimAtomic: async () => ({
            outcome: "claimed",
            binding: testBinding(),
          }),
        }),
        catalog: testCatalog(),
        checkpoints: acceptAllCheckpoints,
        restorableRuntimes: (build) => {
          builds.push(build);
          return restorable;
        },
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      }).bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: "e",
          execution_generation: 1,
          credential: { kind: "launch_nonce", nonce: "n" },
          image_runtime: {
            engine: "claude",
            sdk_version: "0.3.280",
            cli_version: "2.1.280",
            profile_digest_scheme: 1,
          },
        },
      );
    const named = await claimWith([earlier]);
    const none = await claimWith([]);
    expect(named.restorable_runtimes).toEqual([
      { sdk_version: "0.3.270", cli_version: "2.1.270" },
    ]);
    expect("restorable_runtimes" in none).toBe(false);
    expect(builds).toEqual([
      { engine: "claude", sdkVersion: "0.3.280", cliVersion: "2.1.280" },
      { engine: "claude", sdkVersion: "0.3.280", cliVersion: "2.1.280" },
    ]);
    expect(bootstrapClaimResponseSchema.safeParse(named).success).toBe(true);
  });

  test("restorePlan puts the service's plan on the wire and passes refusals through", async () => {
    const seen: unknown[] = [];
    const recorded: RestoreBaseInput[] = [];
    let base: RestoreBaseResult = { outcome: "ok" };
    const failed: FailResumeInput[] = [];
    let resuming = false;
    let answer: Awaited<ReturnType<CheckpointProtocol["getRestorePlan"]>> = {
      status: "none",
    };
    const instance = createWorkerGateway({
      work: work({
        async checkpointStateAtomic() {
          return {
            outcome: "ok",
            pointer: null,
            restorable: false,
            pendingReason: null,
          };
        },
        async recordRestoreBaseAtomic(input) {
          recorded.push(input);
          return base;
        },
        async failResumeAtomic(input) {
          failed.push(input);
          return { outcome: "ok", failed: resuming };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      checkpointProtocol: {
        requestCheckpoint: unimplemented,
        async getRestorePlan(input) {
          seen.push(input);
          return answer;
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    expect(
      await instance.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ).toEqual({ status: "none" });
    expect(seen).toEqual([
      {
        runtime: {
          cliVersion: "2.1.270",
          engine: "claude",
          profileSha256: "c".repeat(64),
          sdkVersion: "0.3.270",
        },
        sessionId: scope.session_id,
        pointer: null,
      },
    ]);

    const object = {
      key: "sessions/s/mirror/root-0.jsonl",
      bytes: 3,
      sha256: "b".repeat(64),
    };
    const bundle = {
      key: "sessions/s/checkpoints/0000000000/att_1/workspace.bundle",
      bytes: 9,
      sha256: "d".repeat(64),
    };
    answer = {
      status: "ready",
      plan: {
        artifacts: [
          { kind: "transcript_root", label: "", objects: [object] },
          { kind: "workspace_bundle", label: "", objects: [bundle] },
          {
            kind: "workspace_untracked",
            label: "",
            objects: [
              { ...object, path: "notes.md" },
              { ...object, executable: true, path: "bin/tool" },
            ],
          },
        ],
        cwd: "/workspace",
        engine: "claude",
        gitCommit: "e".repeat(40),
        manifestRef: "sessions/s/checkpoints/0000000000/att_1/manifest.json",
        manifestSha256: "f".repeat(64),
        objectKeys: [object.key, bundle.key],
        resume: "sdk-session",
        revision: 0,
      },
    };
    expect(
      await instance.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ).toEqual({
      status: "ready",
      plan: {
        revision: 0,
        manifest_ref: "sessions/s/checkpoints/0000000000/att_1/manifest.json",
        manifest_sha256: "f".repeat(64),
        engine: "claude",
        resume: "sdk-session",
        cwd: "/workspace",
        git_commit: "e".repeat(40),
        artifacts: [
          { kind: "transcript_root", label: "", objects: [object] },
          { kind: "workspace_bundle", label: "", objects: [bundle] },
          {
            kind: "workspace_untracked",
            label: "",
            objects: [
              { ...object, path: "notes.md" },
              { ...object, executable: true, path: "bin/tool" },
            ],
          },
        ],
        object_keys: [object.key, bundle.key],
      },
    });

    // An earlier revision restored in the pointer's place says so on the
    // wire too.
    if (answer.status !== "ready") throw new Error("expected a plan");
    answer = {
      status: "ready",
      plan: {
        ...answer.plan,
        fallback: {
          pointerRevision: 1,
          skipped: [{ revision: 1, reason: "manifest object is missing" }],
        },
      },
    };
    expect(
      await instance.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ).toMatchObject({
      status: "ready",
      plan: {
        revision: 0,
        fallback: {
          pointer_revision: 1,
          skipped: [{ revision: 1, reason: "manifest object is missing" }],
        },
      },
    });
    // Each ready plan is recorded before it is handed out: the plain one
    // clears any earlier fallback, this one records its own.
    expect(recorded.map((input) => input.fallback)).toEqual([
      null,
      {
        revision: 0,
        skipped: [{ revision: 1, reason: "manifest object is missing" }],
      },
    ]);
    for (const [result, expected] of [
      [
        { outcome: "pointer_moved", currentRevision: 2 },
        { status: 409, code: "REVISION_CONFLICT" },
      ],
      [
        { outcome: "base_changed", recordedRevision: 3 },
        { status: 409, code: "CHECKPOINT_UNAVAILABLE" },
      ],
      [{ outcome: "stale_epoch" }, { status: 409, code: "STALE_EPOCH" }],
    ] as const) {
      base = result;
      await expect(
        instance.restorePlan(principal, { ...scope, runtime: fingerprint }),
      ).rejects.toMatchObject(expected);
    }
    base = { outcome: "ok" };

    // A resume from `paused` promised the pointer's state: a fallback ends
    // it for an operator instead of quietly resuming older state, and is not
    // recorded as the session's base (with).
    resuming = true;
    const before = recorded.length;
    await expect(
      instance.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ).rejects.toMatchObject({ status: 409, code: "CHECKPOINT_UNAVAILABLE" });
    expect(recorded).toHaveLength(before);
    resuming = false;

    answer = {
      status: "incompatible",
      code: "INCOMPATIBLE_CHECKPOINT",
      mismatches: [
        { field: "sdkVersion", expected: "0.3.270", found: "0.3.1" },
      ],
    };
    expect(
      await instance.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ).toEqual({
      status: "incompatible",
      code: "INCOMPATIBLE_CHECKPOINT",
      mismatches: [
        { field: "sdkVersion", expected: "0.3.270", found: "0.3.1" },
      ],
    });
    answer = {
      status: "incompatible",
      code: "INCOMPATIBLE_CHECKPOINT",
      mismatches: [
        { field: "sdkVersion", expected: "0.3.270", found: "0.3.1" },
      ],
      fallback: {
        pointerRevision: 1,
        revision: 0,
        skipped: [{ revision: 1, reason: "manifest object is missing" }],
      },
    };
    expect(
      await instance.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ).toMatchObject({
      status: "incompatible",
      fallback: {
        pointer_revision: 1,
        revision: 0,
        skipped: [{ revision: 1, reason: "manifest object is missing" }],
      },
    });
    answer = {
      status: "unavailable",
      code: "CHECKPOINT_UNAVAILABLE",
      reason: "manifest object is missing",
    };
    expect(
      await instance.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ).toEqual({
      status: "unavailable",
      code: "CHECKPOINT_UNAVAILABLE",
      reason: "manifest object is missing",
    });
    // Every refusal and every fallback is offered to a resume from `paused`
    // standing on that pointer; a plain plan is not.
    const fellBack = [
      1,
      "CHECKPOINT_UNAVAILABLE",
      "the resume could not restore its checkpoint: revision 1 is damaged and only revision 0 verifies",
    ];
    const incompatible = [
      null,
      "CHECKPOINT_UNAVAILABLE",
      "the resume could not restore its checkpoint: the checkpoint is incompatible with this worker: sdkVersion 0.3.270 != 0.3.1",
    ];
    expect(
      failed.map((input) => [
        input.pointerRevision,
        input.error.code,
        input.error.message,
      ]),
    ).toEqual([
      [
        null,
        "CHECKPOINT_UNAVAILABLE",
        "the resume could not restore its checkpoint: no committed checkpoint to restore",
      ],
      // The fallback plan, the three recording outcomes, and the resume.
      fellBack,
      fellBack,
      fellBack,
      fellBack,
      fellBack,
      incompatible,
      incompatible,
      [
        null,
        "CHECKPOINT_UNAVAILABLE",
        "the resume could not restore its checkpoint: manifest object is missing",
      ],
    ]);
  });

  test("ready reports the restored revision and maps a failed resume to 409 CHECKPOINT_UNAVAILABLE", async () => {
    const seen: ReadyInput[] = [];
    let answer: Awaited<ReturnType<WorkerUnitOfWork["readyAtomic"]>> = {
      outcome: "ok",
      activated: true,
    };
    const { instance } = gateway({
      async readyAtomic(input) {
        seen.push(input);
        return answer;
      },
    });
    expect(
      await instance.ready(principal, { ...scope, restored_revision: 3 }),
    ).toEqual({ activated: true });
    expect(seen[0]?.restoredRevision).toBe(3);
    expect(seen[0]?.fence.attemptId).toBe(scope.attempt_id);

    expect(seen[0]?.unrestoredPaths).toBeUndefined();
    await instance.ready(principal, {
      ...scope,
      restored_revision: 3,
      unrestored_paths: { paths: ["dist/"], count: 2 },
    });
    expect(seen[1]?.unrestoredPaths).toEqual({ paths: ["dist/"], count: 2 });
    // A fresh start restored nothing, so nothing it names was left out.
    await instance.ready(principal, {
      ...scope,
      restored_revision: null,
      unrestored_paths: { paths: ["dist/"], count: 2 },
    });
    expect(seen[2]?.unrestoredPaths).toBeUndefined();

    expect(seen[1]?.stashLeftOut).toBeUndefined();
    const stash = { ignored: 1, over_limit: 2, skipped: 3 };
    await instance.ready(principal, {
      ...scope,
      restored_revision: 3,
      stash_left_out: stash,
    });
    expect(seen[3]?.stashLeftOut).toEqual({
      ignored: 1,
      overLimit: 2,
      skipped: 3,
    });
    await instance.ready(principal, {
      ...scope,
      restored_revision: null,
      stash_left_out: stash,
    });
    expect(seen[4]?.stashLeftOut).toBeUndefined();

    answer = { outcome: "restore_mismatch" };
    await expect(
      instance.ready(principal, { ...scope, restored_revision: 3 }),
    ).rejects.toMatchObject({ status: 409, code: "CHECKPOINT_UNAVAILABLE" });
    answer = { outcome: "stale_epoch" };
    await expect(
      instance.ready(principal, { ...scope, restored_revision: null }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_EPOCH" });
  });

  test("a restore refusal from an attempt that lost the session answers STALE_EPOCH", async () => {
    const instance = createWorkerGateway({
      work: work({
        async checkpointStateAtomic() {
          return {
            outcome: "ok",
            pointer: null,
            pendingReason: null,
            restorable: false,
          };
        },
        async failResumeAtomic() {
          return { outcome: "stale_epoch" };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      checkpointProtocol: {
        requestCheckpoint: unimplemented,
        async getRestorePlan() {
          return { status: "none" };
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    await expect(
      instance.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_EPOCH" });
  });

  test("heartbeat forwards the transcript report as dates and leaves it out when absent", async () => {
    const seen: unknown[] = [];
    const { instance } = gateway({
      async heartbeatAtomic(input) {
        seen.push(input);
        return {
          outcome: "ok",
          leaseExpiresAt: new Date(input.now.getTime() + 30_000),
          leaseRemainingMs: 29_990,
          authRevision: 0,
          controlPending: false,
        };
      },
    });
    const beat = await instance.heartbeat(BEARER, {
      ...scope,
      attempt_state: "running",
    });
    expect(beat.lease_remaining_ms).toBe(29_990);
    expect(seen[0]).not.toHaveProperty("transcript");
    await instance.heartbeat(BEARER, {
      ...scope,
      attempt_state: "running",
      transcript: {
        persisted_at: "2026-09-22T00:00:05.000Z",
        mirror_error: "batch 3 dropped",
      },
    });
    expect(seen[1]).toMatchObject({
      transcript: {
        persistedAt: new Date("2026-09-22T00:00:05.000Z"),
        mirrorError: "batch 3 dropped",
      },
    });
  });

  test("a heartbeat answer says what is wrong with a package the session added, and what fixes it", async () => {
    const { instance } = gateway({
      heartbeatAtomic: async (input) => ({
        outcome: "ok",
        leaseExpiresAt: new Date(input.now.getTime() + 30_000),
        leaseRemainingMs: 30_000,
        authRevision: 7,
        controlPending: false,
        packageNotices: [
          {
            name: "foo-utils",
            version: "1.0.6",
            severity: "high",
            advisoryId: "GHSA-xxxx-xxxx-xxxx",
            fixed: "1.0.8",
          },
        ],
      }),
    });
    const beat = await instance.heartbeat(BEARER, {
      ...scope,
      attempt_state: "running",
    });
    expect(beat.notes).toEqual([
      "foo-utils 1.0.6, added in this session, has a known high vulnerability (GHSA-xxxx-xxxx-xxxx). It is fixed in 1.0.8, which can be installed now.",
    ]);
  });

  test("a heartbeat answer no longer carries auth_revision", async () => {
    const { instance } = gateway({
      heartbeatAtomic: async (input) => ({
        outcome: "ok",
        leaseExpiresAt: new Date(input.now.getTime() + 30_000),
        leaseRemainingMs: 30_000,
        authRevision: 7,
        controlPending: false,
      }),
    });
    const beat = await instance.heartbeat(BEARER, {
      ...scope,
      attempt_state: "running",
    });
    expect(Object.keys(beat).sort()).toEqual([
      "control_pending",
      "lease_expires_at",
      "lease_remaining_ms",
    ]);
  });

  test("a gateway built without leaseTtlMs hands the store a 30 s lease on both the claim and the heartbeat", async () => {
    const at = new Date("2026-09-22T00:00:00Z");
    const asked: { claim: number[]; heartbeat: number[] } = {
      claim: [],
      heartbeat: [],
    };
    const instance = createWorkerGateway({
      work: work({
        claimAtomic: async (input) => {
          asked.claim.push(input.leaseTtlMs);
          return {
            outcome: "claimed",
            binding: testBinding({
              sessionId: scope.session_id,
              leaseExpiresAt: new Date(input.now.getTime() + input.leaseTtlMs),
              leaseRemainingMs: input.leaseTtlMs,
            }),
          };
        },
        heartbeatAtomic: async (input) => {
          asked.heartbeat.push(input.leaseTtlMs);
          return {
            outcome: "ok",
            leaseExpiresAt: new Date(input.now.getTime() + input.leaseTtlMs),
            leaseRemainingMs: input.leaseTtlMs,
            authRevision: 0,
            controlPending: false,
          };
        },
      }),
      catalog: testCatalog({}),
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        now: () => at,
      },
    });
    const claimed = await instance.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: "e",
        execution_generation: 1,
        credential: { kind: "launch_nonce", nonce: "n" },
      },
    );
    const beat = await instance.heartbeat(BEARER, {
      ...scope,
      attempt_state: "running",
    });
    expect(asked).toEqual({ claim: [30_000], heartbeat: [30_000] });
    expect(claimed.lease_remaining_ms).toBe(30_000);
    expect(claimed.lease_expires_at).toBe("2026-09-22T00:00:30.000Z");
    expect(beat.lease_remaining_ms).toBe(30_000);
    expect(beat.lease_expires_at).toBe("2026-09-22T00:00:30.000Z");
  });

  test("model check: the long lease goes out on a claim and a heartbeat exactly while leaving() is true", async () => {
    const at = new Date("2026-09-22T00:00:00Z");
    const asked: { claim: number[]; heartbeat: number[] } = {
      claim: [],
      heartbeat: [],
    };
    let leaving = false;
    const instance = createWorkerGateway({
      work: work({
        claimAtomic: async (input) => {
          asked.claim.push(input.leaseTtlMs);
          return {
            outcome: "claimed",
            binding: testBinding({
              sessionId: scope.session_id,
              leaseExpiresAt: new Date(input.now.getTime() + input.leaseTtlMs),
              leaseRemainingMs: input.leaseTtlMs,
            }),
          };
        },
        heartbeatAtomic: async (input) => {
          asked.heartbeat.push(input.leaseTtlMs);
          return {
            outcome: "ok",
            leaseExpiresAt: new Date(input.now.getTime() + input.leaseTtlMs),
            leaseRemainingMs: input.leaseTtlMs,
            authRevision: 0,
            controlPending: false,
          };
        },
      }),
      catalog: testCatalog({}),
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        now: () => at,
        leaving: () => leaving,
      },
    });
    const claim = () =>
      instance.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: "e",
          execution_generation: 1,
          credential: { kind: "launch_nonce", nonce: "n" },
        },
      );
    const beat = () =>
      instance.heartbeat(BEARER, { ...scope, attempt_state: "running" });

    // Every order of "api runs" and "api leaves" over three calls of each kind.
    const orders = [false, true].flatMap((a) =>
      [false, true].flatMap((b) => [false, true].map((c) => [a, b, c])),
    );
    for (const order of orders) {
      asked.claim.length = 0;
      asked.heartbeat.length = 0;
      const answered: { claim: number[]; heartbeat: number[] } = {
        claim: [],
        heartbeat: [],
      };
      for (const now of order) {
        leaving = now;
        answered.claim.push((await claim()).lease_remaining_ms);
        answered.heartbeat.push((await beat()).lease_remaining_ms);
      }
      const expected = order.map((now) =>
        now ? RESTART_LEASE_TTL_MS : DEFAULT_LEASE_TTL_MS,
      );
      expect(asked).toEqual({ claim: expected, heartbeat: expected });
      expect(answered).toEqual({ claim: expected, heartbeat: expected });
    }
    expect(RESTART_LEASE_TTL_MS).toBe(75_000);
  });

  test("a checkpoint store that throws is a retryable 503, a verdict stays a 409", async () => {
    const outage = new Error("S3 answered 503 SlowDown");
    const throwing = createWorkerGateway({
      work: work({
        async checkpointStateAtomic() {
          return {
            outcome: "ok",
            pointer: null,
            restorable: false,
            pendingReason: null,
          };
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: {
        async verify() {
          throw outage;
        },
      },
      checkpointProtocol: {
        async requestCheckpoint() {
          throw outage;
        },
        async getRestorePlan() {
          throw outage;
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    const finalizeRequest = {
      ...scope,
      turn_id: "1",
      finalize_key: "f",
      final_source_sequence: 0,
      terminal: {
        status: "completed" as const,
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: {
        revision: 0,
        manifest_ref: "sessions/s/checkpoints/0000000000/att_1/manifest.json",
        manifest_sha256: "a".repeat(64),
      },
    };
    for (const call of [
      () => throwing.finalize(principal, finalizeRequest),
      () =>
        throwing.requestCheckpoint(principal, {
          ...scope,
          preparation: { status: "ready" },
        }),
      () => throwing.restorePlan(principal, { ...scope, runtime: fingerprint }),
    ]) {
      await expect(call()).rejects.toMatchObject({
        status: 503,
        code: "BACKEND_UNAVAILABLE",
        retryable: true,
      });
    }

    const { instance } = gateway({
      async finalizeAtomic() {
        return { outcome: "checkpoint_conflict", currentRevision: 4 };
      },
    });
    await expect(
      instance.finalize(principal, finalizeRequest),
    ).rejects.toMatchObject({ status: 409, code: "REVISION_CONFLICT" });
  });

  test("a completed turn the session cannot checkpoint is answered 409 CHECKPOINT_UNAVAILABLE", async () => {
    const { instance } = gateway({
      async finalizeAtomic() {
        return { outcome: "checkpoint_required", reason: "mirror_error" };
      },
    });
    await expect(
      instance.finalize(principal, {
        ...scope,
        turn_id: "1",
        finalize_key: "f",
        final_source_sequence: 0,
        terminal: {
          status: "completed",
          reason: null,
          result: null,
          usage: null,
        },
        checkpoint: null,
      }),
    ).rejects.toMatchObject({ status: 409, code: "CHECKPOINT_UNAVAILABLE" });
  });

  test("a gateway without a pending store refuses registration", async () => {
    const { instance } = gateway({});
    const refused = await instance
      .registerPending(principal, {
        ...scope,
        turn_id: "1",
        request_id: "req_1",
        input_hash: "a".repeat(64),
        request: { kind: "permission", tool: "Bash", input: {} },
      })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(WorkerGatewayError);
    expect((refused as WorkerGatewayError).status).toBe(404);
  });
});

describe("heartbeat control_pending", () => {
  test("is the hint the beat read with its renewal", async () => {
    for (const controlPending of [true, false]) {
      const instance = createWorkerGateway({
        work: work({
          heartbeatAtomic: async () => ({
            outcome: "ok",
            leaseExpiresAt: new Date("2026-09-22T00:01:00Z"),
            leaseRemainingMs: 60_000,
            authRevision: 0,
            controlPending,
          }),
        }),
        catalog: { connections: {}, repositories: {} },
        checkpoints: acceptAllCheckpoints,
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      });
      const beat = await instance.heartbeat(BEARER, {
        ...scope,
        attempt_state: "running",
      });
      expect(beat.control_pending).toBe(controlPending);
    }
  });
});

describe("authorizeEgress", () => {
  const provider = testConnection({
    provider: {
      kind: "litellm",
      endpoint: "https://litellm.invalid/anthropic",
      auth: {
        kind: "bearer",
        value: "provider-key",
        ref: { stored: "connection:conn-1" },
      },
    },
  });
  const repository: CatalogRepository = {
    url: "https://git.invalid/team/app.git",
    branch: "main",
    auth: { kind: "github_app", registered: true },
  };
  const granted = (binding: string, costUsd = 0): EgressAuthorization => ({
    outcome: "ok",
    sessionId: scope.session_id,
    attemptId: "att_1",
    binding,
    connectionId: TEST_CONNECTION_ID,
    githubPolicySource: "release",
    model: "claude-sonnet-5",
    costUsd,
    providerTokens: 0,
    repository: { id: "app", url: repository.url, branch: "main" },
  });
  const SPEC = "sha256:spec";

  function authorizer(
    answer: EgressAuthorization,
    catalog: Partial<SessionCatalog> = {
      connections: { [TEST_CONNECTION_ID]: provider },
      repositories: { app: repository },
    },
    more: Partial<Parameters<typeof createWorkerGateway>[0]> = {},
  ) {
    const asked: Array<{ tokenHash: Uint8Array; purpose: string }> = [];
    const cuts: Array<{
      sessionId: string;
      attemptId: string;
      model: string;
      cause: string;
    }> = [];
    const instance = createWorkerGateway({
      work: work({
        authorizeEgressAtomic: async (input) => {
          asked.push(input);
          return answer;
        },
        recordModelCutAtomic: async (input) => {
          cuts.push(input);
          return { recorded: true };
        },
      }),
      catalog: testCatalog(catalog),
      github: {
        grant: async () =>
          ({
            gitCredential: {
              username: "x-access-token",
              password: "installation-token",
            },
          }) as GitHubGrant,
      },
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
      ...more,
    });
    return { asked, cuts, instance };
  }

  describe("a repository's git host and the marks", () => {
    const OWN = ["api", "postgres", "172.20.0.3"];
    const lib: CatalogRepository = {
      url: "https://ghe.lan:8443/team/lib.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
      network: "private",
    };
    const judged: string[] = [];
    const gates = {
      privateUpstream: {
        deny: async () => OWN,
      },
      publicUpstream: {
        judge: async (url: string) => {
          judged.push(url);
          return { deny: OWN };
        },
      },
    };
    const ROUTES = {
      registeredPrivateUpstream: true,
      registeredPublicDeny: true,
      registeredUpstreamRoutes: true,
    };
    const ask = (
      reads: Partial<typeof ROUTES>,
      repositoryId?: string,
      own: CatalogRepository = repository,
    ) =>
      authorizer(
        granted(repositoryBinding("app", repository)),
        {
          connections: { [TEST_CONNECTION_ID]: provider },
          repositories: { app: own, lib },
        },
        gates,
      )
        .instance.authorizeEgress({
          token: "tok",
          purpose: "repository",
          ...(repositoryId === undefined
            ? {}
            : { repository_id: repositoryId }),
          ...reads,
        })
        .then(({ upstream: { url, allow, deny } }) => ({ url, allow, deny }));

    test("for a proxy that keeps to the marks on every route, a host with no network is judged public and one carried as private goes private", async () => {
      judged.length = 0;
      expect(await ask(ROUTES)).toEqual({
        url: repository.url,
        allow: "public_https",
        deny: OWN,
      });
      expect(judged).toEqual([repository.url]);
      // Another repository the release lets the session work on.
      expect(await ask(ROUTES, "lib")).toEqual({
        url: lib.url,
        allow: "private",
        deny: OWN,
      });
      // The session's own, carried after its claim: the same entry still.
      expect(
        await ask(ROUTES, undefined, { ...repository, network: "private" }),
      ).toEqual({ url: repository.url, allow: "private", deny: OWN });
    });

    test("an older proxy is sent no mark and nothing is judged", async () => {
      judged.length = 0;
      const older = {
        registeredPrivateUpstream: true,
        registeredPublicDeny: true,
      };
      for (const repositoryId of [undefined, "lib"]) {
        expect(await ask(older, repositoryId)).toEqual({
          url: repositoryId === undefined ? repository.url : lib.url,
          allow: undefined,
          deny: undefined,
        });
      }
      expect(judged).toEqual([]);
    });
  });

  test("a model taken off the list is still granted to the attempt running on it, a connection that is gone is cut with the reason written", async () => {
    // The turn the attempt holds runs to its end; the session's next claim
    // is where it stops.
    const answer = { ...granted(SPEC), model: "retired-model" };
    const retired = authorizer(answer);
    await retired.instance.authorizeEgress({
      token: "tok",
      purpose: "provider",
    });
    expect(retired.asked).toHaveLength(1);
    expect(retired.cuts).toEqual([]);
    // The connection is gone: a note naming the model the session was
    // running, with its own cause.
    const gone = authorizer(granted(SPEC), {
      connections: {},
      repositories: {},
    });
    await expect(
      gone.instance.authorizeEgress({ token: "tok", purpose: "provider" }),
    ).rejects.toMatchObject({ status: 409, code: "CATALOG_MISMATCH" });
    expect(gone.cuts).toEqual([
      {
        sessionId: scope.session_id,
        attemptId: "att_1",
        model: "claude-sonnet-5",
        cause: "connection_removed",
      },
    ]);
    // Still on the list: nothing to say.
    const kept = authorizer(granted(SPEC));
    await kept.instance.authorizeEgress({ token: "tok", purpose: "provider" });
    expect(kept.cuts).toEqual([]);
  });

  test("a note that cannot be written is reported and the cut stays a 409", async () => {
    const reported: Array<{ error: unknown; sessionId: string }> = [];
    const failure = new Error("db down");
    const instance = createWorkerGateway({
      work: work({
        authorizeEgressAtomic: async () => granted(SPEC),
        recordModelCutAtomic: async () => {
          throw failure;
        },
      }),
      catalog: testCatalog({
        connections: {},
        repositories: { app: repository },
      }),
      checkpoints: acceptAllCheckpoints,
      onModelCutError: (error, cut) =>
        reported.push({ error, sessionId: cut.sessionId }),
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    await expect(
      instance.authorizeEgress({ token: "tok", purpose: "provider" }),
    ).rejects.toMatchObject({ status: 409, code: "CATALOG_MISMATCH" });
    expect(reported).toEqual([{ error: failure, sessionId: scope.session_id }]);
  });

  test("a call of a stopped turn is refused as turn_stopped on every route and recorded once each", async () => {
    const recorded: unknown[] = [];
    const instance = createWorkerGateway({
      work: work({
        authorizeEgressAtomic: async () => ({
          outcome: "turn_stopped",
          sessionId: scope.session_id,
          attemptId: "att_1",
        }),
      }),
      catalog: testCatalog({ repositories: { app: repository } }),
      checkpoints: acceptAllCheckpoints,
      onTurnStopped: (refused) => recorded.push(refused),
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    const refusal = {
      status: 403,
      code: "FORBIDDEN",
      retryable: false,
      reasonCode: "turn_stopped",
    };
    await expect(
      instance.authorizeEgress({ token: "tok", purpose: "provider" }),
    ).rejects.toMatchObject(refusal);
    await expect(
      instance.authorizeEgress({ token: "tok", purpose: "repository" }),
    ).rejects.toMatchObject(refusal);
    await expect(
      instance.authorizePackagesEgress({ token: "tok", registry: "npm" }),
    ).rejects.toMatchObject(refusal);
    expect(recorded).toEqual(
      ["provider", "repository", "packages"].map((purpose) => ({
        sessionId: scope.session_id,
        attemptId: "att_1",
        purpose,
      })),
    );
  });

  test("a call of an emergency-stopped workspace is refused as workspace_stopped on every route, and an attempt fenced out keeps its own refusal", async () => {
    const answers = (outcome: "workspace_stopped" | "stale_epoch") =>
      createWorkerGateway({
        work: work({
          authorizeEgressAtomic: async () =>
            outcome === "stale_epoch"
              ? { outcome }
              : { outcome, sessionId: scope.session_id, attemptId: "att_1" },
        }),
        catalog: testCatalog({ repositories: { app: repository } }),
        checkpoints: acceptAllCheckpoints,
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 30_000,
        },
      });
    const token = crypto.randomUUID();
    const refusal = {
      status: 403,
      code: "FORBIDDEN",
      message:
        "An owner emergency-stopped this workspace; it starts no session, takes no input and makes no call out until it is turned on again",
      retryable: false,
      reasonCode: "workspace_stopped",
    };
    const stopped = answers("workspace_stopped");
    await expect(
      stopped.authorizeEgress({ token, purpose: "provider" }),
    ).rejects.toMatchObject(refusal);
    await expect(
      stopped.authorizeEgress({ token, purpose: "repository" }),
    ).rejects.toMatchObject(refusal);
    await expect(
      stopped.authorizePackagesEgress({ token, registry: "npm" }),
    ).rejects.toMatchObject(refusal);
    const fencedOut = await answers("stale_epoch")
      .authorizeEgress({ token, purpose: "provider" })
      .catch((error: unknown) => error);
    expect(fencedOut).toMatchObject({
      status: 403,
      code: "FORBIDDEN",
      message: "The attempt this token belongs to no longer owns its session",
    });
    expect((fencedOut as { reasonCode?: string }).reasonCode).toBeUndefined();
  });

  test("a provider token is answered with the connection's endpoint and the key to inject", async () => {
    const { asked, instance } = authorizer(granted(SPEC));
    const grant = await instance.authorizeEgress({
      token: "wep_x",
      purpose: "provider",
    });
    expect(asked).toEqual([
      { tokenHash: hashWorkerToken("wep_x"), purpose: "provider" },
    ]);
    expect(grant).toEqual({
      session_id: scope.session_id,
      attempt_id: "att_1",
      upstream: {
        url: "https://litellm.invalid/anthropic",
        headers: [["authorization", "Bearer provider-key"]],
      },
    });
    const anthropic = authorizer(granted(SPEC), {
      connections: {
        [TEST_CONNECTION_ID]: testConnection({
          provider: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.invalid",
            auth: {
              kind: "api_key",
              value: "anthropic-key",
              ref: { stored: "connection:conn-1" },
            },
          },
        }),
      },
    });
    expect(
      (
        await anthropic.instance.authorizeEgress({
          token: "wep_x",
          purpose: "provider",
        })
      ).upstream.headers,
    ).toEqual([["x-api-key", "anthropic-key"]]);
  });

  test("an unknown token is 401 and an attempt that lost its session is 403", async () => {
    await expect(
      authorizer({ outcome: "invalid_token" }).instance.authorizeEgress({
        token: "wep_x",
        purpose: "provider",
      }),
    ).rejects.toMatchObject({ status: 401 });
    for (const outcome of ["stale_epoch", "lease_expired"] as const) {
      await expect(
        authorizer({ outcome }).instance.authorizeEgress({
          token: "wep_x",
          purpose: "provider",
        }),
      ).rejects.toMatchObject({ status: 403 });
    }
  });

  test("a session at its cost limit gets no provider grant, and still its repository", async () => {
    const under = await authorizer(
      granted(SPEC, 999.99),
    ).instance.authorizeEgress({ token: "tok", purpose: "provider" });
    expect(under.session_id).toBe(scope.session_id);
    await expect(
      authorizer(granted(SPEC, 1_000)).instance.authorizeEgress({
        token: "tok",
        purpose: "provider",
      }),
    ).rejects.toMatchObject({ status: 403, code: "BUDGET_EXCEEDED" });
    // The checkout a recovery needs is not a provider call.
    const repositoryGrant = await authorizer(
      granted(repositoryBinding("app", repository), 1_000),
    ).instance.authorizeEgress({ token: "tok", purpose: "repository" });
    expect(repositoryGrant.session_id).toBe(scope.session_id);
  });

  test("a rotated value is used at once; a repository that moved since the claim is refused", async () => {
    const rotated = testConnection({
      provider: {
        ...provider.provider,
        auth: { ...provider.provider.auth, value: "rotated-key" },
      } as typeof provider.provider,
    });
    expect(
      (
        await authorizer(granted(SPEC), {
          connections: { [TEST_CONNECTION_ID]: rotated },
        }).instance.authorizeEgress({ token: "wep_x", purpose: "provider" })
      ).upstream.headers,
    ).toEqual([["authorization", "Bearer rotated-key"]]);

    const repoBinding = repositoryBinding("app", repository);
    for (const repositories of [
      // Re-pointed at another URL, or another branch.
      { app: { ...repository, url: "https://git.invalid/other.git" } },
      { app: { ...repository, branch: "dev" } },
      // Gone.
      {},
    ]) {
      await expect(
        authorizer(granted(repoBinding), {
          connections: { [TEST_CONNECTION_ID]: provider },
          repositories,
        }).instance.authorizeEgress({ token: "wer_x", purpose: "repository" }),
      ).rejects.toMatchObject({ status: 409 });
    }
  });
});

describe("authorizeEgress through a forge", () => {
  const app: CatalogRepository = {
    url: "https://github.com/acme/app.git",
    branch: "main",
    auth: {
      kind: "github_app",
      app_id: 101,
      installation_id: 202,
      api_base: "https://api.github.com",
      value: "-----BEGIN RSA PRIVATE KEY-----fixture",
      ref: { stored: "repository:app" },
    },
  };

  function gateway(
    repository: CatalogRepository,
    github?: GitHubGate,
    others: { docs?: CatalogRepository; source?: string } = {},
  ): ReturnType<typeof createWorkerGateway> {
    const { source = "release", ...repositories } = others;
    return createWorkerGateway({
      work: work({
        authorizeEgressAtomic: async () => ({
          outcome: "ok",
          sessionId: scope.session_id,
          attemptId: "att_1",
          binding: repositoryBinding("app", repository),
          connectionId: TEST_CONNECTION_ID,
          model: "claude-sonnet-5",
          githubPolicySource: source,
          costUsd: 0,
          providerTokens: 0,
          repository: { id: "app", url: repository.url, branch: "main" },
        }),
      }),
      catalog: testCatalog({
        repositories: { app: repository, ...repositories },
      }),
      checkpoints: acceptAllCheckpoints,
      ...(github === undefined ? {} : { github }),
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
  }
  function gate(
    answer: (work: GitHubWork) => Promise<GitHubGrant["gitCredential"] | null>,
  ): GitHubGate & { asked: GitHubWork[] } {
    const asked: GitHubWork[] = [];
    return {
      asked,
      async grant(work) {
        asked.push(work);
        const issued = await answer(work);
        if (issued === null) return null;
        return {
          role: "author",
          repo: { owner: "acme", name: "app" },
          permissions: { contents: "read" },
          gitCredential: issued,
          api: {} as GitHubGrant["api"],
          unit: async () => "app:test:1",
          allowedBy: null,
          context: {
            ownerId: "owner",
            sessionId: work.sessionId,
            agentId: null,
            agentReleaseId: null,
            repositoryId: "app",
            policy: {},
          },
        };
      },
    };
  }
  const basic = (login: string) =>
    `Basic ${Buffer.from(login).toString("base64")}`;

  test("an App repository's route carries the installation token the gate issued for clone", async () => {
    const github = gate(async () => ({
      username: "x-access-token",
      password: "installation-token-1",
      expiresAt: new Date("2030-01-01T00:00:00Z"),
    }));
    const grant = await gateway(app, github).authorizeEgress({
      token: "tok",
      purpose: "repository",
    });
    expect(github.asked).toEqual([
      { sessionId: scope.session_id, purpose: "clone" },
    ]);
    expect(grant.upstream).toEqual({
      url: app.url,
      headers: [
        ["authorization", basic("x-access-token:installation-token-1")],
      ],
    });
  });

  test("a gate refusal gets no clone credential: policy refusals are 403, the rest 409", async () => {
    for (const [reason, status] of [
      ["github_disabled", 403],
      ["repository_not_allowed", 403],
      ["github_settings_unsupported", 409],
      ["app_required", 409],
    ] as const) {
      const github = gate(async () => {
        throw new GitHubGateError(reason, "receipt-1");
      });
      for (const repository of [app]) {
        await expect(
          gateway(repository, github).authorizeEgress({
            token: "tok",
            purpose: "repository",
          }),
        ).rejects.toMatchObject({
          status,
          code: "GITHUB_REFUSED",
          reasonCode: reason,
        });
      }
    }
  });

  test("another repository's route asks the gate for that repository and goes to its url", async () => {
    const docs: CatalogRepository = {
      ...app,
      url: "https://github.com/acme/docs.git",
    };
    const github = gate(async () => ({
      username: "x-access-token",
      password: "docs-install-token",
    }));
    const grant = await gateway(app, github, { docs }).authorizeEgress({
      token: "tok",
      purpose: "repository",
      repository_id: "docs",
    });
    expect(github.asked).toEqual([
      { sessionId: scope.session_id, purpose: "clone", repositoryId: "docs" },
    ]);
    expect(grant.upstream).toEqual({
      url: docs.url,
      headers: [["authorization", basic("x-access-token:docs-install-token")]],
    });
    await expect(
      gateway(app, undefined, { docs }).authorizeEgress({
        token: "tok",
        purpose: "repository",
        repository_id: "docs",
      }),
    ).rejects.toThrow();
  });

  test("every git route of a session, a look-around run's included, asks only for a token that reads contents", async () => {
    const docs: CatalogRepository = {
      ...app,
      url: "https://github.com/acme/docs.git",
    };
    const github = gate(async () => ({
      username: "x-access-token",
      password: crypto.randomUUID(),
    }));
    await gateway(app, github, { docs }).authorizeEgress({
      token: "tok",
      purpose: "repository",
    });
    await gateway(app, github, { docs }).authorizeEgress({
      token: "tok",
      purpose: "repository",
      repository_id: "docs",
    });
    expect(github.asked).toHaveLength(2);
    for (const work of github.asked) {
      expect(
        githubPermissionsFor(work.purpose, { workflows: true }).permissions,
      ).toEqual({ contents: "read" });
    }
  });

  test("an App repository with no gate, a gate that fails, or no GitHub connection is refused with nothing of the failure", async () => {
    const failing = gate(async () => {
      throw new Error("token endpoint said ghs_leaky and eyJ.jwt");
    });
    for (const instance of [
      gateway(app),
      gateway(app, failing),
      gateway(
        app,
        gate(async () => null),
      ),
    ]) {
      const refusal = await instance
        .authorizeEgress({ token: "t", purpose: "repository" })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(refusal).toBeInstanceOf(WorkerGatewayError);
      expect(refusal).toMatchObject({
        status: 503,
        code: "BACKEND_UNAVAILABLE",
        message: "The repository's forge credential could not be issued",
      });
    }
    expect(failing.asked).toHaveLength(1);
  });
});

describe("a conversation call's usage report", () => {
  const usage = {
    model: "claude-sonnet-5",
    inputTokens: 1_000_000,
    outputTokens: 1_000,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    speed: "standard",
    inferenceGeo: "global",
    webSearchRequests: 0,
    webFetchRequests: 0,
    codeExecutionRequests: 0,
    estimated: false,
  };

  // The store decides from the reservation whether the call is priced; a
  // replay of an unmetered call never asks for a price at all.
  function reported(
    unmetered: boolean,
    replay = false,
    issuedFor = usage.model,
    stored: "table" | "unknown" | null = null,
    rates: ModelRateBook = {},
  ) {
    const unused = async (): Promise<never> => {
      throw new Error("not under test");
    };
    const store: ConversationCallStore = {
      providerRefused: unused,
      issueAtomic: unused,
      peekAuthorize: unused,
      authorizeAtomic: unused,
      issueMentionTurnAtomic: unused,
      issueWebInputTurnAtomic: unused,
      issueUnsolicitedTurnAtomic: unused,
      peekTurnCall: unused,
      authorizeTurnCallAtomic: unused,
      endTurnAtomic: unused,
      boundTurnPermitAtomic: unused,
      releaseExpired: unused,
      markUnknown: unused,
      giveUpAtomic: unused,
      countMalformed: unused,
      timeOutStale: unused,
      unknownByAgent: unused,
      settleAtomic: async (input) => ({
        outcome: replay ? "already_settled" : "settled",
        costUsd: replay
          ? 0
          : input.priceFor({
              unmetered,
              requestModel: issuedFor,
              network: "public",
              rates: {},
            }).costUsd,
        unmetered,
        model: issuedFor,
        // Null as a call an older image settled: the answer is read again.
        pricedBy: stored,
        ...(stored === null ? { rates } : {}),
      }),
    };
    const instance = createWorkerGateway({
      work: work({}),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      meteredCalls: conversationCallGates(store),
      options: {
        sessionBudget: { costUsd: 1, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    return instance.recordMeteredCallUsage({
      exchangeId: "ex_1",
      callId: crypto.randomUUID(),
      usage,
    });
  }

  // Before: an unmetered call answered "table", the price it never paid.
  test("an unmetered call is priced by nothing, first report or replay", async () => {
    expect(await reported(true)).toEqual({ costUsd: 0, pricedBy: "unmetered" });
    expect(await reported(true, true)).toEqual({
      costUsd: 0,
      pricedBy: "unmetered",
    });
  });

  test("a billed call is priced from the table", async () => {
    expect((await reported(false)).pricedBy).toBe("table");
  });

  test("a replay answers with what the first settlement stored, not with what the report would price now", async () => {
    expect((await reported(false, true, usage.model, "unknown")).pricedBy).toBe(
      "unknown",
    );
  });

  test("a billed call has no amount when nothing prices the model it was issued for, whatever answered", async () => {
    expect((await reported(false)).costUsd).toBeGreaterThan(0);
    // Issued for a model nothing prices; the answer names a table model.
    expect(await reported(false, false, "gemma4-local")).toEqual({
      costUsd: 0,
      pricedBy: "unknown",
    });
    // A replay prices nothing and still says what settled the call.
    expect(await reported(false, true, "gemma4-local")).toEqual({
      costUsd: 0,
      pricedBy: "unknown",
    });
  });

  test("a replay of a call an older image settled reads the answer again by the rates on its connection", async () => {
    const asked = "werft-test-model-own-rates";
    const rates = storedModelRates({
      [asked]: {
        billing: "per_token",
        rates: { input: "10000", output: "10000" },
        changed_at: "2026-12-15T10:00:00.000Z",
      },
    });
    expect(await reported(false, true, asked, null, rates)).toEqual({
      costUsd: 0,
      pricedBy: "admin",
    });
    expect(await reported(false, true, asked, null)).toEqual({
      costUsd: 0,
      pricedBy: "unknown",
    });
  });
});

describe("unmetered sessions", () => {
  const usage = {
    // A name the table knows, so a billed session prices it from the table.
    model: "claude-sonnet-5",
    inputTokens: 1_000_000,
    outputTokens: 1_000,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    speed: "standard",
    inferenceGeo: "global",
    webSearchRequests: 0,
    webFetchRequests: 0,
    codeExecutionRequests: 0,
    estimated: false,
  };

  // The catalog is empty on purpose: a replica that does not know the
  // session's connection prices its calls from the row all the same.
  function priced(
    unmetered: boolean,
    reported = usage,
    requestModel: string | null = null,
  ) {
    const instance = createWorkerGateway({
      work: work({
        recordProviderUsageAtomic: async (input) => ({
          outcome: "recorded",
          ...input.priceFor({
            unmetered,
            requestModel,
            network: "public",
            rates: {},
          }),
        }),
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    return instance.recordProviderUsage({
      exchangeId: "ex_1",
      sessionId: scope.session_id,
      attemptId: "att_1",
      usage: reported,
    });
  }

  test("a call on an unmetered session costs nothing, whatever model the answer names", async () => {
    expect(await priced(true)).toEqual({ costUsd: 0, pricedBy: "unmetered" });
    expect(await priced(true, { ...usage, model: "gemma4-local" })).toEqual({
      costUsd: 0,
      pricedBy: "unmetered",
    });
  });

  test("a call on a billed session is priced by the table, or as unknown for a model nothing prices", async () => {
    expect((await priced(false)).pricedBy).toBe("table");
    expect(
      (await priced(false, { ...usage, model: "gemma4-local" })).pricedBy,
    ).toBe("unknown");
  });

  test("a billed call settles at the dearer of two priced models, and with no amount when nothing prices either", async () => {
    const answered = await priced(false, usage, usage.model);
    expect(answered.costUsd).toBeGreaterThan(0);
    // The request asked for a dearer table model than the one that answered.
    const dearer = await priced(false, usage, "claude-opus-5");
    expect(dearer.pricedBy).toBe("table");
    expect(dearer.costUsd).toBeGreaterThan(answered.costUsd);
    // Nothing prices the model asked for, or the one that answered: the
    // other one's price is not charged in its place.
    const unpriced = { costUsd: 0, pricedBy: "unknown" } as const;
    expect(await priced(false, usage, "gemma4-local")).toEqual(unpriced);
    expect(
      await priced(false, { ...usage, model: "gemma4-local" }, usage.model),
    ).toEqual(unpriced);
    // A report that found no exchange row settles at the answer's rates.
    expect(await priced(false, usage, null)).toEqual(answered);
  });

  test("the claim gives an unmetered session no budget and a billed one what is left", async () => {
    const claim = async (unmetered: boolean) => {
      const instance = createWorkerGateway({
        work: work({
          claimAtomic: async () => ({
            outcome: "claimed",
            binding: testBinding({
              sessionId: scope.session_id,
              attemptId: "att_1",
              leaseEpoch: 1,
              executionGeneration: 1,
              authRevision: 0,
              leaseExpiresAt: new Date("2026-09-22T00:00:30Z"),
              leaseRemainingMs: 30_000,
              unmetered,
              ownerScope: "owner-a",
              repository: {
                id: "app",
                url: "https://example.invalid/app.git",
                branch: "main",
              },
              restore: null,
              costUsd: 0.25,
              providerTokens: 0,
            }),
          }),
        }),
        catalog: testCatalog({
          repositories: {
            app: {
              url: "https://example.invalid/app.git",
              branch: "main",
              auth: { kind: "github_app", registered: true },
            },
          },
        }),
        checkpoints: acceptAllCheckpoints,
        options: {
          sessionBudget: { costUsd: 1, tokens: null },
          leaseTtlMs: 30_000,
        },
      });
      const response = await instance.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: "e",
          execution_generation: 1,
          credential: { kind: "launch_nonce", nonce: "n" },
        },
      );
      return bootstrapClaimResponseSchema.parse(response).remaining_budget_usd;
    };
    expect(await claim(true)).toBeNull();
    expect(await claim(false)).toBe(0.75);
  });

  test("each claim reads the limits anew; one that cannot read them spends no nonce", async () => {
    let costLimit = 1;
    let enforce: "warn" | "fail" | "off" = "warn";
    let workspaceLimit = 10 * 1024 ** 3;
    let unreadable = false;
    const judged: number[] = [];
    const instance = createWorkerGateway({
      work: work({
        claimAtomic: async (input) => {
          judged.push(input.budget.costUsd);
          return {
            outcome: "claimed",
            binding: testBinding({
              sessionId: scope.session_id,
              attemptId: "att_1",
              leaseEpoch: 1,
              executionGeneration: 1,
              authRevision: 0,
              leaseExpiresAt: new Date("2026-09-22T00:00:30Z"),
              leaseRemainingMs: 30_000,
              ownerScope: "owner-a",
              repository: null,
              restore: null,
              costUsd: 0.25,
              providerTokens: 0,
            }),
          };
        },
      }),
      catalog: testCatalog({}),
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: async () => {
          if (unreadable) {
            throw new Error("the installation settings could not be read");
          }
          return { costUsd: costLimit, tokens: null };
        },
        workspaceEnforce: async () => enforce,
        checkpointWorkspaceLimitBytes: async () => workspaceLimit,
        leaseTtlMs: 30_000,
      },
    });
    const claim = () =>
      instance.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: "e",
          execution_generation: 1,
          credential: { kind: "launch_nonce", nonce: "n" },
        },
      );
    expect(await claim()).toMatchObject({
      remaining_budget_usd: 0.75,
      workspace_enforce: "warn",
      checkpoint_workspace_limit_bytes: 10 * 1024 ** 3,
    });
    // A save in another process reaches the next claim, not one under way.
    costLimit = 5;
    enforce = "fail";
    workspaceLimit = 512 * 1024 ** 2;
    expect(await claim()).toMatchObject({
      remaining_budget_usd: 4.75,
      workspace_enforce: "fail",
      checkpoint_workspace_limit_bytes: 512 * 1024 ** 2,
    });
    expect(judged).toEqual([1, 5]);
    unreadable = true;
    await expect(claim()).rejects.toMatchObject({
      status: 503,
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
    expect(judged).toEqual([1, 5]);
  });

  test("a committed finalize answers while the limits cannot be read; an open one waits for them", async () => {
    let settled = true;
    let committed = 0;
    const instance = createWorkerGateway({
      work: work({
        async peekFinalizeAtomic() {
          return settled
            ? {
                outcome: "replayed",
                result: {
                  turnId: "1",
                  status: "completed",
                  checkpointRevision: null,
                },
              }
            : { outcome: "open" };
        },
        async finalizeAtomic() {
          committed += 1;
          throw new Error("not reached");
        },
      }),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: async () => {
          throw new Error("the installation settings could not be read");
        },
        leaseTtlMs: 30_000,
      },
    });
    const finalize = () =>
      instance.finalize(principal, {
        ...scope,
        turn_id: "1",
        finalize_key: "f",
        final_source_sequence: 0,
        terminal: {
          status: "completed",
          reason: null,
          result: null,
          usage: null,
        },
        checkpoint: null,
      });
    expect(await finalize()).toMatchObject({
      turn_id: "1",
      status: "completed",
    });
    settled = false;
    await expect(finalize()).rejects.toMatchObject({
      status: 503,
      code: "BACKEND_UNAVAILABLE",
    });
    expect(committed).toBe(0);
  });
});

describe("egress and claim through the real GitHub gate", () => {
  // The release lists docs and tools; the session attached docs alone.
  const onGitHub = (name: string): CatalogRepository => ({
    url: `https://github.com/acme/${name}.git`,
    branch: "main",
    auth: { kind: "github_app", registered: true },
  });
  const catalog = testCatalog({
    repositories: {
      app: onGitHub("app"),
      docs: onGitHub("docs"),
      tools: onGitHub("tools"),
    },
  });
  const binding = {
    sessionId: scope.session_id,
    attemptId: "att_1",
    connectionId: TEST_CONNECTION_ID,
    model: "claude-sonnet-5",
    githubPolicySource: "release",
    costUsd: 0,
    providerTokens: 0,
    repository: { id: "app", url: onGitHub("app").url, branch: "main" },
  };

  // `repositoryless`: started without a repository, attaching docs alone
  // unless `attached` says otherwise.
  function wired({
    repositoryless = false,
    attached = ["docs"] as string[] | null,
    failure = undefined as Error | undefined,
  } = {}) {
    const own = repositoryless
      ? { repository: null }
      : { repository: binding.repository };
    const receipts: GitHubGateReceipt[] = [];
    const connection: GitHubConnection = {
      kind: "app",
      githubCom: true,
      appId: 7,
      installedOn: async (repos) =>
        new Map(
          repos.map((repo) => [
            `${repo.owner}/${repo.name}`.toLowerCase(),
            true,
          ]),
        ),
      quotaKey: async () => "app:7",
      installed: async () => true,
      credential: async (repo) => ({
        credential: {
          username: "x-access-token",
          password: `installation-for-${repo.name}`,
        },
        fresh: true,
      }),
      api: () => ({}) as GitHubGrant["api"],
      writeApi: () => ({}) as GitHubGrant["api"],
    };
    if (failure !== undefined) {
      connection.credential = () => Promise.reject(failure);
    }
    const gate = createGitHubGate({
      catalog,
      connections: (_id, role) =>
        role === "author" ? { kind: "fixed", connection } : null,
      store: {
        context: async (sessionId): Promise<GitHubSessionContext | null> => ({
          ownerId: "owner-a",
          sessionId,
          repositoryId: repositoryless ? null : "app",
          attachedRepositoryIds: attached,
          repository: repositoryless
            ? null
            : { url: onGitHub("app").url, branch: "main" },
          startedBy: null,
          agent: { id: "agent-1", workspaceId: "owner-a", githubEnabled: true },
          release: { id: "release-1" },
          policy: releasePolicy({
            repositories: ["app", "docs", "tools"],
            features: GITHUB_FEATURES_NONE,
            actions_allow: [],
          }),
          ceiling: GITHUB_CEILING_NONE,
          repositoryCeiling: {
            repository_ids: ["app", "docs", "tools"],
            github_app_repositories: "listed",
          },
          ceilingRevision: 0,
        }),
        findDispatch: async () => null,
        holdForRun: async () => true,
        ownPullRequest: async () => null,
        recordReceipt: async (receipt) => {
          receipts.push(receipt);
          return `receipt-${receipts.length}`;
        },
      },
    });
    // What the claim bound the repository token to, as storage keeps it: a
    // null binding issues no token, so the proxy's request is unknown.
    let issued: string | null = repositoryBinding("app", onGitHub("app"));
    const gateway = createWorkerGateway({
      work: work({
        authorizeEgressAtomic: async () =>
          issued === null
            ? { outcome: "invalid_token" }
            : { outcome: "ok", ...binding, ...own, binding: issued },
        claimAtomic: async (input) => {
          issued = input.egress.bindingsOf({
            id: scope.session_id,
            connectionId: TEST_CONNECTION_ID,
            specDigest: "sha256:spec",
            model: "claude-sonnet-5",
            repositoryMode: repositoryless ? "none" : "repository",
            repositoryId: repositoryless ? null : "app",
            githubPolicySource: "release",
          }).repository;
          return {
            outcome: "claimed",
            binding: testBinding({
              sessionId: scope.session_id,
              repository: own.repository,
            }),
          };
        },
      }),
      catalog,
      github: gate,
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    const claim = () =>
      gateway.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: "e",
          execution_generation: 1,
          credential: { kind: "launch_nonce", nonce: "n" },
        },
      );
    // Stands for a repository token however it came to be held.
    const hold = (held: string) => {
      issued = held;
    };
    return { gateway, receipts, claim, hold };
  }

  test.each(["app", "docs"])(
    "git of %s is refused once no App may read it, and only asked again when GitHub did not answer",
    async (repository_id) => {
      const refusal = (failure: Error) =>
        wired({ failure }).gateway.authorizeEgress({
          token: "tok",
          purpose: "repository",
          repository_id,
        });
      await expect(
        refusal(new ForgeCredentialError("not installed", null, false, true)),
      ).rejects.toMatchObject({ status: 409, code: "GITHUB_REFUSED" });
      await expect(
        refusal(new ForgeCredentialError("GitHub did not answer")),
      ).rejects.toMatchObject({ status: 503, code: "BACKEND_UNAVAILABLE" });
    },
  );

  test("a repository the release lists but the session did not attach is refused with its receipt", async () => {
    const { gateway, receipts } = wired();
    await expect(
      gateway.authorizeEgress({
        token: "tok",
        purpose: "repository",
        repository_id: "tools",
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: "GITHUB_REFUSED",
      reasonCode: "repository_not_allowed",
    });
    expect(receipts).toEqual([
      expect.objectContaining({
        sessionId: scope.session_id,
        operation: "mint_github_token",
        status: "failed",
        result: expect.objectContaining({
          repository_id: "tools",
          purpose: "clone",
          reason_code: "repository_not_allowed",
        }),
      }),
    ]);
  });

  test("the attached one is fetched with its own contents: read token", async () => {
    const { gateway, receipts } = wired();
    const grant = await gateway.authorizeEgress({
      token: "tok",
      purpose: "repository",
      repository_id: "docs",
    });
    expect(grant.upstream?.url).toBe(onGitHub("docs").url);
    expect(receipts.at(-1)).toMatchObject({
      status: "succeeded",
      result: {
        repository_id: "docs",
        purpose: "clone",
        permissions: { contents: "read" },
      },
    });
  });

  test("a claim attaches only the session's attached repositories", async () => {
    const { gateway } = wired();
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: "e",
        execution_generation: 1,
        credential: { kind: "launch_nonce", nonce: "n" },
      },
    );
    expect(
      claimed.workspace.additional_repositories?.map(({ id }) => id),
    ).toEqual(["docs"]);
  });

  test("a session created with none attached is claimed with none; a null list from before is claimed with the release's whole list", async () => {
    // The release lists app, docs and tools; app is the session's own unless
    // it started without a repository.
    for (const [repositoryless, attached, expected] of [
      [false, [], undefined],
      [true, [], undefined],
      [false, null, ["docs", "tools"]],
      [true, null, ["app", "docs", "tools"]],
    ] as const) {
      const { claim } = wired({
        repositoryless,
        attached: attached === null ? null : [...attached],
      });
      const claimed = await claim();
      expect(
        claimed.workspace.additional_repositories?.map(({ id }) => id),
      ).toEqual(expected === undefined ? undefined : [...expected]);
    }
  });

  test("a session without a repository is claimed with the one it attached", async () => {
    const { gateway } = wired({ repositoryless: true });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: "e",
        execution_generation: 1,
        credential: { kind: "launch_nonce", nonce: "n" },
      },
    );
    expect(claimed.workspace.repository).toBeNull();
    expect(
      claimed.workspace.additional_repositories?.map(({ id }) => id),
    ).toEqual(["docs"]);
  });

  test("a session without a repository fetches the attached one and is refused the rest", async () => {
    const { gateway, receipts, claim } = wired({ repositoryless: true });
    await claim();
    const grant = await gateway.authorizeEgress({
      token: "tok",
      purpose: "repository",
      repository_id: "docs",
    });
    expect(grant.upstream?.url).toBe(onGitHub("docs").url);
    expect(receipts.at(-1)).toMatchObject({
      status: "succeeded",
      result: { repository_id: "docs", purpose: "clone" },
    });
    await expect(
      gateway.authorizeEgress({
        token: "tok",
        purpose: "repository",
        repository_id: "tools",
      }),
    ).rejects.toMatchObject({
      status: 403,
      reasonCode: "repository_not_allowed",
    });
    expect(receipts.at(-1)).toMatchObject({
      status: "failed",
      result: { repository_id: "tools", reason_code: "repository_not_allowed" },
    });
    // No repository of its own to route an unnamed request to.
    await expect(
      gateway.authorizeEgress({ token: "tok", purpose: "repository" }),
    ).rejects.toMatchObject({ status: 409, code: "CATALOG_MISMATCH" });
  });
});

describe("the lease the gateway grants", () => {
  test("is 30 seconds", () => {
    expect(DEFAULT_LEASE_TTL_MS).toBe(30_000);
  });

  test("outlasts the worker's safety margin plus one beat interval", () => {
    // At or under both, every attempt gives its lease up at or near its
    // first beat.
    expect(DEFAULT_LEASE_TTL_MS).toBeGreaterThan(
      WORKER_LEASE_SAFETY_MARGIN_MS + WORKER_HEARTBEAT_INTERVAL_MS,
    );
  });

  test("a leaving api's lease holds a worker past the 60 s its event and input retries run", () => {
    // The worker's retry limit is apps/worker/src/config.ts
    // nextInputRetryTimeoutMs: it must not give the lease up before that.
    expect(RESTART_LEASE_TTL_MS).toBe(75_000);
    expect(
      RESTART_LEASE_TTL_MS - WORKER_LEASE_SAFETY_MARGIN_MS,
    ).toBeGreaterThan(60_000);
  });
});
