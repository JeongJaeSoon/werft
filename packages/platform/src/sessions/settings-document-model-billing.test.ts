import { describe, expect, test } from "bun:test";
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
  type SettingsImportAdd,
  settingsDocumentOf,
  zeroedModelsOfAdd,
} from "./settings-document.ts";
import { createSettingsDocumentService } from "./settings-document-service.ts";

// Neither price table nor the LiteLLM snapshot names it.
const UNLISTED = "werft-test-model-nothing-prices";
const WORKSPACE = crypto.randomUUID();
const admin = callerFor(
  userPrincipal(crypto.randomUUID(), WORKSPACE, "admin"),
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
  test("is kept beside the definition, a value the definition says already dropped", () => {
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
      relay: { "claude-sonnet-5": "none" },
      carried: { "claude-sonnet-5": "per_token" },
    });
    expect(parsed.connections.relay).not.toHaveProperty("model_billing");
    // And an export writes it back as it came.
    expect(
      settingsDocumentOf(parsed, new Map()).connections.relay,
    ).toMatchObject({ model_billing: { "claude-sonnet-5": "none" } });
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
        agents: { agentOf: async () => null, isAdmin: async () => false },
        decisions: { record: async () => {} },
      }),
      store: {
        exportEntries: async () => {
          throw new Error("not used");
        },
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
        ]),
      ),
    ).toEqual(["claude-sonnet-5", "deepseek-chat"]);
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
      const store: Pick<
        SettingsDocumentStore,
        "exportEntries" | "importEntries"
      > = {
        exportEntries: async () => {
          throw new Error("not used");
        },
        importEntries: async () => result,
      };
      const settings = createSettingsDocumentService({
        authorization: createAuthorizationPolicy({
          agents: { agentOf: async () => null, isAdmin: async () => false },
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
