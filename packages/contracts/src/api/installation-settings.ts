import { z } from "zod";
import { connectionKindSchema } from "../shared/provider-kind.ts";
import {
  EXPECTED,
  LIST_OR_CHANGE,
  listOrChange,
} from "../shared/setting-change.ts";
import { settingsPlanSchema } from "./settings-transfer.ts";

const entries = z.record(z.string().min(1), z.record(z.string(), z.unknown()));

/**
 * The installation's settings without a secret value. Each entry is checked
 * on import against its own rules; this schema holds only the outline.
 * Version 1 held connections and repositories; an export writes version 2.
 */
export const settingsDocumentSchema = z.discriminatedUnion("version", [
  z
    .object({
      version: z.literal(1),
      connections: entries,
      repositories: entries,
      /**
       * The retired installation catalog MCP: an older export's empty field is
       * taken, a server in it refuses the import.
       */
      mcp_servers: entries.optional(),
    })
    .strict(),
  z
    .object({
      version: z.literal(2),
      connections: entries.optional(),
      repositories: entries.optional(),
      /** The workspace's MCP servers, by name. */
      mcp_servers: entries.optional(),
      /** The workspace's API connections, by name. */
      api_connections: entries.optional(),
      /** The whole workspace's allowed and blocked addresses. */
      egress: z.array(z.record(z.string(), z.unknown())).optional(),
      /** Settings of one value that differ from their default, by id. */
      settings: z.record(z.string().min(1), z.unknown()).optional(),
    })
    .strict(),
]);

export const exportSettingsResponseSchema = z
  .object({
    document: settingsDocumentSchema,
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  })
  .strict();
export type ExportSettingsResponse = z.infer<
  typeof exportSettingsResponseSchema
>;

const held = z.number().int().nonnegative().optional();
/** How much each part of an export holds; a part it would leave out is absent. */
export const settingsExportCountsSchema = z.strictObject({
  connections: held,
  repositories: held,
  mcp_servers: held,
  api_connections: held,
  egress: held,
  settings: held,
});
export type SettingsExportCounts = z.infer<typeof settingsExportCountsSchema>;

export const importSettingsQuerySchema = z
  .object({
    dry_run: z.enum(["true", "false"]).optional(),
    /**
     * `true`: entries that cannot be added are left out and named in `plan`.
     * Otherwise one of them refuses the whole import.
     */
    skip_conflicts: z.enum(["true", "false"]).optional(),
    /** The `plan.digest` a person confirmed; an apply that skips needs it. */
    digest: z
      .string()
      .regex(/^sha256:[0-9a-f]{64}$/)
      .optional(),
  })
  .strict();

/** Entries as `<kind>:<id>`, such as `connection:` and `setting:`. */
const entryList = z.array(z.string().min(1));

export const importSettingsResponseSchema = z
  .object({
    outcome: z.enum(["applied", "dry_run"]),
    added: entryList,
    unchanged: entryList,
    /** Same content as a disabled or removed row, which stays so. */
    inactive: entryList,
    /** Only for `skip_conflicts=true`. */
    plan: settingsPlanSchema.optional(),
    /** Stored entries that run once the console sets their value. */
    needs_value: entryList,
    receipt_ids: z.array(z.string().uuid()),
    /**
     * Set when an added connection charges nothing for a model the price
     * tables price; `zeroed_models` names them by connection. An older API
     * leaves both out.
     */
    warning: z.literal("paid_model_zeroed").optional(),
    zeroed_models: z
      .record(z.string().min(1), z.array(z.string().min(1)))
      .optional(),
    /**
     * Charges left out of the added connections, by connection: each name the
     * document set one for, and the model it calls, which is where to set it.
     */
    unused_model_costs: z
      .record(z.string().min(1), z.record(z.string().min(1), z.string().min(1)))
      .optional(),
  })
  .strict();
export type ImportSettingsResponse = z.infer<
  typeof importSettingsResponseSchema
>;

/** Where a settings entry comes from: a settings document or the console. */
export const settingsEntryOriginSchema = z.enum(["import", "console"]);

/**
 * `needs_value`: stored, no value set yet. `unresolved`: its credential
 * did not resolve on the replica that answered (a value that does not
 * open, or one the catalog refuses).
 */
export const settingsEntryStateSchema = z.enum([
  "active",
  "needs_value",
  "unresolved",
  "disabled",
]);

/** A credential as the console sees it: never a value. */
export const settingsCredentialViewSchema = z.discriminatedUnion("source", [
  z
    .object({
      source: z.literal("stored"),
      /** Null until a value is set. */
      last4: z.string().nullable(),
    })
    .strict(),
  z.object({ source: z.literal("none") }).strict(),
]);

const entryTimes = {
  created_at: z.string(),
  /** Disabled, or for a repository removed; null while in use. */
  disabled_at: z.string().nullable(),
};

/** What a console-made id may be; an imported id is wider. */
export const SETTINGS_ENTRY_ID_PATTERN = "^[a-z0-9][a-z0-9._-]{0,63}$";
const consoleEntryId = z
  .string()
  .regex(
    new RegExp(SETTINGS_ENTRY_ID_PATTERN),
    "must be lowercase letters, digits, '.', '_' or '-', at most 64",
  );
/** A value typed into the console: sealed at once, never echoed. */
const credentialValue = z.string().min(8).max(8192).meta({
  description:
    "At least 8 characters, counted as characters and not as bytes, without control characters or surrounding whitespace.",
});

export const MODEL_BILLING_VALUES = ["per_token", "none"] as const;

/** The dearest rate an operator may type, in USD per million tokens: a typo guard. */
export const MODEL_RATE_MAX_USD_PER_MTOK = 10_000;
export const MODEL_RATE_DECIMALS = 6;
const MODEL_RATE_MESSAGE = `must be a decimal string from 0 to ${MODEL_RATE_MAX_USD_PER_MTOK} with at most ${MODEL_RATE_DECIMALS} decimal places`;

/**
 * USD per million tokens as a decimal string, never a JSON number: what the
 * operator typed is what is stored and shown. `0` is taken, a rate the
 * operator means to charge nothing.
 */
export const usdPerMtokSchema = z
  .string()
  .regex(
    new RegExp(`^(0|[1-9][0-9]{0,4})(\\.[0-9]{1,${MODEL_RATE_DECIMALS}})?$`),
    { message: MODEL_RATE_MESSAGE, abort: true },
  )
  .refine(
    (value) => Number(value) <= MODEL_RATE_MAX_USD_PER_MTOK,
    MODEL_RATE_MESSAGE,
  )
  .brand<"UsdPerMtok">();

/**
 * An operator's rates for a model no price table names. A cache part left
 * out is charged from `input`, as the LiteLLM snapshot's empty parts are.
 */
export const modelRatesSchema = z
  .object({
    input: usdPerMtokSchema,
    output: usdPerMtokSchema,
    cache_read: usdPerMtokSchema.optional(),
    cache_write: usdPerMtokSchema.optional(),
    /** A cache write kept past the short lifetime (Claude 1h, OpenAI 12h). */
    cache_write_long: usdPerMtokSchema.optional(),
  })
  .strict();

/**
 * How one model of a connection is charged and why: `table` or `litellm`
 * price it; `private_unlisted` none does, and the endpoint is inside the
 * operator's network, so it costs nothing; `unpriced` none does on a public
 * endpoint, which no metered session calls; `admin` an operator set it, who
 * and when beside; `admin_carried` the connection was made `billing: none`.
 * `rates` are the operator's own for the model, absent when none are set. On
 * a `none` model they charge nothing: its calls count at them in an agent's
 * monthly budget. `priced` false: no price at all, so they take nothing from
 * it; absent from an older server.
 * `called_model` is the model a call under `model` reaches, when that is
 * another name: the rest of the entry is that model's, and its charge is set
 * under that name. `unused` is a charge kept under `model` itself, which sets
 * nothing.
 * Nothing answers `not_carried` now; it stays for programs that read it.
 */
export const settingsModelBillingSchema = z
  .object({
    model: z.string().min(1),
    called_model: z.string().min(1).optional(),
    unused: z
      .object({
        billing: z.enum(MODEL_BILLING_VALUES),
        rates: modelRatesSchema.optional(),
      })
      .strict()
      .optional(),
    billing: z.enum(MODEL_BILLING_VALUES),
    rates: modelRatesSchema.optional(),
    basis: z.enum([
      "table",
      "litellm",
      "private_unlisted",
      "unpriced",
      "admin",
      "admin_carried",
    ]),
    not_carried: z.enum(["prompt_tiers"]).optional(),
    priced: z.boolean().optional(),
    changed_by: z.string().uuid().nullable(),
    changed_at: z.string().nullable(),
  })
  .strict();

export const settingsConnectionSchema = z
  .object({
    id: z.string().min(1),
    origin: settingsEntryOriginSchema,
    state: settingsEntryStateSchema,
    kind: connectionKindSchema,
    endpoint: z.string(),
    billing: z.enum(["per_token", "none"]),
    auth_kind: z.enum(["api_key", "bearer"]),
    /** The models an agent may name on this connection, in order. */
    models: z.array(z.string().min(1)),
    credential: settingsCredentialViewSchema,
    ...entryTimes,
    /** Each of `models`, in its order; an older API leaves it out. */
    model_billing: z.array(settingsModelBillingSchema).optional(),
    /**
     * What the provider refuses the connection's key, and since when: with
     * `model` null the key itself (401), else the use of that model (403).
     * While one stands the agents make no call there that no one asked for.
     * An older API leaves it out.
     */
    refusals: z
      .array(
        z
          .object({ model: z.string().min(1).nullable(), since: z.string() })
          .strict(),
      )
      .optional(),
  })
  .strict();

export const listSettingsConnectionsResponseSchema = z
  .object({
    items: z.array(settingsConnectionSchema),
    /**
     * Always null: the egress proxy keeps no credential allowlist, and a
     * connection's endpoint is judged by its registered network. Kept for
     * consoles that read it.
     */
    credential_hosts: z.array(z.string()).nullable(),
    /** The endpoint a kind takes when it is left empty, by kind. */
    endpoint_defaults: z.record(z.string(), z.string()),
  })
  .strict();

/** A repository that names its own GitHub App, as the console sees it. */
export const settingsRepositorySchema = z
  .object({
    id: z.string().min(1),
    url: z.string(),
    app_id: z.number().int().positive(),
    installation_id: z.number().int().positive(),
    state: settingsEntryStateSchema,
    credential: settingsConnectionSchema.shape.credential,
    created_at: z.string(),
  })
  .strict();

export const listSettingsRepositoriesResponseSchema = z
  .object({ items: z.array(settingsRepositorySchema) })
  .strict();

const modelPriceRatesShape = {
  input: z.number(),
  output: z.number(),
  /** null: the table gives this part no rate of its own. */
  cache_read: z.number().nullable(),
  cache_write: z.number().nullable(),
  cache_write_long: z.number().nullable(),
};

/** One name of the platform's price tables, USD per million tokens. */
export const modelPriceSchema = z
  .object({
    model: z.string(),
    ...modelPriceRatesShape,
    /** The connection whose operator set these rates; null for the tables'. */
    operator_connection: z.string().nullable(),
    /** Rates for a longer prompt, shortest first. */
    long_context: z.array(
      z
        .object({
          above_tokens: z.number().int(),
          /** The rates start at `above_tokens` itself. */
          inclusive: z.boolean(),
          ...modelPriceRatesShape,
        })
        .strict(),
    ),
    /** What each speed other than standard multiplies every rate by. */
    speeds: z.record(z.string(), z.number()),
    /** What `inference_geo: us` multiplies every rate by. */
    us_multiplier: z.number().nullable(),
    /** A longer prompt has no price in the tables. */
    max_prompt_tokens: z.number().int().nullable(),
  })
  .strict();

export const listSettingsModelPricesResponseSchema = z
  .object({
    items: z.array(modelPriceSchema),
    /** The fee of one web search, added to the tokens of a session's call. */
    web_search_usd: z.number(),
  })
  .strict();

export const createSettingsConnectionRequestSchema = z
  .object({
    id: consoleEntryId,
    kind: connectionKindSchema,
    /** Empty takes the kind's default; a kind with none is refused. */
    endpoint: z.string().optional(),
    billing: z.enum(["per_token", "none"]).optional(),
    /** `bearer` only for litellm. */
    auth_kind: z.enum(["api_key", "bearer"]),
    value: credentialValue,
    /**
     * The caller's word that an endpoint on the internal network is a model
     * server they run. Without it an endpoint whose name resolves to private
     * addresses is refused (`private_address_unacknowledged`).
     */
    acknowledge_private: z.boolean().optional(),
  })
  .strict();

export const settingsIdParamsSchema = z
  .object({ id: z.string().min(1) })
  .strict();

export const setSettingsCredentialRequestSchema = z
  .object({ value: credentialValue })
  .strict();

/** The most models one connection lists. */
export const CONNECTION_MODELS_MAX = 64;

const connectionModelNamesSchema = z
  .array(z.string().trim().min(1).max(128))
  .max(CONNECTION_MODELS_MAX)
  .optional();

export const setConnectionModelsRequestSchema = z
  .object({
    add_models: connectionModelNamesSchema,
    remove_models: connectionModelNamesSchema,
    models: connectionModelNamesSchema.meta({
      deprecated: true,
      description:
        "The whole list. Answers 409 when it is not the saved list: send what to add and what to remove instead.",
    }),
  })
  .strict()
  .refine(
    listOrChange("models", "add_models", "remove_models"),
    LIST_OR_CHANGE,
  );
export type SetConnectionModelsRequest = z.infer<
  typeof setConnectionModelsRequestSchema
>;

/**
 * POST /v1/installation/settings/connections/{id}/model-billing: one model's charge.
 * `none` only inside the operator's network; `per_token` only for a model
 * the price tables price or with `rates`, which only a model no table
 * names takes. `model` is the name calls reach it by: one such as `opus` is
 * refused, naming the model to set.
 */
export const setConnectionModelBillingRequestSchema = z
  .object({
    model: z.string().trim().min(1).max(128),
    billing: z.enum(MODEL_BILLING_VALUES),
    rates: modelRatesSchema.optional(),
    expected_model_billing: z
      .object({
        billing: z.enum(MODEL_BILLING_VALUES),
        rates: modelRatesSchema.optional(),
      })
      .strict()
      .optional()
      .meta({
        description: `The model's \`billing\` and \`rates\`. ${EXPECTED}`,
      }),
  })
  .strict();

export const settingsChangeResponseSchema = z
  .object({
    id: z.string().min(1),
    receipt_id: z.string().uuid(),
    /**
     * Set when the write leaves a model the price tables price charging
     * nothing; `zeroed_models` names them. An older API leaves both out.
     */
    warning: z.literal("paid_model_zeroed").optional(),
    zeroed_models: z.array(z.string().min(1)).optional(),
  })
  .strict();

/**
 * What disabling one connection would leave without a model, counted by the
 * server when a person opens the confirmation. Counts only: no name or id of
 * another workspace's agent is ever in it.
 */
export const settingsConnectionImpactResponseSchema = z
  .object({
    id: z.string().min(1),
    /** Active agents whose active release runs on this connection. */
    agent_count: z.number().int().nonnegative(),
    /** Sessions not yet failed or stopped that run on it. */
    session_count: z.number().int().nonnegative(),
    /** A workspace's achievement judge setting names this connection. */
    judge_used: z.boolean(),
  })
  .strict();

export type SettingsConnectionImpactResponse = z.infer<
  typeof settingsConnectionImpactResponseSchema
>;

/**
 * The models the provider behind one connection lists now, read with the
 * connection's own key. Nothing is written: saving stays
 * `setConnectionModelsRequestSchema`'s.
 */
export const discoverConnectionModelsResponseSchema = z
  .object({
    /** In the provider's order, repeats dropped. */
    models: z.array(
      z
        .object({
          id: z.string().min(1).max(128),
          display_name: z.string().min(1).nullable(),
          /** Already in the connection's saved `models`. */
          selected: z.boolean(),
        })
        .strict(),
    ),
    /** Saved models the provider no longer lists, in their saved order. */
    missing: z.array(z.string().min(1)),
    /** Listed entries left out: not a model an agent talks to, or an id too long. */
    skipped: z.number().int().nonnegative(),
    /** The provider had more than one read takes in. */
    truncated: z.boolean(),
  })
  .strict();

export type DiscoverConnectionModelsResponse = z.infer<
  typeof discoverConnectionModelsResponseSchema
>;
export type SettingsEntryOrigin = z.infer<typeof settingsEntryOriginSchema>;
export type SettingsEntryState = z.infer<typeof settingsEntryStateSchema>;
export type SettingsCredentialView = z.infer<
  typeof settingsCredentialViewSchema
>;
export type SettingsConnection = z.infer<typeof settingsConnectionSchema>;
export type ListSettingsConnectionsResponse = z.infer<
  typeof listSettingsConnectionsResponseSchema
>;
export type SettingsRepository = z.infer<typeof settingsRepositorySchema>;
export type ListSettingsRepositoriesResponse = z.infer<
  typeof listSettingsRepositoriesResponseSchema
>;
export type ModelPrice = z.infer<typeof modelPriceSchema>;
export type ListSettingsModelPricesResponse = z.infer<
  typeof listSettingsModelPricesResponseSchema
>;
export type CreateSettingsConnectionRequest = z.infer<
  typeof createSettingsConnectionRequestSchema
>;
export type SettingsChangeResponse = z.infer<
  typeof settingsChangeResponseSchema
>;
export type SetConnectionModelBillingRequest = z.infer<
  typeof setConnectionModelBillingRequestSchema
>;
export type SettingsModelBilling = z.infer<typeof settingsModelBillingSchema>;
export type UsdPerMtok = z.infer<typeof usdPerMtokSchema>;
export type ModelRates = z.infer<typeof modelRatesSchema>;
