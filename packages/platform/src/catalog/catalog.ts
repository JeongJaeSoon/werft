import { isIP } from "node:net";
import { isMetadataName, isPrivateAddress } from "@werft-ai/system";
import { z } from "zod";
import { repoRefOf } from "../action/ports/forge.ts";
import { CONNECTION_KINDS } from "./connection-kinds.ts";
import type { ToolCatalogs } from "./tool-names.ts";

// An entry never holds a credential value outside `secret_values`: it names
// its own stored value.
//
// A connection's kind decides the runtime a release on it runs
// (`runtimeKindOfProvider`); a kind no installed runtime serves is refused
// when the release is made.

/**
 * The settings rows a console-stored value belongs to. A `stored` reference names its own
 * row, `<kind>:<id>`, so two rows alike in every other field still differ.
 */
export const STORED_OWNER_KINDS = ["connection", "repository", "mcp"] as const;
export type StoredOwnerKind = (typeof STORED_OWNER_KINDS)[number];
const storedRefPattern = new RegExp(`^(${STORED_OWNER_KINDS.join("|")}):\\S+$`);

const storedRef = z
  .string()
  .regex(
    storedRefPattern,
    "must be connection:, repository: or mcp: and an id",
  );

/**
 * The operator references a credential could once name instead of a stored
 * value. Both are refused wherever an entry is read, naming the field.
 */
export const REMOVED_CREDENTIAL_FIELDS = ["value_env", "secret_id"] as const;
export const REMOVED_CREDENTIAL_MESSAGE =
  'is no longer supported: write "stored": true and set the value in the console';

function credentialRef<K extends z.ZodType<string>>(kind: K) {
  return z.object({ kind, stored: storedRef }).strict();
}

// A credential in a URL would ride every fingerprint, snapshot and claim
// that repeats the URL; it has to come through a reference instead.
function carriesCredential(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    // scp-style `git@host:path`: the part before `@` is a login name, and a
    // password cannot be spelled in that form.
    return false;
  }
  if (url.password !== "") return true;
  const web = url.protocol === "http:" || url.protocol === "https:";
  return web && (url.username !== "" || url.search !== "");
}
const credentialFreeUrl = z
  .string()
  .min(1)
  .refine((value) => !carriesCredential(value), {
    message: "must not carry a credential (userinfo or query string)",
  });

// A worker's only way out is the HTTP(S) egress proxy, so an ssh
// git or file remote, or a non-web endpoint, would pass here and fail only
// after a session took a slot. Other transports need a route first.
function isWebUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
// The egress proxy refuses an upstream with a fragment, so one
// here would pass startup and fail every call through the route.
const webUrl = credentialFreeUrl
  .refine(isWebUrl, { message: "must be an http:// or https:// URL" })
  .refine((value) => !isWebUrl(value) || new URL(value).hash === "", {
    message: "must not carry a fragment",
  })
  // The egress proxy checks an https upstream's certificate for a name, so
  // one addressed by IP would pass here and fail every call.
  .refine(
    (value) =>
      !isWebUrl(value) ||
      new URL(value).protocol !== "https:" ||
      isIP(new URL(value).hostname.replace(/^\[|\]$/g, "")) === 0,
    { message: "https must name its host, not an address" },
  );

// `none` is the operator's word that this endpoint does not bill per token
// (a model served on their own hardware): its usage is recorded at no cost
// and no dollar limit applies to its sessions. Absent means `per_token`.
const billingSchema = z.enum(["per_token", "none"]).optional();

export const catalogProviderSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("anthropic"),
      endpoint: webUrl,
      auth: credentialRef(z.literal("api_key")),
      billing: billingSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("litellm"),
      endpoint: webUrl,
      auth: credentialRef(z.enum(["api_key", "bearer"])),
      billing: billingSchema,
    })
    .strict(),
  // The achievement judge's Luna, never an agent's:
  // no runtime speaks the Decisions API. A judgment is always priced.
  z
    .object({
      kind: z.literal("openai_decisions"),
      endpoint: webUrl,
      auth: credentialRef(z.literal("api_key")),
      billing: z.literal("per_token").optional(),
    })
    .strict(),
]);

export const catalogConnectionsSchema = z.record(
  z.string().min(1),
  catalogProviderSchema,
);

/**
 * A kind's official address, filled in when a settings entry leaves its
 * endpoint empty. Only at write: a row keeps a concrete URL, so changing a
 * value here moves no session and no stored key. A kind absent here (a
 * proxy the operator runs) has to name its own.
 */
export const CONNECTION_ENDPOINT_DEFAULTS: Readonly<
  Partial<Record<z.infer<typeof catalogProviderSchema>["kind"], string>>
> = Object.fromEntries(
  Object.entries(CONNECTION_KINDS).flatMap(([kind, { endpointDefault }]) =>
    endpointDefault === null ? [] : [[kind, endpointDefault]],
  ),
);

const PRIVATE_NAME_SUFFIXES = [
  ".internal",
  ".local",
  ".localhost",
  ".lan",
  ".home.arpa",
];

/**
 * Whether a host can only be reached inside the operator's network: a
 * private address, or a name public DNS does not serve (a compose service,
 * `*.internal`). Necessary for `billing: none`, not sufficient: a private
 * gateway may still front a paid API, which is the operator's to rule out.
 */
export function isPrivateEndpointHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host) !== 0) return isPrivateAddress(host);
  const name = host.replace(/\.$/, "");
  if (isMetadataName(name)) return false;
  return (
    !name.includes(".") ||
    PRIVATE_NAME_SUFFIXES.some((suffix) => name.endsWith(suffix))
  );
}

/**
 * Which network a connection's calls are charged as on: the one it was
 * registered on, or, for a row from before that was stored, the one its
 * host's name says. A connection no row holds any more is public. Takes a
 * catalog connection, or a stored row's endpoint beside its network.
 */
export function connectionNetworkOf(connection: {
  network?: string | null | undefined;
  endpoint?: unknown;
  provider?: { endpoint?: unknown };
}): ConnectionNetwork {
  if (connection.network === "private" || connection.network === "public") {
    return connection.network;
  }
  const endpoint = connection.endpoint ?? connection.provider?.endpoint;
  return typeof endpoint === "string" &&
    isWebUrl(endpoint) &&
    isPrivateEndpointHost(new URL(endpoint).hostname)
    ? "private"
    : "public";
}

export const BILLING_NONE_ENDPOINT_MESSAGE =
  "billing none needs an endpoint on a private address or a name public DNS does not serve";

export function billingFitsEndpoint(provider: {
  billing?: unknown;
  endpoint: string;
}): boolean {
  return (
    provider.billing !== "none" ||
    !isWebUrl(provider.endpoint) ||
    isPrivateEndpointHost(new URL(provider.endpoint).hostname)
  );
}

// A GitHub App installation: the API signs a JWT with the App's private key
// (the referenced value, a PEM) and trades it for an installation token
// scoped to this one repository and the access a route needs. Written as
// just `{ kind: github_app }`, the repository uses the App registered in the
// console and the installation GitHub reports for it.
export const GITHUB_API_BASE = "https://api.github.com";

/**
 * Where an App's API answers and the path it stands under (`/api/v3` on an
 * Enterprise Server); null for one served without TLS, which `gh` never asks.
 */
export function githubApiAddress(
  apiBase: string,
): { host: string; port: number; root: string } | null {
  const { protocol, hostname, port, pathname } = new URL(apiBase);
  return protocol === "https:"
    ? {
        host: hostname,
        port: port === "" ? 443 : Number(port),
        root: pathname.replace(/\/+$/, ""),
      }
    : null;
}

const githubAppAuthSchema = z
  .object({
    kind: z.literal("github_app"),
    app_id: z.number().int().positive().optional(),
    installation_id: z.number().int().positive().optional(),
    stored: storedRef.optional(),
    // GHES: `https://<host>/api/v3`. The JWT and the token cross it, so
    // plain http only to a host inside the operator's network.
    api_base: webUrl
      .refine(
        (value) =>
          !isWebUrl(value) ||
          new URL(value).protocol === "https:" ||
          isPrivateEndpointHost(new URL(value).hostname),
        { message: "must be https unless the host is private" },
      )
      .optional(),
  })
  .strict()
  .refine(
    (auth) =>
      isRegisteredGitHubApp(auth) ||
      (auth.app_id !== undefined &&
        auth.installation_id !== undefined &&
        auth.stored !== undefined),
    {
      message:
        "name app_id, installation_id and stored, or none of them to use the App registered in the console",
    },
  );

/** `{ kind: github_app }` alone: the App registered in the console. */
export function isRegisteredGitHubApp(auth: {
  kind: string;
  app_id?: number | undefined;
  installation_id?: number | undefined;
  stored?: string | undefined;
  api_base?: string | undefined;
}): boolean {
  return (
    auth.kind === "github_app" &&
    auth.app_id === undefined &&
    auth.installation_id === undefined &&
    auth.stored === undefined &&
    auth.api_base === undefined
  );
}

// A repository the installation lists. Which sessions may reach it is the
// workspace ceiling's and the agent's GitHub settings' to say, checked at
// create and again at claim.
export const catalogRepositorySchema = z
  .object({
    url: webUrl,
    branch: z.string().min(1),
    auth: githubAppAuthSchema,
  })
  .strict()
  .refine(
    (repository) =>
      repository.auth?.kind !== "github_app" ||
      repoRefOf(repository.url) !== null,
    {
      message: "github_app needs a URL of the form <host>/<owner>/<name>",
      path: ["url"],
    },
  )
  // The console App's tokens come from github.com; on another host they
  // would be handed to a server they were never issued for.
  .refine(
    (repository) =>
      repository.auth === undefined ||
      !isRegisteredGitHubApp(repository.auth) ||
      !isWebUrl(repository.url) ||
      new URL(repository.url).origin === "https://github.com",
    {
      message:
        "{ kind: github_app } alone is for https://github.com; name app_id, installation_id and api_base for another host",
      path: ["url"],
    },
  );

export const sessionCatalogConfigSchema = z
  .object({
    repositories: z.record(z.string().min(1), catalogRepositorySchema),
  })
  .strict();

export type SessionCatalogConfig = z.infer<typeof sessionCatalogConfigSchema>;

export type CatalogProviderConfig = z.infer<typeof catalogProviderSchema>;
export type CatalogRepositoryConfig = z.infer<typeof catalogRepositorySchema>;
export type RepositoryCredential =
  | {
      kind: "github_app";
      app_id: number;
      installation_id: number;
      api_base: string;
      /** The App's private key, PEM. */
      value: string;
      ref: CredentialRef;
    }
  // Resolved per request from the App registered in the console.
  | { kind: "github_app"; registered: true };
export type CatalogRepository = Omit<CatalogRepositoryConfig, "auth"> & {
  auth: RepositoryCredential;
  /**
   * Its git host's network where the row says one, as a connection's: not
   * part of what a binding hashes, so writing it moves no session.
   */
  network?: ConnectionNetwork | undefined;
  /** GitHub's own number of it, hashed into no binding either. */
  githubId?: number | undefined;
};
export type CredentialRef = { stored: string };

/** A connection's provider with its credential resolved, its reference kept. */
export type CatalogProvider =
  | {
      kind: "anthropic";
      endpoint: string;
      auth: { kind: "api_key"; value: string; ref: CredentialRef };
      billing?: "none" | undefined;
    }
  | {
      kind: "litellm";
      endpoint: string;
      billing?: "none" | undefined;
      auth: {
        kind: "api_key" | "bearer";
        value: string;
        ref: CredentialRef;
      };
    };

/**
 * An `openai_decisions` connection with its credential resolved: the
 * achievement judge's, kept apart from the connections agents run on.
 */
export type JudgeProvider = {
  kind: "openai_decisions";
  endpoint: string;
  auth: { kind: "api_key"; value: string; ref: CredentialRef };
  network?: ConnectionNetwork | undefined;
};

/**
 * A provider connection as the services hold it: where calls go and the
 * models an agent may name on it.
 */
export type CatalogConnection = {
  provider: CatalogProvider;
  models: readonly string[];
  network?: ConnectionNetwork | undefined;
  /**
   * What the operator set some models' charge to, beside the definition's
   * `billing`; a model absent here is charged as that says.
   */
  billingOverrides?: Readonly<Record<string, "per_token" | "none">> | undefined;
  /**
   * The operator's own rates for models no price table names, in USD per
   * million tokens: the limits module's ModelRateBook.
   */
  modelRates?:
    | Readonly<
        Record<
          string,
          {
            input: number;
            output: number;
            cacheRead?: number;
            cacheWrite?: number;
            cacheWriteLong?: number;
            setAt: string;
          }
        >
      >
    | undefined;
};

/**
 * What a connection's endpoint resolved to when it was registered, or when
 * the operator's private allowlist was carried over. Absent on a row from
 * before, which is judged as a public one.
 */
export type ConnectionNetwork = "public" | "private";

export type CatalogReady = {
  /**
   * Waits for the process's first read, before which a catalog is empty: a
   * refusal for what the catalog lacks comes after it. Rejects with an error
   * the caller may try again when that read fails or takes too long. Absent
   * for a catalog that is whole as it is made.
   */
  ready?(): Promise<void>;
};

export type SessionCatalog = CatalogReady & {
  /** The enabled connections whose credential resolves, by id. */
  connections: Record<string, CatalogConnection>;
  repositories: Record<string, CatalogRepository>;
  /**
   * The installation settings generation the catalog was read at
   * (settings_generation); absent for a catalog read from no settings.
   */
  settings_generation?: number | undefined;
  /** Repository ids the settings hold that did not resolve here. */
  unavailable_repositories?: ReadonlySet<string> | undefined;
  /**
   * Connection ids the settings hold that this read could not resolve:
   * another replica may, so a session on one is not failed here.
   */
  unavailable_connections?: ReadonlySet<string> | undefined;
  runtime_versions?: RuntimeVersions;
};

type ProviderView<P> = P extends { auth: infer A }
  ? Omit<P, "auth"> & { auth: Omit<A, "value"> }
  : never;

/** A connection without its credential value. */
export type CatalogConnectionView = Omit<CatalogConnection, "provider"> & {
  provider: ProviderView<CatalogProvider>;
};
/**
 * A repository without its credentials. `github_app` is set when it uses the
 * App registered in the console, which an `installed` ceiling allows; that
 * `auth` holds no secret.
 */
export type CatalogRepositoryView = Omit<CatalogRepository, "auth"> & {
  /** The console's GitHub App reaches it. */
  github_app?: true;
  /** A GitHub App the settings document names reaches it. */
  own_github_app?: true;
};

/**
 * The catalog without credential values: what creating a session and
 * appending to one read. A `SessionCatalog` is one.
 */
export type SessionCatalogView = CatalogReady & {
  connections: Readonly<Record<string, CatalogConnectionView>>;
  repositories: Readonly<Record<string, CatalogRepositoryView>>;
  runtime_versions?: RuntimeVersions | undefined;
  /** The built-in tool catalogs this image installs. */
  tool_catalogs?: ToolCatalogs | undefined;
};

/** A runtime kind at one version, as a release's runtime spec names it. */
export type RuntimeAtVersion = {
  readonly kind: string;
  readonly version: string;
};

/**
 * The runtimes the configured worker images ship: each image's SDK and CLI
 * version, under each runtime kind of the image's engine. A session whose
 * spec names a listed pair runs. A version string alone matches nothing:
 * two engines may ship the same one. `engine` is the image's: a worker
 * claims only the pairs of its own.
 */
export type RuntimeVersions = {
  readonly accepted: ReadonlyArray<RuntimeAtVersion & { engine: string }>;
};

/** The repository without its credentials, keeping the console App's mark. */
export function repositoryView(
  repository: Omit<CatalogRepositoryConfig, "auth"> & {
    auth?: CatalogRepositoryConfig["auth"] | RepositoryCredential;
  },
): CatalogRepositoryView {
  const { auth, ...rest } = repository;
  if (auth === undefined) return rest;
  if ("registered" in auth) return { ...rest, github_app: true };
  return auth.kind === "github_app" ? { ...rest, own_github_app: true } : rest;
}

/**
 * A zod failure as one line naming each path, for a startup error. `under`
 * is where what was checked sits in the whole document.
 */
export function describeConfigError(
  error: unknown,
  ...under: readonly string[]
): string {
  return error instanceof z.ZodError
    ? error.issues
        .map(({ path, message }) =>
          [[...under, ...path].join("."), message].filter(Boolean).join(": "),
        )
        .join("; ")
    : error instanceof Error
      ? error.message
      : String(error);
}
