import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import {
  callerFor,
  PRICE_VERSION,
  parseSettingsDocument,
  SecretKey,
  type SettingsImportAdd,
  type SnapshotLookup,
  type TeamActor,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  attempts,
  conversationCalls,
  installationConfig,
  memberships,
  providerConnections,
  providerUsage,
  receipts,
  users,
  workspaces,
} from "../schema.ts";
import {
  carrySnapshotModelRates,
  createPostgresSettingsDocumentStore,
  MODEL_RATES_CARRIED_KEY,
} from "./settings-document.ts";

// Every part filled as the snapshot's reader fills it: both writes at the
// multiples the operator's rates fill from input (1.25x, 2.5x).
const flat = (input: number, output: number, cacheRead: number) => ({
  input,
  output,
  cacheRead,
  cacheWrite: input * 1.25,
  cacheWriteLong: input * 2.5,
});
const SNAPSHOT: Record<string, ReturnType<typeof flat>> = {
  "acme/flat-1": flat(2, 8, 0.2),
  "acme/flat-2": flat(3, 6, 0.3),
  "admin-set": flat(4, 4, 0.4),
  // Known by its name past the first `/` only.
  "deepseek-chat": flat(0.28, 0.42, 0.028),
};
// 5x its rates past 100K prompt tokens.
const lookup: SnapshotLookup = (model, promptTokens) =>
  model === "acme/tiered-1"
    ? promptTokens > 100_000
      ? flat(5, 20, 0.5)
      : flat(1, 4, 0.1)
    : SNAPSHOT[model];

const FLAT_1 = { input: "2", output: "8", cache_read: "0.2" };
const FLAT_2 = { input: "3", output: "6", cache_read: "0.3" };

let client: PGlite;
let db: Database;
let owner: TeamActor;
let key: SecretKey;

beforeEach(async () => {
  client = await migratedPGlite();
  // Releases, attempts and calls stand alone here: no foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  key = SecretKey.fromHex(randomBytes(32).toString("hex"), "test key");
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "acme", name: "acme" });
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "owner",
  });
  await db.insert(memberships).values({ workspaceId, userId, role: "admin" });
  owner = {
    principal: callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      randomUUID(),
    ),
    workspaceId,
    userId,
  };
});

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresSettingsDocumentStore(db, key);

/** A connection the console made, listing `models`. */
async function made(
  id: string,
  connection: {
    network: "private" | "public";
    billing?: "none";
    models: string[];
  },
): Promise<void> {
  const parsed = parseSettingsDocument({
    version: 1,
    connections: {
      [id]: {
        kind: "litellm",
        endpoint:
          connection.network === "private"
            ? "http://litellm:4000"
            : "https://litellm.example.invalid",
        auth: { kind: "api_key", stored: true },
        ...(connection.billing === undefined
          ? {}
          : { billing: connection.billing }),
      },
    },
    repositories: {},
  });
  const add: SettingsImportAdd = {
    kind: "connection",
    id,
    entry: parsed.connections[id] as never,
  };
  expect(
    await store().create(add, "example-value-1234", owner, {
      network: connection.network,
      acknowledgedPrivate: connection.network === "private",
    }),
  ).toMatchObject({ outcome: "done" });
  expect(
    await store().setConnectionModels(id, { models: connection.models }, owner),
  ).toMatchObject({ outcome: "done" });
}

/** A session's call the snapshot priced, asking for `asked` on the connection. */
async function sessionCall(
  connectionId: string | null,
  asked: string | null,
  answered: string,
): Promise<void> {
  const releaseId = connectionId === null ? null : `rel-${randomUUID()}`;
  if (releaseId !== null && connectionId !== null) {
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId: randomUUID(),
      versionId: randomUUID(),
      cardSha256: "card",
      connectionId,
      runtimeConfigSnapshot: {},
      effectiveTools: [],
      runtimeSpec: {},
      specSource: {},
      specSourceDigest: "source",
      specDigest: "spec",
    });
  }
  const attemptId = `att-${randomUUID()}`;
  await db.insert(attempts).values({
    id: attemptId,
    sessionId: randomUUID(),
    executionId: `exec-${attemptId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
    agentReleaseId: releaseId,
  });
  await db.insert(providerUsage).values({
    exchangeId: randomUUID(),
    sessionId: randomUUID(),
    attemptId,
    model: answered,
    requestModel: asked,
    inputTokens: 1,
    outputTokens: 1,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    estimated: false,
    costUsd: 0.000001,
    pricedBy: "litellm",
  });
}

/** A conversation's call the snapshot priced. */
async function conversationCall(
  connectionId: string,
  asked: string,
  answered: string,
): Promise<void> {
  await db.insert(conversationCalls).values({
    id: randomUUID() as never,
    workspaceId: owner.workspaceId,
    agentId: randomUUID(),
    tokenHash: randomBytes(32),
    rootKind: "user",
    requesterUserId: owner.userId,
    connectionId,
    path: "/v1/messages",
    model: asked,
    maxTokens: 1,
    maxRequestBytes: 1,
    state: "settled",
    exchangeId: randomUUID(),
    expiresAt: new Date("2030-01-01T00:00:00Z"),
    startedAt: new Date("2026-12-01T00:00:00Z"),
    endedAt: new Date("2026-12-01T00:00:01Z"),
    usage: { model: answered } as never,
    costUsd: 0.000001,
    tokens: 2,
    pricedBy: "litellm",
  });
}

const overridesOf = async (id: string) => {
  const [row] = await db
    .select({ overrides: providerConnections.billingOverrides })
    .from(providerConnections)
    .where(eq(providerConnections.id, id));
  return row?.overrides as unknown;
};

const carryReceipts = async () =>
  (
    await db
      .select({ result: receipts.result, actor: receipts.actor })
      .from(receipts)
      .where(
        sql`${receipts.operation} = 'set_connection_model_billing' AND ${receipts.result} ->> 'by' = 'price_snapshot_carry'`,
      )
      .orderBy(sql`${receipts.result} ->> 'connection_id'`)
  ).map((row) => row.result);

const carried = (rates: unknown) => ({
  billing: "per_token",
  rates,
  changed_by: null,
  changed_at: expect.any(String),
  carried_from: PRICE_VERSION,
});

describe("which connections and names the carry reaches", () => {
  test("a connection the judge runs on is left alone, though it lists a model the snapshot prices", async () => {
    await db.insert(providerConnections).values({
      id: "judge",
      definition: {
        kind: "openai_decisions",
        endpoint: "https://api.openai.com",
        auth: { kind: "api_key", stored: "connection:judge" },
      },
      credentialSource: "stored",
      origin: "import",
      models: ["acme/flat-1"],
    });
    expect(await carrySnapshotModelRates(db, lookup)).toEqual({
      outcome: "carried",
      connections: 0,
      models: 0,
      notCarried: 0,
      unlinked: 0,
    });
    expect(await overridesOf("judge")).toEqual({});
    expect(await carryReceipts()).toEqual([]);
  });

  test("a disabled connection's models are carried too", async () => {
    await made("off", { network: "private", models: ["acme/flat-1"] });
    await db
      .update(providerConnections)
      .set({ disabledAt: new Date("2026-12-01T00:00:00Z") })
      .where(eq(providerConnections.id, "off"));
    expect(await carrySnapshotModelRates(db, lookup)).toMatchObject({
      outcome: "carried",
      connections: 1,
      models: 1,
    });
    expect(await overridesOf("off")).toEqual({
      "acme/flat-1": carried(FLAT_1),
    });
  });

  test("a listed name the snapshot knows past its first slash is carried at that name's rates", async () => {
    await made("proxy", {
      network: "private",
      models: ["relay/deepseek-chat"],
    });
    expect(await carrySnapshotModelRates(db, lookup)).toMatchObject({
      outcome: "carried",
      connections: 1,
      models: 1,
    });
    expect(await overridesOf("proxy")).toEqual({
      "relay/deepseek-chat": carried({
        input: "0.28",
        output: "0.42",
        cache_read: "0.028",
      }),
    });
  });
});

describe("migrate carries the snapshot's rates into the operator's own", () => {
  beforeEach(async () => {
    await made("relay", {
      network: "private",
      models: [
        "acme/flat-1",
        "acme/tiered-1",
        "admin-set",
        "relay-alias",
        "conv-alias",
        "nothing-prices-it",
      ],
    });
    await made("free", {
      network: "private",
      billing: "none",
      models: ["acme/flat-1"],
    });
    await made("public", { network: "public", models: ["acme/flat-2"] });
    // The operator's own rates, set before migrate ran.
    expect(
      await store().setConnectionModelBilling(
        "relay",
        {
          model: "admin-set",
          billing: "per_token",
          rates: { input: "1", output: "1" } as never,
        },
        owner,
      ),
    ).toMatchObject({ outcome: "done" });
    await sessionCall("relay", "relay-alias", "acme/flat-2");
    await sessionCall("relay", "acme/flat-1", "acme/flat-1");
    // No release, so no connection; no asked-for name: neither is read.
    await sessionCall(null, "relay-alias", "acme/flat-1");
    await sessionCall("relay", null, "acme/flat-1");
    await conversationCall("relay", "conv-alias", "acme/flat-1");
  });

  test("each listed model the snapshot prices and each alias its calls asked for, per_token with no person and the snapshot named; the operator's own, a model priced by prompt length and a connection charging nothing as they were", async () => {
    expect(await carrySnapshotModelRates(db, lookup)).toEqual({
      outcome: "carried",
      connections: 2,
      models: 4,
      notCarried: 1,
      unlinked: 2,
    });
    expect(await overridesOf("relay")).toEqual({
      "admin-set": {
        billing: "per_token",
        rates: { input: "1", output: "1" },
        changed_by: owner.userId,
        changed_at: expect.any(String),
      },
      "acme/flat-1": carried(FLAT_1),
      "relay-alias": carried(FLAT_2),
      "conv-alias": carried(FLAT_1),
    });
    expect(await overridesOf("free")).toEqual({});
    expect(await overridesOf("public")).toEqual({
      "acme/flat-2": carried(FLAT_2),
    });
    expect(await carryReceipts()).toEqual([
      {
        connection_id: "public",
        billing: "per_token",
        rates: { "acme/flat-2": FLAT_2 },
        carried_from: PRICE_VERSION,
        by: "price_snapshot_carry",
      },
      {
        connection_id: "relay",
        billing: "per_token",
        rates: {
          "acme/flat-1": FLAT_1,
          "relay-alias": FLAT_2,
          "conv-alias": FLAT_1,
        },
        carried_from: PRICE_VERSION,
        by: "price_snapshot_carry",
      },
    ]);
  });

  test("a second run carries nothing more, and rates an admin took away stay away", async () => {
    await carrySnapshotModelRates(db, lookup);
    expect(
      await store().setConnectionModelBilling(
        "relay",
        { model: "acme/flat-1", billing: "per_token" },
        owner,
      ),
    ).toMatchObject({ outcome: "done" });
    const after = await overridesOf("relay");
    expect(after).not.toHaveProperty("acme/flat-1");

    expect(await carrySnapshotModelRates(db, lookup)).toEqual({
      outcome: "already_carried",
    });
    expect(await overridesOf("relay")).toEqual(after);
    expect(await carryReceipts()).toHaveLength(2);
    const marks = await db
      .select({ value: installationConfig.value })
      .from(installationConfig)
      .where(eq(installationConfig.key, MODEL_RATES_CARRIED_KEY));
    expect(marks).toEqual([
      { value: { connections: 2, models: 4, not_carried: 1 } },
    ]);
  });

  test("two run at once: one carries, the other finds it carried", async () => {
    const outcomes = await Promise.all([
      carrySnapshotModelRates(db, lookup),
      carrySnapshotModelRates(db, lookup),
    ]);
    expect(outcomes.map((one) => one.outcome).sort()).toEqual([
      "already_carried",
      "carried",
    ]);
    expect(await carryReceipts()).toHaveLength(2);
    expect(await overridesOf("public")).toEqual({
      "acme/flat-2": carried(FLAT_2),
    });
  });
});
