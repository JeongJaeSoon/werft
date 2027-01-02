import { describe, expect, test } from "bun:test";
import {
  listSettingsConnectionsResponseSchema,
  MODEL_OF_FAMILY,
  type Principal,
  type SetConnectionModelBillingRequest,
  scopesForRole,
  settingsModelBillingSchema,
  type UserId,
} from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { SessionServiceError } from "../access-control/index.ts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { PRICE_VERSION } from "../limits/index.ts";
import type {
  SettingsConsoleResult,
  SettingsDocumentStore,
  SettingsRow,
} from "./ports/settings-document-store.ts";
import { createSettingsConsoleService } from "./settings-console-service.ts";

const WORKSPACE = crypto.randomUUID();
const ADMIN = crypto.randomUUID();
const MEMBER = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
// Neither price table nor the LiteLLM snapshot names it.
const UNLISTED = "werft-test-model-nothing-prices";
const AT = new Date("2026-11-04T03:00:00.000Z");

const caller = (id: string, role: "owner" | "member"): Caller =>
  callerFor(userPrincipal(id, WORKSPACE, role), { kind: "web" }, ADMIN);
const admin = caller(ADMIN, "owner");

const row = (
  id: string,
  over: Partial<SettingsRow> & { entry?: Record<string, unknown> },
): SettingsRow => ({
  id,
  origin: "console",
  last4: "wxyz",
  createdAt: AT,
  disabledAt: null,
  ...over,
  entry: {
    kind: "litellm",
    endpoint: "http://litellm:4000",
    auth: { kind: "api_key", stored: `connection:${id}` },
    ...over.entry,
  },
});

const RELAY = row("relay", {
  network: "private",
  models: ["claude-sonnet-5", UNLISTED],
});
const PUBLIC = row("public-relay", {
  network: "public",
  entry: { endpoint: "https://litellm.example.invalid" },
  models: ["claude-sonnet-5", UNLISTED],
});

function service(rows: SettingsRow[], result?: SettingsConsoleResult) {
  const writes: unknown[][] = [];
  let rereads = 0;
  const unused = async () => {
    throw new Error("not used");
  };
  const store: SettingsDocumentStore = {
    importEntries: unused,
    decideSeed: unused,
    seedEntries: unused,
    carryOperatorPrivate: unused,
    connectionUse: unused,
    listRows: async (kind) => (kind === "connection" ? rows : []),
    create: unused,
    setValue: unused,
    setConnectionModels: unused,
    setConnectionModelBilling: async (id, set) => {
      writes.push([id, set]);
      return result ?? { outcome: "done", receiptId: RECEIPT };
    },
    disable: unused,
    enableConnection: unused,
    retryConnection: unused,
  };
  const settings = createSettingsConsoleService({
    authorization: createAuthorizationPolicy({
      agents: { agentOf: async () => null, relationTo: async () => null },
      decisions: { record: async () => {} },
    }),
    store,
    leftOut: () => [],
    secretStoreOn: true,
    reread: async () => {
      rereads += 1;
    },
    discovery: {
      connection: () => undefined,
      urlProblem: () => null,
      http: unused,
      log: () => {},
    },
  });
  return { settings, writes, rereads: () => rereads };
}

async function refusal(
  promise: Promise<unknown>,
): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SessionServiceError) {
      return {
        code: error.code,
        message: error.message,
        ...(error.details as object),
      };
    }
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("an operator sets one model's charge", () => {
  test("only a signed-in owner, and a refusal writes nothing", async () => {
    const { settings, writes } = service([RELAY]);
    const apiKey = callerFor(
      {
        kind: "api_key",
        id: "key-1",
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: [...scopesForRole("owner")],
      } as Principal,
      { kind: "api" },
      ADMIN,
    );
    for (const who of [caller(MEMBER, "member"), apiKey]) {
      expect(
        (
          await refusal(
            settings.setConnectionModelBilling(who, "relay", {
              model: "claude-sonnet-5",
              billing: "none",
            }),
          )
        ).code,
      ).toBe("FORBIDDEN");
    }
    expect(writes).toEqual([]);
  });

  test("a public endpoint's model never costs nothing; per_token needs a priced model; the model must be listed", async () => {
    const { settings, writes } = service([RELAY, PUBLIC]);
    const asked = async (
      id: string,
      model: string,
      billing: "none" | "per_token",
    ) =>
      refusal(
        settings.setConnectionModelBilling(admin, id, { model, billing }),
      );
    expect(await asked("public-relay", "claude-sonnet-5", "none")).toEqual({
      code: "BAD_REQUEST",
      message:
        "connections.public-relay.model_billing.claude-sonnet-5: billing none needs an endpoint on the internal network",
      reason_code: "invalid_entry",
    });
    expect(await asked("public-relay", UNLISTED, "none")).toEqual({
      code: "BAD_REQUEST",
      message: `connections.public-relay.model_billing.${UNLISTED}: billing none needs an endpoint on the internal network`,
      reason_code: "invalid_entry",
    });
    expect(await asked("relay", UNLISTED, "per_token")).toEqual({
      code: "BAD_REQUEST",
      message: `connections.relay.model_billing.${UNLISTED}: per_token needs a model the price tables price`,
      reason_code: "invalid_entry",
    });
    expect(await asked("relay", "claude-opus-5", "none")).toEqual({
      code: "BAD_REQUEST",
      message:
        "connections.relay.model_billing.claude-opus-5: not one of the connection's models",
      reason_code: "invalid_entry",
    });
    expect(writes).toEqual([]);
  });

  test("a name that calls another model is refused, naming the model to set; that model is set though the list has only the other name", async () => {
    const { settings, writes } = service([
      row("relay", {
        network: "private",
        models: ["opus", "claude-haiku-5-5[1m]"],
      }),
    ]);
    for (const [name, model] of [
      ["opus", MODEL_OF_FAMILY.opus as string],
      ["claude-haiku-5-5[1m]", "claude-haiku-5-5"],
    ] as const) {
      for (const set of [
        { billing: "none" },
        { billing: "per_token" },
        { billing: "per_token", rates: { input: "1", output: "2" } as never },
      ] as const) {
        expect(
          await refusal(
            settings.setConnectionModelBilling(admin, "relay", {
              model: name,
              ...set,
            }),
          ),
        ).toEqual({
          code: "BAD_REQUEST",
          message: `connections.relay.model_billing.${name}: calls under this name reach ${model}, which is charged by its own name; set it for ${model}`,
          reason_code: "invalid_entry",
        });
      }
      expect(writes).toEqual([]);
      await settings.setConnectionModelBilling(admin, "relay", {
        model,
        billing: "none",
      });
      expect(writes.splice(0)).toMatchObject([
        ["relay", { model, billing: "none" }],
      ]);
    }
  });

  test("a connection stored as public is refused none, though its endpoint's name looks internal", async () => {
    const stored = row("stored-public", {
      network: "public",
      models: ["claude-sonnet-5"],
    });
    const { settings, writes } = service([stored]);
    expect(
      await refusal(
        settings.setConnectionModelBilling(admin, "stored-public", {
          model: "claude-sonnet-5",
          billing: "none",
        }),
      ),
    ).toEqual({
      code: "BAD_REQUEST",
      message:
        "connections.stored-public.model_billing.claude-sonnet-5: billing none needs an endpoint on the internal network",
      reason_code: "invalid_entry",
    });
    expect(writes).toEqual([]);
  });

  test("the achievement judge's connection is always priced", async () => {
    const judge = row("judge", {
      network: "public",
      entry: {
        kind: "openai_decisions",
        endpoint: "https://api.openai.com/v1",
      },
      models: ["gpt-5"],
    });
    const { settings, writes } = service([judge]);
    expect(
      await refusal(
        settings.setConnectionModelBilling(admin, "judge", {
          model: "gpt-5",
          billing: "none",
        }),
      ),
    ).toEqual({
      code: "BAD_REQUEST",
      message:
        "connections.judge.model_billing.gpt-5: a judgment is always priced",
      reason_code: "invalid_entry",
    });
    expect(writes).toEqual([]);
  });

  test("a private endpoint's priced model is set to cost nothing, and the answer warns which priced models now cost nothing", async () => {
    const { settings, writes, rereads } = service([RELAY], {
      outcome: "done",
      receiptId: RECEIPT,
      zeroedModels: ["claude-sonnet-5"],
    });
    expect(
      await settings.setConnectionModelBilling(admin, "relay", {
        model: "claude-sonnet-5",
        billing: "none",
        expected_model_billing: { billing: "per_token" },
      }),
    ).toEqual({
      id: "relay",
      receipt_id: RECEIPT,
      warning: "paid_model_zeroed",
      zeroed_models: ["claude-sonnet-5"],
    });
    expect(writes).toEqual([
      [
        "relay",
        {
          model: "claude-sonnet-5",
          billing: "none",
          seen: { read: { billing: "per_token", rates: null } },
        },
      ],
    ]);
    expect(rereads()).toBe(1);
  });

  test("a model no price data name is set to cost nothing with no warning", async () => {
    const { settings } = service([RELAY], {
      outcome: "done",
      receiptId: RECEIPT,
      zeroedModels: [],
    });
    expect(
      await settings.setConnectionModelBilling(admin, "relay", {
        model: UNLISTED,
        billing: "none",
      }),
    ).toEqual({ id: "relay", receipt_id: RECEIPT });
  });

  test("a model taken off the list meanwhile is a conflict that says so", async () => {
    const { settings } = service([RELAY], {
      outcome: "conflict",
      reason: "model_not_listed",
    });
    expect(
      await refusal(
        settings.setConnectionModelBilling(admin, "relay", {
          model: "claude-sonnet-5",
          billing: "none",
        }),
      ),
    ).toMatchObject({
      code: "REVISION_CONFLICT",
      message: "relay no longer lists the model",
    });
  });
});

describe("an operator gives a model no price table names its own rates", () => {
  const RATES = {
    input: "1.5",
    output: "6",
    cache_read: "0.15",
  } as SetConnectionModelBillingRequest["rates"];
  const ROUTED = row("routed", {
    network: "public",
    entry: { endpoint: "https://litellm.example.invalid" },
    models: [UNLISTED, "deepseek-chat", "anthropic/claude-sonnet-5"],
  });

  test("a model nothing prices, as one the LiteLLM snapshot priced now is, takes rates with per_token on any network", async () => {
    const { settings, writes, rereads } = service([RELAY, ROUTED]);
    for (const [id, model] of [
      ["relay", UNLISTED],
      ["routed", UNLISTED],
      ["routed", "deepseek-chat"],
    ] as const) {
      expect(
        await settings.setConnectionModelBilling(admin, id, {
          model,
          billing: "per_token",
          rates: RATES,
        }),
      ).toEqual({ id, receipt_id: RECEIPT });
    }
    const set = { billing: "per_token", rates: RATES, seen: {} };
    expect(writes).toEqual([
      ["relay", { model: UNLISTED, ...set }],
      ["routed", { model: UNLISTED, ...set }],
      ["routed", { model: "deepseek-chat", ...set }],
    ]);
    expect(rereads()).toBe(3);
  });

  test("a model the price tables price is refused rates, by its own name or after a gateway's prefix", async () => {
    const { settings, writes } = service([RELAY, ROUTED]);
    expect(
      await refusal(
        settings.setConnectionModelBilling(admin, "relay", {
          model: "claude-sonnet-5",
          billing: "per_token",
          rates: RATES,
        }),
      ),
    ).toEqual({
      code: "BAD_REQUEST",
      message:
        "connections.relay.model_billing.claude-sonnet-5: rates are refused for a model the price tables price",
      reason_code: "invalid_entry",
    });
    expect(
      await refusal(
        settings.setConnectionModelBilling(admin, "routed", {
          model: "anthropic/claude-sonnet-5",
          billing: "per_token",
          rates: RATES,
        }),
      ),
    ).toEqual({
      code: "BAD_REQUEST",
      message:
        "connections.routed.model_billing.anthropic/claude-sonnet-5: rates are refused for a model the price tables price",
      reason_code: "invalid_entry",
    });
    expect(writes).toEqual([]);
  });

  test("a model nobody is billed for takes rates too, which its calls are converted at", async () => {
    const { settings, writes } = service([RELAY]);
    await settings.setConnectionModelBilling(admin, "relay", {
      model: UNLISTED,
      billing: "none",
      rates: RATES,
    });
    expect(writes).toMatchObject([
      ["relay", { model: UNLISTED, billing: "none", rates: RATES }],
    ]);
  });

  test("a member or an API key may not set rates", async () => {
    const { settings, writes } = service([RELAY]);
    const apiKey = callerFor(
      {
        kind: "api_key",
        id: "key-1",
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: [...scopesForRole("owner")],
      } as Principal,
      { kind: "api" },
      ADMIN,
    );
    for (const who of [caller(MEMBER, "member"), apiKey]) {
      expect(
        (
          await refusal(
            settings.setConnectionModelBilling(who, "relay", {
              model: UNLISTED,
              billing: "per_token",
              rates: RATES,
            }),
          )
        ).code,
      ).toBe("FORBIDDEN");
    }
    expect(writes).toEqual([]);
  });

  test("the list answers a model's rates beside its charge, and leaves rates out of a model with none", async () => {
    const changedAt = "2026-12-15T09:00:00.000Z";
    const { settings } = service([
      row("relay", {
        network: "private",
        models: [UNLISTED, "claude-sonnet-5"],
        billingOverrides: {
          [UNLISTED]: {
            billing: "per_token",
            rates: RATES as NonNullable<typeof RATES>,
            changed_by: ADMIN as UserId,
            changed_at: changedAt,
          },
        },
      }),
    ]);
    const listed = await settings.listConnections(admin);
    expect(listSettingsConnectionsResponseSchema.parse(listed)).toEqual(listed);
    expect(listed.items[0]?.model_billing as unknown).toEqual([
      {
        // Charged by its rates, though nothing else prices it in the network.
        model: UNLISTED,
        billing: "per_token",
        basis: "admin",
        priced: true,
        rates: { input: "1.5", output: "6", cache_read: "0.15" },
        changed_by: ADMIN,
        changed_at: changedAt,
      },
      {
        model: "claude-sonnet-5",
        billing: "per_token",
        basis: "table",
        priced: true,
        changed_by: null,
        changed_at: null,
      },
    ]);
  });

  test("a model written as its family's name is listed priced, by the table", async () => {
    const families = Object.keys(MODEL_OF_FAMILY);
    const { settings } = service([
      row("relay", { network: "private", models: families }),
    ]);
    const listed = await settings.listConnections(admin);
    expect(listed.items[0]?.model_billing).toEqual(
      families.map((model) => ({
        model,
        called_model: MODEL_OF_FAMILY[model] as string,
        billing: "per_token",
        basis: "table",
        priced: true,
        changed_by: null,
        changed_at: null,
      })),
    );
  });

  test("a name that calls another model is listed as that one is charged, and a charge kept under it as unused", async () => {
    const at = "2026-12-15T09:00:00.000Z";
    const set = (billing: "none" | "per_token", rates?: unknown) => ({
      billing,
      ...(rates === undefined ? {} : { rates: rates as never }),
      changed_by: ADMIN as UserId,
      changed_at: at,
    });
    const long = `${UNLISTED}[1m]`;
    const { settings } = service([
      row("relay", {
        network: "private",
        models: ["opus", "haiku", long],
        billingOverrides: {
          opus: set("none"),
          "claude-haiku-5-5": set("none"),
          [long]: set("per_token", { input: "9", output: "9" }),
          [UNLISTED]: set("per_token", RATES),
        },
      }),
    ]);
    const listed = await settings.listConnections(admin);
    expect(listSettingsConnectionsResponseSchema.parse(listed)).toEqual(listed);
    const byAdmin = { changed_by: ADMIN, changed_at: at };
    expect(listed.items[0]?.model_billing as unknown).toEqual([
      {
        model: "opus",
        called_model: MODEL_OF_FAMILY.opus as string,
        unused: { billing: "none" },
        billing: "per_token",
        basis: "table",
        priced: true,
        changed_by: null,
        changed_at: null,
      },
      {
        model: "haiku",
        called_model: "claude-haiku-5-5",
        billing: "none",
        basis: "admin",
        priced: true,
        ...byAdmin,
      },
      {
        model: long,
        called_model: UNLISTED,
        unused: { billing: "per_token", rates: { input: "9", output: "9" } },
        billing: "per_token",
        basis: "admin",
        rates: RATES,
        priced: true,
        ...byAdmin,
      },
    ]);
  });
});

describe("the price list an owner reads", () => {
  const own = (id: string, over: { disabledAt?: Date } = {}) =>
    row(id, {
      network: "private",
      models: [UNLISTED],
      billingOverrides: {
        [UNLISTED]: {
          billing: "per_token",
          rates: {
            input: "0",
            output: "6",
          } as SetConnectionModelBillingRequest["rates"] & object,
          changed_by: ADMIN as UserId,
          changed_at: "2026-12-15T09:00:00.000Z",
        },
      },
      ...over,
    });

  test("an enabled connection's own rates lead the tables', and a disabled one's are left out", async () => {
    const { settings } = service([
      own("relay"),
      own("off", { disabledAt: AT }),
    ]);
    const listed = await settings.listModelPrices(admin);
    expect(listed.web_search_usd).toBe(0.01);
    expect(listed.items[0]).toMatchObject({
      model: UNLISTED,
      operator_connection: "relay",
      input: 0,
      output: 6,
      cache_read: null,
      us_multiplier: 1.1,
    });
    expect(
      listed.items.filter((item) => item.operator_connection !== null),
    ).toHaveLength(1);
  });

  test("a member may not read it", async () => {
    const { settings } = service([]);
    await expect(
      settings.listModelPrices(caller(MEMBER, "member")),
    ).rejects.toThrow(SessionServiceError);
  });
});

describe("a model the LiteLLM snapshot priced, now that it is gone", () => {
  // The snapshot priced us.anthropic.claude-sonnet-4-5-20250929-v1:0 and
  // deepseek-chat flat. Bedrock's page names no tier past 200K for the Sonnet,
  // so no table names it; the tiered table names the US Haiku.
  const TIERED = "us.anthropic.claude-sonnet-4-5-20250929-v1:0";
  const TIERED_SET = "anthropic.claude-sonnet-4-20250514-v1:0";
  const TIERED_CHECKED = "us.anthropic.claude-haiku-5-5";
  const carriedAt = "2026-12-15T09:00:00.000Z";
  const relay = row("relay", {
    network: "private",
    models: [
      TIERED,
      "deepseek-chat",
      TIERED_SET,
      "qwen3-carried",
      TIERED_CHECKED,
    ],
    billingOverrides: {
      // An owner's rates, as the console asks for after migrate left it.
      [TIERED_SET]: {
        billing: "per_token",
        rates: { input: "6", output: "22.5" } as never,
        changed_by: ADMIN as UserId,
        changed_at: carriedAt,
      },
      "qwen3-carried": {
        billing: "per_token",
        rates: { input: "0.5", output: "2" } as never,
        changed_by: null,
        changed_at: carriedAt,
        carried_from: PRICE_VERSION,
      },
    },
  });

  test("is priced by nothing, free inside the operator's network, and no entry is marked not carried; rates an owner gave or migrate carried, and the tiered table, still price theirs", async () => {
    const { settings } = service([relay]);
    const listed = await settings.listConnections(admin);
    expect(listSettingsConnectionsResponseSchema.parse(listed)).toEqual(listed);
    const unset = { changed_by: null, changed_at: null };
    expect(listed.items[0]?.model_billing as unknown).toEqual([
      {
        model: TIERED,
        billing: "none",
        basis: "private_unlisted",
        priced: false,
        ...unset,
      },
      {
        model: "deepseek-chat",
        billing: "none",
        basis: "private_unlisted",
        priced: false,
        ...unset,
      },
      {
        model: TIERED_SET,
        billing: "per_token",
        basis: "admin",
        priced: true,
        rates: { input: "6", output: "22.5" },
        changed_by: ADMIN,
        changed_at: carriedAt,
      },
      {
        model: "qwen3-carried",
        billing: "per_token",
        basis: "admin",
        priced: true,
        rates: { input: "0.5", output: "2" },
        changed_by: null,
        changed_at: carriedAt,
      },
      {
        model: TIERED_CHECKED,
        billing: "per_token",
        basis: "table",
        priced: true,
        ...unset,
      },
    ]);
  });

  test("a client of a release before the field reads every entry whole", async () => {
    const { settings } = service([relay]);
    const entries =
      (await settings.listConnections(admin)).items[0]?.model_billing ?? [];
    const before = settingsModelBillingSchema.omit({ not_carried: true });
    for (const entry of entries) {
      expect([entry.model, before.safeParse(entry).success]).toEqual([
        entry.model,
        true,
      ]);
    }
  });
});

test("each listed model is listed with its charge, why, and who set it when", async () => {
  const changedAt = "2026-12-01T09:00:00.000Z";
  const { settings } = service([
    row("relay", {
      network: "private",
      models: ["claude-sonnet-5", "deepseek-chat", UNLISTED, "claude-opus-5"],
      billingOverrides: {
        "claude-opus-5": {
          billing: "none",
          changed_by: ADMIN as UserId,
          changed_at: changedAt,
        },
      },
    }),
    row("carried", {
      network: "private",
      entry: { billing: "none" },
      models: ["claude-sonnet-5"],
    }),
    row("public-relay", {
      network: "public",
      entry: { endpoint: "https://litellm.example.invalid" },
      models: [UNLISTED],
    }),
    row("judge", {
      network: "public",
      entry: {
        kind: "openai_decisions",
        endpoint: "https://api.openai.com/v1",
      },
      models: ["gpt-5"],
    }),
  ]);
  const listed = await settings.listConnections(admin);
  expect(listSettingsConnectionsResponseSchema.parse(listed)).toEqual(listed);
  const unset = { changed_by: null, changed_at: null };
  expect(
    Object.fromEntries(
      listed.items.map((item) => [item.id, item.model_billing]),
    ),
  ).toEqual({
    relay: [
      {
        model: "claude-sonnet-5",
        billing: "per_token",
        basis: "table",
        priced: true,
        ...unset,
      },
      {
        model: "deepseek-chat",
        billing: "none",
        basis: "private_unlisted",
        priced: false,
        ...unset,
      },
      {
        model: UNLISTED,
        billing: "none",
        basis: "private_unlisted",
        priced: false,
        ...unset,
      },
      {
        model: "claude-opus-5",
        billing: "none",
        basis: "admin",
        priced: true,
        changed_by: ADMIN,
        changed_at: changedAt,
      },
    ],
    carried: [
      {
        model: "claude-sonnet-5",
        billing: "none",
        basis: "admin_carried",
        priced: true,
        ...unset,
      },
    ],
    "public-relay": [
      {
        model: UNLISTED,
        billing: "per_token",
        basis: "unpriced",
        priced: false,
        ...unset,
      },
    ],
    judge: undefined,
  });
});
