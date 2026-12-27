import type { GitHubPackagesRegistry } from "@werft-ai/contracts";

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
 * where they are checked. `repo1.maven.org` is Maven Central's other name.
 */
export const PUBLIC_PACKAGE_HOSTS: readonly string[] = [
  ...Object.values(PUBLIC_PACKAGE_REGISTRIES).map(
    (url) => new URL(url).hostname,
  ),
  "repo1.maven.org",
];

/**
 * GitHub Packages registries, reached with the workspace's bot token and
 * only for what its allowlist names.
 */
export const GITHUB_PACKAGE_REGISTRIES = {
  "github-npm": "npm",
  "github-rubygems": "rubygems",
} as const satisfies Record<string, GitHubPackagesRegistry>;

export type PackageRegistry =
  | keyof typeof PUBLIC_PACKAGE_REGISTRIES
  | keyof typeof GITHUB_PACKAGE_REGISTRIES;

export const PACKAGE_REGISTRY_NAMES = [
  ...Object.keys(PUBLIC_PACKAGE_REGISTRIES),
  ...Object.keys(GITHUB_PACKAGE_REGISTRIES),
] as [PackageRegistry, ...PackageRegistry[]];

/** What a packages token is bound to: the same set for every session. */
export const PACKAGES_BINDING = "public";
