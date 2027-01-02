import { describe, expect, test } from "bun:test";
import { calledModel } from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { SessionServiceError } from "../access-control/index.ts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import type {
  SettingsDocumentStore,
  SettingsImportResult,
} from "./ports/settings-document-store.ts";
import {
  parseSettingsDocument,
  planSettingsImport,
  type SettingsImportAdd,
  settingsDocumentOf,
  zeroedModelsOfAdd,
} from "./settings-document.ts";
import { createSettingsDocumentService } from "./settings-document-service.ts";

// Neither price table nor the LiteLLM snapshot names it.
const UNLISTED = "werft-test-model-nothing-prices";
const WORKSPACE = crypto.randomUUID();
const admin = callerFor(
  userPrincipal(crypto.randomUUID(), WORKSPACE, "owner"),
  { kind: "web" },
  crypto.randomUUID(),
);

const relay = (over: Record<string, unknown>) => ({
  kind: "litellm",
  endpoint: "http://litellm:4000",
  auth: { kind: "api_key", stored: true },
  models: ["claude-sonnet-5", "claude-opus-5", UNLISTED],
  ...over,
});
const documentOf = (connections: Record<string, unknown>) => ({
  version: 1,
  connections,
  repositories: {},
});

describe("a settings document's model_billing", () => {
  test("is kept beside the definition, a value the definition says already too", () => {
    const parsed = parseSettingsDocument(
      documentOf({
        relay: relay({
          model_billing: {
            "claude-sonnet-5": "none",
            "claude-opus-5": "per_token",
          },
        }),
        carried: relay({
          billing: "none",
          models: ["claude-sonnet-5", "claude-opus-5"],
          model_billing: {
            "claude-sonnet-5": "per_token",
            "claude-opus-5": "none",
          },
        }),
        unset: relay({ model_billing: { "claude-opus-5": "per_token" } }),
      }),
    );
    expect(parsed.connection_model_billing).toEqual({
      relay: { "claude-sonnet-5": "none", "claude-opus-5": "per_token" },
      carried: { "claude-sonnet-5": "per_token", "claude-opus-5": "none" },
      unset: { "claude-opus-5": "per_token" },
    });
    expect(parsed.connections.relay).not.toHaveProperty("model_billing");
    // And an export writes it back as it came.
    expect(
      settingsDocumentOf(parsed, new Map()).connections.relay,
    ).toMatchObject({
      model_billing: {
        "claude-sonnet-5": "none",
        "claude-opus-5": "per_token",
      },
    });
  });

  test("is read for the model itself when the list calls it by another name, and one under another name is left out and told of, with the model to set", async () => {
    const entry = relay({
      models: ["opus", "claude-haiku-5-5[1m]", `${UNLISTED}[1m]`],
      model_billing: {
        opus: "none",
        "claude-haiku-5-5": "none",
        "claude-haiku-5-5[1m]": "per_token",
      },
      model_rates: { [`${UNLISTED}[1m]`]: { input: "1", output: "2" } },
    });
    const parsed = parseSettingsDocument(documentOf({ relay: entry }));
    expect(parsed.connection_model_billing).toEqual({
      relay: { "claude-haiku-5-5": "none" },
    });
    expect(parsed).not.toHaveProperty("connection_model_rates");
    for (const dryRun of [true, false]) {
      const settings = createSettingsDocumentService({
        authorization: createAuthorizationPolicy({
          agents: { agentOf: async () => null, relationTo: async () => null },
          decisions: { record: async () => {} },
        }),
        store: {
          importEntries: async (entries) => ({
            outcome: dryRun ? "dry_run" : "applied",
            ...planSettingsImport(entries, {
              connections: new Map(),
              repositories: new Map(),
              stored_values: new Set(),
            }),
            receipt_ids: [],
          }),
        },
        reread: async () => {},
      });
      expect(
        await settings.import(admin, documentOf({ relay: entry }), { dryRun }),
      ).toMatchObject({
        added: ["connection:relay"],
        zeroed_models: { relay: ["claude-haiku-5-5[1m]"] },
        unused_model_costs: {
          relay: {
            opus: calledModel("opus"),
            "claude-haiku-5-5[1m]": "claude-haiku-5-5",
            [`${UNLISTED}[1m]`]: UNLISTED,
          },
        },
      });
    }
  });

  test("a document with none of it carries no entry for it", () => {
    expect(
      parseSettingsDocument(documentOf({ relay: relay({}) })),
    ).not.toHaveProperty("connection_model_billing");
  });

  test("an import refuses what the console refuses, dry run too, and asks no store", async () => {
    const asked: unknown[] = [];
    const settings = createSettingsDocumentService({
      authorization: createAuthorizationPolicy({
        agents: { agentOf: async () => null, relationTo: async () => null },
        decisions: { record: async () => {} },
      }),
      store: {
        importEntries: async (...args) => {
          asked.push(args);
          throw new Error("not used");
        },
      },
      reread: async () => {},
    });
    const refused = async (entry: Record<string, unknown>) => {
      const answers: { code: string; details: unknown; message: string }[] = [];
      for (const dryRun of [true, false]) {
        const error = await settings
          .import(admin, documentOf({ relay: entry }), { dryRun })
          .then(
            () => null,
            (thrown: unknown) => thrown,
          );
        if (!(error instanceof SessionServiceError)) {
          throw new Error("expected a refusal");
        }
        answers.push({
          code: error.code,
          details: error.details,
          message: error.message,
        });
      }
      expect(answers[1]).toEqual(answers[0]);
      return answers[0];
    };
    const invalid = (message: string) => ({
      code: "BAD_REQUEST",
      details: { reason_code: "invalid_document" },
      message: `The settings document is invalid: connections.relay.model_billing${message}`,
    });
    expect(
      await refused(
        relay({
          endpoint: "https://litellm.example.com",
          model_billing: { "claude-sonnet-5": "none" },
        }),
      ),
    ).toEqual(
      invalid(
        ".claude-sonnet-5: billing none needs an endpoint on the internal network",
      ),
    );
    expect(
      await refused(relay({ model_billing: { [UNLISTED]: "per_token" } })),
    ).toEqual(
      invalid(`.${UNLISTED}: per_token needs a model the price tables price`),
    );
    expect(
      await refused(relay({ model_billing: { "gpt-5": "none" } })),
    ).toEqual(invalid(".gpt-5: not one of the connection's models"));
    expect(
      await refused(relay({ model_billing: { "claude-sonnet-5": "free" } })),
    ).toMatchObject({ code: "BAD_REQUEST" });
    expect(
      await refused({
        kind: "openai_decisions",
        auth: { kind: "api_key", stored: true },
        models: ["gpt-5"],
        model_billing: { "gpt-5": "per_token" },
      }),
    ).toEqual(invalid(": a judgment is always priced"));
    expect(asked).toEqual([]);
  });
});

describe("a settings document's model_rates", () => {
  const RATES = { input: "1.5", output: "6", cache_read: "0.15" };
  const parseError = (entry: Record<string, unknown>) => {
    try {
      parseSettingsDocument(documentOf({ relay: entry }));
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("expected a refusal");
  };
  const PATH =
    "The settings document is invalid: connections.relay.model_rates";

  test("is kept beside the definition for a model no price table names, also when model_billing says per_token, and an export writes it back", () => {
    const parsed = parseSettingsDocument(
      documentOf({
        relay: relay({
          models: [UNLISTED, "deepseek-chat"],
          model_billing: { [UNLISTED]: "per_token" },
          model_rates: { [UNLISTED]: RATES, "deepseek-chat": RATES },
        }),
      }),
    );
    expect(parsed.connection_model_rates as unknown).toEqual({
      relay: { [UNLISTED]: RATES, "deepseek-chat": RATES },
    });
    expect(parsed.connections.relay).not.toHaveProperty("model_rates");
    expect(
      settingsDocumentOf(parsed, new Map()).connections.relay,
    ).toMatchObject({
      model_rates: { [UNLISTED]: RATES, "deepseek-chat": RATES },
    });
  });

  test("a model set to none keeps its rates through an export and an import", () => {
    const entry = {
      model_billing: { [UNLISTED]: "none" },
      model_rates: { [UNLISTED]: RATES },
    };
    const parsed = parseSettingsDocument(documentOf({ relay: relay(entry) }));
    const exported = settingsDocumentOf(parsed, new Map());
    expect(exported.connections.relay).toMatchObject(entry);
    expect(
      settingsDocumentOf(parseSettingsDocument(exported), new Map()),
    ).toEqual(exported);
  });

  test("refuses rates for a model the price tables price, a model not listed, and on the judge's connection", () => {
    expect(
      parseError(relay({ model_rates: { "claude-sonnet-5": RATES } })),
    ).toBe(
      `${PATH}.claude-sonnet-5: rates are refused for a model the price tables price`,
    );
    expect(parseError(relay({ model_rates: { "gpt-5": RATES } }))).toBe(
      `${PATH}.gpt-5: not one of the connection's models`,
    );
    expect(
      parseError({
        kind: "openai_decisions",
        auth: { kind: "api_key", stored: true },
        models: ["gpt-5"],
        model_rates: { "gpt-5": RATES },
      }),
    ).toBe(`${PATH}: a judgment is always priced`);
  });

  test("refuses a rate outside 0 to 10000 or past 6 decimals, as the console does", () => {
    for (const input of ["-1", "10000.000001", "1.0000001", "abc"]) {
      expect(
        parseError(
          relay({ model_rates: { [UNLISTED]: { input, output: "1" } } }),
        ),
      ).toContain(
        "must be a decimal string from 0 to 10000 with at most 6 decimal places",
      );
    }
  });
});

describe("what an import makes cost nothing that the price data price", () => {
  const add = (
    entry: Record<string, unknown>,
    models: string[],
    modelBilling?: Record<string, "none" | "per_token">,
  ): SettingsImportAdd => ({
    kind: "connection",
    id: "relay",
    entry: {
      kind: "litellm",
      endpoint: "http://litellm:4000",
      ...entry,
    } as never,
    models: { models },
    ...(modelBilling === undefined ? {} : { modelBilling }),
  });

  test("a definition's billing none, or a model's own none, names each priced model", () => {
    expect(
      zeroedModelsOfAdd(
        add({ billing: "none" }, [
          "claude-sonnet-5",
          UNLISTED,
          "deepseek-chat",
          "anthropic/claude-opus-5",
        ]),
      ),
    ).toEqual(["claude-sonnet-5", "anthropic/claude-opus-5"]);
    expect(
      zeroedModelsOfAdd(
        add({}, ["claude-sonnet-5", "claude-opus-5"], {
          "claude-opus-5": "none",
        }),
      ),
    ).toEqual(["claude-opus-5"]);
    expect(
      zeroedModelsOfAdd(
        add({ billing: "none" }, ["claude-sonnet-5"], {
          "claude-sonnet-5": "per_token",
        }),
      ),
    ).toEqual([]);
    expect(zeroedModelsOfAdd(add({ billing: "none" }, [UNLISTED]))).toEqual([]);
  });

  test("the answer warns of them by connection, dry run too", async () => {
    for (const outcome of ["dry_run", "applied"] as const) {
      const result: SettingsImportResult = {
        outcome,
        add: [add({ billing: "none" }, ["claude-sonnet-5", UNLISTED])],
        unchanged: [],
        inactive: [],
        needs_value: [],
        conflicts: [],
        receipt_ids: [],
      };
      const store: Pick<SettingsDocumentStore, "importEntries"> = {
        importEntries: async () => result,
      };
      const settings = createSettingsDocumentService({
        authorization: createAuthorizationPolicy({
          agents: { agentOf: async () => null, relationTo: async () => null },
          decisions: { record: async () => {} },
        }),
        store,
        reread: async () => {},
      });
      expect(
        await settings.import(
          admin,
          documentOf({ relay: relay({ billing: "none" }) }),
          { dryRun: outcome === "dry_run" },
        ),
      ).toEqual({
        outcome,
        added: ["connection:relay"],
        unchanged: [],
        inactive: [],
        needs_value: [],
        receipt_ids: [],
        warning: "paid_model_zeroed",
        zeroed_models: { relay: ["claude-sonnet-5"] },
      });
    }
  });
});
