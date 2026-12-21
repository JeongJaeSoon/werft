import { describe, expect, test } from "bun:test";
import {
  listSettingsConnectionsResponseSchema,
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

const caller = (id: string, role: "admin" | "member"): Caller =>
  callerFor(userPrincipal(id, WORKSPACE, role), { kind: "web" }, ADMIN);
const admin = caller(ADMIN, "admin");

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
    exportEntries: unused,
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
  };
  const settings = createSettingsConsoleService({
    authorization: createAuthorizationPolicy({
      agents: { agentOf: async () => null, isAdmin: async () => false },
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
  test("only a signed-in admin, and a refusal writes nothing", async () => {
    const { settings, writes } = service([RELAY]);
    const apiKey = callerFor(
      {
        kind: "api_key",
        id: "key-1",
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: [...scopesForRole("admin")],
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
      }),
    ).toEqual({
      id: "relay",
      receipt_id: RECEIPT,
      warning: "paid_model_zeroed",
      zeroed_models: ["claude-sonnet-5"],
    });
    expect(writes).toEqual([
      ["relay", { model: "claude-sonnet-5", billing: "none" }],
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

  test("a model nothing prices, and one only the LiteLLM snapshot prices, take rates with per_token on any network", async () => {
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
    expect(writes).toEqual([
      ["relay", { model: UNLISTED, billing: "per_token", rates: RATES }],
      ["routed", { model: UNLISTED, billing: "per_token", rates: RATES }],
      [
        "routed",
        { model: "deepseek-chat", billing: "per_token", rates: RATES },
      ],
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

  test("rates come only with per_token", async () => {
    const { settings, writes } = service([RELAY]);
    expect(
      await refusal(
        settings.setConnectionModelBilling(admin, "relay", {
          model: UNLISTED,
          billing: "none",
          rates: RATES,
        }),
      ),
    ).toEqual({
      code: "BAD_REQUEST",
      message: `connections.relay.model_billing.${UNLISTED}: rates need billing per_token`,
      reason_code: "invalid_entry",
    });
    expect(writes).toEqual([]);
  });

  test("a member or an API key may not set rates", async () => {
    const { settings, writes } = service([RELAY]);
    const apiKey = callerFor(
      {
        kind: "api_key",
        id: "key-1",
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: [...scopesForRole("admin")],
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
        rates: { input: "1.5", output: "6", cache_read: "0.15" },
        changed_by: ADMIN,
        changed_at: changedAt,
      },
      {
        model: "claude-sonnet-5",
        billing: "per_token",
        basis: "table",
        changed_by: null,
        changed_at: null,
      },
    ]);
  });
});

describe("the price list an admin reads", () => {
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
      judge_only: false,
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

describe("a model migrate left out of the operator's rates for its prompt-length tiers", () => {
  // In the snapshot: apac.anthropic.claude-haiku-5-5 costs 5x past 100K
  // prompt tokens, the Sonnet 4 one 2x past 200K; deepseek-chat costs the
  // same whatever the length. No page confirmed the APAC route, so the
  // tiered table does not name it; it names the US one.
  const TIERED = "apac.anthropic.claude-haiku-5-5";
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
      // An admin's rates, as the console asks for after migrate left it.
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

  test("is listed as not carried; a snapshot model without tiers, one with tiers an admin gave rates, a carried one and one the tiered table prices say nothing of it", async () => {
    const { settings } = service([relay]);
    const listed = await settings.listConnections(admin);
    expect(listSettingsConnectionsResponseSchema.parse(listed)).toEqual(listed);
    const unset = { changed_by: null, changed_at: null };
    expect(listed.items[0]?.model_billing as unknown).toEqual([
      {
        model: TIERED,
        billing: "per_token",
        basis: "litellm",
        not_carried: "prompt_tiers",
        ...unset,
      },
      {
        model: "deepseek-chat",
        billing: "per_token",
        basis: "litellm",
        ...unset,
      },
      {
        model: TIERED_SET,
        billing: "per_token",
        basis: "admin",
        rates: { input: "6", output: "22.5" },
        changed_by: ADMIN,
        changed_at: carriedAt,
      },
      {
        model: "qwen3-carried",
        billing: "per_token",
        basis: "admin",
        rates: { input: "0.5", output: "2" },
        changed_by: null,
        changed_at: carriedAt,
      },
      {
        model: TIERED_CHECKED,
        billing: "per_token",
        basis: "table",
        ...unset,
      },
    ]);
  });

  test("a client of the release before reads the rest of the entry, the field its only complaint", async () => {
    const { settings } = service([relay]);
    const [entry] =
      (await settings.listConnections(admin)).items[0]?.model_billing ?? [];
    const before = settingsModelBillingSchema.omit({ not_carried: true });
    expect(
      before.safeParse(entry).error?.issues.map(({ code, path }) => ({
        code,
        path,
      })),
    ).toEqual([{ code: "unrecognized_keys", path: [] }]);
    expect(before.strip().parse(entry)).toEqual({
      model: TIERED,
      billing: "per_token",
      basis: "litellm",
      changed_by: null,
      changed_at: null,
    });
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
        ...unset,
      },
      {
        model: "deepseek-chat",
        billing: "per_token",
        basis: "litellm",
        ...unset,
      },
      { model: UNLISTED, billing: "none", basis: "private_unlisted", ...unset },
      {
        model: "claude-opus-5",
        billing: "none",
        basis: "admin",
        changed_by: ADMIN,
        changed_at: changedAt,
      },
    ],
    carried: [
      {
        model: "claude-sonnet-5",
        billing: "none",
        basis: "admin_carried",
        ...unset,
      },
    ],
    "public-relay": [
      { model: UNLISTED, billing: "per_token", basis: "unpriced", ...unset },
    ],
    judge: undefined,
  });
});
