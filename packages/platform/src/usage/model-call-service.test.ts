import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  AuthorizationAction,
  AuthorizationRequest,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import type { AuthorizationPolicy, Caller } from "../access-control/index.ts";
import {
  createModelCallService,
  modelCallSpells,
  modelConnectionState,
} from "./model-call-service.ts";
import type {
  ModelCallHealth,
  ModelCallPeriod,
  ModelCallReader,
  ModelCallStore,
} from "./ports/model-call-store.ts";
import type { AgentUsageSpan } from "./ports/usage-reader.ts";

const HOUR = 3_600_000;
const SINCE = Date.parse("2026-12-01T00:00:00.000Z");
const at = (hour: number) => new Date(SINCE + hour * HOUR);
const PERIOD = { since: at(0), until: at(24) };

const busyHour = (
  hour: number,
  connectionId = "conn-a",
  model = "model-a",
) => ({
  connectionId,
  model,
  // As PostgreSQL writes it.
  hour: at(hour).toISOString().replace("T", " ").replace(".000Z", "+00"),
  calls: 4,
  busy: 2,
  failed: 2,
});

test("touching busy hours are one spell, and so is a model's on many connections meanwhile", () => {
  const told = (hours: ReturnType<typeof busyHour>[], since = 0) =>
    modelCallSpells(hours, { ...PERIOD, since: at(since) }).map((spell) => [
      spell.model,
      spell.connectionIds,
      (spell.since.getTime() - SINCE) / HOUR,
      (spell.until.getTime() - SINCE) / HOUR,
    ]);
  expect(told([])).toEqual([]);
  expect(told([busyHour(4), busyHour(3), busyHour(6)])).toEqual([
    ["model-a", ["conn-a"], 3, 5],
    ["model-a", ["conn-a"], 6, 7],
  ]);
  expect(told([busyHour(3), busyHour(4), busyHour(4, "conn-b")])).toEqual([
    ["model-a", ["conn-a", "conn-b"], 3, 5],
  ]);
  // One connection's ends as another's begins: two.
  expect(told([busyHour(3), busyHour(4, "conn-b")])).toEqual([
    ["model-a", ["conn-a"], 3, 4],
    ["model-a", ["conn-b"], 4, 5],
  ]);
  expect(told([busyHour(3), busyHour(3, "conn-a", "model-b")])).toEqual([
    ["model-a", ["conn-a"], 3, 4],
    ["model-b", ["conn-a"], 3, 4],
  ]);
  // The period began within the hour.
  expect(told([busyHour(3)], 3.5)).toEqual([["model-a", ["conn-a"], 3.5, 4]]);
});

test("a connection's state is the first that holds, each at its own bound", () => {
  const state = (
    own: Partial<ModelCallHealth["connections"][number]>,
    of: Partial<ModelCallHealth> = {},
    picked = PERIOD,
  ) =>
    modelConnectionState(
      "conn-a",
      {
        connections: [
          {
            connectionId: "conn-a",
            every: 20,
            calls: 20,
            busy: 0,
            failed: 0,
            p50Ms: 900,
            ...own,
          },
        ],
        models: [],
        busyHours: [],
        ...of,
      },
      picked,
    );
  const since = (succeededSince: number, model = "model-a") => ({
    connectionId: "conn-a",
    model,
    calls: 20,
    busy: 2,
    failed: 2,
    lastFailedAt: at(3).toISOString(),
    succeededSince,
  });
  expect(state({})).toBe("ok");
  // Calls of which none has a known end are calls all the same.
  expect(state({ calls: 0 })).toBe("ok");
  expect(state({ every: 0, calls: 0, p50Ms: null })).toBe("idle");
  expect(state({ p50Ms: 2_999 })).toBe("ok");
  expect(state({ p50Ms: 3_000 })).toBe("slow");
  expect(state({ failed: 2 })).toBe("ok");
  expect(state({ failed: 3, p50Ms: 3_000 })).toBe("failing");
  expect(state({ calls: 5, failed: 1 })).toBe("ok");
  // Those turned away are not of the other failures.
  expect(state({ failed: 4, busy: 2 })).toBe("ok");
  const busy = { busyHours: [busyHour(3)] };
  expect(state({ failed: 9 }, { ...busy, models: [since(4)] })).toBe("busy");
  expect(state({ failed: 9 }, { ...busy, models: [since(5)] })).toBe(
    "recovered",
  );
  expect(state({}, { ...busy, models: [since(9, "model-b")] })).toBe("busy");
  expect(state({}, { busyHours: [busyHour(3, "conn-b")] })).toBe("ok");
  // Only the hours the picked part touches.
  const picked = (from: number, to: number) => ({
    since: at(from),
    until: at(to),
  });
  expect(state({}, busy, picked(4, 5))).toBe("ok");
  expect(state({}, busy, picked(2, 3))).toBe("ok");
  expect(state({}, busy, picked(3.9, 5))).toBe("busy");
  // The latest busy hour's model decides.
  expect(
    state(
      {},
      {
        busyHours: [busyHour(5, "conn-a", "model-b"), busyHour(3)],
        models: [since(9), since(0, "model-b")],
      },
    ),
  ).toBe("busy");
});

/** A service over a policy that allows `actions` alone, now, and what it read. */
function reading(
  actions: Set<AuthorizationAction>,
  parts: AgentUsageSpan[] = [],
) {
  const readers: ModelCallReader[] = [];
  const periods: ModelCallPeriod[] = [];
  const numbers: (string | undefined)[] = [];
  const [inside, refused] = [randomUUID(), randomUUID()];
  const service = createModelCallService({
    authorization: {
      authorize: async ({ action, resource }: AuthorizationRequest) => ({
        outcome:
          actions.has(action) && resource.id !== refused ? "allow" : "deny",
        effective_scopes: [],
      }),
    } as unknown as AuthorizationPolicy,
    store: {
      agentSpans: async () => [
        { agentId: inside, since: null, until: null },
        { agentId: refused, since: null, until: null },
        ...parts,
      ],
      agentsHiddenFrom: async () => [],
      took: async (reader, period) => {
        readers.push(reader);
        periods.push(period);
        return null;
      },
      chunk: async (reader, _period, _filter, { after }) => {
        readers.push(reader);
        return { rows: [], next: after === undefined ? "more" : null };
      },
      numbered: async (_reader, _number, { after }) => {
        numbers.push(after);
        return { rows: [], next: after === undefined ? "more" : null };
      },
      movedThrough: async () => null,
      names: async () => new Map(),
    } as Partial<ModelCallStore> as ModelCallStore,
    channels: async (_caller, places) => places.map(() => null),
    channelsSearched: async (_caller, places) => places.map(() => null),
    connectionIds: () => [],
    traceIds: { turn: () => "", conversationTurn: () => "" },
    now: () => at(12),
  });
  return { service, readers, periods, numbers, inside };
}
const byKey = testCaller(randomUUID()) as Caller;
const person = {
  ...byKey,
  actor: { userId: randomUUID(), apiKeyId: null },
} as Caller;
const QUERY = { scope: "all", period: "30d" } as const;

test("only a person the policy lets read sessions reads calls, and of an agent's only where it lets them", async () => {
  const actions = new Set<AuthorizationAction>([
    "session.read",
    "usage.agent_read",
  ]);
  const { service, readers, inside } = reading(actions);
  const read = (caller: Caller) => service.getModelCallDuration(caller, QUERY);
  await read(person);
  expect(readers).toMatchObject([{ agentIds: [inside], own: true }]);
  await expect(read(byKey)).rejects.toMatchObject({ code: "FORBIDDEN" });
  actions.delete("session.read");
  await expect(read(person)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(readers).toHaveLength(1);
});

test("a time that ended is read without a standing on the agent now, the present one is not", async () => {
  const [left, joined] = [randomUUID(), randomUUID()];
  const ended = { agentId: left, since: null, until: "2026-12-10 00:00:00+00" };
  const present = {
    agentId: joined,
    since: "2026-12-10 00:00:00+00",
    until: null,
  };
  const actions = new Set<AuthorizationAction>([
    "session.read",
    "usage.agent_read",
  ]);
  const { service, readers, inside } = reading(actions, [ended, present]);
  const read = () => service.getModelCallDuration(person, QUERY);
  await read();
  actions.delete("usage.agent_read");
  await read();
  expect(readers).toMatchObject([
    { agentIds: [inside], spans: [ended, present] },
    { agentIds: [], spans: [ended] },
  ]);
});

test("a file's reader is asked of the policy for each chunk: a right lost meanwhile ends there", async () => {
  const actions = new Set<AuthorizationAction>([
    "session.read",
    "usage.installation_read",
  ]);
  const { service, readers } = reading(actions);
  const chunks = service.exportModelCalls(person, QUERY);
  await chunks.next();
  actions.delete("usage.installation_read");
  await chunks.next();
  expect(readers.map(({ agentIds }) => agentIds)).toEqual([null, []]);
});

test("a part of thirty days is told from whole days only when it is of them", async () => {
  const { service, periods } = reading(new Set(["session.read"] as const));
  for (const [from, to] of [
    [-48, -24],
    [-47, -24],
    [-48, -23],
  ] as const) {
    const picked = { ...QUERY, from: at(from), to: at(to) };
    await service.getModelCallDuration(person, picked);
  }
  expect(periods.map(({ daily }) => daily)).toEqual([true, false, false]);
});

test("a number is looked for past a page with none of its calls, and the page is not told of", async () => {
  const { service, numbers } = reading(new Set(["session.read"] as const));
  const id = randomUUID();
  await expect(service.getModelCall(person, id, {})).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect(numbers.splice(0)).toEqual([undefined, "more"]);
  expect(
    await service.findModelCalls(person, { number: id, limit: 50 }),
  ).toEqual({ found: null, items: [], next_cursor: null });
  expect(numbers.slice(0, 2)).toEqual([undefined, "more"]);
});
