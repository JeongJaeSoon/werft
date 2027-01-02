import type { GitHubPackagesRegistry } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { TOOL_ORIGINS } from "@werft-ai/system/tools";
import type { ProxyAsks } from "./private-upstream.ts";
import {
  WorkerGatewayError,
  type WorkerGatewayStatus,
} from "./worker-gateway-heartbeat.ts";

/**
 * The public registries the egress proxy's packages route reaches, by the
 * name a worker puts in its path (`/packages/<name>/...`). No credential is
 * attached. Which of them a worker can actually reach is the proxy's global
 * credential allowlist, so an operator opens or closes one there.
 *
 * `gosum` is the Go checksum database, reached through the route because
 * proxy.golang.org answers its `/sumdb/` proxy endpoints with 404.
 *
 * `pypi-files` is where PyPI's index points for the files themselves; the
 * proxy rewrites those addresses in the index to this route. `crates-files`
 * is the same for crates.io, whose index names it in `config.json`.
 */
export const PUBLIC_PACKAGE_REGISTRIES = {
  npm: "https://registry.npmjs.org",
  rubygems: "https://rubygems.org",
  go: "https://proxy.golang.org",
  gosum: "https://sum.golang.org",
  pypi: "https://pypi.org",
  "pypi-files": "https://files.pythonhosted.org",
  crates: "https://index.crates.io",
  "crates-files": "https://static.crates.io",
  maven: "https://repo.maven.apache.org/maven2",
} as const;

/**
 * Every name those registries answer on. No session reaches one directly,
 * whatever addresses its workspace allows: packages come through the route,
 * where they are checked. A name that only redirects to one of these needs
 * no line. Google's copies are the mirrors Maven Central itself lists, in
 * https://repo.maven.apache.org/maven2/.meta/repository-metadata.xml.
 */
export const PUBLIC_PACKAGE_HOSTS: readonly string[] = [
  ...Object.values(PUBLIC_PACKAGE_REGISTRIES).map(
    (url) => new URL(url).hostname,
  ),
  "registry.npmjs.com",
  "registry.yarnpkg.com",
  "yarn.npmjs.org",
  "api.rubygems.org",
  "bundler.rubygems.org",
  "index.rubygems.org",
  "www.rubygems.org",
  "sum.golang.google.cn",
  "cloudfront-index.crates.io",
  "cloudfront-static.crates.io",
  "fastly-index.crates.io",
  "fastly-static.crates.io",
  "repo.apache.maven.org",
  "repo1.maven.org",
  "maven-central.storage.googleapis.com",
  "maven-central.storage-download.googleapis.com",
  "maven-central-asia.storage.googleapis.com",
  "maven-central-asia.storage-download.googleapis.com",
  "maven-central-eu.storage.googleapis.com",
  "maven-central-eu.storage-download.googleapis.com",
];

/**
 * GitHub Packages registries, reached with the workspace's bot token and
 * only for what its allowlist names.
 */
export const GITHUB_PACKAGE_REGISTRIES = {
  "github-npm": "npm",
  "github-rubygems": "rubygems",
} as const satisfies Record<string, GitHubPackagesRegistry>;

/**
 * What the packages route answers with no credential, by the same switch. The
 * tools' origins are not in `PUBLIC_PACKAGE_REGISTRIES`, whose hosts a
 * session may never be let to directly: an owner may allow github.com.
 */
export const PUBLIC_ROUTE_ORIGINS = {
  ...PUBLIC_PACKAGE_REGISTRIES,
  ...TOOL_ORIGINS,
};

export type PackageRegistry =
  | keyof typeof PUBLIC_ROUTE_ORIGINS
  | keyof typeof GITHUB_PACKAGE_REGISTRIES;

/** A proxy asking about one package fetch, the first time or again. */
export type PackageFetchAsked = ProxyAsks & {
  token: string;
  registry: PackageRegistry;
  /** Path and query below the registry; required for GitHub's. */
  path?: string | undefined;
  regrant?: boolean | undefined;
  /** The proxy's id for the fetch, the same while it asks again. */
  exchangeId?: string | undefined;
  /** Whether the proxy asks the tools' origins for listed files alone. */
  toolFiles?: boolean | undefined;
};

/** Where a registry with no credential is; a tools' origin for no proxy that would relay any path there. */
export function publicOriginOf({
  registry,
  toolFiles,
}: PackageFetchAsked): string {
  if (registry in TOOL_ORIGINS && toolFiles !== true) {
    throw new WorkerGatewayError(
      API_ERROR_DEFINITIONS.FORBIDDEN.status as WorkerGatewayStatus,
      "FORBIDDEN",
      "This egress proxy does not keep to the list of tool versions",
    );
  }
  return PUBLIC_ROUTE_ORIGINS[registry as keyof typeof PUBLIC_ROUTE_ORIGINS];
}

export const PACKAGE_REGISTRY_NAMES = [
  ...Object.keys(PUBLIC_ROUTE_ORIGINS),
  ...Object.keys(GITHUB_PACKAGE_REGISTRIES),
] as [PackageRegistry, ...PackageRegistry[]];

/** What a packages token is bound to: the same set for every session. */
export const PACKAGES_BINDING = "public";
