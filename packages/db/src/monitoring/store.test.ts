import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SecretKey, wrappedKeyBox } from "@werft-ai/platform";
import { fakeKeyWrapper } from "@werft-ai/platform/testing/key-wrapper";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  monitoringConnections,
  monitoringMetricTurns,
  receipts,
  secretValues,
  telemetrySenderTokens,
  workspaces,
} from "../schema.ts";
import { insertInstallationManager } from "../testing/installation-manager.ts";
import {
  issueTelemetrySenderToken,
  telemetrySenderOf,
} from "./sender-tokens.ts";
import {
  createPostgresMonitoringStore,
  type MonitoringStore,
  readMonitoringTargets,
} from "./store.ts";

let client: PGlite;
let db: Database;
let store: MonitoringStore;
let workspaceId: string;
let userId: string;

const newKey = () => SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
const newToken = () => `tok-${randomBytes(12).toString("hex")}`;
const audit = () => ({
  userId,
  workspaceId,
  receiptId: randomUUID(),
  requestId: randomUUID(),
});
const target = (endpoint = "https://otlp.example.invalid/otlp") => ({
  destination: "custom" as const,
  endpoint,
});
const save = (change: Partial<Parameters<MonitoringStore["save"]>[0]> = {}) =>
  store.save({
    target: target(),
    signals: ["traces", "logs"],
    includeContent: false,
    credential: { value: newToken() },
    ifRevision: null,
    audit: audit(),
    ...change,
  });
const revision = async () => (await store.read())?.revision ?? null;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  userId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "W", slug: `w-${workspaceId}` });
  await insertInstallationManager(db, workspaceId, userId);
  const key = newKey();
  store = createPostgresMonitoringStore(db, () => key);
});

afterEach(async () => {
  await client.close();
});

test("a saved connection reads back without its credential, and only open() hands it over", async () => {
  const value = newToken();
  expect(await save({ credential: { value } })).toBe("saved");

  const record = await store.read();
  expect(record).toMatchObject({
    target: target(),
    environmentUrl: null,
    hasCredential: true,
  });
  expect(record?.signals.map((one) => one.signal)).toEqual(["logs", "traces"]);
  expect(record?.signals.every((one) => one.lastSentAt && !one.failure)).toBe(
    true,
  );
  expect(JSON.stringify(record)).not.toContain(value);
  expect((await store.open())?.credential).toEqual({ value });
});

test("no receipt, row or list of a connection holds the credential or its last characters", async () => {
  const value = newToken();
  await save({ credential: { value } });
  await save({
    target: target("https://other.example.invalid"),
    credential: { value },
    ifRevision: await revision(),
  });
  await store.disconnect(audit());

  const written = await db.select().from(receipts);
  expect(written.map((one) => one.operation).sort()).toEqual([
    "connect_monitoring",
    "connect_monitoring",
    "disconnect_monitoring",
  ]);
  const text = JSON.stringify([
    written,
    await db.select().from(monitoringConnections),
  ]);
  expect(text).not.toContain(value);
  expect(text).not.toContain(value.slice(-8));
  expect(text).toContain("https://other.example.invalid");
});

test("a kept credential stays, null takes it off, and disconnecting deletes it", async () => {
  const value = newToken();
  await save({ credential: { value } });
  await save({
    credential: "keep",
    signals: ["logs"],
    ifRevision: await revision(),
  });
  expect((await store.open())?.credential).toEqual({ value });

  await save({ credential: null, ifRevision: await revision() });
  expect(await store.open()).toMatchObject({
    credential: null,
    hasCredential: false,
  });
  expect(await db.select().from(secretValues)).toEqual([]);

  await save({ credential: { value }, ifRevision: await revision() });
  expect(await store.disconnect(audit())).toBe(true);
  expect(await db.select().from(secretValues)).toEqual([]);
  expect(await store.read()).toBeNull();
  expect(await store.disconnect(audit())).toBe(false);
});

test("a save whose test began from another connection stores nothing", async () => {
  await save();
  const began = await revision();
  await save({ signals: ["metrics"], ifRevision: began });
  expect(
    await save({ target: target("https://late.invalid"), ifRevision: began }),
  ).toBe("changed");
  expect(await save({ ifRevision: null })).toBe("changed");
  expect((await store.read())?.target).toEqual(target());
});

test("someone who no longer manages the installation neither saves nor disconnects", async () => {
  await save();
  // A workspace keeps an owner.
  await insertInstallationManager(db, workspaceId, randomUUID());
  await db
    .update(schema.memberships)
    .set({ role: "member" })
    .where(eq(schema.memberships.userId, userId));
  await expect(save({ ifRevision: await revision() })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(store.disconnect(audit())).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(await store.read()).not.toBeNull();
});

test("the environment's collector is carried over once, with traces alone, and never after a disconnect", async () => {
  const headers = { Authorization: newToken(), "X-Scope": "team" };
  const environment = {
    target: target("http://otel-collector:4318"),
    url: "http://otel-collector:4318/v1/traces",
    headers,
  };
  expect(await store.carry(environment)).toBe("carried");
  expect(await store.carry(environment)).toBe("had_one");
  expect(await store.open()).toMatchObject({
    environmentUrl: environment.url,
    credential: { headers },
    signals: [{ signal: "traces", lastSentAt: null, failure: null }],
  });
  expect(JSON.stringify(await db.select().from(receipts))).not.toContain(
    headers.Authorization,
  );

  await store.disconnect(audit());
  expect(await store.carry(environment)).toBe("had_one");
  expect(await store.read()).toBeNull();
});

test("a carried connection stays the environment's while its address does and its credential was not taken off", async () => {
  const url = "http://otel-collector:4318/v1/traces";
  const there = target("http://otel-collector:4318");
  await store.carry({ target: there, url, headers: null });
  const after = async (
    change: Partial<Parameters<MonitoringStore["save"]>[0]>,
  ) => {
    const ifRevision = await revision();
    expect(await save({ target: there, ifRevision, ...change })).toBe("saved");
    return (await store.read())?.environmentUrl;
  };
  expect(await after({ signals: ["traces", "logs"] })).toBe(url);
  // Taken off, the environment's own may not be sent in its stead.
  expect(await after({ credential: null })).toBeNull();
});

test("one sent to another address is the environment's no more, nor when it comes back", async () => {
  const there = target("http://otel-collector:4318");
  await store.carry({
    target: there,
    url: "http://otel-collector:4318/v1/traces",
    headers: null,
  });
  for (const next of [target("http://elsewhere:4318"), there]) {
    await save({ target: next, ifRevision: await revision() });
    expect((await store.read())?.environmentUrl).toBeNull();
  }
});

test("a carried connection with no credential keeps none, and stays the environment's", async () => {
  const there = target("http://otel-collector:4318");
  const url = "http://otel-collector:4318/v1/traces";
  await store.carry({ target: there, url, headers: null });
  expect((await store.open())?.credential).toBeNull();
  await save({
    target: there,
    credential: "keep",
    ifRevision: await revision(),
  });
  expect(await store.open()).toMatchObject({
    credential: null,
    environmentUrl: url,
  });
});

test("with no workspace yet, nothing is carried and a later start may", async () => {
  const empty = await migratedPGlite();
  try {
    const fresh = createPostgresMonitoringStore(
      drizzle(empty, { schema }) as unknown as Database,
      newKey,
    );
    expect(
      await fresh.carry({
        target: target(),
        url: "https://otlp.example.invalid/v1/traces",
        headers: { Authorization: newToken() },
      }),
    ).toBe("no_workspace");
    expect(await fresh.read()).toBeNull();
  } finally {
    await empty.close();
  }
});

test("a credential sealed under another master key reads as unreadable", async () => {
  await save();
  const other = createPostgresMonitoringStore(db, newKey);
  expect((await other.open())?.credential).toBe("unreadable");
});

test("under a key service a credential opens, and while the service is away reading it fails instead of saying it is unreadable", async () => {
  const kms = fakeKeyWrapper();
  const started = () =>
    createPostgresMonitoringStore(db, () => wrappedKeyBox(kms, ""));
  store = started();
  const value = newToken();
  await save({ credential: { value } });
  expect((await started().open())?.credential).toEqual({ value });
  kms.failing = "no_answer";
  await expect(started().open()).rejects.toMatchObject({ reason: "no_answer" });
});

test("an outcome is kept for the connection it was sent through, and a failure keeps when it last went", async () => {
  await save();
  const now = (await revision()) ?? 0;
  const sent = (await store.read())?.signals[0]?.lastSentAt;
  const failure = { reason: "credential_refused" as const, status: 401 };
  await store.recordOutcome({ revision: now, signal: "logs", failure });
  // Not one of the signals, and not this connection.
  await store.recordOutcome({ revision: now, signal: "metrics", failure });
  await store.recordOutcome({ revision: now - 1, signal: "traces", failure });

  const failed = await store.read();
  expect(failed?.signals[0]).toMatchObject({
    signal: "logs",
    lastSentAt: sent,
    failure,
  });
  expect(failed?.signals[1]?.failure).toBeNull();

  await store.recordOutcome({ revision: now, signal: "logs", failure: null });
  const again = (await store.read())?.signals[0];
  expect(again?.failure).toBeNull();
  expect(again?.lastSentAt?.getTime()).toBeGreaterThanOrEqual(
    sent?.getTime() ?? Number.POSITIVE_INFINITY,
  );
});

test("one process takes each turn of the metrics, the next goes on from what it told, and a late one is refused", async () => {
  await save();
  const now = (await revision()) ?? 0;
  const claims = await Promise.all(
    [0, 1, 2].map(() => store.claimMetricTurn(now, 60_000)),
  );
  const [first, ...others] = claims.filter((claim) => claim !== null);
  expect(others).toEqual([]);
  if (!first) throw new Error("nobody took the turn");
  expect(first.told).toBeNull();
  expect(await store.keepTold(first.turn, { total: 5 })).toBe(true);

  await db
    .update(monitoringMetricTurns)
    .set({ nextAt: sql`clock_timestamp() - interval '1 second'` });
  const second = await store.claimMetricTurn(now, 60_000);
  expect(second?.told).toEqual({ total: 5 });
  expect(await store.keepTold(first.turn, { total: 6 })).toBe(false);

  // Another connection was told nothing yet, and does not wait out the turn.
  await save({ ifRevision: now });
  expect(await store.claimMetricTurn(now, 60_000)).toBeNull();
  const third = await store.claimMetricTurn(now + 1, 60_000);
  expect(third?.told).toBeNull();
});

test("a sender's token names its service until it runs out, and is stored by hash alone", async () => {
  const token = await issueTelemetrySenderToken(db, "werft-slack", 60_000);
  expect(await telemetrySenderOf(db, token)).toBe("werft-slack");
  expect(await telemetrySenderOf(db, `${token}x`)).toBeNull();
  expect(
    JSON.stringify(await db.select().from(telemetrySenderTokens)),
  ).not.toContain(token);
  // Another process's new token takes no other away.
  await issueTelemetrySenderToken(db, "werft-reconciler", 60_000);
  expect(await telemetrySenderOf(db, token)).toBe("werft-slack");

  await db
    .update(telemetrySenderTokens)
    .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` });
  expect(await telemetrySenderOf(db, token)).toBeNull();
  await issueTelemetrySenderToken(db, "werft-scheduler", 60_000);
  expect(
    (await db.select().from(telemetrySenderTokens)).map((row) => row.service),
  ).toEqual(["werft-scheduler"]);
});

test("an engine's connection and the server's are apart, credential and all", async () => {
  const key = newKey();
  const server = createPostgresMonitoringStore(db, () => key);
  const engine = createPostgresMonitoringStore(
    db,
    () => key,
    "claude_agent_sdk",
  );
  const [serverValue, engineValue] = [newToken(), newToken()];
  const change = {
    signals: ["traces"] as const,
    ifRevision: null,
  };
  await server.save({
    ...change,
    target: target(),
    includeContent: false,
    credential: { value: serverValue },
    audit: audit(),
  });
  expect(await engine.read()).toBeNull();
  await engine.save({
    ...change,
    target: target("https://engine.example.invalid/otlp"),
    includeContent: true,
    credential: { value: engineValue },
    audit: audit(),
  });

  expect(await server.open()).toMatchObject({
    includeContent: false,
    credential: { value: serverValue },
  });
  expect(await engine.open()).toMatchObject({
    includeContent: true,
    credential: { value: engineValue },
  });
  expect(
    (await readMonitoringTargets(db)).map((one) =>
      "endpoint" in one ? one.endpoint : null,
    ),
  ).toEqual(
    expect.arrayContaining([
      "https://otlp.example.invalid/otlp",
      "https://engine.example.invalid/otlp",
    ]),
  );

  // At one revision and in one turn, so that only the source tells them apart.
  const failure = { reason: "credential_refused" as const, status: 401 };
  await server.recordOutcome({ revision: 1, signal: "traces", failure });
  const failures = async () =>
    [await server.read(), await engine.read()].map((one) => [
      one?.revision,
      one?.signals[0]?.failure?.reason,
    ]);
  expect(await failures()).toEqual([
    [1, "credential_refused"],
    [1, undefined],
  ]);
  for (const one of [server, engine])
    expect(await one.claimMetricTurn(1, 0)).toEqual({ turn: 1, told: null });
  await server.keepTold(1, { total: 5 });
  expect(await engine.claimMetricTurn(1, 0)).toEqual({ turn: 2, told: null });

  await engine.save({
    ...change,
    ifRevision: 1,
    target: target("https://engine.example.invalid/otlp"),
    includeContent: true,
    credential: "keep",
    audit: audit(),
  });
  expect(await failures()).toEqual([
    [1, "credential_refused"],
    [2, undefined],
  ]);

  await engine.disconnect(audit());
  expect(await engine.read()).toBeNull();
  expect(await server.open()).toMatchObject({
    credential: { value: serverValue },
  });
});

test("the server's own data is never set to carry words", async () => {
  await expect(save({ includeContent: true })).rejects.toThrow();
  expect(await store.read()).toBeNull();
});
