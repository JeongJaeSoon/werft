import { createHash } from "node:crypto";
import {
  calledModel,
  canonicalJsonOfJson,
  type ImportSettingsResponse,
  type ModelRates,
  modelRatesSchema,
  RETIRED_CATALOG_MCP_MESSAGE,
} from "@werft-ai/contracts";
import { z } from "zod";
import { repoRefOf } from "../action/ports/forge.ts";
import {
  BILLING_NONE_ENDPOINT_MESSAGE,
  billingFitsEndpoint,
  type CatalogProviderConfig,
  type CatalogRepositoryConfig,
  catalogConnectionsSchema,
  connectionKindOf,
  connectionNetworkOf,
  describeConfigError,
  isRegisteredGitHubApp,
  REMOVED_CREDENTIAL_FIELDS,
  REMOVED_CREDENTIAL_MESSAGE,
  type StoredOwnerKind,
  sessionCatalogConfigSchema,
} from "../catalog/index.ts";
import {
  type ModelBilling,
  modelBillingRefusal,
  paidModelsZeroed,
} from "../limits/index.ts";

/**
 * The installation's settings as one document without a secret value:
 * connections and repositories, each entry in the shape its file gave it. A
 * value the database stores is marked `stored: true` (with its `last4` on
 * export) and is never named: an imported `stored` entry always means its
 * own row, so a document cannot point one row at another's value.
 * `mcp_servers` is still read so an older export with none imports, but the
 * installation catalog MCP is retired.
 */
export const SETTINGS_DOCUMENT_VERSION = 1;

export type SettingsKind = Exclude<StoredOwnerKind, "mcp">;

type Provider = CatalogProviderConfig;

/** A connection's models, kept beside its definition. */
export type ConnectionModels = { models: string[] };

/** The entries as rows hold them: `stored` is `<kind>:<id>`. */
export type SettingsEntries = {
  connections: Record<string, Provider>;
  /** By connection id; a connection absent here offers no model. */
  connection_models?: Record<string, ConnectionModels>;
  /** By connection id: what the operator set some models' charge to. */
  connection_model_billing?: Record<string, Record<string, ModelBilling>>;
  /**
   * By connection id: the operator's own rates. Each model is `per_token`
   * unless `connection_model_billing` names it `none`.
   */
  connection_model_rates?: Record<string, Record<string, ModelRates>>;
  /**
   * By connection id: the names a document set a charge for that call another
   * model. What it set is left out.
   */
  connection_unused_models?: Record<string, readonly string[]>;
  repositories: Record<string, CatalogRepositoryConfig>;
};

export type SettingsDocument = {
  version: typeof SETTINGS_DOCUMENT_VERSION;
  connections: Record<string, unknown>;
  repositories: Record<string, unknown>;
};

export class SettingsDocumentError extends Error {
  override name = "SettingsDocumentError";
  constructor(
    message: string,
    /** The part of the document it is about, where one is known. */
    readonly field?: string,
    readonly problem?: "newer_version" | "retired_mcp",
  ) {
    super(message);
  }
}

/**
 * A document naming any installation catalog MCP server is refused whole,
 * naming the servers and never a value.
 */
export function refuseCatalogMcp(names: readonly string[]): void {
  if (names.length === 0) return;
  throw new SettingsDocumentError(
    `The settings document is invalid: mcp_servers (${[...names].sort().join(", ")}): ${RETIRED_CATALOG_MCP_MESSAGE}`,
    "mcp_servers",
    "retired_mcp",
  );
}

const documentShape = z
  .object({
    version: z.literal(SETTINGS_DOCUMENT_VERSION),
    connections: z.record(z.string().min(1), z.unknown()).default({}),
    repositories: z.record(z.string().min(1), z.unknown()).default({}),
    mcp_servers: z.record(z.string().min(1), z.unknown()).default({}),
  })
  .strict();

const storedMark = z
  .object({ stored: z.literal(true), last4: z.string().optional() })
  .passthrough();

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The entry with its document `stored: true` turned into its own row's
 * reference. A `stored` that is not `true` is refused here, before the
 * catalog schema would take a string naming another row, and so is a
 * reference to the deployment's env or Secrets Manager.
 */
function ownStored(
  kind: SettingsKind,
  id: string,
  entry: unknown,
  path: string,
): unknown {
  if (!isObject(entry) || !isObject(entry.auth)) return entry;
  for (const field of REMOVED_CREDENTIAL_FIELDS) {
    if (Object.hasOwn(entry.auth, field)) {
      throw new SettingsDocumentError(
        `${path}.auth.${field} ${REMOVED_CREDENTIAL_MESSAGE}`,
      );
    }
  }
  if (!Object.hasOwn(entry.auth, "stored")) return entry;
  if (!storedMark.safeParse(entry.auth).success) {
    throw new SettingsDocumentError(
      `${path}.auth.stored must be true: a stored value always belongs to its own entry`,
    );
  }
  const { last4: _last4, ...auth } = entry.auth;
  return { ...entry, auth: { ...auth, stored: `${kind}:${id}` } };
}

function ownedAll(
  kind: SettingsKind,
  section: string,
  entries: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(entries).map(([id, entry]) => [
      id,
      ownStored(kind, id, entry, `${section}.${id}`),
    ]),
  );
}

/**
 * The entry with an empty endpoint given its kind's default, or left out
 * for the catalog schema to refuse when the kind has none. An endpoint the
 * entry names stays as it is, so an export reads back unchanged.
 */
function endpointOrDefault(id: string, entry: unknown): unknown {
  if (!isObject(entry)) return entry;
  const { endpoint: named, ...rest } = entry;
  const empty =
    named === undefined || (typeof named === "string" && named.trim() === "");
  if (!empty) return entry;
  const kind = connectionKindOf(entry.kind);
  const endpoint = kind?.endpointDefault ?? undefined;
  if (endpoint === undefined) {
    // The schema would only say "expected string, received undefined".
    if (kind !== undefined) {
      throw new SettingsDocumentError(
        `The settings document is invalid: connections.${id}.endpoint: a ${String(entry.kind)} connection needs an endpoint, it has no default address`,
      );
    }
    return rest;
  }
  if (!billingFitsEndpoint({ billing: entry.billing, endpoint })) {
    throw new SettingsDocumentError(
      `The settings document is invalid: connections.${id}.billing: ${BILLING_NONE_ENDPOINT_MESSAGE}`,
    );
  }
  return { ...rest, endpoint };
}

const connectionModelsSchema = z
  .object({ models: z.array(z.string().min(1).max(128)).max(64).optional() })
  .strict();

/**
 * Each connection entry without its `models`, which a row keeps beside its
 * definition, and the models apart. A document an earlier version exported
 * may still name `model_families`: it is read and dropped.
 */
function splitModels(entries: Record<string, unknown>): {
  definitions: Record<string, unknown>;
  models: Record<string, ConnectionModels>;
  billing: Record<string, unknown>;
  rates: Record<string, unknown>;
} {
  const definitions: Record<string, unknown> = {};
  const models: Record<string, ConnectionModels> = {};
  const billing: Record<string, unknown> = {};
  const rates: Record<string, unknown> = {};
  for (const [id, entry] of Object.entries(entries)) {
    if (!isObject(entry)) {
      definitions[id] = entry;
      continue;
    }
    const {
      models: list,
      model_families: _dropped,
      model_billing: set,
      model_rates: rated,
      ...definition
    } = entry;
    definitions[id] = definition;
    if (set !== undefined) billing[id] = set;
    if (rated !== undefined) rates[id] = rated;
    if (list === undefined) continue;
    const parsed = connectionModelsSchema.safeParse({ models: list });
    if (!parsed.success) {
      throw new SettingsDocumentError(
        `The settings document is invalid: connections.${id}.${describeConfigError(parsed.error)}`,
      );
    }
    const unique = [...new Set(parsed.data.models ?? [])];
    if (unique.length !== (parsed.data.models ?? []).length) {
      throw new SettingsDocumentError(
        `The settings document is invalid: connections.${id}.models: must not repeat a model`,
      );
    }
    models[id] = { models: unique };
  }
  return { definitions, models, billing, rates };
}

const modelBillingSchema = z.record(
  z.string().min(1).max(128),
  z.enum(["per_token", "none"]),
);

/**
 * Of the names `set` gives a charge, the models that are charged by it: those
 * the connection's list calls, by their own names. Another name of one goes to
 * `unused`, and a name of none is refused.
 */
function chargedModels(
  set: Record<string, unknown>,
  listed: readonly string[],
  path: string,
  unused: Set<string>,
): string[] {
  const called = new Set(listed.map(calledModel));
  return Object.keys(set).filter((model) => {
    if (!called.has(calledModel(model))) {
      throw new SettingsDocumentError(
        `${path}.${model}: not one of the connection's models`,
      );
    }
    if (calledModel(model) === model) return true;
    unused.add(model);
    return false;
  });
}

/**
 * Each connection's `model_billing`, checked as the console checks one
 * model's: only for a model the connection's list calls, `none` only inside
 * the operator's network (by the endpoint's name, as an imported row has no
 * network), `per_token` only for a model the price data prices.
 */
function modelBillingsOf(
  billing: Record<string, unknown>,
  connections: Record<string, Provider>,
  models: Record<string, ConnectionModels>,
  rated: Record<string, Record<string, ModelRates>>,
  unusedOf: (id: string) => Set<string>,
): Record<string, Record<string, ModelBilling>> {
  const checked: Record<string, Record<string, ModelBilling>> = {};
  for (const [id, set] of Object.entries(billing)) {
    const path = `The settings document is invalid: connections.${id}.model_billing`;
    const parsed = modelBillingSchema.safeParse(set);
    if (!parsed.success) {
      throw new SettingsDocumentError(
        `${path}: ${describeConfigError(parsed.error)}`,
      );
    }
    const connection = connections[id];
    if (connection?.kind === "openai_decisions") {
      throw new SettingsDocumentError(`${path}: a judgment is always priced`);
    }
    const network = connectionNetworkOf({ endpoint: connection?.endpoint });
    const kept: Record<string, ModelBilling> = {};
    const listed = models[id]?.models ?? [];
    for (const model of chargedModels(
      parsed.data,
      listed,
      path,
      unusedOf(id),
    )) {
      const value = parsed.data[model] as ModelBilling;
      const hasRates = rated[id]?.[model] !== undefined;
      const refused = modelBillingRefusal(model, value, network, hasRates);
      if (refused !== null) {
        throw new SettingsDocumentError(`${path}.${model}: ${refused}`);
      }
      kept[model] = value;
    }
    if (Object.keys(kept).length > 0) checked[id] = kept;
  }
  return checked;
}

const modelRatesDocumentSchema = z.record(
  z.string().min(1).max(128),
  modelRatesSchema,
);

/**
 * Each connection's `model_rates`, checked as the console checks a model's
 * rates: only for a model the connection's list calls and no price table names,
 * and never on the judge's connection. A model with rates is `per_token`
 * unless `model_billing` names it `none`.
 */
function modelRatesOf(
  rates: Record<string, unknown>,
  connections: Record<string, Provider>,
  models: Record<string, ConnectionModels>,
  unusedOf: (id: string) => Set<string>,
): Record<string, Record<string, ModelRates>> {
  const checked: Record<string, Record<string, ModelRates>> = {};
  for (const [id, set] of Object.entries(rates)) {
    const path = `The settings document is invalid: connections.${id}.model_rates`;
    const parsed = modelRatesDocumentSchema.safeParse(set);
    if (!parsed.success) {
      throw new SettingsDocumentError(
        `${path}: ${describeConfigError(parsed.error)}`,
      );
    }
    const connection = connections[id];
    if (connection?.kind === "openai_decisions") {
      throw new SettingsDocumentError(`${path}: a judgment is always priced`);
    }
    const network = connectionNetworkOf({ endpoint: connection?.endpoint });
    const listed = models[id]?.models ?? [];
    const kept: Record<string, ModelRates> = {};
    for (const model of chargedModels(
      parsed.data,
      listed,
      path,
      unusedOf(id),
    )) {
      const refused = modelBillingRefusal(model, "per_token", network, true);
      if (refused !== null) {
        throw new SettingsDocumentError(`${path}.${model}: ${refused}`);
      }
      kept[model] = parsed.data[model] as ModelRates;
    }
    if (Object.keys(kept).length > 0) checked[id] = kept;
  }
  return checked;
}

function resolvedConnections(
  entries: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(entries).map(([id, entry]) => [
      id,
      endpointOrDefault(id, entry),
    ]),
  );
}

/** A document under the file catalog's rules, entries as rows hold them. */
export function parseSettingsDocument(input: unknown): SettingsEntries {
  if (isObject(input) && Object.hasOwn(input, "profiles")) {
    throw new SettingsDocumentError(
      "The settings document is invalid: `profiles` is no longer part of a settings document, because run profiles were removed; delete it and list each connection's models under connections.<id>.models",
    );
  }
  const shape = documentShape.safeParse(input);
  if (!shape.success) {
    throw new SettingsDocumentError(
      `The settings document is invalid: ${describeConfigError(shape.error)}`,
    );
  }
  const document = shape.data;
  const split = splitModels(document.connections);
  const connections = catalogConnectionsSchema.safeParse(
    resolvedConnections(
      ownedAll("connection", "connections", split.definitions),
    ),
  );
  if (!connections.success) {
    throw new SettingsDocumentError(
      `The settings document is invalid: connections.${describeConfigError(connections.error)}`,
    );
  }
  refuseCatalogMcp(Object.keys(document.mcp_servers));
  const catalog = sessionCatalogConfigSchema.safeParse({
    repositories: ownedAll("repository", "repositories", document.repositories),
  });
  if (!catalog.success) {
    throw new SettingsDocumentError(
      `The settings document is invalid: ${describeConfigError(catalog.error)}`,
    );
  }
  const unused = new Map<string, Set<string>>();
  const unusedOf = (id: string) => {
    const names = unused.get(id) ?? new Set<string>();
    unused.set(id, names);
    return names;
  };
  const rates = modelRatesOf(
    split.rates,
    connections.data,
    split.models,
    unusedOf,
  );
  const billing = modelBillingsOf(
    split.billing,
    connections.data,
    split.models,
    rates,
    unusedOf,
  );
  const unusedModels = [...unused].flatMap(([id, names]) =>
    names.size === 0 ? [] : [[id, [...names]] as const],
  );
  return {
    connections: connections.data,
    connection_models: split.models,
    ...(Object.keys(billing).length === 0
      ? {}
      : { connection_model_billing: billing }),
    ...(Object.keys(rates).length === 0
      ? {}
      : { connection_model_rates: rates }),
    ...(unusedModels.length === 0
      ? {}
      : { connection_unused_models: Object.fromEntries(unusedModels) }),
    repositories: catalog.data.repositories,
  };
}

function exported(
  entry: { auth?: unknown },
  last4: string | undefined,
): Record<string, unknown> {
  const { auth, ...rest } = entry as Record<string, unknown>;
  if (!isObject(auth) || typeof auth.stored !== "string") return { ...entry };
  return {
    ...rest,
    auth: {
      ...auth,
      stored: true,
      ...(last4 === undefined ? {} : { last4 }),
    },
  };
}

/**
 * The document for `entries`; `last4` gives a stored value's last four
 * characters by its reference, for the reader to tell values apart.
 */
export function settingsDocumentOf(
  entries: SettingsEntries,
  last4: ReadonlyMap<string, string> = new Map(),
): SettingsDocument {
  const section = <T extends { auth?: unknown }>(
    values: Record<string, T>,
  ): Record<string, unknown> =>
    Object.fromEntries(
      Object.keys(values)
        .sort()
        .map((id) => {
          const entry = values[id] as T;
          const auth = entry.auth as { stored?: unknown } | undefined;
          return [
            id,
            exported(
              entry,
              typeof auth?.stored === "string"
                ? last4.get(auth.stored)
                : undefined,
            ),
          ];
        }),
    );
  const connections = section(entries.connections);
  for (const [id, models] of Object.entries(entries.connection_models ?? {})) {
    const entry = connections[id];
    if (!isObject(entry)) continue;
    connections[id] = { ...entry, models: [...models.models] };
  }
  for (const [id, set] of Object.entries(
    entries.connection_model_billing ?? {},
  )) {
    const entry = connections[id];
    if (!isObject(entry) || Object.keys(set).length === 0) continue;
    connections[id] = { ...entry, model_billing: { ...set } };
  }
  for (const [id, set] of Object.entries(
    entries.connection_model_rates ?? {},
  )) {
    const entry = connections[id];
    if (!isObject(entry) || Object.keys(set).length === 0) continue;
    connections[id] = { ...entry, model_rates: { ...set } };
  }
  return {
    version: SETTINGS_DOCUMENT_VERSION,
    connections,
    repositories: section(entries.repositories),
  };
}

/** What a reviewer compares two exports by. */
export function settingsDocumentDigest(document: SettingsDocument): string {
  return `sha256:${createHash("sha256").update(canonicalJsonOfJson(document)).digest("hex")}`;
}

/** Persisted discriminators also identify legacy rows without authenticating them. */
export type RepositoryAuthKind =
  | "github_app"
  | "none"
  | "basic"
  | "bearer"
  | "github_app_explicit";

export function repositoryAuthKindOf(repository: {
  auth?: { kind: string } | undefined;
}): RepositoryAuthKind {
  const { auth } = repository;
  if (auth === undefined) return "none";
  if (auth.kind === "basic" || auth.kind === "bearer") return auth.kind;
  return isRegisteredGitHubApp(auth) ? "github_app" : "github_app_explicit";
}

/**
 * Where an entry's credential comes from: null for none (a public
 * repository, the console's App), `stored` for the database's own value.
 */
export function credentialSourceOf(entry: { auth?: unknown }): "stored" | null {
  const auth = entry.auth;
  return isObject(auth) && typeof auth.stored === "string" ? "stored" : null;
}

/**
 * A repository row's `owner`/`name`: a GitHub App row's is the GitHub
 * repository it is found by; any other row's is the URL's last two path
 * segments, or empty, and only labels it.
 */
export function repositoryNameOf(repository: CatalogRepositoryConfig): {
  owner: string;
  name: string;
} {
  if (repository.auth?.kind === "github_app") {
    return repoRefOf(repository.url) ?? { owner: "", name: "" };
  }
  const segments = new URL(repository.url).pathname
    .replace(/\.git\/?$/, "")
    .split("/")
    .filter((segment) => segment !== "");
  const [owner, name] = segments.slice(-2);
  return owner !== undefined && name !== undefined
    ? { owner, name }
    : { owner: "", name: "" };
}

export type ExistingSettingsEntry = {
  /** The row as an entry would be: compared with the document's. */
  entry: unknown;
  /** Disabled or removed rows count as taken: an id is never reused. */
  active: boolean;
  /** For a stored row: whether its value is set. */
  has_value: boolean;
};

export type ExistingSettings = {
  connections: ReadonlyMap<string, ExistingSettingsEntry>;
  repositories: ReadonlyMap<string, ExistingSettingsEntry>;
  /**
   * Stored values already sealed under a `<kind>:<id>`: a new row on that
   * id would take a value someone set for another destination.
   */
  stored_values: ReadonlySet<string>;
};

/** A connection with its models and what they charge, which its row keeps apart. */
export type SettingsConnectionEntry = {
  entry: Provider;
  models?: ConnectionModels | undefined;
  modelBilling?: Record<string, ModelBilling> | undefined;
  modelRates?: Record<string, ModelRates> | undefined;
  /** Names its document set a charge for that call another model: left out. */
  unusedModels?: readonly string[] | undefined;
};

export type SettingsImportAdd =
  | ({ kind: "connection"; id: string } & SettingsConnectionEntry)
  | { kind: "repository"; id: string; entry: CatalogRepositoryConfig };

/**
 * An added connection's models the price data prices that it would charge
 * nothing for: its definition's `billing: none`, or its own `model_billing`.
 */
export function zeroedModelsOfAdd(add: SettingsImportAdd): string[] {
  if (add.kind !== "connection") return [];
  return paidModelsZeroed(add.models?.models ?? [], {
    billing: add.entry.billing,
    billingOverrides: add.modelBilling,
  });
}

/**
 * What an import's answer tells of the charges its connections were added
 * with: the priced models that cost nothing, and for each name whose charge
 * was left out, the model it calls, which is where to set it.
 */
export function importedCosts(
  adds: readonly SettingsImportAdd[],
): Pick<
  ImportSettingsResponse,
  "warning" | "zeroed_models" | "unused_model_costs"
> {
  const zeroed = adds.flatMap((add) => {
    const models = zeroedModelsOfAdd(add);
    return models.length === 0 ? [] : [[add.id, models]];
  });
  const unused = adds.flatMap((add) =>
    add.kind !== "connection" || !add.unusedModels?.length
      ? []
      : [
          [
            add.id,
            Object.fromEntries(
              add.unusedModels.map((name) => [name, calledModel(name)]),
            ),
          ],
        ],
  );
  return {
    ...(zeroed.length === 0
      ? {}
      : {
          warning: "paid_model_zeroed",
          zeroed_models: Object.fromEntries(zeroed),
        }),
    ...(unused.length === 0
      ? {}
      : { unused_model_costs: Object.fromEntries(unused) }),
  };
}

export type SettingsImportPlan = {
  add: SettingsImportAdd[];
  /** `<kind>:<id>`, as for every list below. Active rows only. */
  unchanged: string[];
  /** Same content as a disabled or removed row, which stays so. */
  inactive: string[];
  /** Stored entries with no value yet: they run once the console sets one. */
  needs_value: string[];
  /**
   * Same id, other content; a GitHub repository another id already holds;
   * or a new stored entry whose id already has a value.
   */
  conflicts: string[];
};

const sameEntry = (a: unknown, b: unknown) =>
  canonicalJsonOfJson(a) === canonicalJsonOfJson(b);

/**
 * What importing `incoming` over `existing` does. Nothing is written when
 * `conflicts` is non-empty: the caller applies `add` only when it is empty.
 */
export function planSettingsImport(
  incoming: SettingsEntries,
  existing: ExistingSettings,
): SettingsImportPlan {
  const plan: SettingsImportPlan = {
    add: [],
    unchanged: [],
    inactive: [],
    needs_value: [],
    conflicts: [],
  };
  const visit = (
    kind: SettingsImportAdd["kind"],
    entries: Record<string, { auth?: unknown }>,
    rows: ReadonlyMap<string, ExistingSettingsEntry>,
  ) => {
    for (const [id, entry] of Object.entries(entries).sort(([a], [b]) =>
      a < b ? -1 : 1,
    )) {
      const ref = `${kind}:${id}`;
      const source = credentialSourceOf(entry);
      const row = rows.get(id);
      if (row !== undefined) {
        const same = sameEntry(row.entry, entry);
        if (!same) {
          plan.conflicts.push(ref);
          continue;
        }
        if (!row.active) {
          plan.inactive.push(ref);
          continue;
        }
        plan.unchanged.push(ref);
        if (source === "stored" && !row.has_value) plan.needs_value.push(ref);
        continue;
      }
      if (source === "stored") {
        if (existing.stored_values.has(ref)) {
          plan.conflicts.push(ref);
          continue;
        }
        plan.needs_value.push(ref);
      }
      const models =
        kind === "connection" ? incoming.connection_models?.[id] : undefined;
      const modelBilling =
        kind === "connection"
          ? incoming.connection_model_billing?.[id]
          : undefined;
      const modelRates =
        kind === "connection"
          ? incoming.connection_model_rates?.[id]
          : undefined;
      const unusedModels =
        kind === "connection"
          ? incoming.connection_unused_models?.[id]
          : undefined;
      plan.add.push({
        kind,
        id,
        entry,
        ...(models === undefined ? {} : { models }),
        ...(modelBilling === undefined ? {} : { modelBilling }),
        ...(modelRates === undefined ? {} : { modelRates }),
        ...(unusedModels === undefined ? {} : { unusedModels }),
      } as SettingsImportAdd);
    }
  };
  visit("connection", incoming.connections, existing.connections);
  visit("repository", incoming.repositories, existing.repositories);

  // The console App's rows are found by owner/name, one row each.
  const appNames = new Map<string, string>();
  for (const [id, row] of existing.repositories) {
    const entry = row.entry as CatalogRepositoryConfig;
    if (!row.active || !isObject(entry) || typeof entry.url !== "string") {
      continue;
    }
    if (repositoryAuthKindOf(entry) !== "github_app") continue;
    appNames.set(githubFullName(entry.url), id);
  }
  plan.add = plan.add.filter((add) => {
    if (add.kind !== "repository") return true;
    if (repositoryAuthKindOf(add.entry) !== "github_app") return true;
    const fullName = githubFullName(add.entry.url);
    if (appNames.has(fullName)) {
      plan.conflicts.push(`repository:${add.id}`);
      return false;
    }
    appNames.set(fullName, add.id);
    return true;
  });
  plan.conflicts.sort();
  return plan;
}

export function githubFullName(url: string): string {
  const { owner, name } = repoRefOf(url) ?? { owner: "", name: "" };
  return `${owner}/${name}`.toLowerCase();
}
