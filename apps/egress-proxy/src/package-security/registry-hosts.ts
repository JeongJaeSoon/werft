/**
 * The public registries' own names, which a session reaches through the
 * packages route alone. Held equal to the platform's list by
 * registry-hosts.test.ts: the proxy's image carries no platform code.
 */
export const PUBLIC_PACKAGE_HOSTS: ReadonlySet<string> = new Set([
  "registry.npmjs.org",
  "rubygems.org",
  "proxy.golang.org",
  "sum.golang.org",
  "pypi.org",
  "files.pythonhosted.org",
  "index.crates.io",
  "static.crates.io",
  "repo.maven.apache.org",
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
]);

const PYPI_HOSTS: ReadonlySet<string> = new Set([
  "pypi.org",
  "files.pythonhosted.org",
]);

/** What a refused direct request to `host` is told to do instead; "" elsewhere. */
export function packageRouteAdvice(host: string): string {
  if (!PUBLIC_PACKAGE_HOSTS.has(host)) return "";
  const route =
    ". Packages from this registry come only through the session's package settings, which are already set for the package manager; remove any registry or proxy setting that points past them";
  return PYPI_HOSTS.has(host)
    ? `${route}. uv follows them from version 0.13.13: with an older uv, install a new one with pip (pip install --upgrade uv)`
    : route;
}
