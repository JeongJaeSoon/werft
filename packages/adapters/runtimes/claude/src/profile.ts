import { tmpdir } from "node:os";
import {
  MONITORING_SIGNAL_VALUES,
  parsePermissionRules,
} from "@werft-ai/contracts";
import { pinnedClaudeToolCatalog } from "@werft-ai/runtime-claude-codec";
import {
  assertGitEnvironment,
  proxyUrlWithTraceId,
  type TelemetryExport,
} from "@werft-ai/runtime-core";
import { z } from "zod";

import { describeComponents } from "./component-identity.ts";
import type { ClaudeRuntimeConfig, RuntimeProfile } from "./config.ts";

const principalSchema = z.object({ ownerScope: z.string().min(1) }).strict();
const egressTokenSchema = z
  .object({
    kind: z.literal("egress_token"),
    token: z.string().min(1),
    transport: z
      .string()
      .url()
      .refine((value) => /^https?:$/.test(new URL(value).protocol), {
        message: "transport must be http or https",
      }),
  })
  .strict();
const profileSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("anthropic"),
      endpoint: z.string().url(),
      auth: z.discriminatedUnion("kind", [
        z
          .object({ kind: z.literal("api_key"), value: z.string().min(1) })
          .strict(),
        egressTokenSchema,
      ]),
      principal: principalSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("litellm"),
      endpoint: z.string().url(),
      principal: principalSchema,
      auth: z.discriminatedUnion("kind", [
        z
          .object({ kind: z.literal("api_key"), value: z.string().min(1) })
          .strict(),
        z
          .object({ kind: z.literal("bearer"), value: z.string().min(1) })
          .strict(),
        egressTokenSchema,
      ]),
    })
    .strict(),
]);

export type RuntimePolicy = {
  endpoints: string[];
  models: string[];
};

/**
 * A rule the engine would drop without a word is a policy that is not
 * applied, so a run with one does not start. `mcp__` names are the
 * platform's own path, never the engine's.
 */
function assertEngineRules(rules: readonly string[] | undefined): void {
  if (rules === undefined) return;
  const catalog = pinnedClaudeToolCatalog();
  if (catalog === undefined) {
    throw new Error("No tool catalog for the pinned engine to check rules by");
  }
  const parsed = parsePermissionRules(catalog, rules);
  if ("refusal" in parsed) {
    throw new Error(`Deny rule refused: ${parsed.refusal.message}`);
  }
  const mcp = parsed.rules.find((rule) => rule.kind === "mcp");
  if (mcp !== undefined) {
    throw new Error(
      `Deny rule ${mcp.rule} names an MCP tool, which the platform enforces and the engine is not given`,
    );
  }
}

export function validateRuntimeConfig(
  config: ClaudeRuntimeConfig,
  policy: RuntimePolicy,
): ClaudeRuntimeConfig {
  const profile = profileSchema.parse(config.profile);
  const endpoint = normalizeEndpoint(profile.endpoint);
  const approvedEndpoints = new Set(policy.endpoints.map(normalizeEndpoint));
  if (!approvedEndpoints.has(endpoint)) {
    throw new Error("Runtime endpoint is not approved");
  }
  if (!policy.models.includes(config.model)) {
    throw new Error("Runtime model is not approved");
  }
  // A component the fingerprint cannot name makes every checkpoint of this
  // run unverifiable, and a resume unmatchable. Refusing here, for new and
  // resumed runs alike, is what turns that into a start-time error with a
  // reason instead of a checkpoint that quietly never commits.
  describeComponents(config);
  assertEngineRules(config.disallowedTools);
  if (
    config.repositoryClaudeMd !== undefined &&
    (config.settingSources ?? ["project"]).length > 0
  ) {
    throw new Error(
      "repositoryClaudeMd lets CLAUDE.md in without the project settings; it needs settingSources: []",
    );
  }
  if (
    config.mode === "resume" &&
    config.localTranscriptResume !== true &&
    config.sessionStore?.revisionScoped !== true
  ) {
    // Two ways to get this wrong, and they look identical from here: handing
    // over the live mirror, which holds whatever was written after the
    // checkpoint being resumed, or handing over nothing at all, which leaves
    // the engine replaying the container's local disk. Either is a different
    // conversation than the one that was committed. A store bound to a
    // restore plan declares `revisionScoped`; a genuinely local
    // resume has to say so out loud.
    throw new Error("Resume needs a revision-scoped transcript mirror");
  }
  if (config.permissionMode === undefined) return config;
  if (config.permissionMode === "default") return config;
  if (
    ["acceptEdits", "dontAsk", "plan", "bypassPermissions", "auto"].includes(
      config.permissionMode,
    )
  ) {
    return config;
  }
  throw new Error("Unsupported permission mode");
}

/**
 * The only host variables the engine inherits verbatim. On the worker
 * network the egress proxy is the sole route to the Messages endpoint and
 * the container learns it through these; the SDK replaces the
 * child's environment rather than merging it, so they have to be carried
 * across by hand. Each is forwarded only when the host sets it: an uppercase
 * twin the host never had would change which value the engine prefers.
 *
 * Deliberately not here: `NODE_EXTRA_CA_CERTS`. A CA bundle changes who may
 * impersonate the Messages endpoint, so it comes from `trustedCaBundle` on
 * the config, never from whatever the host happens to trust.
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
 * The descriptor the engine reads its API key from. The engine
 * reads it once, closes it and drops the variable before any tool runs, and
 * a socket, unlike a pipe or a file, cannot be reopened through the
 * engine's fd directory under /proc by a process it was never handed to.
 */
export const ENGINE_API_KEY_DESCRIPTOR = 3;

/** The key `runtimeEnvironment` leaves out, for the spawn to write down the descriptor. */
export function engineApiKey(profile: RuntimeProfile): string | undefined {
  const auth = profile.auth;
  if (auth.kind === "bearer") return undefined;
  return auth.kind === "egress_token" ? auth.token : auth.value;
}

export function runtimeEnvironment(
  config: Pick<
    ClaudeRuntimeConfig,
    | "claudeConfigDir"
    | "combinedCaBundle"
    | "compactionOff"
    | "egressTraceId"
    | "gitEnvironment"
    | "sessionEnvironment"
    | "telemetry"
    | "home"
    | "maxOutputTokens"
    | "memoryDirectory"
    | "profile"
    | "providerMaxRetries"
    | "tmpDir"
    | "trustedCaBundle"
  >,
  host: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  const environment: Record<string, string | undefined> = {
    ...config.sessionEnvironment,
    ANTHROPIC_BASE_URL: normalizeEndpoint(config.profile.endpoint),
    // Off unless the platform names the folder it keeps (memoryDirectory):
    // left to itself the engine keeps its memory beside the transcripts,
    // where it travels with them. The variable outranks the settings, so it
    // goes exactly when the settings name the folder.
    ...(config.memoryDirectory === undefined
      ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }
      : {}),
    // No ENABLE_TOOL_SEARCH or CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS here:
    // either would turn off the tool search that keeps the definitions of a
    // session's MCP tools out of its context until asked for.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    // A call auto mode could not check goes to a person here, so the turn it
    // was made in is no failure; the engine would exit 1 at its end.
    CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR: "1",
    // A turn is answered by the model it was given or fails: the engine goes
    // to another one when a request is flagged or the model is not the
    // account's to use.
    CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: "1",
    CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
    // The engine's own default is 64, which one worker's memory was not
    // sized for.
    CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: "20",
    CLAUDE_CONFIG_DIR: config.claudeConfigDir,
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
  // Where the engine keeps files of its own; it does not read TMPDIR for it.
  if (host.CLAUDE_CODE_TMPDIR !== undefined) {
    environment.CLAUDE_CODE_TMPDIR = host.CLAUDE_CODE_TMPDIR;
  }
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
  // What makes a `bun` or `node` script a tool runs follow those variables:
  // without it their node:http looks its destination up itself.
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
  if (config.gitEnvironment !== undefined) {
    Object.assign(environment, assertGitEnvironment(config.gitEnvironment));
  }
  if (config.providerMaxRetries !== undefined) {
    environment.CLAUDE_CODE_MAX_RETRIES = String(config.providerMaxRetries);
  }
  if (config.maxOutputTokens !== undefined) {
    environment.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(config.maxOutputTokens);
  }
  if (config.compactionOff === true) {
    // DISABLE_AUTO_COMPACT leaves /compact; this one stops both.
    environment.DISABLE_COMPACT = "1";
  } else {
    // Off by default: after a summary the engine drops what came before it
    // from its own transcript. A long conversation's checkpoints then carry
    // only what is left there (transcript-shortening.ts).
    environment.CLAUDE_CODE_TRANSCRIPT_LOCAL_GC = "1";
  }
  if (config.trustedCaBundle !== undefined) {
    environment.NODE_EXTRA_CA_CERTS = config.trustedCaBundle;
  }
  // The roots variables tools read: OpenSSL, Python, Go, uv and cargo the
  // first; git, curl and requests one each. Node and Bun read the one above,
  // which adds to their roots. After `gitEnvironment`, so the bundle wins over
  // a git value. No variable that turns verification off is ever set here.
  if (config.combinedCaBundle !== undefined) {
    environment.SSL_CERT_FILE = config.combinedCaBundle;
    environment.GIT_SSL_CAINFO = config.combinedCaBundle;
    environment.CURL_CA_BUNDLE = config.combinedCaBundle;
    environment.REQUESTS_CA_BUNDLE = config.combinedCaBundle;
  }
  if (config.telemetry !== undefined) {
    Object.assign(environment, telemetryEnvironment(config.telemetry));
  }
  const auth = config.profile.auth;
  if (auth.kind === "bearer") {
    environment.ANTHROPIC_AUTH_TOKEN = auth.value;
  } else {
    // What the engine's environment holds, every tool it runs inherits and
    // anything else of the same uid reads in its environ under /proc, so
    // the key comes down a socket instead (engineApiKey).
    environment.CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR = String(
      ENGINE_API_KEY_DESCRIPTOR,
    );
  }
  if (auth.kind === "egress_token") {
    // The engine talks to the egress proxy's credential route, which puts the
    // real credential on the request; the token is all it holds.
    // The route is plain HTTP on the worker network, so it must not be sent
    // through the forward proxy, which would refuse it anyway.
    environment.ANTHROPIC_BASE_URL = normalizeEndpoint(auth.transport);
    bypassProxyFor(environment, new URL(auth.transport).hostname, host);
  }
  return environment;
}

const TELEMETRY_EXPORTERS = {
  logs: "OTEL_LOGS_EXPORTER",
  metrics: "OTEL_METRICS_EXPORTER",
  traces: "OTEL_TRACES_EXPORTER",
} as const;

/**
 * What has the engine write its logs, metrics and traces to `endpoint`.
 * Each switch for the words of a conversation is set either way, so no later
 * default of the engine's opens one. A raw API body is never written: it
 * holds the whole conversation again in every record.
 */
function telemetryEnvironment(
  telemetry: TelemetryExport,
): Record<string, string> {
  const { endpoint, includeContent, metrics, signals } = telemetry;
  const words = includeContent ? "1" : "0";
  return {
    CLAUDE_CODE_ENABLE_TELEMETRY: "1",
    // Its traces are a beta it asks to be told of.
    ...(signals.includes("traces")
      ? { CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: "1" }
      : {}),
    ...Object.fromEntries(
      MONITORING_SIGNAL_VALUES.map((signal) => [
        TELEMETRY_EXPORTERS[signal],
        signals.includes(signal) ? "otlp" : "none",
      ]),
    ),
    OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
    OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
    ...(metrics === null
      ? {}
      : { OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE: metrics }),
    OTEL_METRICS_INCLUDE_ACCOUNT_UUID: "false",
    OTEL_LOG_USER_PROMPTS: words,
    OTEL_LOG_ASSISTANT_RESPONSES: words,
    OTEL_LOG_TOOL_DETAILS: words,
    OTEL_LOG_TOOL_CONTENT: words,
    OTEL_LOG_RAW_API_BODIES: "0",
  };
}

/**
 * Adds `hostname` to whichever of `NO_PROXY`/`no_proxy` the host sets, or to
 * both when it sets neither, so no twin ever disagrees with the other.
 */
function bypassProxyFor(
  environment: Record<string, string | undefined>,
  hostname: string,
  host: NodeJS.ProcessEnv,
): void {
  const names = (["NO_PROXY", "no_proxy"] as const).filter(
    (name) => host[name] !== undefined,
  );
  for (const name of names.length === 0 ? ["NO_PROXY", "no_proxy"] : names) {
    const current = host[name] ?? "";
    environment[name] = current === "" ? hostname : `${current},${hostname}`;
  }
}

/**
 * The profile with the credential left behind and the principal kept: what
 * may be hashed, logged or compared without leaking a secret. An egress
 * token's transport is left behind too: where the proxy listens is plumbing,
 * and moving it must not orphan every checkpoint.
 */
export function publicProfile(profile: RuntimeProfile): {
  auth_kind: RuntimeProfile["auth"]["kind"];
  endpoint: string;
  kind: RuntimeProfile["kind"];
  principal: { ownerScope: string };
} {
  return {
    kind: profile.kind,
    endpoint: normalizeEndpoint(profile.endpoint),
    auth_kind: profile.auth.kind,
    principal: { ownerScope: profile.principal.ownerScope },
  };
}

function normalizeEndpoint(endpoint: string): string {
  const url = new URL(endpoint);
  url.hash = "";
  url.search = "";
  return url.toString().replace(/\/$/, "");
}
