import { proxyUrlWithReportToken } from "@werft-ai/runtime-core";

export type Secret = {
  host: string;
  password: string;
  username: string;
};

/** The egress proxy's repository route and the token it takes. */
type Route = { token: string; url: string };

export type Remote = {
  /**
   * Where the network calls go instead of `url` when the claim gave this
   * attempt a repository token: the proxy puts the repository's
   * own credential on each request, so none reaches this process.
   */
  route?: Route;
  /** What git may store: the URL without userinfo. */
  url: string;
  /** The one transport the network calls may use. */
  protocol: string;
  secret: Secret | null;
};

/** What git needs from the host: its binary, a HOME, and the egress proxy. */
export const GIT_HOST_VARIABLES = [
  "PATH",
  "HOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
] as const;

/**
 * `GIT_HOST_VARIABLES` as the host sets them, the proxy's with the claim's
 * bound egress report token as their userinfo, as the engine's carry it: the
 * proxy can then name the attempt a listed address was opened for. Told
 * Basic, git sends it with its first request; libcurl otherwise waits for a
 * 407 the egress proxy never answers.
 */
export function hostVariables(
  egressReportToken: string | undefined,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of GIT_HOST_VARIABLES) {
    const value = process.env[name];
    if (value === undefined) continue;
    env[name] = /^https?_proxy$/i.test(name)
      ? proxyUrlWithReportToken(value, egressReportToken)
      : value;
  }
  if (egressReportToken !== undefined) env.GIT_HTTP_PROXY_AUTHMETHOD = "basic";
  return env;
}

/**
 * Answers `get` only for the descriptor's protocol and host; git writes
 * `protocol=` and `host=` lines on stdin. Quoted case patterns match
 * literally.
 */
export const SCOPED_HELPER = [
  "!f() {",
  'test "$1" = get || exit 0;',
  "p=; h=;",
  'while IFS= read -r line; do case "$line" in',
  '"protocol=$WORKER_GIT_PROTOCOL") p=1;;',
  '"host=$WORKER_GIT_HOST") h=1;;',
  "esac; done;",
  'test -n "$p" && test -n "$h" || exit 0;',
  'echo "username=$WORKER_GIT_USERNAME";',
  'echo "password=$WORKER_GIT_PASSWORD";',
  "}; f",
].join(" ");

/**
 * What a caller adds to the hardened environment: more configuration (it
 * still outranks the repository's own) and variables such as `GIT_DIR` or
 * `GIT_INDEX_FILE` that point a command at something other than the root.
 */
export type GitExtras = {
  config?: Array<[string, string]>;
  env?: Record<string, string>;
};

/**
 * The route is plain http on the worker network and must not go through the
 * forward proxy, which would refuse it: adds its host to whichever of
 * `NO_PROXY`/`no_proxy` is set, or to both when neither is.
 */
export function bypassProxyFor(
  env: Record<string, string>,
  hostname: string,
): void {
  const names = (["NO_PROXY", "no_proxy"] as const).filter(
    (name) => env[name] !== undefined,
  );
  for (const name of names.length === 0 ? ["NO_PROXY", "no_proxy"] : names) {
    const current = env[name] ?? "";
    env[name] = current === "" ? hostname : `${current},${hostname}`;
  }
}
