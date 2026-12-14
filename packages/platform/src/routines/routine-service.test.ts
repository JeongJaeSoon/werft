import { describe, expect, test } from "bun:test";
import {
  type AuthorizationDecision,
  type AuthorizationRequest,
  type CreateRoutineRequest,
  createRoutineRequestSchema,
  type RoutineLocalTime,
  type RoutineTimeZone,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  callerFor,
} from "../access-control/policy.ts";
import type { SurfaceBindingRecord } from "../surface/ports/surface-binding-store.ts";
import type {
  RoutineRecord,
  RoutineRunRead,
  RoutineStore,
} from "./ports/routine-store.ts";
import {
  createRoutineService,
  routineInstructionsShown,
} from "./routine-service.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const OTHER_AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const BINDING = crypto.randomUUID();
const DM_BINDING = crypto.randomUUID();
const OTHER_BINDING = crypto.randomUUID();
const MAKER = crypto.randomUUID();
const MANAGER = crypto.randomUUID();
const READER = crypto.randomUUID();
const OUTSIDER = crypto.randomUUID();
// 2026-12-14 00:30 UTC, 09:30 in Seoul.
const NOW = Date.UTC(2026, 11, 14, 0, 30);

// Roles are the fake policy's to judge; every caller is a plain member.
const person = (id: string): Caller =>
  callerFor(
    {
      kind: "user",
      id,
      workspace_id: WORKSPACE,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

/**
 * Allows exactly the listed "action kind id person" lines. Like the real
 * policy, it answers "not_found" to someone refused agent.read.
 */
function policy(allowed: readonly string[]) {
  const asked: string[] = [];
  const authorization: AuthorizationPolicy = {
    authorize: async (request: AuthorizationRequest) => {
      const line = `${request.action} ${request.resource.kind} ${request.resource.id} ${request.subject.principal?.id}`;
      asked.push(line);
      return (allowed.includes(line)
        ? { outcome: "allow", reason_code: "ok", effective_scopes: [] }
        : {
            outcome: "deny",
            reason_code: request.action === "agent.read" ? "not_found" : "role",
            effective_scopes: [],
          }) as unknown as AuthorizationDecision;
    },
  };
  return { authorization, asked };
}

const binding = (
  id: string,
  agentId: string,
  channelId: string | null,
): SurfaceBindingRecord =>
  ({
    id,
    workspaceId: WORKSPACE,
    agentId,
    installationId: INSTALL,
    channelId,
    revokedAt: null,
  }) as SurfaceBindingRecord;

const BINDINGS = [
  binding(BINDING, AGENT, "C1"),
  binding(DM_BINDING, AGENT, null),
  binding(OTHER_BINDING, OTHER_AGENT, "C2"),
];

const daily = (time: string) => ({
  kind: "daily" as const,
  time: time as RoutineLocalTime,
});

function routine(overrides: Partial<RoutineRecord> = {}): RoutineRecord {
  return {
    id: crypto.randomUUID(),
    workspaceId: WORKSPACE,
    agentId: AGENT,
    createdByUserId: MAKER,
    name: "daily report",
    instructions: "sum up yesterday's failures",
    schedule: daily("10:00"),
    timeZone: "Asia/Seoul" as RoutineTimeZone,
    installationId: INSTALL,
    channelId: "C1",
    threadTs: null,
    runTokenMax: null,
    state: "on",
    pausedReason: null,
    nextRunAt: NOW + 3_600_000,
    consecutiveMisses: 0,
    createdAt: NOW - 86_400_000,
    deletedAt: null,
    ...overrides,
  };
}

function world(allowed: readonly string[], routines: RoutineRecord[] = []) {
  const { authorization, asked } = policy(allowed);
  const created: RoutineRecord[] = [];
  const moves: string[] = [];
  const runs: RoutineRunRead[] = [];
  const unused = () => {
    throw new Error("not used by the console");
  };
  const store: RoutineStore = {
    create: unused,
    claim: unused,
    pause: unused,
    resume: unused,
    remove: unused,
    attachRunSession: unused,
    finishRun: unused,
    runs: unused,
    find: async (workspaceId, id) =>
      [...routines, ...created].find(
        (r) => r.workspaceId === workspaceId && r.id === id,
      ) ?? null,
    list: async (workspaceId, agentId) =>
      [...routines, ...created].filter(
        (r) =>
          r.workspaceId === workspaceId &&
          r.agentId === agentId &&
          r.state !== "deleted",
      ),
    runPage: async () => ({ runs, nextCursor: null }),
    createAudited: async (input, audit) => {
      if (audit.idempotencyKey === "used") return { outcome: "conflict" };
      const made = routine({ ...input, createdAt: NOW });
      created.push(made);
      return { outcome: "created", routine: made, receiptId: audit.receiptId };
    },
    moveAudited: async (_workspaceId, id, move, audit) => {
      moves.push(`${id} ${move.to}`);
      const found = routines.find((r) => r.id === id);
      if (found === undefined) return null;
      return {
        routine: { ...found, state: move.to },
        receiptId: audit.receiptId,
      };
    },
  };
  const service = createRoutineService({
    authorization,
    store,
    bindings: {
      findBinding: async (workspaceId, id) =>
        workspaceId === WORKSPACE
          ? (BINDINGS.find((b) => b.id === id) ?? null)
          : null,
      findLiveSlackChannel: async (installationId, channelId) =>
        BINDINGS.find(
          (b) =>
            b.installationId === installationId && b.channelId === channelId,
        ) ?? null,
    },
    now: () => NOW,
  });
  return { service, asked, created, moves, runs };
}

const outcome = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
    return "ok";
  } catch (error) {
    const failure = error as {
      code?: string;
      details?: { reason_code?: string };
    };
    return [failure.code, failure.details?.reason_code]
      .filter(Boolean)
      .join(" ");
  }
};

const startIn = (bindingId: string, who: string) =>
  `session.submit surface_binding ${bindingId} ${who}`;
const readAgent = (who: string) => `agent.read agent ${AGENT} ${who}`;
const manageAgent = (who: string) => `routine.manage agent ${AGENT} ${who}`;

const createBody = (
  overrides: Record<string, unknown> = {},
): CreateRoutineRequest =>
  createRoutineRequestSchema.parse({
    name: "daily report",
    instructions: "sum up yesterday's failures",
    schedule: { kind: "daily", time: "10:00" },
    time_zone: "Asia/Seoul",
    binding_id: BINDING,
    ...overrides,
  });

describe("who sees a routine's instructions", () => {
  test("the one judgement, by literal cases", () => {
    const cases: [boolean, string | null, string | null, boolean][] = [
      [false, READER, MAKER, false],
      [false, null, MAKER, false],
      [false, null, null, false],
      [false, READER, null, false],
      [false, MAKER, MAKER, true],
      [true, READER, MAKER, true],
      [true, null, null, true],
    ];
    expect(
      cases.map(([manages, callerUserId, createdByUserId]) =>
        routineInstructionsShown({ manages, callerUserId, createdByUserId }),
      ),
    ).toEqual(cases.map((c) => c[3]));
  });

  test("someone who only reads the agent gets every field but the instructions", async () => {
    const made = routine();
    const { service } = world([readAgent(READER)], [made]);
    const listed = await service.list(person(READER), AGENT);
    expect(
      listed.items.map((r) => [r.instructions, r.instructions_hidden, r.name]),
    ).toEqual([[null, true, "daily report"]]);
    const detail = await service.get(person(READER), made.id, { limit: 50 });
    expect([
      detail.routine.instructions,
      detail.routine.instructions_hidden,
    ]).toEqual([null, true]);
  });

  test("its maker and a manager of the agent get the instructions", async () => {
    const made = routine();
    const { service } = world(
      [readAgent(MAKER), readAgent(MANAGER), manageAgent(MANAGER)],
      [made],
    );
    const shown = async (who: string) =>
      (await service.list(person(who), AGENT)).items.map((r) => [
        r.instructions,
        r.instructions_hidden,
      ]);
    expect([await shown(MAKER), await shown(MANAGER)]).toEqual([
      [["sum up yesterday's failures", false]],
      [["sum up yesterday's failures", false]],
    ]);
  });

  // The agent's own page answers such a member NOT_FOUND (agent-service.test.ts
  // "to a member outside the agent it does not exist").
  test("a member of the workspace who cannot see the agent is refused the list and the detail, and is shown no routine", async () => {
    const made = routine();
    const { service, asked } = world([readAgent(READER)], [made]);
    expect([
      await outcome(service.list(person(OUTSIDER), AGENT)),
      await outcome(service.get(person(OUTSIDER), made.id, { limit: 50 })),
    ]).toEqual(["NOT_FOUND", "NOT_FOUND"]);
    expect(asked).toEqual([readAgent(OUTSIDER), readAgent(OUTSIDER)]);
  });

  test("the same member is told not found when stopping, turning on again or deleting, and nothing moves", async () => {
    const made = routine({ state: "paused", pausedReason: "person" });
    const { service, moves } = world([readAgent(READER)], [made]);
    const who = person(OUTSIDER);
    expect([
      await outcome(service.pause(who, made.id)),
      await outcome(service.resume(who, made.id)),
      await outcome(service.remove(who, made.id)),
      await outcome(service.resume(person(READER), made.id)),
    ]).toEqual(["NOT_FOUND", "NOT_FOUND", "NOT_FOUND", "FORBIDDEN role"]);
    expect(moves).toEqual([]);
  });
});

describe("routine counts where a routine is made", () => {
  test("the list counts the routines on and their runs within a day; a paused one is left out", async () => {
    const { service } = world(
      [readAgent(READER)],
      [
        routine(),
        routine({
          schedule: {
            kind: "every_hours",
            hours: 6,
            date: "2026-12-01" as never,
            time: "00:00" as RoutineLocalTime,
          },
        }),
        routine({ state: "paused", pausedReason: "person" }),
      ],
    );
    const listed = await service.list(person(READER), AGENT);
    expect([listed.on_count, listed.runs_within_day]).toEqual([2, 1 + 4]);
  });

  test("the preview counts the routine being made in, and saves nothing", async () => {
    const { service, created } = world([startIn(BINDING, MAKER)], [routine()]);
    const counts = await service.preview(person(MAKER), AGENT, {
      binding_id: BINDING,
      schedule: { kind: "daily", time: "11:00" },
      time_zone: "Asia/Seoul",
    });
    expect(counts).toEqual({ on_count: 2, runs_within_day: 2 });
    expect(created).toEqual([]);
  });

  test("however many routines the agent has on, making one more is not refused", async () => {
    const many = Array.from({ length: 300 }, () =>
      routine({
        schedule: {
          kind: "every_hours",
          hours: 1,
          date: "2026-12-01" as never,
          time: "00:00" as RoutineLocalTime,
        },
      }),
    );
    const { service, created } = world([startIn(BINDING, MAKER)], many);
    const counts = await service.preview(person(MAKER), AGENT, {
      binding_id: BINDING,
      schedule: { kind: "daily", time: "11:00" },
      time_zone: "Asia/Seoul",
    });
    expect(counts).toEqual({ on_count: 301, runs_within_day: 300 * 24 + 1 });
    expect(
      await outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: createBody(),
        }),
      ),
    ).toBe("ok");
    expect(created).toHaveLength(1);
  });
});

describe("making a routine", () => {
  test("is judged as a start in its channel; refused, nothing is made", async () => {
    const { service, created, asked } = world([readAgent(READER)]);
    expect(
      await outcome(
        service.create(person(READER), AGENT, {
          idempotencyKey: "k",
          body: createBody(),
        }),
      ),
    ).toBe("FORBIDDEN role");
    expect(asked).toEqual([startIn(BINDING, READER)]);
    expect(created).toEqual([]);
  });

  test("an empty run token maximum is stored null, a number as it is", async () => {
    const { service, created } = world([startIn(BINDING, MAKER)]);
    await service.create(person(MAKER), AGENT, {
      idempotencyKey: "a",
      body: createBody(),
    });
    await service.create(person(MAKER), AGENT, {
      idempotencyKey: "b",
      body: createBody({ run_token_max: 2_000_000 }),
    });
    expect(
      created.map((r) => [
        r.runTokenMax,
        r.createdByUserId,
        r.channelId,
        r.installationId,
      ]),
    ).toEqual([
      [null, MAKER, "C1", INSTALL],
      [2_000_000, MAKER, "C1", INSTALL],
    ]);
  });

  test("a binding of another agent is not found, a DM binding is refused, a key used with another body conflicts", async () => {
    const { service, created } = world([
      startIn(OTHER_BINDING, MAKER),
      startIn(DM_BINDING, MAKER),
      startIn(BINDING, MAKER),
    ]);
    expect([
      await outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: createBody({ binding_id: OTHER_BINDING }),
        }),
      ),
      await outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: createBody({ binding_id: DM_BINDING }),
        }),
      ),
      await outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "used",
          body: createBody(),
        }),
      ),
    ]).toEqual([
      "NOT_FOUND",
      "BAD_REQUEST binding_not_channel",
      "IDEMPOTENCY_CONFLICT",
    ]);
    expect(created).toEqual([]);
  });

  test("a time zone, a calendar day or a schedule that cannot run is refused", async () => {
    const { service } = world([startIn(BINDING, MAKER)]);
    const made = (overrides: Record<string, unknown>) =>
      outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: createBody(overrides),
        }),
      );
    expect([
      await made({ time_zone: "Mars/Olympus" }),
      await made({
        schedule: { kind: "once", date: "2026-02-30", time: "10:00" },
      }),
      await made({
        schedule: { kind: "once", date: "2026-12-01", time: "10:00" },
      }),
      await made({
        schedule: { kind: "once", date: "2026-12-15", time: "10:00" },
      }),
    ]).toEqual([
      "BAD_REQUEST bad_time_zone",
      "BAD_REQUEST bad_date",
      "BAD_REQUEST no_run_left",
      "ok",
    ]);
  });
});

describe("stopping, turning on again and deleting", () => {
  test("a stop is for whoever may start work in its channel, or who manages it", async () => {
    const made = routine();
    const { service, moves } = world(
      [startIn(BINDING, READER), manageAgent(MANAGER), readAgent(MAKER)],
      [made],
    );
    expect([
      await outcome(service.pause(person(READER), made.id)),
      await outcome(service.pause(person(MANAGER), made.id)),
      await outcome(service.pause(person(MAKER), made.id)),
    ]).toEqual(["ok", "ok", "FORBIDDEN role"]);
    expect(moves).toEqual([`${made.id} paused`, `${made.id} paused`]);
  });

  test("turning on again and deleting are for its maker and its managers only", async () => {
    const made = routine({ state: "paused", pausedReason: "person" });
    const { service, moves } = world(
      [startIn(BINDING, READER), readAgent(READER), manageAgent(MANAGER)],
      [made],
    );
    expect([
      await outcome(service.resume(person(READER), made.id)),
      await outcome(service.remove(person(READER), made.id)),
      await outcome(service.resume(person(MAKER), made.id)),
      await outcome(service.resume(person(MANAGER), made.id)),
      await outcome(service.remove(person(MAKER), made.id)),
    ]).toEqual(["FORBIDDEN role", "FORBIDDEN role", "ok", "ok", "ok"]);
    expect(moves).toEqual([
      `${made.id} on`,
      `${made.id} on`,
      `${made.id} deleted`,
    ]);
  });

  test("a one-time routine whose time has passed is not turned on again; it stays as it was, with no receipt", async () => {
    const past = routine({
      state: "paused",
      pausedReason: "person",
      schedule: {
        kind: "once",
        date: "2026-12-01" as never,
        time: "10:00" as RoutineLocalTime,
      },
      nextRunAt: null,
    });
    const { service, moves } = world([readAgent(MAKER)], [past]);
    expect(await outcome(service.resume(person(MAKER), past.id))).toBe(
      "BAD_REQUEST no_run_left",
    );
    expect(moves).toEqual([]);
    expect(past.state).toBe("paused");
  });

  test("a routine of another workspace or a deleted one is not found, and nothing is judged", async () => {
    const elsewhere = routine({ workspaceId: crypto.randomUUID() });
    const gone = routine({ state: "deleted", deletedAt: NOW });
    const { service, asked, moves } = world(
      [manageAgent(MANAGER), readAgent(MANAGER)],
      [elsewhere, gone],
    );
    const tries = [elsewhere.id, gone.id].flatMap((id) => [
      service.get(person(MANAGER), id, { limit: 50 }),
      service.pause(person(MANAGER), id),
      service.resume(person(MANAGER), id),
      service.remove(person(MANAGER), id),
    ]);
    expect(await Promise.all(tries.map(outcome))).toEqual(
      Array(8).fill("NOT_FOUND"),
    );
    expect([asked, moves]).toEqual([[], []]);
  });
});

describe("a routine's runs", () => {
  test("each run says the tokens it used and the server_down row its missed count", async () => {
    const made = routine();
    const { service, runs } = world([readAgent(READER)], [made]);
    const run = (over: Partial<RoutineRunRead>): RoutineRunRead => ({
      id: crypto.randomUUID(),
      routineId: made.id,
      scheduledAt: NOW,
      state: "ended",
      reason: null,
      missedCount: 0,
      noticeTs: null,
      sessionId: null,
      turnSequence: null,
      sessionTokensAtStart: null,
      sessionTokensAtEnd: null,
      sessionTokensNow: null,
      endedAt: NOW,
      ...over,
    });
    runs.push(
      run({
        state: "open",
        sessionTokensAtStart: 100,
        sessionTokensNow: 250,
        endedAt: null,
      }),
      run({ sessionTokensAtStart: 100, sessionTokensAtEnd: 400 }),
      run({ state: "skipped", reason: "server_down", missedCount: 3 }),
    );
    const detail = await service.get(person(READER), made.id, { limit: 50 });
    expect(
      detail.runs.map((r) => [
        r.state,
        r.reason,
        r.missed_count,
        r.tokens_used,
      ]),
    ).toEqual([
      ["open", null, 0, 150],
      ["ended", null, 0, 300],
      ["skipped", "server_down", 3, null],
    ]);
  });
});
