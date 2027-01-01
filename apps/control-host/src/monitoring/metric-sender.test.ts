import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { MonitoringTarget } from "@werft-ai/contracts";
import {
  createPostgresMonitoringStore,
  type Database,
  type MonitoringStore,
  memberships,
  monitoringMetricTurns,
  users,
  workspaces,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { decodeMetrics } from "@werft-ai/observability/testing";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Family } from "../metrics/families.ts";
import type { Delivery } from "./delivery.ts";
import {
  createOwnMetrics,
  METRICS_EVERY_MS,
  sendSharedMetrics,
} from "./metric-sender.ts";

const DELTA: MonitoringTarget = {
  destination: "datadog",
  site: "datadoghq.com",
};
const CUMULATIVE: MonitoringTarget = {
  destination: "grafana_cloud",
  endpoint: "https://otlp-gateway.example.com/otlp",
  instance_id: "1",
};

let client: PGlite;
let db: Database;
let store: MonitoringStore;
let audit: () => Parameters<MonitoringStore["save"]>[0]["audit"];
/** All the sessions ever finished, as the database would count them. */
let total: number;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const [workspaceId, userId] = [randomUUID(), randomUUID()];
  await db.insert(workspaces).values({ id: workspaceId, name: "W", slug: "w" });
  await db
    .insert(users)
    .values({ id: userId, email: "a@example.invalid", displayName: "A" });
  await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
  store = createPostgresMonitoringStore(db, () => key);
  audit = () => ({
    userId,
    workspaceId,
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
  total = 100;
});

afterEach(async () => {
  await client.close();
});

const connect = async (target: MonitoringTarget) => {
  await store.save({
    target,
    signals: ["metrics"],
    credential: { value: randomBytes(12).toString("hex") },
    includeContent: false,
    ifRevision: (await store.read())?.revision ?? null,
    audit: audit(),
  });
};

const familiesOf = (value: number): Family[] => [
  {
    name: "turns_total",
    type: "counter",
    help: "Turns.",
    samples: [{ labels: { status: "completed" }, value }],
  },
];

const turnsIn = (body: Uint8Array) =>
  decodeMetrics(body).metrics.flatMap(({ points, temporality }) =>
    points.map(({ value, startMs, atMs }) => ({
      temporality,
      value,
      startMs,
      atMs,
    })),
  );

const minuteLater = () =>
  db.update(monitoringMetricTurns).set({ nextAt: new Date(0) });

/** One api process: only the database is shared with another. */
function api(
  answer: () => Delivery | Promise<Delivery> = () => ({ ok: true }),
) {
  const sent: ReturnType<typeof turnsIn> = [];
  return {
    sent,
    beat: async (
      options: { at?: number; reading?: () => Promise<void> } = {},
    ) => {
      const connection = await store.open();
      if (connection === null) throw new Error("not connected");
      await sendSharedMetrics({
        connection,
        store,
        families: async () => {
          const read = familiesOf(total);
          await options.reading?.();
          return read;
        },
        resource: { "service.name": "werft" },
        send: async (_connection, body) => {
          sent.push(...turnsIn(body));
          return answer();
        },
        now: () => options.at ?? Date.now(),
      });
    },
  };
}

test("[데이터] when another api takes the turn, what was added is told once: never twice, never below zero", async () => {
  await connect(DELTA);
  const [one, two] = [api(), api()];

  // Nothing told before: this sets where to go on from, and tells nothing of
  // the hundred there were before the connection.
  await one.beat({ at: 1_000 });
  expect([one.sent, two.sent]).toEqual([[], []]);

  // Not a minute later yet, for either.
  total = 103;
  await Promise.all([one.beat({ at: 2_000 }), two.beat({ at: 2_000 })]);
  expect([one.sent, two.sent]).toEqual([[], []]);

  await minuteLater();
  await two.beat({ at: 61_000 });
  total = 110;
  await minuteLater();
  await one.beat({ at: 121_000 });
  await minuteLater();
  await Promise.all([one.beat({ at: 181_000 }), two.beat({ at: 181_000 })]);
  expect(two.sent).toEqual([
    { temporality: "delta", value: 3, startMs: 1_000, atMs: 61_000 },
  ]);
  expect(one.sent).toEqual([
    { temporality: "delta", value: 7, startMs: 61_000, atMs: 121_000 },
  ]);
});

test("[데이터] an api that was slow over its figures tells nothing once another went on", async () => {
  await connect(DELTA);
  const [slow, other] = [api(), api()];
  await other.beat();
  total = 104;
  await minuteLater();
  await slow.beat({
    reading: async () => {
      total = 106;
      await minuteLater();
      await other.beat();
    },
  });
  expect(slow.sent).toEqual([]);
  expect(other.sent.map(({ value }) => value)).toEqual([6]);
});

test("[데이터] what the receiver plainly did not take is told next time; what it may have taken is not told again", async () => {
  for (const [untaken, expected] of [
    [true, [5, 7]],
    [false, [5, 2]],
  ] as const) {
    await connect(DELTA);
    let fails = true;
    const one = api(() =>
      fails
        ? {
            ok: false,
            failure: { reason: "unreachable", status: null },
            again: true,
            untaken,
            retryAfterMs: null,
          }
        : { ok: true },
    );
    total = 100;
    await one.beat();
    total = 105;
    await minuteLater();
    await one.beat();
    fails = false;
    total = 107;
    await minuteLater();
    await one.beat();
    expect(one.sent.map(({ value }) => value)).toEqual([...expected]);
  }
});

test("a total that went down is told as nothing, and counted on from there", async () => {
  await connect(DELTA);
  const one = api();
  await one.beat();
  for (const now of [40, 44]) {
    total = now;
    await minuteLater();
    await one.beat();
  }
  expect(one.sent.map(({ value }) => value)).toEqual([4]);
});

test("a receiver that counts cumulatively is told every total since the one start, whichever api sends", async () => {
  await connect(CUMULATIVE);
  const [one, two] = [api(), api()];
  await one.beat({ at: 1_000 });
  total = 103;
  await minuteLater();
  await two.beat({ at: 61_000 });
  const startMs = (await store.read())?.createdAt.getTime() ?? 0;
  expect([...one.sent, ...two.sent]).toEqual([
    { temporality: "cumulative", value: 100, startMs, atMs: 1_000 },
    { temporality: "cumulative", value: 103, startMs, atMs: 61_000 },
  ]);
});

test("what one process alone counts is sent each minute under its own name, whoever has the turn", async () => {
  await connect(DELTA);
  const connection = await store.open();
  if (connection === null) throw new Error("not connected");
  let count = 5;
  let now = 0;
  const sent: { value: number | undefined; instance: string | undefined }[] =
    [];
  const beat = createOwnMetrics({
    families: () => familiesOf(count),
    resource: { "service.instance.id": "one" },
    startedMs: 0,
    now: () => now,
    send: async (_connection, body) => {
      const { resource, metrics } = decodeMetrics(body);
      sent.push({
        value: metrics[0]?.points[0]?.value,
        instance: resource["service.instance.id"],
      });
      return { ok: true };
    },
  });
  await beat(connection);
  count = 8;
  now = METRICS_EVERY_MS - 1;
  await beat(connection);
  expect(sent).toEqual([]);
  now = METRICS_EVERY_MS;
  await beat(connection);
  expect(sent).toEqual([{ value: 3, instance: "one" }]);
  // Another connection was told nothing: it is told nothing of what was.
  count = 20;
  now *= 2;
  await beat({ ...connection, revision: connection.revision + 1 });
  expect(sent).toHaveLength(1);
});

test("[데이터] of what one process alone counts, what the receiver may have taken is not told again", async () => {
  await connect(DELTA);
  const connection = await store.open();
  if (connection === null) throw new Error("not connected");
  for (const [untaken, expected] of [
    [true, [5, 7]],
    [false, [5, 2]],
  ] as const) {
    let count = 5;
    let now = 0;
    let fails = true;
    const sent: (number | undefined)[] = [];
    const beat = createOwnMetrics({
      families: () => familiesOf(count),
      resource: {},
      startedMs: 0,
      now: () => now,
      send: async (_connection, body) => {
        sent.push(turnsIn(body)[0]?.value);
        return fails
          ? {
              ok: false,
              failure: { reason: "timed_out", status: null },
              again: true,
              untaken,
              retryAfterMs: null,
            }
          : { ok: true };
      },
    });
    count = 0;
    await beat(connection);
    count = 5;
    now = METRICS_EVERY_MS;
    await beat(connection);
    fails = false;
    count = 7;
    now *= 2;
    await beat(connection);
    expect(sent).toEqual([...expected]);
  }
});
