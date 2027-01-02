import { tmpdir } from "node:os";
import { proxyUrlWithTraceId } from "./egress-trace.ts";

/**
 * The only host variables a command inherits verbatim. On the worker network
 * the egress proxy is the sole route out and the container learns it through
 * these. Each is forwarded only when the host sets it: an uppercase twin the
 * host never had would change which value a program prefers.
 */
const HOST_PROXY_VARIABLES = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
] as const;

/**
 * What a repository's own commands run with in a worker, whoever starts them:
 * the engine for a session, the worker itself while a repository is prepared.
 */
export function commandEnvironment(
  config: {
    home: string;
    tmpDir?: string | undefined;
    egressTraceId?: string | undefined;
  },
  host: NodeJS.ProcessEnv,
): Record<string, string> {
  const environment: Record<string, string> = {
    HOME: config.home,
    LANG: host.LANG ?? "en_US.UTF-8",
    // Last, so what a session installs for its user hides no command of the
    // image: pip's, Go's and cargo's own directories for commands.
    PATH: [
      host.PATH,
      `${config.home}/.local/bin`,
      `${config.home}/go/bin`,
      `${config.home}/.cargo/bin`,
    ]
      .filter((directory) => directory !== undefined)
      .join(":"),
    TMPDIR: config.tmpDir ?? host.TMPDIR ?? tmpdir(),
  };
  for (const name of HOST_PROXY_VARIABLES) {
    const value = host[name];
    if (value === undefined) continue;
    environment[name] = name.toLowerCase().startsWith("no_")
      ? value
      : proxyUrlWithTraceId(value, config.egressTraceId);
  }
  // git lets libcurl pick any proxy auth method, and libcurl then sends no
  // credentials until a 407 names one. The egress proxy never answers 407,
  // so git's requests would carry no trace ID; told Basic, it sends the
  // userinfo with the first request, as curl and node do.
  if (config.egressTraceId !== undefined) {
    environment.GIT_HTTP_PROXY_AUTHMETHOD = "basic";
  }
  // What makes a `bun` or `node` script follow those variables: without it
  // their node:http looks its destination up itself.
  if (host.NODE_USE_ENV_PROXY !== undefined) {
    environment.NODE_USE_ENV_PROXY = host.NODE_USE_ENV_PROXY;
  }
  // What the image tells tools of its own files (apps/worker/Dockerfile):
  // Node's headers, which node-gyp would download, and the matplotlib
  // settings that draw Korean and Japanese.
  if (host.npm_package_config_node_gyp_nodedir !== undefined) {
    environment.npm_package_config_node_gyp_nodedir =
      host.npm_package_config_node_gyp_nodedir;
  }
  if (host.MATPLOTLIBRC !== undefined) {
    environment.MATPLOTLIBRC = host.MATPLOTLIBRC;
  }
  return environment;
}
