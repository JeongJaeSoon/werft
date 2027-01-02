import {
  createSettingsConnectionRequestSchema,
  discoverConnectionModelsResponseSchema,
  exportSettingsResponseSchema,
  importSettingsQuerySchema,
  importSettingsResponseSchema,
  listSettingsConnectionsResponseSchema,
  listSettingsModelPricesResponseSchema,
  listSettingsRepositoriesResponseSchema,
  setConnectionModelBillingRequestSchema,
  setConnectionModelsRequestSchema,
  setSettingsCredentialRequestSchema,
  settingsChangeResponseSchema,
  settingsConnectionImpactResponseSchema,
  settingsDocumentSchema,
  settingsExportCountsSchema,
  settingsIdParamsSchema,
  settingsTodoSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { SETTINGS_MANAGERS } from "../shared.ts";

const SETTINGS_DOCUMENT_EXAMPLE = {
  version: 2,
  connections: {
    "anthropic-main": {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "api_key", stored: true },
    },
    "anthropic-console": {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "api_key", stored: true, last4: "x9Qa" },
    },
  },
  repositories: {
    "docs-site": {
      url: "https://github.com/acme/docs-site.git",
      branch: "main",
      auth: { kind: "github_app" },
    },
  },
  mcp_servers: {
    linear: {
      url: "https://mcp.linear.app/mcp",
      auth_kind: "oauth",
      accepted_auth_kinds: ["oauth"],
      connection_layers: ["workspace", "agent", "user"],
      tool_default: "read_only",
      tools: {},
      default_install: true,
    },
  },
  api_connections: {},
  egress: [
    {
      kind: "allow",
      host: "status.example.com",
      port: 443,
      methods: ["GET", "HEAD"],
      path_patterns: [],
    },
  ],
  settings: { web_search: true },
};

const SETTINGS_LIST =
  "The database's rows, disabled ones included, by id. A credential is shown as `stored` with its `last4`; never a value. `state`: `needs_value` (stored, no value yet), `unresolved` (the credential did not resolve on the replica that answered), `disabled`, else `active`. Changes nothing.";

const SETTINGS_CREATE =
  "The credential is the value in the request, required and at least 8 characters, sealed under this row alone in the same transaction as the row; a row is never made without it. The destination never changes after: another one is a new id. An id ever used (disabled rows count) is 409 `already_exists`; an entry the catalog's rules refuse is 400 `invalid_entry`.";

const SETTINGS_CREDENTIAL =
  "Seals a new value for a row that stores its own: rotating it or giving a `needs_value` row its first. Running sessions are not stopped. A repository with no credential of its own is 409 `not_stored`, a disabled row 409 `disabled`, except a disabled connection with no value yet, which takes its first so it can be enabled again. Writes a `set_settings_credential` receipt naming the last four characters.";

const SETTINGS_DISABLE_CONNECTION =
  "Nothing is deleted: the id stays taken and the stored value stays sealed. Agent settings on it stop running anything until it is enabled again. Disabling one already disabled is 409 `disabled`.";

const SETTINGS_ENABLE_CONNECTION =
  "Brings a disabled connection back: agent settings on it run again once the installation settings are read again. It is refused with 409 `not_disabled` when the row is in use, 409 `definition_active` when another connection in use is exactly what this one is (disable that one first), and 409 `needs_value` when its stored value is gone (disabling keeps it, so this is rare). The destination never changes. Writes an `enable_connection` receipt.";

const SETTINGS_CHANGE_EXAMPLE = (id: string) => ({
  id,
  receipt_id: "019a0000-0000-7000-8000-0000000000f3",
});

const SETTINGS_CONNECTION_EXAMPLE = {
  id: "anthropic-console",
  origin: "console",
  state: "active",
  kind: "anthropic",
  endpoint: "https://api.anthropic.com",
  billing: "per_token",
  auth_kind: "api_key",
  models: ["claude-sonnet-5-6", "claude-haiku-5-5"],
  credential: { source: "stored", last4: "x9Qa" },
  created_at: "2026-11-04T03:00:00.000Z",
  disabled_at: null,
  model_billing: [
    {
      model: "claude-sonnet-5-6",
      billing: "per_token",
      basis: "table",
      changed_by: null,
      changed_at: null,
    },
    {
      model: "claude-haiku-5-5",
      billing: "per_token",
      basis: "table",
      changed_by: null,
      changed_at: null,
    },
  ],
};

const CONNECTIONS_ID_PARAMETER = "The model connection's id.";

export const installationSettingsApi = defineApi({
  exportInstallationSettings: {
    method: "get",
    path: "/v1/installation/settings/export",
    tag: "Installation settings",
    summary: "The settings as one file, without a secret value",
    description:
      "A workspace owner (`installation.settings.manage`), signed in; an API key is 403 whatever its scopes. A version 2 document of the settings another installation can take: model connections, repositories, the workspace's MCP servers and API connections, its allowed and blocked addresses, and under `settings` each setting of one value that differs from its default. Disabled and removed entries are left out, so this is the active settings to copy, not a backup, and so is what the caller may not see. A model connection's, a repository's or an API connection's secret value comes back as its `last4`, never the value; an MCP server's sign-ins, OAuth client and tool list are not in it, nor is anything that belongs to one agent. `digest` is the SHA-256 of the document's canonical JSON, `last4` included. Changes nothing. Each call hands out a copy, so each leaves a row of its own in the audit log. To see how much the file holds without one, read `/v1/installation/settings/export/counts`.",
    auth: "session",
    success: {
      status: 200,
      schema: exportSettingsResponseSchema,
      description: "The document and its digest.",
      example: {
        document: SETTINGS_DOCUMENT_EXAMPLE,
        digest: `sha256:${"0".repeat(64)}`,
      },
    },
    errors: [401, 403, 503],
  },
  countInstallationSettingsExport: {
    method: "get",
    path: "/v1/installation/settings/export/counts",
    tag: "Installation settings",
    summary: "How much an export would hold",
    description:
      "A workspace owner (`installation.settings.manage`), signed in; an API key is 403 whatever its scopes. The number of entries in each part of the document that `/v1/installation/settings/export` answers now, and none of what they say. A part the caller may not see is absent. The audit log counts it as an ordinary read, not as an export.",
    auth: "session",
    success: {
      status: 200,
      schema: settingsExportCountsSchema,
      description: "A number for each part of the document.",
      example: {
        connections: 1,
        repositories: 2,
        mcp_servers: 1,
        api_connections: 0,
        egress: 3,
        settings: 4,
      },
    },
    errors: [401, 403, 503],
  },
  listInstallationSettingsTodo: {
    method: "get",
    path: "/v1/installation/settings/todo",
    tag: "Installation settings",
    summary: "Entries that wait for a person before they are usable",
    description:
      "A workspace owner (`installation.settings.manage`), signed in; an API key is 403 whatever its scopes. Worked out from what is here now, however it came to be: a model connection or an API connection without its `key`, a repository without its `token`, and an imported MCP server nobody connected here yet (`sign_in`, or `check` for one that takes no sign-in). `address` is null when it cannot be read as one, and never holds a URL's user name, password or query.",
    auth: "session",
    success: {
      status: 200,
      schema: settingsTodoSchema,
      description: "Each entry and what it needs.",
      example: {
        items: [
          {
            kind: "mcp_server",
            id: "linear",
            address: "https://mcp.linear.app/mcp",
            need: "sign_in",
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  importInstallationSettings: {
    method: "post",
    path: "/v1/installation/settings/import",
    parameters: {
      dry_run:
        "`true` checks the document and answers as an import would, writing nothing.",
    },
    tag: "Installation settings",
    summary: "Add the entries of a settings document the installation lacks",
    description:
      "A workspace owner (`installation.settings.manage`), signed in; an API key is 403 whatever its scopes. Adds each entry whose id no row holds, in one transaction, and writes an `import_connection` or `import_repository` receipt for each. An id held with the same content is `unchanged` (`inactive` when that row is disabled or removed: it stays so), and nothing is overwritten: an id held with other content, a GitHub App repository another id already holds, or a new stored entry whose id already has a value is 409 REVISION_CONFLICT (`details.reason_code: settings_conflict`, `details.entries`) and nothing changes. A credential is `stored: true` only: an entry naming `value_env` or `secret_id` is 400 `invalid_document`, its message naming the field. A `stored: true` entry always means its own row's value and runs once the value is set (`needs_value`). A wrong outline (`version`, the top-level keys) is 400 with `details.issues`; an entry the settings rules refuse is 400 `invalid_document`. The installation catalog MCP is retired: a non-empty `mcp_servers` is 400 `invalid_document` naming its servers and no value; an empty or missing one is accepted. A connection's `model_billing` sets some of its `models` to `per_token` or `none` as the console does one: a model it does not list, `none` on an endpoint whose name is not on the internal network, or `per_token` for a model the price data do not price is 400 `invalid_document`. A connection's `model_rates` gives some of its `models` the operator's own rates, as the console's `rates` do. Such a model is `per_token` unless `model_billing` sets it to `none`, which an export then names beside its rates. Both name a model as its calls reach it: what they set for a name that calls another model, such as `opus`, is left out, and `unused_model_costs` answers each such name with the model to set it for. An added connection that charges nothing for a model the price data price answers `warning: paid_model_zeroed` with `zeroed_models` by connection, and its receipt names them. An added repository is kept, and granted, as `private` or `public` by what its git host's name resolves to now, as a new connection's endpoint is: a git host at an address a repository may never be fetched from (loopback, metadata, the installation's own) is 400 `address_not_allowed`, a name that does not resolve is 503 `endpoint_unreachable`, and while the installation's own addresses cannot be told it is 503 `installation_hosts_unavailable` or `installation_hosts_pending`; nothing changes. `dry_run=true` answers the same without writing. A version 2 document moves the other settings too, each entry under the permission its own screen needs. Something held here otherwise is never replaced: a setting of one value is added only while it is still the default here. An added MCP server is `unchecked`: nothing uses it until an owner connects it here. An allowed address is judged as one added by hand, and a private one is left out. Without `skip_conflicts` one entry that cannot be added refuses the whole import with the same 409. With `skip_conflicts=true`, `dry_run=true` answers `plan`: what it would `add`, `keep` and `leave` out, and why; applying then needs that plan's `digest` (400 `digest_required`), leaves those entries out and writes the rest, all or nothing. When the settings here changed since, nothing is written: 409 `settings_changed` with the new `details.plan`. A document of a later version is 400 `invalid_document` with `details.problem: newer_version`. A body over 1 MiB is 413.",
    auth: "session",
    query: importSettingsQuerySchema,
    body: settingsDocumentSchema,
    requestExample: SETTINGS_DOCUMENT_EXAMPLE,
    success: {
      status: 200,
      schema: importSettingsResponseSchema,
      description: "What was added, and what was there already.",
      example: {
        outcome: "applied",
        added: ["connection:anthropic-console", "repository:docs-site"],
        unchanged: ["connection:anthropic-main"],
        inactive: [],
        needs_value: ["connection:anthropic-console"],
        receipt_ids: [
          "019a0000-0000-7000-8000-0000000000f1",
          "019a0000-0000-7000-8000-0000000000f2",
        ],
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  listSettingsConnections: {
    method: "get",
    path: "/v1/installation/settings/connections",
    tag: "Installation settings",
    summary: "The provider connections, from the file and the console",
    description: `${SETTINGS_MANAGERS} ${SETTINGS_LIST} \`refusals\` is what the provider refuses now, and since when: its key (\`model\` null, a 401) or one model to it (a 403). What agents do unasked (summaries, interjections, look-arounds, routines, achievement judgments) does not call it until its key is replaced, a call a person asked for is answered, or an owner has it tried again.`,
    auth: "session",
    success: {
      status: 200,
      schema: listSettingsConnectionsResponseSchema,
      description:
        "Every connection of a kind this build accepts, by id. A stored row of a removed kind is left out.",
      example: {
        items: [SETTINGS_CONNECTION_EXAMPLE],
        credential_hosts: null,
        endpoint_defaults: { anthropic: "https://api.anthropic.com" },
      },
    },
    errors: [401, 403, 503],
  },
  createSettingsConnection: {
    method: "post",
    path: "/v1/installation/settings/connections",
    tag: "Installation settings",
    summary: "Make a provider connection with a key typed in",
    description: `${SETTINGS_MANAGERS} ${SETTINGS_CREATE} An empty \`endpoint\` is stored as the kind's default from \`endpoint_defaults\`; a kind with none answers \`400\` \`invalid_entry\`. Writes a \`create_connection\` receipt.`,
    auth: "session",
    body: createSettingsConnectionRequestSchema,
    requestExample: {
      id: "anthropic-console",
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth_kind: "api_key",
      value: "example-key",
    },
    success: {
      status: 201,
      schema: settingsChangeResponseSchema,
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-console"),
    },
    errors: [400, 401, 403, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  listSettingsModelPrices: {
    method: "get",
    path: "/v1/installation/settings/model-prices",
    tag: "Installation settings",
    summary: "The price tables this release charges by",
    description: `${SETTINGS_MANAGERS} Every name the platform's Claude, OpenAI, length-tier and route price tables price, in USD per million tokens, with the rates and multiples past the standard ones. The rates an operator set on an enabled connection lead the list, naming the connection.`,
    auth: "session",
    success: {
      status: 200,
      schema: listSettingsModelPricesResponseSchema,
      description: "The names and their rates.",
      example: {
        items: [
          {
            model: "claude-sonnet-5-6",
            input: 2,
            output: 10,
            cache_read: 0.1,
            cache_write: 2.5,
            cache_write_long: 4,
            operator_connection: null,
            long_context: [],
            speeds: {},
            us_multiplier: 1.1,
            max_prompt_tokens: null,
          },
        ],
        web_search_usd: 0.01,
      },
    },
    errors: [401, 403, 503],
  },
  getSettingsConnectionImpact: {
    method: "get",
    path: "/v1/installation/settings/connections/{id}/impact",
    params: settingsIdParamsSchema,
    parameters: { id: CONNECTIONS_ID_PARAMETER },
    tag: "Installation settings",
    summary: "What disabling a connection would leave without a model",
    description: `${SETTINGS_MANAGERS} Counts, read when the confirmation opens: the active agents whose active settings run on this connection, the sessions not yet failed or stopped that run on it, and whether a workspace's achievement judge setting names the connection. Counts only, no names. Changes nothing; disabling is never blocked by it. \`404\` for an id the console does not hold.`,
    auth: "session",
    success: {
      status: 200,
      schema: settingsConnectionImpactResponseSchema,
      description: "The counts for the connection.",
      example: {
        id: "anthropic-console",
        agent_count: 3,
        session_count: 1,
        judge_used: false,
      },
    },
    errors: [401, 403, 404, 503],
  },
  setSettingsConnectionCredential: {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/credential",
    params: settingsIdParamsSchema,
    parameters: { id: CONNECTIONS_ID_PARAMETER },
    tag: "Installation settings",
    summary: "Replace a connection's stored key",
    description: `${SETTINGS_MANAGERS} ${SETTINGS_CREDENTIAL} A stored connection of a kind this release no longer runs is 409 \`kind_unsupported\`.`,
    auth: "session",
    body: setSettingsCredentialRequestSchema,
    requestExample: { value: "example-key" },
    success: {
      status: 200,
      schema: settingsChangeResponseSchema,
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-console"),
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  setSettingsConnectionModels: {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/models",
    params: settingsIdParamsSchema,
    parameters: { id: CONNECTIONS_ID_PARAMETER },
    tag: "Installation settings",
    summary: "Set the models agents may name on a connection",
    description: `${SETTINGS_MANAGERS} Adds \`add_models\` to the connection's \`models\` and takes \`remove_models\` out (at most 64 in the end, else 409 \`too_many_models\`; none twice in a list); the rest of the list stays as it is saved. A request that sends the whole list in \`models\` is taken only when that is the saved list already, and is 409 \`list_changed\` otherwise. Changes that field only: the connection's definition stays. Settings saved afterwards check their card's model against the new list. A session whose model was taken off the list finishes the turn it is running and starts no other: its messages wait, its stream says which model left which connection, and they run, oldest first, only once the model is listed again and one more message is sent to the session. A disabled connection is 409 \`disabled\`, a stored one of a kind this release no longer runs 409 \`kind_unsupported\`. When the connection charges nothing for a listed model the price data price (its definition's \`billing: none\`, or the model's own setting), the answer says \`warning: paid_model_zeroed\` with \`zeroed_models\`, and so does the receipt. Writes a \`set_connection_models\` receipt.`,
    auth: "session",
    body: setConnectionModelsRequestSchema,
    requestExample: {
      add_models: ["claude-haiku-5-5"],
      remove_models: ["claude-sonnet-5-6"],
    },
    success: {
      status: 200,
      schema: settingsChangeResponseSchema,
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-main"),
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  setSettingsConnectionModelBilling: {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/model-billing",
    params: settingsIdParamsSchema,
    parameters: { id: CONNECTIONS_ID_PARAMETER },
    tag: "Installation settings",
    summary: "Set how one model of a connection is charged",
    description: `${SETTINGS_MANAGERS} Sets one model the connection's \`models\` call to \`per_token\` or \`none\`, beside its definition as the models are: the list answers it in \`model_billing\` with \`basis: admin\`, who and when. \`model\` is the name its calls reach it by, which \`model_billing\` gives as \`called_model\` for a name of the list that calls another: a name such as \`opus\` or one ending in \`[1m]\` is 400 \`invalid_entry\`, its message naming the model to set. \`none\` is 400 \`invalid_entry\` on a connection that is not on the internal network; \`per_token\` is 400 \`invalid_entry\` for a model the price tables and the LiteLLM snapshot do not price, whose calls could not be charged, unless \`rates\` come with it; a model the connection does not list is 400 \`invalid_entry\`. \`rates\` are the operator's own, in USD per million tokens as decimal strings from \`0\` to \`10000\` with at most 6 decimal places (another value is 400 naming the range): \`input\` and \`output\`, and the cache parts, each left out charged from \`input\`. They come only for a model the price tables do not price (else 400 \`invalid_entry\`), and the list answers them in the model's \`rates\`. With \`none\` nobody is billed: calls take what they would cost at these rates from the agent's monthly budget, and without rates they take nothing (\`priced: false\` in the list); a write without \`rates\` drops the model's rates. Send the \`billing\` and \`rates\` the list gave as \`expected_model_billing\`: when they are not the model's now, or a request without it would change them, the answer is 409 \`settings_changed\` and nothing changes. A call that asked for the model is priced by them from its next open, recorded \`priced_by: admin\` with \`price_version\` \`admin@<when they were set>\`, even when the answer names a model nothing prices; an answer naming a model the price tables price is charged the dearer of the two. Making a model the price data price cost nothing answers \`warning: paid_model_zeroed\` with \`zeroed_models\`. A call reads the setting from its next open; a session keeps what it shows as unbilled, and its pause after many tokens, from when it was accepted. A disabled connection is 409 \`disabled\`, a stored one of a kind this release no longer runs 409 \`kind_unsupported\`. Writes a \`set_connection_model_billing\` receipt with the model, \`billing\` and the \`previous\` charge.`,
    auth: "session",
    body: setConnectionModelBillingRequestSchema,
    requestExample: {
      model: "claude-sonnet-5-6",
      billing: "none",
      expected_model_billing: { billing: "per_token" },
    },
    success: {
      status: 200,
      schema: settingsChangeResponseSchema,
      description:
        "The entry's id, the change's receipt, and a warning when a priced model now costs nothing.",
      example: {
        ...SETTINGS_CHANGE_EXAMPLE("lite-internal"),
        warning: "paid_model_zeroed",
        zeroed_models: ["claude-sonnet-5-6"],
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  discoverSettingsConnectionModels: {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/models/discover",
    params: settingsIdParamsSchema,
    parameters: { id: CONNECTIONS_ID_PARAMETER },
    tag: "Installation settings",
    summary: "Read the models a connection's provider lists now",
    description: `${SETTINGS_MANAGERS} Asks the provider behind the connection, with the connection's own key, which models it serves: \`GET /v1/models\` on the endpoint (Anthropic page by page with \`anthropic-version\`; LiteLLM as listed). Answers the ids in the provider's order, Anthropic's \`display_name\`, which ones the connection already saves (\`selected\`), and the saved ones the provider no longer lists (\`missing\`). Writes nothing and no receipt: saving stays \`POST /v1/installation/settings/connections/{id}/models\`. The key, the request's headers and the provider's body never come back or reach the log. No env list decides whether the endpoint is called: its registered network does. It must be https unless the connection is registered as private: else 400 \`url_insecure\`; an address the outbound policy refuses, one of the installation's own among them, is 400 \`address_not_allowed\`; for a connection that is not on the internal network, 503 \`installation_hosts_pending\` while the installation's own addresses cannot be told, as a public address may be one of them. The provider refusing the key is 400 \`provider_unauthorized\`; any other non-2xx answer below 500, a redirect included, is 400 \`provider_answered\` (\`details.provider_status\`); a provider that sends the key back is 400 \`credential_reflected\`. Unreachable or 5xx is 503 \`provider_unreachable\`, an unreadable list 503 \`provider_failed\`, a credential this replica has not resolved yet 503 \`credential_unresolved\`. A disabled connection is 409 \`disabled\`, one without its value 409 \`needs_value\`, an \`openai_decisions\` one or a stored one of a kind this release no longer runs 409 \`kind_unsupported\`, before any provider call; an id the console does not hold is 404.`,
    auth: "session",
    success: {
      status: 200,
      schema: discoverConnectionModelsResponseSchema,
      description: "The provider's models, marked against the saved list.",
      example: {
        models: [
          {
            id: "claude-sonnet-5-6",
            display_name: "Claude Sonnet 5.6",
            selected: true,
          },
          {
            id: "claude-haiku-5-5",
            display_name: "Claude Haiku 5.5",
            selected: false,
          },
        ],
        missing: ["claude-sonnet-5-5"],
        skipped: 0,
        truncated: false,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  disableSettingsConnection: {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/disable",
    params: settingsIdParamsSchema,
    parameters: { id: CONNECTIONS_ID_PARAMETER },
    tag: "Installation settings",
    summary: "Disable a provider connection",
    description: `${SETTINGS_MANAGERS} ${SETTINGS_DISABLE_CONNECTION} A connection of a kind this release no longer runs is still disabled, and is not enabled again. Writes a \`disable_connection\` receipt.`,
    auth: "session",
    success: {
      status: 200,
      schema: settingsChangeResponseSchema,
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-console"),
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  enableSettingsConnection: {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/enable",
    params: settingsIdParamsSchema,
    parameters: { id: CONNECTIONS_ID_PARAMETER },
    tag: "Installation settings",
    summary: "Enable a disabled provider connection again",
    description: `${SETTINGS_MANAGERS} ${SETTINGS_ENABLE_CONNECTION} A stored connection of a kind this release no longer runs is 409 \`kind_unsupported\`: it may only be disabled.`,
    auth: "session",
    success: {
      status: 200,
      schema: settingsChangeResponseSchema,
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-console"),
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  retrySettingsConnection: {
    method: "post",
    path: "/v1/installation/settings/connections/{id}/retry",
    params: settingsIdParamsSchema,
    parameters: { id: CONNECTIONS_ID_PARAMETER },
    tag: "Installation settings",
    summary: "Let agents call a connection its provider refused again",
    description: `${SETTINGS_MANAGERS} Clears the connection's \`refusals\`, so what agents do unasked goes out on it again. Calls no provider: the next call it refuses stops them again. A disabled connection is 409 \`disabled\`. Writes a \`retry_connection\` receipt.`,
    auth: "session",
    success: {
      status: 200,
      schema: settingsChangeResponseSchema,
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("anthropic-console"),
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  listSettingsRepositories: {
    method: "get",
    path: "/v1/installation/settings/repositories",
    tag: "Installation settings",
    summary: "The repositories that name their own GitHub App",
    description: `${SETTINGS_MANAGERS} Each repository in use that names its own GitHub App and installation, by id; one on the App registered in the console is in \`GET /v1/workspaces/{id}/github-repositories\`. The App's private key is shown as its \`last4\` (null until it is set), never the value. \`state\`: \`needs_value\` (no key yet), \`unresolved\` (the key did not resolve on the replica that answered), else \`active\`. Changes nothing.`,
    auth: "session",
    success: {
      status: 200,
      schema: listSettingsRepositoriesResponseSchema,
      description: "Every such repository.",
      example: {
        items: [
          {
            id: "platform-app",
            url: "https://github.example.com/acme/platform-app.git",
            app_id: 4242,
            installation_id: 77,
            state: "active",
            credential: { source: "stored", last4: "x9Qa" },
            created_at: "2026-11-04T03:00:00.000Z",
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  setSettingsRepositoryCredential: {
    method: "post",
    path: "/v1/installation/settings/repositories/{id}/credential",
    params: settingsIdParamsSchema,
    tag: "Installation settings",
    summary: "Replace a repository's stored credential",
    description: `Owners (\`workspace.manage\`), signed in; an API key is 403 whatever its scopes. ${SETTINGS_CREDENTIAL} For a repository naming its own GitHub App the value is the App's private key: anything but an RSA private key PEM is 400 \`invalid_private_key\`, and the repository's id, App and installation stay as they are. A repository using the App registered in the console is 404. The value is in no response, log or error.`,
    auth: "session",
    body: setSettingsCredentialRequestSchema,
    requestExample: { value: "example-token" },
    success: {
      status: 200,
      schema: settingsChangeResponseSchema,
      description: "The entry's id and the change's receipt.",
      example: SETTINGS_CHANGE_EXAMPLE("platform-app"),
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
});
