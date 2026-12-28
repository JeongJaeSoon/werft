import {
  type ApiConnectionFile,
  apiConnectionFileSchema,
  apiConnectionHeaderSchema,
  canonicalJsonOfJson,
  type EgressEntryMethod,
  egressFileSchema,
  type MaskingRuleFile,
  type McpServerFile,
  maskingRuleFileSchema,
  maskingRuleNameSchema,
  mcpServerFileSchema,
  mcpServerIdSchema,
  type SettingsNeed,
  type SettingsPlanAdd,
  type SettingsPlanLeave,
  type SettingsTransferKind,
} from "@werft-ai/contracts";
import { ENTRY_METHODS, READ_ONLY_METHODS } from "@werft-ai/system";
import type { z } from "zod";
import { SessionServiceError } from "../access-control/index.ts";
import { unusableEnvNames } from "../agents/index.ts";
import {
  type CatalogRepositoryConfig,
  connectionNetworkOf,
  describeConfigError,
  GITHUB_API_BASE,
  isRegisteredGitHubApp,
} from "../catalog/index.ts";
import {
  mcpAddressInFile,
  mcpServerNeed,
  workspaceMcpServerShapeProblem,
} from "../extensions/index.ts";
import {
  type EgressEntryRules,
  egressEntryRulesOf,
  egressHostOf,
  egressHostsOpening,
  egressWildcardOf,
} from "../workers/index.ts";
import {
  credentialSourceOf,
  githubFullName,
  parseSettingsDocument,
  repositoryAuthKindOf,
  type SettingsConnectionEntry,
  SettingsDocumentError,
  type SettingsEntries,
  settingsDocumentOf,
  zeroedModelsOfAdd,
} from "./settings-document.ts";

// How each list of a settings file reads, and what makes one of its entries
// the same as, or other than, one held here.

export type Leave = {
  reason: SettingsPlanLeave["reason"];
  fields?: string[];
};

/** An entry in use here, or another the file adds. */
export type Held<E> = { id: string; entry: E | null };

export type TransferList<E> = {
  kind: Exclude<SettingsTransferKind, "setting">;
  /** Its part of a version 2 file. Throws SettingsDocumentError. */
  parse(document: Record<string, unknown>): Map<string, E>;
  /** Its part of an export, from the entries in use. */
  file(
    entries: ReadonlyMap<string, E>,
    last4: ReadonlyMap<string, string>,
  ): unknown;
  /** Where it points, with nothing a URL could hide a secret in. */
  address(id: string, entry: E): string | null;
  /** Where else its calls go, as saved; null when `address` says it all. */
  apiAddress?(entry: E): string | null;
  /** The parts that make it another thing than the one held under its id. */
  differs(file: E, held: E): string[];
  /**
   * Why it cannot be added, whatever its id, beside what is `here` and what
   * the file has `added` before it.
   */
  refuses?(
    id: string,
    entry: E,
    here: readonly Held<E>[],
    added: readonly Held<E>[],
  ): Leave | null;
  need(entry: E): SettingsNeed | null;
  /** What it opens beyond a new entry's defaults; `network` once judged. */
  notes(
    id: string,
    entry: E,
    network?: "public" | "private",
  ): SettingsPlanAdd["notes"];
  /** What a reader has to see of it beside its address. */
  value?(entry: E): unknown;
};

const same = (a: unknown, b: unknown) =>
  canonicalJsonOfJson(a ?? null) === canonicalJsonOfJson(b ?? null);

/** Those of `parts` whose two values differ, by name. */
const differing = (parts: Record<string, [unknown, unknown]>): string[] =>
  Object.entries(parts).flatMap(([name, [a, b]]) => (same(a, b) ? [] : [name]));

const invalid = (path: string, message: string) =>
  new SettingsDocumentError(
    `The settings document is invalid: ${path}: ${message}`,
    path,
  );

function parsed<S extends z.ZodType>(
  schema: S,
  value: unknown,
  path: string,
): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw invalid(path, describeConfigError(result.error));
  return result.data;
}

const recordOf = (value: unknown) =>
  Object.entries((value ?? {}) as Record<string, unknown>);

/** A URL without its userinfo, query and fragment. */
export function shownAddress(url: unknown): string | null {
  if (typeof url !== "string" || !URL.canParse(url)) return null;
  const { protocol, host, pathname } = new URL(url);
  return `${protocol}//${host}${pathname === "/" ? "" : pathname}`;
}

/** Versions 1 and 2 write these two alike. */
const catalogOf = (document: Record<string, unknown>) =>
  parseSettingsDocument({
    version: 1,
    connections: document.connections ?? {},
    repositories: document.repositories ?? {},
  });

const connections: TransferList<SettingsConnectionEntry> = {
  kind: "connection",
  parse(document) {
    const read = catalogOf({ connections: document.connections });
    return new Map(
      Object.entries(read.connections).map(([id, entry]) => [
        id,
        {
          entry,
          models: read.connection_models?.[id],
          modelBilling: read.connection_model_billing?.[id],
          modelRates: read.connection_model_rates?.[id],
        },
      ]),
    );
  },
  file(held, last4) {
    const entries: Required<SettingsEntries> = {
      connections: {},
      connection_models: {},
      connection_model_billing: {},
      connection_model_rates: {},
      repositories: {},
    };
    for (const [id, one] of held) {
      entries.connections[id] = one.entry;
      if (one.models?.models.length) entries.connection_models[id] = one.models;
      if (one.modelBilling)
        entries.connection_model_billing[id] = one.modelBilling;
      if (one.modelRates) entries.connection_model_rates[id] = one.modelRates;
    }
    return settingsDocumentOf(entries, ownLast4("connection", last4))
      .connections;
  },
  address: (_id, { entry }) => shownAddress(entry.endpoint),
  // Its models and their charges change over its life; what it points at not.
  differs: ({ entry: a }, { entry: b }) => {
    const { endpoint, auth, ...rest } = a;
    const { endpoint: heldEndpoint, auth: heldAuth, ...heldRest } = b;
    return differing({
      address: [endpoint, heldEndpoint],
      auth: [auth, heldAuth],
      value: [rest, heldRest],
    });
  },
  need: () => "key",
  notes: (id, entry) => [
    ...(connectionNetworkOf({ endpoint: entry.entry.endpoint }) === "private"
      ? (["private_address"] as const)
      : []),
    ...(zeroedModelsOfAdd({ kind: "connection", id, ...entry }).length > 0
      ? (["zero_cost"] as const)
      : []),
  ],
};

const ownLast4 = (kind: string, last4: ReadonlyMap<string, string>) =>
  new Map([...last4].map(([id, value]) => [`${kind}:${id}`, value] as const));

const repositories: TransferList<CatalogRepositoryConfig> = {
  kind: "repository",
  parse: (document) =>
    new Map(
      Object.entries(
        catalogOf({ repositories: document.repositories }).repositories,
      ),
    ),
  // No last four: a private key file ends the same whichever key it holds.
  file: (held) =>
    settingsDocumentOf({
      connections: {},
      repositories: Object.fromEntries(held),
    }).repositories,
  address: (_id, { url }) => shownAddress(url),
  apiAddress({ url, auth }) {
    if (isRegisteredGitHubApp(auth)) return null;
    const base = auth.api_base ?? GITHUB_API_BASE;
    return base === GITHUB_API_BASE &&
      new URL(url).origin === "https://github.com"
      ? null
      : base;
  },
  differs: (a, b) =>
    differing({
      address: [a.url, b.url],
      branch: [a.branch, b.branch],
      auth: [a.auth, b.auth],
    }),
  // The console App's rows are found by owner/name, one row each.
  refuses(_id, entry, here, added) {
    if (repositoryAuthKindOf(entry) !== "github_app") return null;
    const name = githubFullName(entry.url);
    return [...here, ...added].some(
      ({ entry: other }) =>
        other !== null &&
        repositoryAuthKindOf(other) === "github_app" &&
        githubFullName(other.url) === name,
    )
      ? { reason: "same_repository" }
      : null;
  },
  need: (entry) =>
    credentialSourceOf(entry) === "stored" ? "private_key" : null,
  notes: (_id, _entry, network) =>
    network === "private" ? ["private_address"] : [],
};

const sorted = <T>(items: readonly T[]) => [...items].sort();

const withoutQuery = (url: string) => url.split("?", 1)[0];

/** Tools it lets agents call that its default would not. */
const allowedTools = ({ tool_default, tools }: McpServerFile) =>
  tool_default === "allow_all"
    ? []
    : sorted(Object.keys(tools).filter((name) => tools[name] === "allow"));

const mcpServers: TransferList<McpServerFile> = {
  kind: "mcp_server",
  parse: (document) =>
    new Map(
      recordOf(document.mcp_servers).map(([name, value]) => {
        const path = `mcp_servers.${name}`;
        parsed(mcpServerIdSchema, name, path);
        const entry = parsed(mcpServerFileSchema, value, path);
        return [name, { ...entry, url: mcpAddressInFile(entry.url) }];
      }),
    ),
  file: (held) =>
    Object.fromEntries(
      sorted([...held]).map(([name, entry]) => [
        name,
        { ...entry, url: mcpAddressInFile(entry.url) },
      ]),
    ),
  address: (_name, { url }) => shownAddress(url),
  value: (entry) => ({ allowed_tools: allowedTools(entry) }),
  // Which tools it allows is this installation's own choice, as a
  // connection's models are.
  differs: (a, b) =>
    differing({
      // No file says what follows the `?`, so it cannot tell two apart.
      address: [withoutQuery(a.url), withoutQuery(b.url)],
      auth: [
        [a.auth_kind, sorted(a.accepted_auth_kinds)],
        [b.auth_kind, sorted(b.accepted_auth_kinds)],
      ],
    }),
  refuses(name, { url }) {
    const problem = workspaceMcpServerShapeProblem(name, url);
    return problem === null
      ? null
      : { reason: problem === "name_reserved" ? "bad_name" : "bad_address" };
  },
  need: mcpServerNeed,
  notes: (_name, entry) => [
    ...(connectionNetworkOf({ endpoint: entry.url }) === "private"
      ? (["private_address"] as const)
      : []),
    ...(entry.tool_default === "allow_all" ? (["all_tools"] as const) : []),
    ...(allowedTools(entry).length > 0 ? (["more_tools"] as const) : []),
  ],
};

/** The methods and paths as a saved row reads: refused here, never there. */
function rulesOf(
  entry: { methods?: EgressEntryMethod[] | undefined; path_patterns: string[] },
  path: string,
): EgressEntryRules {
  try {
    return egressEntryRulesOf(entry);
  } catch (error) {
    if (error instanceof SessionServiceError) {
      throw invalid(`${path}.path_patterns`, error.message);
    }
    throw error;
  }
}

/** Both in the order a file writes them, whatever order it had. */
const narrowed = (rules: EgressEntryRules) => ({
  methods: [...(rules.methods ?? ENTRY_METHODS)],
  path_patterns: rules.pathPatterns,
});

const connectionHosts = ({ hosts }: ApiConnectionFile) =>
  sorted(hosts.map(({ host, port }) => `${host}:${port}`));

const apiConnections: TransferList<ApiConnectionFile> = {
  kind: "api_connection",
  parse: (document) =>
    new Map(
      recordOf(document.api_connections).map(([name, value]) => {
        const path = `api_connections.${name}`;
        if (name !== name.trim() || name.length > 64) {
          throw invalid(
            path,
            "a name is 1 to 64 characters with no space around",
          );
        }
        const entry = parsed(apiConnectionFileSchema, value, path);
        for (const field of entry.fields) {
          const named =
            field.placement === "header"
              ? apiConnectionHeaderSchema.safeParse(field.param_name).success
              : field.placement === "bearer" && field.param_name === null;
          if (!named)
            throw invalid(
              `${path}.fields`,
              "a key goes as `bearer`, with no param_name, or in the `header` that param_name names",
            );
          if (
            field.fake_length !== null &&
            field.fake_length < field.fake_prefix.length + 14
          ) {
            throw invalid(
              `${path}.fields`,
              "fake_length leaves fewer than 14 characters after fake_prefix",
            );
          }
        }
        const rules = narrowed(rulesOf(entry, path));
        // With neither named, none is written in: the key goes as is allowed.
        return entry.methods === undefined && rules.path_patterns.length === 0
          ? [name, entry]
          : [name, { ...entry, ...rules }];
      }),
    ),
  // Not even a part of a key is told anywhere, so none is here.
  file: (held) => Object.fromEntries(sorted([...held])),
  address: (_name, entry) => connectionHosts(entry).join(", "),
  value: ({ methods = [...READ_ONLY_METHODS], path_patterns }) => ({
    methods,
    path_patterns,
  }),
  differs: (a, b) => {
    const fields = (entry: ApiConnectionFile) =>
      entry.fields
        .map(({ field_no, env_name, placement, param_name }) => ({
          field_no,
          env_name,
          placement,
          param_name,
        }))
        .sort((one, other) => one.field_no - other.field_no);
    return differing({
      address: [connectionHosts(a), connectionHosts(b)],
      auth: [fields(a), fields(b)],
      methods: [a.methods, b.methods],
      paths: [sorted(a.path_patterns), sorted(b.path_patterns)],
    });
  },
  // Two of one variable name would meet in a session.
  refuses(_name, { fields }, here, added) {
    const names = fields.map((it) => it.env_name);
    if (
      unusableEnvNames(Object.fromEntries(names.map((it) => [it, ""]))).length
    )
      return { reason: "bad_name" };
    const taken = new Set(
      [...here, ...added].flatMap(
        ({ entry }) => entry?.fields.map((it) => it.env_name) ?? [],
      ),
    );
    return names.some((it) => taken.has(it))
      ? { reason: "different", fields: ["env_name"] }
      : null;
  },
  need: () => "key",
  notes: (_name, entry) =>
    entry.hosts.some(
      ({ host, port }) =>
        connectionNetworkOf({ endpoint: `https://${host}:${port}` }) ===
        "private",
    )
      ? ["private_address"]
      : [],
};

/** An address of the whole workspace, as a file writes one. */
export type EgressEntry = {
  kind: "allow" | "block";
  host: string;
  port: number;
  /** Empty for a block, which shuts every one. */
  methods: EgressEntryMethod[];
  path_patterns: string[];
};

/** One row's identity: what it does, where, and for which requests. */
export function egressEntryId(entry: EgressEntry): string {
  const all =
    entry.kind === "block" || entry.methods.length === ENTRY_METHODS.length;
  return [
    `${entry.kind} ${entry.host}:${entry.port}`,
    ...(all ? [] : [entry.methods.join(",")]),
    ...entry.path_patterns,
  ].join(" ");
}

const egress: TransferList<EgressEntry> = {
  kind: "egress",
  parse(document) {
    const rows = (document.egress ?? []) as unknown[];
    return new Map(
      rows.map((value, index) => {
        const path = `egress.${index}`;
        const row = parsed(egressFileSchema, value, path);
        // One that is no host stays as written, and is left out as such.
        const host =
          (row.host.startsWith("*.")
            ? egressWildcardOf(row.host)
            : egressHostOf(row.host)) ?? row.host;
        const entry: EgressEntry = {
          kind: row.kind,
          host,
          port: row.port,
          ...(row.kind === "block"
            ? { methods: [], path_patterns: [] }
            : narrowed(rulesOf(row, path))),
        };
        return [egressEntryId(entry), entry];
      }),
    );
  },
  file: (held) =>
    sorted([...held.keys()]).map((id) => {
      const { methods, path_patterns, ...address } = held.get(
        id,
      ) as EgressEntry;
      return address.kind === "block"
        ? address
        : { ...address, methods, path_patterns };
    }),
  address: (_id, { host, port }) => `${host}:${port}`,
  differs: () => [],
  // What is blocked here a file never opens, nor the other way round.
  refuses(_id, { kind, host, port }, here) {
    if (egressHostOf(host) !== host && egressWildcardOf(host) !== host) {
      return { reason: "bad_address" };
    }
    const against = kind === "allow" ? egressHostsOpening(host) : [host];
    return here.some(
      ({ entry }) =>
        entry !== null &&
        entry.kind !== kind &&
        entry.port === port &&
        against.includes(entry.host),
    )
      ? { reason: "different", fields: ["kind"] }
      : null;
  },
  need: () => null,
  notes: (_id, { kind }) => (kind === "allow" ? ["widens_access"] : []),
  value: ({ kind, methods, path_patterns }) => ({
    kind,
    methods,
    path_patterns,
  }),
};

const maskingRules: TransferList<MaskingRuleFile> = {
  kind: "masking_rule",
  parse(document) {
    const rules = new Map<string, MaskingRuleFile>();
    for (const [written, value] of recordOf(document.masking_rules)) {
      const path = `masking_rules.${written}`;
      const name = parsed(maskingRuleNameSchema, written, path);
      if (rules.has(name)) throw invalid(path, "two rules have this name");
      rules.set(name, parsed(maskingRuleFileSchema, value, path));
    }
    return rules;
  },
  file: (held) => Object.fromEntries(sorted([...held])),
  address: () => null,
  differs: (a, b) =>
    differing({
      regex: [a.regex, b.regex],
      blocks_push: [a.blocks_push, b.blocks_push],
    }),
  need: () => null,
  notes: () => [],
  value: (entry) => entry,
};

/** By the list's definition id, in the order a plan tells them. */
export const TRANSFER_LISTS = {
  connections,
  repositories,
  mcp_servers: mcpServers,
  api_connections: apiConnections,
  egress,
  masking_rules: maskingRules,
} as const;
export type TransferListId = keyof typeof TRANSFER_LISTS;

/** The same, for code that takes any of them. */
export const anyTransferLists = Object.entries(TRANSFER_LISTS) as unknown as [
  TransferListId,
  TransferList<unknown>,
][];
