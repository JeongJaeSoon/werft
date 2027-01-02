import type {
  AuthorizationAction,
  CreateSettingsConnectionRequest,
  DiscoverConnectionModelsResponse,
  ListSettingsConnectionsResponse,
  ListSettingsModelPricesResponse,
  ListSettingsRepositoriesResponse,
  SetConnectionModelBillingRequest,
  SettingsChangeResponse,
  SettingsConnection,
  SettingsConnectionImpactResponse,
  SettingsCredentialView,
  SettingsEntryOrigin,
  SettingsEntryState,
  SettingsModelBilling,
  SettingsRepository,
} from "@werft-ai/contracts";
import {
  CONNECTION_MODELS_MAX,
  calledModel,
  connectionKindSchema,
  type SetConnectionModelsRequest,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
  requirePermittedOnceConfirmed,
  SECRET_STORE_OFF,
  SessionServiceError,
} from "../access-control/index.ts";
import type { TeamActor } from "../access-control/ports/team-store.ts";
import {
  BILLING_NONE_ENDPOINT_MESSAGE,
  billingFitsEndpoint,
  type CatalogConnection,
  CatalogCredentialError,
  type CatalogProviderConfig,
  CONNECTION_ENDPOINT_DEFAULTS,
  type ConnectionNetwork,
  connectionKindOf,
  connectionNetworkOf,
  isRegisteredGitHubApp,
  listProviderModels,
  MIN_CREDENTIAL_BYTES,
  ModelDiscoveryError,
  resolveCredential,
} from "../catalog/index.ts";
import {
  type InstallationHostsCause,
  installationHostsRefusal,
} from "../extensions/ports/installation-hosts.ts";
import { rsaPrivateKey } from "../github/index.ts";
import {
  listModelPrices,
  modelBillingOf,
  modelBillingRefusal,
  modelHasPrice,
  storedModelRates,
  WEB_SEARCH_MICRO_USD,
} from "../limits/index.ts";
import { LIST_CHANGED, listChangeOf } from "../list-change.ts";
import type { OutboundHttp } from "../ports/outbound-http.ts";
import type {
  SettingsConsoleResult,
  SettingsDocumentStore,
  SettingsRow,
} from "./ports/settings-document-store.ts";
import {
  type SettingsKind as DocumentSettingsKind,
  parseSettingsDocument,
  SettingsDocumentError,
  type SettingsEntries,
  type SettingsImportAdd,
} from "./settings-document.ts";

type Provider = CatalogProviderConfig;
type SettingsKind = Exclude<DocumentSettingsKind, "repository">;
type GitHubAppAuthView = Parameters<typeof isRegisteredGitHubApp>[0];

// Repositories are a workspace owner's, as the store's writers are;
// the console only replaces the key of one naming its own GitHub App.
const ACTION: Record<DocumentSettingsKind, AuthorizationAction> = {
  connection: "installation.settings.manage",
  repository: "workspace.manage",
};

/**
 * What a new connection's endpoint resolves to, every address judged: the
 * network the row is kept as, or why it may not be registered.
 * `address_not_allowed`: an address that is never reached (metadata,
 * loopback, link-local, the installation's own), or public and private
 * answers mixed. `unreachable`: the name did not resolve.
 */
export type EndpointNetwork =
  | { network: ConnectionNetwork }
  | {
      problem:
        | "address_not_allowed"
        | "unreachable"
        /** A private endpoint, and the installation's own hosts are not known. */
        | "installation_hosts_unavailable"
        /** A public endpoint, and the installation's own hosts are not known. */
        | "installation_hosts_pending";
      /** Why they are not known, where something says. */
      cause?: InstallationHostsCause;
    };

const OUTRANKED = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "The caller no longer holds the role this setting needs",
    undefined,
    { reason_code: "role" },
  );

function credentialOf(
  auth: unknown,
  last4: string | null,
): SettingsCredentialView {
  return auth !== null &&
    typeof auth === "object" &&
    typeof (auth as Record<string, unknown>).stored === "string"
    ? { source: "stored", last4 }
    : { source: "none" };
}

/** What modelBillingOf reads of a stored connection row. */
function billingInputsOf(provider: Provider, row: SettingsRow) {
  return {
    billing: provider.billing,
    billingOverrides: Object.fromEntries(
      Object.entries(row.billingOverrides ?? {}).map(([model, set]) => [
        model,
        set.billing,
      ]),
    ),
    rates: storedModelRates(row.billingOverrides),
    network: connectionNetworkOf({
      network: row.network,
      endpoint: provider.endpoint,
    }),
  };
}

/**
 * Each listed model's charge and why, with who set it and when; none for
 * the achievement judge's connection, whose judgments are always priced. A
 * name that calls another model is charged as that one, and tells a value of
 * its own it was given as unused.
 */
function modelBillingView(
  provider: Provider,
  row: SettingsRow,
): SettingsModelBilling[] | undefined {
  if (provider.kind === "openai_decisions") return undefined;
  const inputs = billingInputsOf(provider, row);
  return (row.models ?? []).map((model) => {
    const called = calledModel(model);
    const set = row.billingOverrides?.[called];
    const unused = called === model ? undefined : row.billingOverrides?.[model];
    const charge = modelBillingOf(model, inputs);
    return {
      model,
      ...(called === model ? {} : { called_model: called }),
      ...(unused === undefined
        ? {}
        : {
            unused: {
              billing: unused.billing,
              ...(unused.rates === undefined ? {} : { rates: unused.rates }),
            },
          }),
      ...charge,
      ...(set?.rates === undefined ? {} : { rates: set.rates }),
      priced: modelHasPrice(model, inputs.rates),
      changed_by: set?.changed_by ?? null,
      changed_at: set?.changed_at ?? null,
    };
  });
}

/**
 * A connection's value as the catalog will take it, refused before it is
 * sealed: a value the catalog refuses would leave the row out on every
 * read. Counted in characters too, so the last four the console shows never
 * give away half of it.
 */
function headerValue(kind: SettingsKind, id: string, value: string): string {
  const path = `connections.${id}.auth`;
  const ref = { stored: `${kind}:${id}` };
  try {
    resolveCredential(path, ref, () => value);
    if ([...value].length < MIN_CREDENTIAL_BYTES) {
      throw new CatalogCredentialError(
        path,
        ref,
        `is shorter than ${MIN_CREDENTIAL_BYTES} characters`,
      );
    }
  } catch (error) {
    if (!(error instanceof CatalogCredentialError)) throw error;
    throw new SessionServiceError("BAD_REQUEST", error.message, undefined, {
      reason_code: "invalid_entry",
    });
  }
  return value;
}

/** Asking a connection's provider which models it serves. */
export type ConnectionDiscovery = {
  /** The connection with its credential resolved on this replica. */
  connection: (id: string) => CatalogConnection | undefined;
  /**
   * Resolves once `connection` reads the settings as stored now, a key
   * just changed on another replica included.
   */
  caughtUp?: () => Promise<void>;
  /** Why the API may not send a key to this endpoint; null when it may. */
  urlProblem: (url: string) => string | null;
  http: OutboundHttp;
  /**
   * For a connection registered as private, in place of `urlProblem` and
   * `http`: held to private addresses and off the installation's own,
   * as the egress proxy holds its calls.
   */
  privateHttp?: OutboundHttp;
  /**
   * For a connection registered as public, in place of `http`: judged
   * against the installation's own addresses on every request, and held
   * while they cannot be told.
   */
  publicHttp?: OutboundHttp;
  /** Ids, outcomes and counts only. */
  log?: (fields: Record<string, unknown>) => void;
};

/** listProviderModels, held to the rules of the connection's network. */
async function listConnectionModels(
  discovery: ConnectionDiscovery,
  { network, provider }: CatalogConnection,
) {
  const privateHttp = network === "private" ? discovery.privateHttp : undefined;
  const problem =
    privateHttp === undefined ? discovery.urlProblem(provider.endpoint) : null;
  if (problem !== null) {
    throw new SessionServiceError(
      "BAD_REQUEST",
      "This installation does not allow the connection's key to be sent to its endpoint",
      undefined,
      { reason_code: problem },
    );
  }
  return listProviderModels(
    provider,
    privateHttp ??
      (network === "public" ? discovery.publicHttp : undefined) ??
      discovery.http,
  );
}

/**
 * Whether the connection's provider refuses its key now, asked with the one
 * call that costs nothing. Only its 401 says so: a key may work and not be
 * allowed to list models, and a gateway may list none.
 */
export async function connectionKeyRefused(
  discovery: ConnectionDiscovery,
  id: string,
): Promise<boolean> {
  await discovery.caughtUp?.();
  const connection = discovery.connection(id);
  if (connection === undefined) return false;
  try {
    await listConnectionModels(discovery, connection);
    return false;
  } catch (error) {
    if (error instanceof ModelDiscoveryError) return error.status === 401;
    throw error;
  }
}

/**
 * The installation settings from the console: the owner makes connections
 * with a value they type, replaces that value or disables the row. Writes go through the settings
 * document store's own transaction and locks; no destination and no
 * operator reference is ever written here.
 */
export function createSettingsConsoleService(deps: {
  authorization: AuthorizationPolicy;
  store: SettingsDocumentStore;
  /** This replica's `<kind>:<id>` rows whose credential did not resolve. */
  leftOut: () => ReadonlyArray<{ entry: string }>;
  secretStoreOn: boolean;
  /** Reads the settings again after a write committed; never throws. */
  reread: () => Promise<void>;
  /**
   * Resolves a new connection's endpoint and judges it. Absent, nothing is
   * resolved and the row keeps no network: the proxy's lists then decide.
   */
  endpointNetwork?: (endpoint: string) => Promise<EndpointNetwork>;
  discovery: ConnectionDiscovery;
}) {
  const { store } = deps;

  async function writer(
    caller: Caller,
    kind: DocumentSettingsKind,
  ): Promise<TeamActor> {
    await requirePermitted(deps.authorization, caller, ACTION[kind], {
      kind: "workspace",
      id: caller.ownerId,
    });
    return personOf(caller);
  }

  function personOf(caller: Caller): TeamActor {
    const userId = caller.actor?.userId;
    const workspaceId = caller.actor?.workspaceId;
    if (caller.subject.principal?.kind !== "user" || !userId || !workspaceId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a signed-in person manages the installation settings",
        undefined,
        { reason_code: "role" },
      );
    }
    return { principal: caller, workspaceId, userId };
  }

  function stateOf(
    kind: DocumentSettingsKind,
    row: SettingsRow,
  ): SettingsEntryState {
    if (row.disabledAt !== null) return "disabled";
    const auth = (row.entry as { auth?: { stored?: unknown } }).auth;
    if (typeof auth?.stored === "string" && row.last4 === null) {
      return "needs_value";
    }
    const ref = `${kind}:${row.id}`;
    if (deps.leftOut().some((left) => left.entry === ref)) return "unresolved";
    return "active";
  }

  async function rowItems<T>(
    kind: DocumentSettingsKind,
    view: (
      id: string,
      entry: unknown,
      meta: {
        origin: SettingsEntryOrigin;
        state: SettingsEntryState;
        last4: string | null;
        created_at: string;
        disabled_at: string | null;
        models: readonly string[];
        row: SettingsRow;
      },
    ) => T | null,
  ): Promise<T[]> {
    const rows = await store.listRows(kind);
    const items: Array<{ id: string; item: T }> = [];
    for (const row of rows) {
      const item = view(row.id, row.entry, {
        origin: row.origin,
        state: stateOf(kind, row),
        last4: row.last4,
        created_at: row.createdAt.toISOString(),
        disabled_at: row.disabledAt?.toISOString() ?? null,
        models: row.models ?? [],
        row,
      });
      if (item !== null) items.push({ id: row.id, item });
    }
    return items
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(({ item }) => item);
  }

  function invalid(error: unknown): never {
    if (error instanceof SettingsDocumentError) {
      throw new SessionServiceError(
        "BAD_REQUEST",
        error.message.replace(/^The settings document is invalid: /, ""),
        undefined,
        { reason_code: "invalid_entry" },
      );
    }
    throw error;
  }

  function parsedConnection(
    id: string,
    entry: Record<string, unknown>,
  ): SettingsImportAdd {
    let entries: SettingsEntries;
    try {
      entries = parseSettingsDocument({
        version: 1,
        connections: { [id]: entry },
        repositories: {},
      });
    } catch (error) {
      invalid(error);
    }
    return {
      kind: "connection",
      id,
      entry: entries.connections[id] as Provider,
    };
  }

  async function settled(
    result: SettingsConsoleResult,
    id: string,
  ): Promise<SettingsChangeResponse> {
    switch (result.outcome) {
      case "done":
        await deps.reread();
        return {
          id,
          receipt_id: result.receiptId,
          ...((result.zeroedModels ?? []).length === 0
            ? {}
            : {
                warning: "paid_model_zeroed" as const,
                zeroed_models: [...(result.zeroedModels ?? [])],
              }),
        };
      case "actor_inactive":
        throw OUTRANKED();
      case "not_found":
        throw new SessionServiceError(
          "NOT_FOUND",
          `No settings row ${id} the console manages`,
        );
      case "conflict":
        if (result.reason === "list_changed") throw LIST_CHANGED();
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          result.reason === "already_exists"
            ? `${id} is taken: an id is never reused, even after it is disabled`
            : result.reason === "not_stored"
              ? `${id} holds no credential of its own to set`
              : result.reason === "not_disabled"
                ? `${id} is not disabled`
                : result.reason === "definition_active"
                  ? `${id} cannot be enabled: another connection in use is, or was, exactly what it is`
                  : result.reason === "needs_value"
                    ? `${id} cannot be enabled: its stored value is gone, make a new connection instead`
                    : result.reason === "kind_unsupported"
                      ? `${id}: a connection of this kind is no longer accepted; it may only be disabled`
                      : result.reason === "model_not_listed"
                        ? `${id} no longer lists the model`
                        : result.reason === "too_many_models"
                          ? `${id} would list more than ${CONNECTION_MODELS_MAX} models`
                          : `${id} is disabled`,
          undefined,
          { reason_code: result.reason },
        );
    }
  }

  async function create(
    caller: Caller,
    kind: SettingsKind,
    add: () => SettingsImportAdd,
    value: string,
    // After the role and the entry are checked: nothing is resolved for a
    // caller who may not write, or for an entry that would be refused.
    registered?: (
      entry: SettingsImportAdd,
    ) => Promise<
      { network: ConnectionNetwork; acknowledgedPrivate: boolean } | undefined
    >,
  ): Promise<SettingsChangeResponse> {
    const { actor, entry, checked, as } = await requirePermittedOnceConfirmed(
      deps.authorization,
      caller,
      ACTION[kind],
      { kind: "workspace", id: caller.ownerId },
      async () => {
        const actor = personOf(caller);
        const entry = add();
        const checked = headerValue(kind, entry.id, value);
        if (!deps.secretStoreOn) throw SECRET_STORE_OFF();
        return { actor, entry, checked, as: await registered?.(entry) };
      },
    );
    return settled(
      as === undefined
        ? await store.create(entry, checked, actor)
        : await store.create(entry, checked, actor, as),
      entry.id,
    );
  }

  const refused = (
    reason: string,
    message: string,
    code: "BAD_REQUEST" | "BACKEND_UNAVAILABLE" = "BAD_REQUEST",
  ) =>
    new SessionServiceError(code, message, undefined, { reason_code: reason });

  /**
   * The network a new connection is kept as, by what its endpoint resolves
   * to now. Private needs the caller's acknowledgement and is the only kind
   * that may be plain http or unbilled; the proxy holds the row to it on
   * every call after.
   */
  async function networkOf(
    id: string,
    provider: Provider,
    acknowledged: boolean,
  ): Promise<
    { network: ConnectionNetwork; acknowledgedPrivate: boolean } | undefined
  > {
    if (deps.endpointNetwork === undefined) return undefined;
    const judged = await deps.endpointNetwork(provider.endpoint);
    if ("problem" in judged) {
      if (
        judged.problem === "installation_hosts_unavailable" ||
        judged.problem === "installation_hosts_pending"
      ) {
        throw installationHostsRefusal(
          { ...judged, problem: judged.problem },
          (unknown) =>
            `connections.${id}.endpoint: ${unknown}; nothing was saved`,
        );
      }
      throw judged.problem === "unreachable"
        ? refused(
            "endpoint_unreachable",
            `connections.${id}.endpoint: the name did not resolve; nothing was saved`,
            "BACKEND_UNAVAILABLE",
          )
        : refused(
            "address_not_allowed",
            `connections.${id}.endpoint: resolves to an address a connection may never reach`,
          );
    }
    if (judged.network === "private") {
      if (!acknowledged) {
        throw refused(
          "private_address_unacknowledged",
          `connections.${id}.endpoint: is on the internal network. Werft sends this server each session's whole conversation and this connection's key; send acknowledge_private: true once you have checked it is a model server you run`,
        );
      }
      return { network: "private", acknowledgedPrivate: true };
    }
    if (new URL(provider.endpoint).protocol !== "https:") {
      throw refused(
        "url_insecure",
        `connections.${id}.endpoint: plain http is only for an endpoint on the internal network`,
      );
    }
    if (provider.billing === "none") {
      throw refused(
        "invalid_entry",
        `connections.${id}.billing: billing none needs an endpoint on the internal network`,
      );
    }
    return { network: "public", acknowledgedPrivate: false };
  }

  async function onRow(
    caller: Caller,
    kind: DocumentSettingsKind,
    id: string,
    write: (actor: TeamActor) => Promise<SettingsConsoleResult>,
  ): Promise<SettingsChangeResponse> {
    const actor = await writer(caller, kind);
    return settled(await write(actor), id);
  }

  return {
    async listModelPrices(
      caller: Caller,
    ): Promise<ListSettingsModelPricesResponse> {
      await writer(caller, "connection");
      // A disabled connection takes no call, so its rates price nothing.
      const operators = await rowItems("connection", (id, _entry, meta) =>
        meta.state === "disabled"
          ? null
          : {
              connection: id,
              rates: storedModelRates(meta.row.billingOverrides),
            },
      );
      return {
        items: listModelPrices(operators),
        web_search_usd: WEB_SEARCH_MICRO_USD / 1_000_000,
      };
    },

    async listConnections(
      caller: Caller,
    ): Promise<ListSettingsConnectionsResponse> {
      await writer(caller, "connection");
      const items = await rowItems<SettingsConnection>(
        "connection",
        (id, entry, meta) => {
          const provider = entry as Provider;
          // A kind this build no longer runs, as an older replica may still
          // write: the catalog reads it as invalid, and the list leaves it out.
          if (!connectionKindSchema.safeParse(provider.kind).success) {
            return null;
          }
          const view = modelBillingView(provider, meta.row);
          return {
            id,
            origin: meta.origin,
            state: meta.state,
            kind: provider.kind,
            endpoint: provider.endpoint,
            billing: provider.billing === "none" ? "none" : "per_token",
            auth_kind: provider.auth.kind,
            models: [...meta.models],
            credential: credentialOf(provider.auth, meta.last4),
            created_at: meta.created_at,
            disabled_at: meta.disabled_at,
            ...(view === undefined ? {} : { model_billing: view }),
            refusals: (meta.row.refusals ?? []).map(({ model, since }) => ({
              model,
              since: since.toISOString(),
            })),
          };
        },
      );
      return {
        items,
        // No list of the operator's opens a connection any more; kept, null,
        // for a console from before that still reads it.
        credential_hosts: null,
        endpoint_defaults: { ...CONNECTION_ENDPOINT_DEFAULTS },
      };
    },

    /** The repositories in use that name their own GitHub App. */
    async listRepositories(
      caller: Caller,
    ): Promise<ListSettingsRepositoriesResponse> {
      await writer(caller, "repository");
      const items = await rowItems<SettingsRepository>(
        "repository",
        (id, entry, meta) => {
          const { url, auth } = entry as { url: string; auth?: unknown };
          const app = (auth ?? {}) as {
            app_id?: unknown;
            installation_id?: unknown;
          };
          if (
            meta.disabled_at !== null ||
            typeof app.app_id !== "number" ||
            typeof app.installation_id !== "number"
          ) {
            return null;
          }
          return {
            id,
            url,
            app_id: app.app_id,
            installation_id: app.installation_id,
            state: meta.state,
            credential: credentialOf(auth, meta.last4),
            created_at: meta.created_at,
          };
        },
      );
      return { items };
    },

    async connectionImpact(
      caller: Caller,
      id: string,
    ): Promise<SettingsConnectionImpactResponse> {
      await writer(caller, "connection");
      const rows = await store.listRows("connection");
      if (!rows.some((row) => row.id === id)) {
        throw new SessionServiceError(
          "NOT_FOUND",
          `No settings row ${id} the console manages`,
        );
      }
      const use = await store.connectionUse({ connectionId: id });
      return {
        id,
        agent_count: use.agents,
        session_count: use.sessions,
        judge_used: use.judgeNamed,
      };
    },

    /**
     * Asks the connection's provider which models it serves, with the
     * connection's own key, and marks the saved ones. Writes nothing; the
     * endpoint is held to the rules of its registered network, as the
     * egress proxy holds the connection's calls, never to an env list.
     */
    async discoverConnectionModels(
      caller: Caller,
      id: string,
    ): Promise<DiscoverConnectionModelsResponse> {
      await writer(caller, "connection");
      const row = (await store.listRows("connection")).find(
        (listed) => listed.id === id,
      );
      if (row === undefined) {
        throw new SessionServiceError(
          "NOT_FOUND",
          `No settings row ${id} the console manages`,
        );
      }
      const conflict = (reason: string, message: string) =>
        new SessionServiceError("REVISION_CONFLICT", message, undefined, {
          reason_code: reason,
        });
      const kind = connectionKindOf((row.entry as { kind?: unknown }).kind);
      // Before any provider call: an older replica's Codex connection is
      // read with the key it stores, whatever its endpoint.
      if (kind === undefined) {
        throw conflict(
          "kind_unsupported",
          `${id} is of a kind this release no longer runs`,
        );
      }
      if (!kind.runsAgents) {
        throw conflict(
          "kind_unsupported",
          `${id} is the achievement judge's: no agent runs on its models`,
        );
      }
      const state = stateOf("connection", row);
      if (state === "disabled") throw conflict("disabled", `${id} is disabled`);
      if (state === "needs_value") {
        throw conflict("needs_value", `${id} has no stored value yet`);
      }
      await deps.discovery.caughtUp?.();
      // A row made a moment ago may be on another replica's read only.
      let connection = deps.discovery.connection(id);
      if (connection === undefined) {
        await deps.reread();
        connection = deps.discovery.connection(id);
      }
      if (connection === undefined) {
        throw new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          `${id}'s credential is not resolved on this server yet; try again`,
          { afterSeconds: 5 },
          { reason_code: "credential_unresolved" },
        );
      }
      let listed: Awaited<ReturnType<typeof listProviderModels>>;
      try {
        listed = await listConnectionModels(deps.discovery, connection);
      } catch (error) {
        if (!(error instanceof ModelDiscoveryError)) throw error;
        deps.discovery.log?.({
          connection_id: id,
          outcome: error.reason,
          provider_status: error.status,
        });
        const unavailable =
          error.reason === "provider_unreachable" ||
          error.reason === "provider_failed" ||
          error.reason === "installation_hosts_pending";
        throw new SessionServiceError(
          unavailable ? "BACKEND_UNAVAILABLE" : "BAD_REQUEST",
          error.message,
          undefined,
          {
            reason_code: error.reason,
            ...(error.status === null ? {} : { provider_status: error.status }),
          },
          "models_not_listed",
        );
      }
      const saved = row.models ?? [];
      const listedIds = new Set(listed.models.map((model) => model.id));
      const missing = saved.filter((model) => !listedIds.has(model));
      deps.discovery.log?.({
        connection_id: id,
        outcome: "listed",
        models: listed.models.length,
        skipped: listed.skipped,
        missing: missing.length,
        truncated: listed.truncated,
      });
      return {
        models: listed.models.map((model) => ({
          ...model,
          selected: saved.includes(model.id),
        })),
        missing,
        skipped: listed.skipped,
        truncated: listed.truncated,
      };
    },

    createConnection(caller: Caller, request: CreateSettingsConnectionRequest) {
      return create(
        caller,
        "connection",
        () => {
          const add = parsedConnection(request.id, {
            kind: request.kind,
            ...(request.endpoint === undefined
              ? {}
              : { endpoint: request.endpoint }),
            auth: { kind: request.auth_kind, stored: true },
            ...(request.billing === undefined
              ? {}
              : { billing: request.billing }),
          });
          // A default is public, the ceiling refuses it with billing none,
          // and the endpoint never changes: the row would stay unusable. A
          // named endpoint is the caller's and keeps today's rule.
          if (
            (request.endpoint ?? "").trim() === "" &&
            !billingFitsEndpoint(add.entry as Provider)
          ) {
            throw new SessionServiceError(
              "BAD_REQUEST",
              `connections.${request.id}.billing: ${BILLING_NONE_ENDPOINT_MESSAGE}`,
              undefined,
              { reason_code: "invalid_entry" },
            );
          }
          return add;
        },
        request.value,
        (add) =>
          networkOf(
            request.id,
            add.entry as Provider,
            request.acknowledge_private === true,
          ),
      );
    },

    /**
     * Replaces the value of a row that keeps its own. Of the repositories
     * only one naming its own GitHub App, whose value is the App's private
     * key, refused unless it is one; its id and App stay as they are. URL
     * repositories stay out of the console.
     */
    setCredential(
      caller: Caller,
      kind: DocumentSettingsKind,
      id: string,
      value: string,
    ) {
      if (!deps.secretStoreOn) {
        return writer(caller, kind).then(() => {
          throw SECRET_STORE_OFF();
        });
      }
      return onRow(caller, kind, id, async (actor) => {
        if (kind !== "repository") {
          return store.setValue(
            { kind, id },
            headerValue(kind, id, value),
            actor,
          );
        }
        const row = (await store.listRows("repository")).find(
          (listed) => listed.id === id,
        );
        const auth = (row?.entry as { auth?: GitHubAppAuthView } | undefined)
          ?.auth;
        if (auth?.kind !== "github_app" || isRegisteredGitHubApp(auth)) {
          return { outcome: "not_found" as const };
        }
        return store.setValue({ kind, id }, rsaPrivateKey(value), actor);
      });
    },

    setConnectionModels(
      caller: Caller,
      id: string,
      request: SetConnectionModelsRequest,
    ) {
      for (const [field, models = []] of Object.entries(request)) {
        if (new Set(models).size !== models.length) {
          return Promise.reject(
            new SessionServiceError(
              "BAD_REQUEST",
              `${field}: must not repeat a model`,
              undefined,
              { reason_code: "invalid_entry" },
            ),
          );
        }
      }
      return onRow(caller, "connection", id, (actor) =>
        store.setConnectionModels(
          id,
          listChangeOf(
            request.models,
            request.add_models,
            request.remove_models,
          ),
          actor,
        ),
      );
    },

    /**
     * The charge of one model the connection's list calls, by that model's
     * own name. Making one the price data prices cost
     * nothing is allowed only inside the operator's network, and the answer
     * warns of it; `per_token` only for a model with a list price, or with
     * the operator's own rates for a model no price table names. Rates on a
     * `none` model set what its calls count for in an agent's budget.
     */
    setConnectionModelBilling(
      caller: Caller,
      id: string,
      request: SetConnectionModelBillingRequest,
    ) {
      return onRow(caller, "connection", id, async (actor) => {
        const row = (await store.listRows("connection")).find(
          (listed) => listed.id === id,
        );
        if (row === undefined) return { outcome: "not_found" as const };
        const provider = row.entry as Provider;
        const refuse = (why: string) =>
          new SessionServiceError(
            "BAD_REQUEST",
            `connections.${id}.model_billing.${request.model}: ${why}`,
            undefined,
            { reason_code: "invalid_entry" },
          );
        if (provider.kind === "openai_decisions") {
          throw refuse("a judgment is always priced");
        }
        const called = calledModel(request.model);
        if (!(row.models ?? []).some((name) => calledModel(name) === called)) {
          throw refuse("not one of the connection's models");
        }
        if (called !== request.model) {
          throw refuse(
            `calls under this name reach ${called}, which is charged by its own name; set it for ${called}`,
          );
        }
        const refused = modelBillingRefusal(
          request.model,
          request.billing,
          billingInputsOf(provider, row).network,
          request.rates !== undefined,
        );
        if (refused !== null) throw refuse(refused);
        const seen = request.expected_model_billing;
        return store.setConnectionModelBilling(
          id,
          {
            model: request.model,
            billing: request.billing,
            ...(request.rates === undefined ? {} : { rates: request.rates }),
            seen: {
              read: seen && {
                billing: seen.billing,
                rates: seen.rates ?? null,
              },
            },
          },
          actor,
        );
      });
    },

    disable(caller: Caller, kind: SettingsKind, id: string) {
      return onRow(caller, kind, id, (actor) =>
        store.disable({ kind, id }, actor),
      );
    },

    enableConnection(caller: Caller, id: string) {
      return onRow(caller, "connection", id, (actor) =>
        store.enableConnection(id, actor),
      );
    },

    /**
     * Lets the agents' own calls go out on the connection again after its
     * provider refused it. Calls nothing: the next call that is refused
     * stops them again.
     */
    retryConnection(caller: Caller, id: string) {
      return onRow(caller, "connection", id, (actor) =>
        store.retryConnection(id, actor),
      );
    },

    /** For the server itself, not a caller: see `connectionKeyRefused`. */
    connectionKeyRefused: (id: string) =>
      connectionKeyRefused(deps.discovery, id),
  };
}

export type SettingsConsoleService = ReturnType<
  typeof createSettingsConsoleService
>;
