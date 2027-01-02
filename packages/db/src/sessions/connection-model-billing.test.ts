import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONNECTION_MODELS_MAX,
  MODEL_OF_FAMILY,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  admitsReservations,
  type BudgetChoice,
  callerFor,
  chargeSettledUsage,
  type ListChange,
  modelBillingOf,
  PRICE_VERSION,
  type ProviderUsage,
  parseSettingsDocument,
  SecretKey,
  type SettingsImportAdd,
  settingsDocumentOf,
  storedModelRates,
  type TeamActor,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresWorkerUnitOfWork,
  createProviderExchangeLedger,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  budgetReservations,
  memberships,
  providerConnections,
  providerExchanges,
  providerUsage,
  receipts,
  sessions,
  users,
  workspaces,
} from "../schema.ts";
import { exportedEntries } from "../testing/exported-entries.ts";
import { settleEndedAttemptExchanges } from "./ended-attempt-exchanges.ts";
import { createPostgresInstallationSettingsStore } from "./installation-settings.ts";
import { createPostgresSettingsDocumentStore } from "./settings-document.ts";

// Neither price table nor the LiteLLM snapshot names it.
const UNLISTED = "werft-test-model-nothing-prices";
const RELAY = "http://litellm:4000";

let client: PGlite;
let db: Database;
let owner: TeamActor;
let key: SecretKey;

beforeEach(async () => {
  client = await migratedPGlite();
  // Sessions and attempts stand alone here: no foreign keys or triggers.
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
  await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
  owner = {
    principal: callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "owner",
        scopes: [...scopesForRole("owner")],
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

const documents = () => createPostgresSettingsDocumentStore(db, key);

type SetBilling = Parameters<
  ReturnType<typeof documents>["setConnectionModelBilling"]
>;

/** The store, with a model's charge changed by one who just read it. */
const store = () => ({
  ...documents(),
  async setConnectionModelBilling(
    id: SetBilling[0],
    set: Omit<SetBilling[1], "seen">,
    actor: SetBilling[2],
  ) {
    const read = await readBilling(id, set.model);
    return documents().setConnectionModelBilling(
      id,
      { ...set, seen: { read } },
      actor,
    );
  },
});

/** One model's charge, as the settings screen reads it. */
async function readBilling(id: string, model: string) {
  const row = (await documents().listRows("connection")).find(
    (one) => one.id === id,
  );
  if (!row?.network) throw new Error(`no connection ${id}`);
  const { billing } = modelBillingOf(model, {
    billing: (row.entry as { billing?: "none" }).billing,
    billingOverrides: Object.fromEntries(
      Object.entries(row.billingOverrides ?? {}).map(([name, set]) => [
        name,
        set.billing,
      ]),
    ),
    rates: storedModelRates(row.billingOverrides),
    network: row.network,
  });
  return { billing, rates: row.billingOverrides?.[model]?.rates ?? null };
}

// Call U: a million input and a hundred thousand output tokens, $3 on
// claude-sonnet-5.
const callU = (model: string): ProviderUsage => ({
  model,
  inputTokens: 1_000_000,
  outputTokens: 100_000,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "global",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: false,
});

/** A connection the console made, listing `models`. */
async function made(
  id: string,
  connection: {
    endpoint: string;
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
        endpoint: connection.endpoint,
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
    await store().setConnectionModels(
      id,
      { add: connection.models, remove: [] },
      owner,
    ),
  ).toMatchObject({ outcome: "done" });
}

/** A session accepted on `connectionId`, `unmetered` as it was then. */
async function sessionOn(connectionId: string, unmetered: boolean) {
  const sessionId = randomUUID();
  const attemptId = `att-${randomUUID()}`;
  const digest = createHash("sha256").update(sessionId).digest("hex");
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: owner.workspaceId,
    workspaceId: owner.workspaceId,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    runtimeSpec: { connection: { id: connectionId } },
    specSource: {},
    specSourceDigest: digest,
    specDigest: digest,
    unmetered,
  });
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId: `exec-${attemptId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
  });
  return { sessionId, attemptId };
}

type Who = Awaited<ReturnType<typeof sessionOn>>;

const opened = async (who: Who, model: string) => {
  const exchangeId = randomUUID();
  const result = await createProviderExchangeLedger(db, {
    admits: async () => admitsReservations({ costUsd: 25, tokens: null }),
  }).open({ exchangeId, ...who, reserve: callU(model) });
  expect(result).toEqual({ outcome: "created" });
  return exchangeId;
};

/** The call's report, priced as the gateway prices it. */
async function reported(who: Who, exchangeId: string, model: string) {
  const usage = callU(model);
  const result = await createPostgresWorkerUnitOfWork(
    db,
  ).recordProviderUsageAtomic({
    exchangeId,
    ...who,
    usage,
    priceFor: (call) => chargeSettledUsage(usage, call),
    priceVersion: PRICE_VERSION,
  });
  const [row] = await db
    .select({ adminZeroed: providerUsage.adminZeroed })
    .from(providerUsage)
    .where(eq(providerUsage.exchangeId, exchangeId));
  return {
    costUsd: (result as { costUsd?: number }).costUsd,
    pricedBy: (result as { pricedBy?: string }).pricedBy,
    adminZeroed: row?.adminZeroed,
  };
}

const called = async (who: Who, model: string) =>
  reported(who, await opened(who, model), model);

const overrides = async (id: string) => {
  const [row] = await db
    .select({ overrides: providerConnections.billingOverrides })
    .from(providerConnections)
    .where(eq(providerConnections.id, id));
  return row?.overrides as unknown;
};

const receiptsOf = async (operation: string) =>
  (
    await db
      .select({ result: receipts.result, actor: receipts.actor })
      .from(receipts)
      .where(eq(receipts.operation, operation))
      .orderBy(receipts.createdAt)
  ).map((row) => ({
    result: row.result,
    by: (row.actor as { actor_user_id?: string } | null)?.actor_user_id,
  }));

const ZEROED = { costUsd: 0, pricedBy: "unmetered", adminZeroed: true };
const CHARGED = { costUsd: 3, pricedBy: "table", adminZeroed: false };

describe("an operator sets one model of a connection to cost nothing (T5, T6b)", () => {
  test("it is kept with who and when, warned of, written in a receipt with the charge it replaced, and the next call costs nothing", async () => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models: ["claude-sonnet-5"],
    });
    const who = await sessionOn("lite-internal", false);
    expect(await called(who, "claude-sonnet-5")).toEqual(CHARGED);

    expect(
      await store().setConnectionModelBilling(
        "lite-internal",
        { model: "claude-sonnet-5", billing: "none" },
        owner,
      ),
    ).toEqual({
      outcome: "done",
      receiptId: expect.any(String),
      zeroedModels: ["claude-sonnet-5"],
    });
    expect(await overrides("lite-internal")).toEqual({
      "claude-sonnet-5": {
        billing: "none",
        changed_by: owner.userId,
        changed_at: expect.any(String),
      },
    });
    expect(await receiptsOf("set_connection_model_billing")).toEqual([
      {
        result: {
          connection_id: "lite-internal",
          model: "claude-sonnet-5",
          billing: "none",
          previous: "per_token",
          warning: "paid_model_zeroed",
          zeroed_models: ["claude-sonnet-5"],
        },
        by: owner.userId,
      },
    ]);
    expect(await called(who, "claude-sonnet-5")).toEqual(ZEROED);

    // Back to per_token, which is kept though the definition says it too.
    expect(
      await store().setConnectionModelBilling(
        "lite-internal",
        { model: "claude-sonnet-5", billing: "per_token" },
        owner,
      ),
    ).toEqual({
      outcome: "done",
      receiptId: expect.any(String),
      zeroedModels: [],
    });
    expect(await overrides("lite-internal")).toEqual({
      "claude-sonnet-5": {
        billing: "per_token",
        changed_by: owner.userId,
        changed_at: expect.any(String),
      },
    });
    expect((await receiptsOf("set_connection_model_billing"))[1]).toEqual({
      result: {
        connection_id: "lite-internal",
        model: "claude-sonnet-5",
        billing: "per_token",
        previous: "none",
      },
      by: owner.userId,
    });
    expect(await called(who, "claude-sonnet-5")).toEqual(CHARGED);
  });

  test("a call open when the setting changes settles as it opened; the next call takes the new one", async () => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models: ["claude-sonnet-5"],
    });
    const who = await sessionOn("lite-internal", false);
    const open = await opened(who, "claude-sonnet-5");
    await store().setConnectionModelBilling(
      "lite-internal",
      { model: "claude-sonnet-5", billing: "none" },
      owner,
    );
    expect(await reported(who, open, "claude-sonnet-5")).toEqual(CHARGED);
    expect(await called(who, "claude-sonnet-5")).toEqual(ZEROED);
  });

  test("a model the connection does not list takes no setting", async () => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models: ["claude-sonnet-5"],
    });
    expect(
      await store().setConnectionModelBilling(
        "lite-internal",
        { model: "claude-opus-5", billing: "none" },
        owner,
      ),
    ).toEqual({ outcome: "conflict", reason: "model_not_listed" });
    expect(await overrides("lite-internal")).toEqual({});
    expect(await receiptsOf("set_connection_model_billing")).toEqual([]);
  });
});

describe("each open call is held by the word its own model opened under", () => {
  const ledgerUnder = (limitUsd: number) =>
    createProviderExchangeLedger(db, {
      admits: async () =>
        admitsReservations({ costUsd: limitUsd, tokens: null }),
    });
  const zeroSonnet = async (models: string[]) => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models,
    });
    await store().setConnectionModelBilling(
      "lite-internal",
      { model: "claude-sonnet-5", billing: "none" },
      owner,
    );
  };

  test("a budgeted call of a model set to none holds its reservation as free, and the same open again is that open", async () => {
    await zeroSonnet(["claude-sonnet-5"]);
    const who = await sessionOn("lite-internal", false);
    const budget: BudgetChoice = {
      rootKind: "user",
      owner: { kind: "user", userId: owner.userId },
    };
    const exchangeId = randomUUID();
    const open = () =>
      ledgerUnder(25).open({
        exchangeId,
        ...who,
        reserve: callU("claude-sonnet-5"),
        budget,
      });
    expect(await open()).toEqual({ outcome: "created" });
    const [held] = await db
      .select({ unmetered: budgetReservations.unmetered })
      .from(budgetReservations)
      .where(eq(budgetReservations.callId, exchangeId));
    expect(held?.unmetered).toBe(true);
    expect(await open()).toEqual({ outcome: "open" });
  });

  test("an open call of a model set to none counts nothing toward the session's limit when a priced call opens", async () => {
    await zeroSonnet(["claude-sonnet-5", "claude-sonnet-5-5"]);
    const who = await sessionOn("lite-internal", false);
    for (const model of ["claude-sonnet-5", "claude-sonnet-5-5"]) {
      expect(
        await ledgerUnder(7).open({
          exchangeId: randomUUID(),
          ...who,
          reserve: callU(model),
        }),
      ).toEqual({ outcome: "created" });
    }
  });

  test("an open call an older API wrote with no word counts as the session was accepted, not as the new call's model", async () => {
    await zeroSonnet(["claude-sonnet-5"]);
    const who = await sessionOn("lite-internal", false);
    await db.insert(providerExchanges).values({
      exchangeId: randomUUID(),
      ...who,
      reserve: callU("claude-sonnet-5"),
      leaseExpiresAt: new Date(Date.now() + 300_000),
    });
    expect(
      await ledgerUnder(4).open({
        exchangeId: randomUUID(),
        ...who,
        reserve: callU("claude-sonnet-5"),
      }),
    ).toEqual({
      outcome: "budget_exceeded",
      by: "session",
      limit: "spend",
      accountId: null,
      owner: null,
    });
  });
});

describe("a connection made billing: none is read as the operator's own word", () => {
  test("its priced model costs nothing as carried, until the operator sets it to per_token, whatever the session was accepted as", async () => {
    await made("lite-old", {
      endpoint: RELAY,
      network: "private",
      billing: "none",
      models: ["claude-sonnet-5"],
    });
    const who = await sessionOn("lite-old", true);
    expect(await called(who, "claude-sonnet-5")).toEqual(ZEROED);
    expect(
      await store().setConnectionModelBilling(
        "lite-old",
        { model: "claude-sonnet-5", billing: "per_token" },
        owner,
      ),
    ).toMatchObject({ outcome: "done", zeroedModels: [] });
    expect(await overrides("lite-old")).toEqual({
      "claude-sonnet-5": {
        billing: "per_token",
        changed_by: owner.userId,
        changed_at: expect.any(String),
      },
    });
    expect(await called(who, "claude-sonnet-5")).toEqual(CHARGED);
    const [held] = await db
      .select({ unmetered: sessions.unmetered })
      .from(sessions)
      .where(eq(sessions.id, who.sessionId));
    // What the session shows and pauses on stays as it was accepted.
    expect(held?.unmetered).toBe(true);
  });
});

describe("a model is charged as it is set under the name its calls reach it by", () => {
  const OPUS = MODEL_OF_FAMILY.opus as string;
  const LONG = `${OPUS}[1m]`;
  const PAID = {
    costUsd: expect.any(Number),
    pricedBy: "table",
    adminZeroed: false,
  };
  const chargeOf = async (who: Who) => {
    const charge = await called(who, OPUS);
    expect((charge.costUsd ?? 0) > 0).toBe(!charge.adminZeroed);
    return charge;
  };

  /** Keeps `names` as set to `billing` on the connection's row. */
  const keptUnder = (
    id: string,
    names: readonly string[],
    billing: "none" | "per_token",
  ) =>
    db
      .update(providerConnections)
      .set({
        billingOverrides: Object.fromEntries(
          names.map((name) => [
            name,
            {
              billing,
              changed_by: owner.userId,
              changed_at: "2026-12-15T10:00:00Z",
            },
          ]),
        ) as never,
      })
      .where(eq(providerConnections.id, id));

  test.each([
    ["per token", undefined, "none", PAID],
    ["nothing", "none", "per_token", ZEROED],
  ] as const)(
    "on a connection charged %s, another value kept under a family's name or one ending in [1m] changes no call, and is in no export",
    async (_, billing, kept, charge) => {
      await made("lite", {
        endpoint: RELAY,
        network: "private",
        ...(billing === undefined ? {} : { billing }),
        models: ["opus", LONG, OPUS],
      });
      const who = await sessionOn("lite", false);
      await keptUnder("lite", ["opus", LONG], kept);
      expect(await chargeOf(who)).toEqual(charge);
      expect((await exportedEntries(db)).entries).not.toHaveProperty(
        "connection_model_billing",
      );
    },
  );

  test.each([
    ["the family's name", ["opus"]],
    ["the name ending in [1m]", [LONG]],
    ["every name", ["opus", LONG, OPUS]],
  ] as const)(
    "with %s listed, each charge set for the model holds for its next call and through an export, one the connection says already too",
    async (_, models) => {
      for (const billing of [undefined, "none"] as const) {
        const id = `lite-${billing ?? "charged"}`;
        await made(id, {
          endpoint: RELAY,
          network: "private",
          ...(billing === undefined ? {} : { billing }),
          models: [...models],
        });
        const who = await sessionOn(id, false);
        await keptUnder(id, ["opus", LONG], "none");
        for (const set of ["per_token", "none", "none", "per_token"] as const) {
          expect(
            await store().setConnectionModelBilling(
              id,
              { model: OPUS, billing: set },
              owner,
            ),
          ).toMatchObject({
            outcome: "done",
            zeroedModels: set === "none" ? [OPUS] : [],
          });
          expect((await readBilling(id, OPUS)).billing).toBe(set);
          expect(await chargeOf(who)).toEqual(set === "none" ? ZEROED : PAID);
          const { entries, last4 } = await exportedEntries(db);
          expect(entries.connection_model_billing?.[id]).toEqual({
            [OPUS]: set,
          });
          expect(
            parseSettingsDocument(settingsDocumentOf(entries, last4))
              .connection_model_billing?.[id],
          ).toEqual({ [OPUS]: set });
        }
      }
    },
  );
});

describe("no write makes a priced model cost nothing without the warning and a receipt naming it", () => {
  const importOne = (entry: Record<string, unknown>) =>
    store().importEntries(
      parseSettingsDocument({
        version: 1,
        connections: { imported: entry },
        repositories: {},
      }),
      { dryRun: false, actor: owner },
    );
  const importReceipt = async () =>
    (await receiptsOf("import_connection"))[0]?.result as Record<
      string,
      unknown
    >;

  test("a model's own setting", async () => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models: ["claude-sonnet-5"],
    });
    expect(
      await store().setConnectionModelBilling(
        "lite-internal",
        { model: "claude-sonnet-5", billing: "none" },
        owner,
      ),
    ).toMatchObject({ zeroedModels: ["claude-sonnet-5"] });
    expect(
      (await receiptsOf("set_connection_model_billing"))[0]?.result,
    ).toMatchObject({ zeroed_models: ["claude-sonnet-5"] });
  });

  test("a priced model listed on a connection made billing: none", async () => {
    await made("lite-old", {
      endpoint: RELAY,
      network: "private",
      billing: "none",
      models: [UNLISTED],
    });
    expect(
      await store().setConnectionModels(
        "lite-old",
        { add: ["claude-sonnet-5"], remove: [] },
        owner,
      ),
    ).toMatchObject({ outcome: "done", zeroedModels: ["claude-sonnet-5"] });
    expect((await receiptsOf("set_connection_models")).at(-1)?.result).toEqual({
      connection_id: "lite-old",
      added: ["claude-sonnet-5"],
      removed: [],
      zeroed_models: ["claude-sonnet-5"],
    });
  });

  test("two people's changes of one connection's models both stay", async () => {
    await made("lite-two", {
      endpoint: RELAY,
      network: "private",
      models: ["model-a", "model-b"],
    });
    const send = (change: ListChange) =>
      store().setConnectionModels("lite-two", change, owner);
    const listed = async () =>
      (await store().listRows("connection")).find(
        (row) => row.id === "lite-two",
      )?.models;
    expect(await send({ add: ["model-c"], remove: [] })).toMatchObject({
      outcome: "done",
    });
    expect(await send({ add: [], remove: ["model-a"] })).toMatchObject({
      outcome: "done",
    });
    expect(await listed()).toEqual(["model-b", "model-c"]);
    // A whole list says what it wants, not what it saw.
    expect(await send({ whole: ["model-a", "model-b"] })).toEqual({
      outcome: "conflict",
      reason: "list_changed",
    });
    expect(await send({ whole: ["model-c", "model-b"] })).toMatchObject({
      outcome: "done",
    });
    expect(await listed()).toEqual(["model-b", "model-c"]);
  });

  test("a connection's models stay within the most it lists", async () => {
    await made("lite-full", {
      endpoint: RELAY,
      network: "private",
      models: Array.from(
        { length: CONNECTION_MODELS_MAX },
        (_, index) => `model-${index}`,
      ),
    });
    const send = (change: ListChange) =>
      store().setConnectionModels("lite-full", change, owner);
    expect(await send({ add: ["one-more"], remove: [] })).toEqual({
      outcome: "conflict",
      reason: "too_many_models",
    });
    expect(
      await send({ add: ["one-more"], remove: ["model-0"] }),
    ).toMatchObject({ outcome: "done" });
  });

  test("an imported connection made billing: none that lists a priced model", async () => {
    expect(
      await importOne({
        kind: "litellm",
        endpoint: RELAY,
        auth: { kind: "api_key", stored: true },
        billing: "none",
        models: ["claude-sonnet-5", UNLISTED],
      }),
    ).toMatchObject({ outcome: "applied" });
    expect(await importReceipt()).toMatchObject({
      connection_id: "imported",
      billing: "none",
      zeroed_models: ["claude-sonnet-5"],
    });
  });

  test("an imported connection whose model_billing sets a priced model to none", async () => {
    expect(
      await importOne({
        kind: "litellm",
        endpoint: RELAY,
        auth: { kind: "api_key", stored: true },
        models: ["claude-sonnet-5"],
        model_billing: { "claude-sonnet-5": "none" },
      }),
    ).toMatchObject({ outcome: "applied" });
    expect(await importReceipt()).toMatchObject({
      connection_id: "imported",
      model_billing: { "claude-sonnet-5": "none" },
      zeroed_models: ["claude-sonnet-5"],
    });
    expect(await overrides("imported")).toEqual({
      "claude-sonnet-5": {
        billing: "none",
        changed_by: owner.userId,
        changed_at: expect.any(String),
      },
    });
  });

  test("a model no price data name is set to none as before, with no warning", async () => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models: [UNLISTED],
    });
    expect(
      await store().setConnectionModelBilling(
        "lite-internal",
        { model: UNLISTED, billing: "none" },
        owner,
      ),
    ).toEqual({
      outcome: "done",
      receiptId: expect.any(String),
      zeroedModels: [],
    });
    expect(
      await importOne({
        kind: "litellm",
        endpoint: RELAY,
        auth: { kind: "api_key", stored: true },
        billing: "none",
        models: [UNLISTED],
      }),
    ).toMatchObject({ outcome: "applied" });
    const receipt = await importReceipt();
    expect(receipt).toMatchObject({ billing: "none" });
    expect(receipt).not.toHaveProperty("zeroed_models");
  });

  test("a model only the operator's rates priced, set to none", async () => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models: [UNLISTED],
    });
    await store().setConnectionModelBilling(
      "lite-internal",
      {
        model: UNLISTED,
        billing: "per_token",
        rates: { input: "1.5", output: "6" } as never,
      },
      owner,
    );
    expect(
      await store().setConnectionModelBilling(
        "lite-internal",
        { model: UNLISTED, billing: "none" },
        owner,
      ),
    ).toMatchObject({ outcome: "done", zeroedModels: [UNLISTED] });
    expect(
      (await receiptsOf("set_connection_model_billing")).at(-1)?.result,
    ).toMatchObject({ zeroed_models: [UNLISTED] });
  });
});

describe("an operator's own rates for a model no price table names", () => {
  const RATES = { input: "1.5", output: "6", cache_read: "0.15" } as never;

  test("are kept on the model with who and when and written in the receipt; a write without rates drops them, and its receipt keeps what it dropped", async () => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models: [UNLISTED],
    });
    expect(
      await store().setConnectionModelBilling(
        "lite-internal",
        { model: UNLISTED, billing: "per_token", rates: RATES },
        owner,
      ),
    ).toEqual({
      outcome: "done",
      receiptId: expect.any(String),
      zeroedModels: [],
    });
    expect(await overrides("lite-internal")).toEqual({
      [UNLISTED]: {
        billing: "per_token",
        rates: { input: "1.5", output: "6", cache_read: "0.15" },
        changed_by: owner.userId,
        changed_at: expect.any(String),
      },
    });
    const listed = await store().listRows("connection");
    expect(
      listed.find((row) => row.id === "lite-internal")?.billingOverrides,
    ).toMatchObject({
      [UNLISTED]: { rates: { input: "1.5", output: "6", cache_read: "0.15" } },
    });

    await store().setConnectionModelBilling(
      "lite-internal",
      { model: UNLISTED, billing: "per_token" },
      owner,
    );
    expect(await overrides("lite-internal")).toEqual({
      [UNLISTED]: {
        billing: "per_token",
        changed_by: owner.userId,
        changed_at: expect.any(String),
      },
    });
    expect(await receiptsOf("set_connection_model_billing")).toEqual([
      {
        result: {
          connection_id: "lite-internal",
          model: UNLISTED,
          billing: "per_token",
          rates: { input: "1.5", output: "6", cache_read: "0.15" },
          previous: "none",
        },
        by: owner.userId,
      },
      {
        result: {
          connection_id: "lite-internal",
          model: UNLISTED,
          billing: "per_token",
          // Charged by the rates it drops, not as a model nothing prices.
          previous: "per_token",
          previous_rates: { input: "1.5", output: "6", cache_read: "0.15" },
        },
        by: owner.userId,
      },
    ]);
  });

  test("an export names them under model_rates and not model_billing, and importing it on a new connection keeps them", async () => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models: [UNLISTED, "claude-sonnet-5"],
    });
    await store().setConnectionModelBilling(
      "lite-internal",
      { model: UNLISTED, billing: "per_token", rates: RATES },
      owner,
    );
    await store().setConnectionModelBilling(
      "lite-internal",
      { model: "claude-sonnet-5", billing: "none" },
      owner,
    );
    const exported = await exportedEntries(db);
    const document = settingsDocumentOf(exported.entries, exported.last4);
    const connection = document.connections["lite-internal"] as Record<
      string,
      unknown
    >;
    expect({
      model_billing: connection.model_billing,
      model_rates: connection.model_rates,
    }).toEqual({
      model_billing: { "claude-sonnet-5": "none" },
      model_rates: {
        [UNLISTED]: { input: "1.5", output: "6", cache_read: "0.15" },
      },
    });

    // The same document on another id stands for a new installation's import.
    const result = await store().importEntries(
      parseSettingsDocument({
        ...document,
        connections: { "lite-copy": connection },
      }),
      { dryRun: false, actor: owner },
    );
    expect(result).toMatchObject({ outcome: "applied", conflicts: [] });
    expect(await overrides("lite-copy")).toEqual({
      "claude-sonnet-5": {
        billing: "none",
        changed_by: owner.userId,
        changed_at: expect.any(String),
      },
      [UNLISTED]: {
        billing: "per_token",
        rates: { input: "1.5", output: "6", cache_read: "0.15" },
        changed_by: owner.userId,
        changed_at: expect.any(String),
      },
    });
    expect((await receiptsOf("import_connection"))[0]?.result).toMatchObject({
      connection_id: "lite-copy",
      model_billing: { "claude-sonnet-5": "none" },
      model_rates: {
        [UNLISTED]: { input: "1.5", output: "6", cache_read: "0.15" },
      },
    });
  });

  test("the exported document imported again as it is changes nothing", async () => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models: [UNLISTED],
    });
    await store().setConnectionModelBilling(
      "lite-internal",
      { model: UNLISTED, billing: "per_token", rates: RATES },
      owner,
    );
    const before = await overrides("lite-internal");
    const exported = await exportedEntries(db);
    const result = await store().importEntries(
      parseSettingsDocument(
        settingsDocumentOf(exported.entries, exported.last4),
      ),
      { dryRun: false, actor: owner },
    );
    expect(result).toMatchObject({
      outcome: "applied",
      add: [],
      conflicts: [],
      unchanged: ["connection:lite-internal"],
    });
    expect(await overrides("lite-internal")).toEqual(before);
    expect(await receiptsOf("import_connection")).toEqual([]);
  });

  test("a model a document names in both model_billing (per_token) and model_rates keeps its rates", async () => {
    const parsed = parseSettingsDocument({
      version: 1,
      connections: {
        "lite-both": {
          kind: "litellm",
          endpoint: RELAY,
          auth: { kind: "api_key", stored: true },
          billing: "none",
          models: [UNLISTED],
          model_billing: { [UNLISTED]: "per_token" },
          model_rates: {
            [UNLISTED]: { input: "1.5", output: "6", cache_read: "0.15" },
          },
        },
      },
      repositories: {},
    });
    expect(
      await store().importEntries(parsed, { dryRun: false, actor: owner }),
    ).toMatchObject({ outcome: "applied", conflicts: [] });
    expect(await overrides("lite-both")).toEqual({
      [UNLISTED]: {
        billing: "per_token",
        rates: { input: "1.5", output: "6", cache_read: "0.15" },
        changed_by: owner.userId,
        changed_at: expect.any(String),
      },
    });
  });

  test("importing an older document with no model_rates leaves the connection's rates as they are", async () => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models: [UNLISTED],
    });
    await store().setConnectionModelBilling(
      "lite-internal",
      { model: UNLISTED, billing: "per_token", rates: RATES },
      owner,
    );
    const before = await overrides("lite-internal");
    const exported = await exportedEntries(db);
    const document = settingsDocumentOf(exported.entries, exported.last4);
    const { model_rates: _dropped, ...older } = document.connections[
      "lite-internal"
    ] as Record<string, unknown>;
    const result = await store().importEntries(
      parseSettingsDocument({
        ...document,
        connections: { "lite-internal": older },
      }),
      { dryRun: false, actor: owner },
    );
    expect(result).toMatchObject({
      outcome: "applied",
      add: [],
      conflicts: [],
      unchanged: ["connection:lite-internal"],
    });
    expect(await overrides("lite-internal")).toEqual(before);
    expect(before).toMatchObject({
      [UNLISTED]: { rates: { input: "1.5", output: "6", cache_read: "0.15" } },
    });
  });
});

test("a charge put in the place of another than its sender read is refused and changes nothing", async () => {
  await made("lite-internal", {
    endpoint: RELAY,
    network: "private",
    models: [UNLISTED],
  });
  const rates = (input: string) => ({ input, output: "6" }) as never;
  const set = (
    input: string,
    read: SetBilling[1]["seen"]["read"] = undefined,
  ) =>
    documents().setConnectionModelBilling(
      "lite-internal",
      {
        model: UNLISTED,
        billing: "per_token",
        rates: rates(input),
        seen: { read },
      },
      owner,
    );
  const began = await readBilling("lite-internal", UNLISTED);
  await set("1", began);
  const stored = await overrides("lite-internal");
  for (const refused of [
    () => set("2", began),
    () => set("2"),
    // The rates alone differ, then the charge alone.
    () => set("2", { billing: "per_token", rates: rates("9") }),
    () => set("2", { billing: "none", rates: rates("1") }),
  ])
    await expect(refused()).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "settings_changed" },
    });
  expect(await overrides("lite-internal")).toEqual(stored);

  // The same charge needs no word of what was read.
  expect(await set("1")).toMatchObject({ outcome: "done" });
  expect(
    await set("2", { billing: "per_token", rates: rates("1") }),
  ).toMatchObject({ outcome: "done" });
  expect(await readBilling("lite-internal", UNLISTED)).toEqual({
    billing: "per_token",
    rates: rates("2"),
  });
});

describe("a call of a model the operator gave rates", () => {
  // On callU: $0.50 in and $2 out per million make $0.70.
  const RATES = { input: "0.5", output: "2" } as never;
  const rated = async (id: string, network: "private" | "public") => {
    await made(id, {
      endpoint: network === "private" ? RELAY : "https://llm.example.com",
      network,
      models: [UNLISTED],
    });
    expect(
      await store().setConnectionModelBilling(
        id,
        { model: UNLISTED, billing: "per_token", rates: RATES },
        owner,
      ),
    ).toMatchObject({ outcome: "done" });
    const set = (await overrides(id)) as Record<string, { changed_at: string }>;
    return `admin@${set[UNLISTED]?.changed_at}`;
  };
  const versions = async (exchangeId: string) => {
    const [row] = await db
      .select({
        pricedBy: providerUsage.pricedBy,
        priceVersion: providerUsage.priceVersion,
      })
      .from(providerUsage)
      .where(eq(providerUsage.exchangeId, exchangeId));
    return row;
  };

  test("on a public endpoint opens, reserves and settles at the rates, recording them and when they were set", async () => {
    await made("lite-public", {
      endpoint: "https://llm.example.com",
      network: "public",
      models: [UNLISTED],
    });
    const before = await sessionOn("lite-public", false);
    expect(
      await createProviderExchangeLedger(db, {
        admits: async () => admitsReservations({ costUsd: 25, tokens: null }),
      }).open({
        exchangeId: randomUUID(),
        ...before,
        reserve: callU(UNLISTED),
      }),
    ).toMatchObject({
      outcome: "budget_exceeded",
      limit: "unknown_price_tokens",
    });

    const version = await rated("lite-rated", "public");
    expect(version).toMatch(/^admin@\d{4}-\d{2}-\d{2}T/);
    const who = await sessionOn("lite-rated", false);
    const exchangeId = await opened(who, UNLISTED);
    const [open] = await db
      .select({
        pricedBy: providerExchanges.pricedBy,
        priceVersion: providerExchanges.priceVersion,
      })
      .from(providerExchanges)
      .where(eq(providerExchanges.exchangeId, exchangeId));
    expect(open).toEqual({ pricedBy: "admin", priceVersion: version });
    expect(await reported(who, exchangeId, UNLISTED)).toEqual({
      costUsd: 0.7,
      pricedBy: "admin",
      adminZeroed: false,
    });
    expect(await versions(exchangeId)).toEqual({
      pricedBy: "admin",
      priceVersion: version,
    });
  });

  test("an answer naming a model the table prices dearer settles at the table and records the table", async () => {
    await rated("lite-rated", "public");
    const who = await sessionOn("lite-rated", false);
    const exchangeId = await opened(who, UNLISTED);
    expect(await reported(who, exchangeId, "claude-sonnet-5")).toEqual(CHARGED);
    expect(await versions(exchangeId)).toEqual({
      pricedBy: "table",
      priceVersion: PRICE_VERSION,
    });
  });

  test("an open on a budget account holds the reserve the rates price there, $1.25 + $0.20, and the same open again replays it", async () => {
    await rated("lite-rated", "public");
    const who = await sessionOn("lite-rated", false);
    const ledger = createProviderExchangeLedger(db, {
      admits: async () => admitsReservations({ costUsd: 25, tokens: null }),
    });
    const budget: BudgetChoice = {
      rootKind: "user",
      owner: { kind: "user", userId: owner.userId },
    };
    const open = {
      exchangeId: randomUUID(),
      ...who,
      reserve: callU(UNLISTED),
      budget,
    };
    expect(await ledger.open(open)).toEqual({ outcome: "created" });
    const held = async () =>
      db
        .select({ costUsd: budgetReservations.costUsd })
        .from(budgetReservations)
        .where(eq(budgetReservations.callId, open.exchangeId));
    expect(await held()).toEqual([{ costUsd: 1.45 }]);
    expect(await ledger.open(open)).toEqual({ outcome: "open" });
    expect(await held()).toEqual([{ costUsd: 1.45 }]);
  });

  test("a dry run of an ended attempt's call prices it at the rates, not as a model nothing prices", async () => {
    await rated("lite-rated", "public");
    const who = await sessionOn("lite-rated", false);
    const exchangeId = await opened(who, UNLISTED);
    await db
      .update(attempts)
      .set({ state: "exited" })
      .where(eq(attempts.id, who.attemptId));
    await db
      .update(providerExchanges)
      .set({ leaseExpiresAt: new Date("2000-01-01T00:00:00Z") })
      .where(eq(providerExchanges.exchangeId, exchangeId));
    // A quarter of the reserve's million input tokens at $0.50, no output.
    expect(
      await settleEndedAttemptExchanges(db, { limit: 10, dryRun: true }),
    ).toEqual([
      {
        exchangeId,
        ...who,
        usage: {
          ...callU(UNLISTED),
          inputTokens: 250_000,
          outputTokens: 0,
          estimated: true,
        },
        costUsd: 0.125,
        pricedBy: "admin",
      },
    ]);
  });

  test("the settings a catalog is built from carry the rates as numbers, with when they were set", async () => {
    const version = await rated("lite-rated", "public");
    const settings = await createPostgresInstallationSettingsStore(
      db,
      null,
    ).read();
    expect(
      settings.connections.find(({ id }) => id === "lite-rated")?.modelRates,
    ).toEqual({
      [UNLISTED]: {
        input: 0.5,
        output: 2,
        setAt: version.slice("admin@".length),
      },
    });
  });

  test("inside the operator's network a model nothing priced settled at nothing, and with rates settles at them", async () => {
    await made("lite-internal", {
      endpoint: RELAY,
      network: "private",
      models: [UNLISTED],
    });
    const who = await sessionOn("lite-internal", false);
    expect(await called(who, UNLISTED)).toEqual({
      costUsd: 0,
      pricedBy: "unmetered",
      adminZeroed: false,
    });
    await store().setConnectionModelBilling(
      "lite-internal",
      { model: UNLISTED, billing: "per_token", rates: RATES },
      owner,
    );
    expect(await called(who, UNLISTED)).toEqual({
      costUsd: 0.7,
      pricedBy: "admin",
      adminZeroed: false,
    });
  });
});

test("an export names a model's setting and an import of it reads back the same", async () => {
  await made("lite-internal", {
    endpoint: RELAY,
    network: "private",
    models: ["claude-sonnet-5", "claude-opus-5"],
  });
  const rates = { input: "0.5", output: "2" };
  await store().setConnectionModelBilling(
    "lite-internal",
    { model: "claude-sonnet-5", billing: "none", rates: rates as never },
    owner,
  );
  const { entries } = await exportedEntries(db);
  // Its rates alone would read back as per_token.
  expect(entries.connection_model_billing).toEqual({
    "lite-internal": { "claude-sonnet-5": "none" },
  });
  expect(entries.connection_model_rates).toMatchObject({
    "lite-internal": { "claude-sonnet-5": rates },
  });
  // A setting of a model taken off the list stays on the row, unexported.
  await store().setConnectionModels(
    "lite-internal",
    { add: ["claude-opus-5"], remove: ["claude-sonnet-5"] },
    owner,
  );
  expect((await exportedEntries(db)).entries).not.toHaveProperty(
    "connection_model_billing",
  );
  expect(
    Object.keys((await overrides("lite-internal")) as Record<string, unknown>),
  ).toEqual(["claude-sonnet-5"]);
  const listed = await store().listRows("connection");
  expect(
    listed.find((row) => row.id === "lite-internal")?.billingOverrides,
  ).toMatchObject({ "claude-sonnet-5": { billing: "none" } });
  expect(
    await db
      .select({ id: providerConnections.id })
      .from(providerConnections)
      .where(and(eq(providerConnections.id, "lite-internal"))),
  ).toHaveLength(1);
});
