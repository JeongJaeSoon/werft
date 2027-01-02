import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The environment variable names service code reads. A value that changes
 * what Werft does belongs in the installation's settings or in a code
 * constant; an environment variable is for what a process needs before it
 * can read settings (addresses, ports, where a secret is kept, facts of the
 * host or image) and what Werft hands its own processes.
 *
 * Read: .ts/.tsx/.mjs/.js/.cjs files under apps/control-host, apps/worker,
 * apps/egress-proxy, apps/web and packages/, not tests, fixtures, testkit
 * or generated files. A name is read when it appears as
 * - `process.env.X`, `Bun.env.X`, `import.meta.env.X`;
 * - `env.X`, `environment.X`, `env["X"]`, and the same one object deep
 *   (`io.env.X`); comments are left out, so a doc line naming `a.b.env.X`
 *   is not a read;
 * - a helper's argument after the environment: `seconds(environment, "X")`,
 *   `pick(environment, ["X", "Y"])`;
 * - `const { X } = process.env`;
 * - a constant that holds names: `const X_ENV = "X"`, `const ENV = { a: "X" }`.
 *
 * `{ key: "k", env: "X" }` is a label (the settings screen's table), not a
 * read.
 *
 * What it does not see, by design:
 * - A lower-case name (`https_proxy`): the scan reads upper-case names only.
 * - `const { X }: Record<string, string> = process.env`: the destructure
 *   form ends at `=`, and a type between the braces and `=` breaks it.
 * - A name built at run time, such as ``environment[`${prefix}_X`]``: no
 *   text holds the whole name. Such names are listed in `UNSEEN`.
 * - Forms no product code has: an alias (`const e = environment; e.X`),
 *   `"X" in environment`, a cast or spread argument (`helper(process.env as
 *   …)`, `helper({ ...process.env })`), a line starting with `//` inside a
 *   template string (read as a comment), `Object.entries(environment).find(…)`.
 * A file that indexes the environment by a variable (`environment[name]`)
 * can read any name, so each such file is listed in `INDEXES_BY_NAME` with
 * the number of places it does so: a file that gains a place, starts to, or
 * stops fails until the list says so. The count is per file, so a place
 * removed and another added in the same file leaves it unchanged and is not
 * caught (a swap). In every service file an identifier passed after the
 * environment (`pick(environment, NAMES)`) must be a held-names constant
 * (`*_ENV`, `*_SETTINGS`, `*_VARIABLES`), which the scan reads, or be listed
 * in `NOT_NAMES_PASSED` with the number of places that pass it. That count is
 * per file and identifier, so it has the same swap: a hand-over removed and
 * another of the same identifier added in the file is not caught.
 *
 * The test is a ratchet: a name read outside the lists fails, and so does a
 * listed name no longer read, so the lists only shrink. A new name goes in
 * `ADDED` with the reason it cannot be a setting or a code constant, and a
 * name the scan cannot see goes in `UNSEEN` with its reason.
 */
const NAME = "[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*";
const ENVIRONMENT = String.raw`(?:env|environment|process\.env|Bun\.env|options\.env)`;
const quoted = (name: string) => `["'\`](${name})["'\`]`;
const FORMS = [
  new RegExp(
    String.raw`\b(?:process\.env|Bun\.env|import\.meta\.env)\??\.(${NAME})\b`,
    "g",
  ),
  new RegExp(
    String.raw`(?<![.\w])(?:\w+\.)?(?:env|environment|processEnv|runtimeEnv)\??\.(${NAME})\b`,
    "g",
  ),
  new RegExp(
    String.raw`\b(?:env|environment|process\.env|Bun\.env)\??\.?\[\s*${quoted(NAME)}\s*\]`,
    "g",
  ),
  new RegExp(String.raw`\(\s*${ENVIRONMENT}\s*,\s*${quoted(NAME)}`, "g"),
  new RegExp(
    String.raw`\b(?:const|let)\s+[A-Z][A-Z0-9_]*_(?:ENV|SETTING|VARIABLE)\b[^=\n]*=\s*${quoted(NAME)}`,
    "g",
  ),
];
const ARGUMENT_LIST = new RegExp(
  String.raw`\(\s*${ENVIRONMENT}\s*,\s*\[([^\]]*)\]`,
  "g",
);
/** A name read by indexing the environment with a variable, not a quoted name. */
const INDEXES =
  /\b(?:env|environment|processEnv|runtimeEnv)\??\.?\[\s*[^\s"'`\]]/g;
/** An identifier handed over after the environment, in place of quoted names. */
const IDENTIFIER_ARGUMENT = new RegExp(
  String.raw`\(\s*${ENVIRONMENT}\s*,\s*([A-Za-z_$][\w$]*)\b`,
  "g",
);
/** A constant the scan reads: `X_ENV`, `X_SETTINGS`, `X_VARIABLES` (or `ENV` alone). */
const HELD_NAME = /^(?:[A-Z][A-Z0-9_]*_)?(?:ENV|SETTINGS?|VARIABLES?)$/;
const HELD =
  /\b(?:const|let)\s+(?:[A-Z][A-Z0-9_]*_)?(?:ENV|SETTINGS|VARIABLES)\b[^=\n]*=\s*[[{]([^\]}]*)[\]}]/g;
const DESTRUCTURE =
  /(?:const|let)\s*\{([^}]*)\}\s*=\s*(?:process\.env|Bun\.env|env|environment)\b/g;

/** Whether the rule reads the file: service code, not tests, fixtures, testkit or generated code. */
export function isServiceFile(path: string): boolean {
  return (
    /^(apps\/(control-host|worker|egress-proxy|web)|packages)\//.test(path) &&
    /\.(ts|tsx|mjs|js|cjs)$/.test(path) &&
    !path.endsWith(".gen.ts") &&
    !path.startsWith("packages/testkit/") &&
    !/\.test\.(ts|tsx|mjs)$/.test(path) &&
    !/(^|\/)(test|tests|testing|fixtures|__fixtures__|e2e)\//.test(path) &&
    !/(^|\/)test-[^/]*\.(ts|tsx)$/.test(path) &&
    !/\.(fixture|fixtures|testkit|fake|mock)\.(ts|tsx)$/.test(path)
  );
}

/** `text` without its comments: whole-line `//` lines and block comments that start a line. */
export function withoutComments(text: string): string {
  return text
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

/** How many places in `text` index the environment by a variable, each able to read any name. */
export function indexSites(text: string): number {
  return [...withoutComments(text).matchAll(INDEXES)].length;
}

/** How many times `text` hands over each identifier after the environment that is not a held-names constant. */
export function unreadIdentifiers(text: string): Record<string, number> {
  const counts = new Map<string, number>();
  for (const match of withoutComments(text).matchAll(IDENTIFIER_ARGUMENT)) {
    const identifier = match[1] ?? "";
    if (!HELD_NAME.test(identifier))
      counts.set(identifier, (counts.get(identifier) ?? 0) + 1);
  }
  return Object.fromEntries(counts);
}

/** The environment variable names `source` reads, in the forms above. */
export function namesRead(source: string): Set<string> {
  const text = withoutComments(source);
  const names = new Set<string>();
  const add = (name = "") => {
    if (name.length >= 3) names.add(name);
  };
  for (const form of FORMS)
    for (const match of text.matchAll(form)) add(match[1]);
  for (const match of text.matchAll(ARGUMENT_LIST))
    for (const given of (match[1] ?? "").matchAll(
      new RegExp(quoted(NAME), "g"),
    ))
      add(given[1]);
  for (const match of text.matchAll(HELD))
    for (const held of (match[1] ?? "").matchAll(new RegExp(quoted(NAME), "g")))
      if (held[1]?.includes("_")) add(held[1]);
  for (const match of text.matchAll(DESTRUCTURE))
    for (const part of (match[1] ?? "").split(",")) {
      const name = (part.split(":")[0] ?? "").trim();
      if (new RegExp(`^${NAME}$`).test(name)) add(name);
    }
  return names;
}

/**
 * Whether service code `text` holds `name` whole, or the first words of a
 * name built from a prefix and a suffix (`LOGIN_IP_FAILURE` of
 * `LOGIN_IP_FAILURE_LIMIT`; a head shorter than nine letters is too common
 * to count). A name nothing in the code holds is gone.
 */
export function appearsIn(name: string, text: string): boolean {
  const heads = [name];
  for (let at = name.indexOf("_"); at >= 0; at = name.indexOf("_", at + 1))
    if (at >= 9) heads.push(name.slice(0, at));
  return heads.some((head, index) =>
    new RegExp(
      `(?<![A-Z0-9_])${head}${index === 0 ? "(?![A-Z0-9_])" : "(?![A-Z0-9])"}`,
    ).test(text),
  );
}

/** What `found` has outside the lists, what the lists name that the code lacks, and the lists' own faults. */
export function againstBaseline(
  found: ReadonlySet<string>,
  lists: {
    seen: readonly string[];
    unseen: Readonly<Record<string, string>>;
    added: Readonly<Record<string, string>>;
    /** All the service code's text, for the names `found` cannot show. */
    text: string;
  },
): { added: string[]; gone: string[]; nowSeen: string[]; noReason: string[] } {
  const listed = new Set([...lists.seen, ...Object.keys(lists.added)]);
  const unseen = Object.keys(lists.unseen);
  const blank = ([, reason]: [string, string]) => reason.trim() === "";
  return {
    added: [...found]
      .filter((n) => !listed.has(n) && !(n in lists.unseen))
      .sort(),
    gone: [
      ...[...listed].filter((n) => !found.has(n)),
      ...unseen.filter((n) => !appearsIn(n, lists.text)),
    ].sort(),
    nowSeen: unseen.filter((n) => found.has(n)).sort(),
    noReason: [
      ...Object.entries(lists.added).filter(blank),
      ...Object.entries(lists.unseen).filter(blank),
    ]
      .map(([name]) => name)
      .sort(),
  };
}

/** The places each file indexes the environment by a variable, against the list of them. */
export function againstIndexList(
  indexing: Readonly<Record<string, number>>,
  listed: Readonly<Record<string, number>>,
): { added: string[]; gone: string[]; changed: string[] } {
  return {
    added: Object.keys(indexing)
      .filter((path) => !(path in listed))
      .sort(),
    gone: Object.keys(listed)
      .filter((path) => !(path in indexing))
      .sort(),
    changed: Object.keys(listed)
      .filter((path) => path in indexing && indexing[path] !== listed[path])
      .sort()
      .map(
        (path) => `${path}: listed ${listed[path]}, found ${indexing[path]}`,
      ),
  };
}

/** Names service code read, in the forms above, when this list was made (2026-12-12). */
const SEEN = [
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "APP_DATABASE_URL",
  "AUTH_MODE",
  "AWS_ACCESS_KEY_ID",
  "AWS_ENDPOINT_URL",
  "AWS_ENDPOINT_URL_S3",
  "AWS_REGION",
  "AWS_SECRET_ACCESS_KEY",
  "CHECKPOINT_GIT_MEMORY_MB",
  "CHECKPOINT_OBJECTS_LOST",
  "CHECKPOINT_OBJECT_ENCRYPTION_CHECK",
  "CHECKPOINT_OBJECT_PROTECTION",
  "CHECKPOINT_OBJECT_STORE",
  "CHOKIDAR_USEPOLLING",
  "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
  "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
  "CLAUDE_CODE_MAX_RETRIES",
  "CLIENT_IP_HEADER",
  "CONSOLE_ORIGIN",
  "CONVERSATION_RUNTIME_TOKEN",
  "CONVERSATION_RUNTIME_TOKEN_PREVIOUS",
  "CONVERSATION_STATUS_FILE",
  "CONVERSATION_TOPICS_DIR",
  "CONVERSATION_TURN_DISPATCH",
  "DATABASE_URL",
  "DEMO_ACCOUNTS",
  "DEMO_ACCOUNTS_PASSWORD",
  "DEMO_FIXTURES",
  "DEV",
  "DISABLE_COMPACT",
  "DOCKER_API_VERSION",
  "DOCKER_BACKEND_TEST_HELPER_IMAGE",
  "DOCKER_HOST",
  "EGRESS_AUTHORIZER_HOST",
  "EGRESS_AUTHORIZER_PORT",
  "EGRESS_AUTHORIZER_TOKEN",
  "EGRESS_AUTHORIZER_URL",
  "EGRESS_BODY_ROOM_MODEL_MIB",
  "EGRESS_BODY_ROOM_OBJECT_STORE_MIB",
  "EGRESS_BODY_ROOM_OTHER_MIB",
  "EGRESS_CREDENTIAL_ALLOWLIST",
  "EGRESS_CREDENTIAL_PORT",
  "EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST",
  "EGRESS_PACKAGES_REDIRECT_ALLOWLIST",
  "EGRESS_PRIVATE_DENY_HOSTS",
  "EGRESS_PROXY_HOST",
  "EGRESS_PROXY_PORT",
  "EXECUTION_BACKEND",
  "EXECUTION_DOCKER_COMMAND",
  "EXECUTION_DOCKER_HOME_DIR",
  "EXECUTION_DOCKER_NETWORK",
  "EXECUTION_DOCKER_NETWORK_ALLOWLIST",
  "EXECUTION_DOCKER_REQUEST_TIMEOUT_SEC",
  "EXECUTION_DOCKER_STOP_TIMEOUT_SEC",
  "EXECUTION_DOCKER_TMPFS_SIZE_MB",
  "EXECUTION_DOCKER_USER",
  "EXECUTION_DOCKER_WORKSPACE_DIR",
  "EXECUTION_EGRESS_CREDENTIAL_PORT",
  "EXECUTION_EGRESS_PROXY_URL",
  "EXECUTION_INSTALLATION_ID",
  "EXECUTION_K8S_IMAGE_PULL_SECRETS",
  "EXECUTION_K8S_NAMESPACE",
  "EXECUTION_K8S_PREVIOUS_NAMESPACE",
  "EXECUTION_K8S_STORAGE_CLASS",
  "EXECUTION_K8S_WORKER_EPHEMERAL_STORAGE_MB",
  "EXECUTION_K8S_WORKER_NODE_SELECTOR",
  "EXECUTION_K8S_WORKER_RUNTIME_CLASS",
  "EXECUTION_K8S_WORKER_SERVICE_ACCOUNT",
  "EXECUTION_K8S_WORKER_TOLERATIONS",
  "EXECUTION_NETWORK_LIMIT",
  "EXECUTION_SLOT_LIMIT",
  "EXECUTION_TEST_SHARED_NETWORK",
  "EXECUTION_VOLUME_LABEL_NAMESPACE",
  "EXECUTION_VOLUME_NAME_PREFIX",
  "EXECUTION_WORKSPACE_ENFORCED_BY_STORAGE",
  "EXECUTION_WORKSPACE_MIGRATION_IMAGE",
  "EXECUTION_WORKSPACE_QUOTA",
  "EXECUTION_WORKSPACE_QUOTA_INODES",
  "EXECUTION_WORKSPACE_QUOTA_MB",
  "GITHUB_PACKAGES_API_URL",
  "GITHUB_PACKAGES_NPM_URL",
  "GITHUB_PACKAGES_RUBYGEMS_URL",
  "GITHUB_WEBHOOK_BASE_URL",
  "GIT_ALLOW_PROTOCOL",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_SYSTEM",
  "HEARTBEAT_TTL_SEC",
  "HOME",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "INSTALLATION_COMPONENT_HOSTS",
  "INSTALLATION_INSPECTED_PROJECT",
  "INSTALLATION_INSPECTED_SERVICES",
  "INSTALLATION_PROFILE",
  "INSTALLATION_PROXY_ADDRESSES_URL",
  "INSTALLATION_REPORTING_HOSTS",
  "INTERNAL_API_PORT",
  "JUDGMENT_BUFFER_DISK_MB",
  "KUBECONFIG",
  "KUBERNETES_SERVICE_HOST",
  "KUBERNETES_SERVICE_PORT",
  "LOG_FORMAT",
  "LOG_LEVEL",
  "METRICS_PORT",
  "MOCK_GITHUB_API_URL",
  "MOCK_SLACK_API_URL",
  "MOCK_SLACK_OIDC_ISSUER",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_ENV_PROXY",
  "NO_PROXY",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "OTEL_EXPORTER_OTLP_PROTOCOL",
  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  "OTEL_EXPORTER_OTLP_TRACES_HEADERS",
  "OTEL_SERVICE_NAME",
  "OTEL_TRACES_EXPORTER",
  "OTEL_TRACES_SAMPLER",
  "OTEL_TRACES_SAMPLER_ARG",
  "PATH",
  "PLATFORM_SECRET_KEY",
  "PLATFORM_SECRET_KEY_FILE",
  "PORT",
  "POSTGRES_APP_PASSWORD",
  "QUEUE_DATABASE_URL",
  "RECONCILER_BATCH_SIZE",
  "RECONCILER_HEALTH_STALE_SEC",
  "RECONCILER_INTERVAL_SEC",
  "RECONCILER_MAX_CONSECUTIVE_FAILURES",
  "RECONCILER_PASS_TIMEOUT_SEC",
  "S3_BUCKET",
  "SCHEDULER_HEALTH_STALE_SEC",
  "SCHEDULER_INTERVAL_SEC",
  "SCHEDULER_MAX_CONSECUTIVE_FAILURES",
  "SCHEDULER_NODE_CAPACITY_CHECK",
  "SCHEDULER_PASS_TIMEOUT_SEC",
  "SCHEDULER_QUOTA_PREFLIGHT_MARKER",
  "SESSION_TITLE_EGRESS_URL",
  "SLACK_API_URL",
  "SLACK_EVENTS_PUBLIC_URL",
  "SLACK_OIDC_CLIENT_ID",
  "SLACK_OIDC_CLIENT_SECRET",
  "SLACK_OIDC_ISSUER",
  "SLACK_OIDC_REDIRECT_URI",
  "SLACK_ROLE_BATCH_SIZE",
  "SLACK_ROLE_HEALTH_STALE_SEC",
  "SLACK_ROLE_INTERVAL_SEC",
  "SLACK_ROLE_LEASE_SEC",
  "SLACK_ROLE_MAX_CONSECUTIVE_FAILURES",
  "SLACK_ROLE_PASS_TIMEOUT_SEC",
  "TOKEN",
  "TRACE_FENCED_GRACE_SEC",
  "TRACE_INGEST_PORT",
  "TRACE_INGEST_URL",
  "TRACE_INSTALL_TENANT",
  "TRACE_TENANT_HEADER",
  "TRACE_TENANT_HEADERS_FILE",
  "UPGRADE_APPROVED_SESSIONS",
  "UPGRADE_DEPLOYED_STATE",
  "UPGRADE_DEPLOYED_WORKER_GATEWAY_URL",
  "UPGRADE_DEPLOYED_WORKER_IMAGE",
  "UPGRADE_DEPLOYED_WORKER_IMAGES",
  "UPGRADE_DEPLOYED_WORKER_IMAGE_PREVIOUS",
  "UPGRADE_DEPLOYED_WORKER_IMAGE_PREVIOUS_RUNTIME",
  "UPGRADE_DEPLOYED_WORKER_IMAGE_RUNTIME",
  "VITE_API_TARGET",
  "WEB_DIST_DIR",
  "WERFT_DEV_ALLOW_UNGUARDED_ENGINE",
  "WERFT_ENGINE_GUARD",
  "WERFT_VERSION",
  "WORKER_ANSWER_POLL_SEC",
  "WORKER_ATTACH_FETCH_MAX_MB",
  "WORKER_ATTACH_FETCH_TIMEOUT_SEC",
  "WORKER_BOOTSTRAP_NONCE",
  "WORKER_CLAIM_TIMEOUT_SEC",
  "WORKER_CLAUDE_CONFIG_DIR",
  "WORKER_CPUS",
  "WORKER_DRAIN_TIMEOUT_SEC",
  "WORKER_EGRESS_CREDENTIAL_URL",
  "WORKER_EXECUTION_GENERATION",
  "WORKER_EXECUTION_ID",
  "WORKER_GATEWAY_URL",
  "WORKER_HEARTBEAT_INTERVAL_SEC",
  "WORKER_IDLE_TIMEOUT_SEC",
  "WORKER_IMAGE",
  "WORKER_IMAGES",
  "WORKER_IMAGE_PREVIOUS",
  "WORKER_IMAGE_PREVIOUS_RUNTIME",
  "WORKER_IMAGE_RUNTIME",
  "WORKER_LAUNCH_FINGERPRINT",
  "WORKER_LEASE_SAFETY_MARGIN_SEC",
  "WORKER_MAX_TURN_SEC",
  "WORKER_MAX_TURN_TOOL_CALLS",
  "WORKER_MEMORY_MB",
  "WORKER_NEXT_INPUT_RETRY_SEC",
  "WORKER_NEXT_INPUT_WAIT_SEC",
  "WORKER_OBJECT_PREFIX",
  "WORKER_PIDS_LIMIT",
  "WORKER_PROVIDER_MAX_RETRIES",
  "WORKER_REQUEST_TIMEOUT_SEC",
  "WORKER_STARTUP_TIMEOUT_SEC",
  "WORKER_STOP_GRACE_SEC",
  "WORKER_WORKSPACE_DIR",
  "WORKER_WORKSPACE_ENFORCED_BY_STORAGE",
  "WORKER_WORKSPACE_MOUNT_DIR",
  "WORKER_WORKSPACE_PVC_CAPACITY_BYTES",
  "WORKER_WORKSPACE_QUOTA_BYTES",
  "WORKER_WORKSPACE_QUOTA_INODES",
  "WORKER_WORKSPACE_QUOTA_MODE",
] as const;

const BUILT = "built from a prefix and a suffix at run time";
const REMOVED = "a removed setting, named in a warning when it is still set";

/**
 * Names service code reads in forms the scan does not see, each with the
 * reason it is hidden. A scan that comes to see one fails until it moves to
 * `SEEN`, and a name the code no longer holds fails as gone. A name added
 * here after 2026-12-12 needs its own reason, as in `ADDED`.
 */
const UNSEEN: Readonly<Record<string, string>> = {
  AUTH_IP_REQUEST_LIMIT: BUILT,
  AUTH_IP_REQUEST_WINDOW_SEC: BUILT,
  LOGIN_ACCOUNT_FAILURE_LIMIT: BUILT,
  LOGIN_ACCOUNT_FAILURE_WINDOW_SEC: BUILT,
  LOGIN_IP_FAILURE_LIMIT: BUILT,
  LOGIN_IP_FAILURE_WINDOW_SEC: BUILT,
  RECONCILER_STATUS_FILE: BUILT,
  SCHEDULER_STATUS_FILE: BUILT,
  SLACK_ROLE_STATUS_FILE: BUILT,
  SSE_MAX_STREAMS: REMOVED,
  SSE_MAX_STREAMS_PER_OWNER: REMOVED,
};

const TOOL_TRUST =
  "a variable of the tools a session runs, written into the engine's environment and never read: it points them at the worker's bundle of the system roots and the egress authorities. Its value is a path the worker writes, and no operator sets it";

const SERVICE_ADDRESSES =
  "a fact of the host, not a behavior switch: the Service addresses the kubelet fills in as variables when the chart's isolation-check-targets hook Pod starts, which the chart hands to that Pod's command by these names so the command can pass them to the isolation check. No operator sets it, and no setting can hold it, since the address is not known before the Pod starts";

const DOCKER_SESSIONS =
  "an installation setting, not a behavior switch: the chart's `worker.vm.docker` values (the namespace and the one it left, the slot image and start script ConfigMap, disk, memory and CPUs, the digest of the rules it drew) reach the scheduler Pod through it, by the path EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS takes, because where and how docker session Pods run is the cluster operator's install-time choice, made with the admission rules that must name the same values, and is read before any setting is. Only the chart sets it";

const DOCKER_SLOT =
  "a fact of the Pod, not a behavior switch: the scheduler writes it into the docker slot of a docker session Pod from the values above and the worker's group, and only the slot's start script (deploy/helm/werft/files/docker-start.sh) reads it. No service reads it and no operator sets it";

/** Each name added since, with why it cannot be a setting or a code constant. */
const ADDED: Readonly<Record<string, string>> = {
  API_MAX_REPLICAS:
    "a fact of the deployment, not a behavior switch: the most apis there may be, which the chart fills in from `api.replicas` or the autoscaler's `maxReplicas` and Compose writes as 1. The api sizes its database pool by it before it can read a setting, and one api cannot count the others that may yet start. No operator sets it",
  CLAUDE_CODE_TMPDIR:
    "a fact of the host, not a behavior switch: the engine's own variable for the folder it keeps its files in, handed on to the engine when it is set. The tests set it, so that an engine they start leaves nothing in /tmp. No operator sets it",
  CLAUDE_CODE_TRANSCRIPT_LOCAL_GC:
    "the engine's own variable, written into a work session's engine environment and never read: it makes the engine drop from its file what a summary replaced. Its value is a code constant, and no operator sets it",
  CURL_CA_BUNDLE: TOOL_TRUST,
  EXECUTION_K8S_DOCKER_CPUS: DOCKER_SESSIONS,
  EXECUTION_K8S_DOCKER_DISK_MB: DOCKER_SESSIONS,
  EXECUTION_K8S_DOCKER_GATE_TARGETS:
    "a fact of the deployment, not a behavior switch: the release's own Services and ports that workers must not reach, which the chart also gives its isolation check Job. The scheduler's Docker check tries each, and only the chart knows their names. No operator sets it",
  EXECUTION_K8S_DOCKER_IMAGE: DOCKER_SESSIONS,
  EXECUTION_K8S_DOCKER_MEMORY_MB: DOCKER_SESSIONS,
  EXECUTION_K8S_DOCKER_NAMESPACE: DOCKER_SESSIONS,
  EXECUTION_K8S_DOCKER_POLICY_DIGEST: DOCKER_SESSIONS,
  EXECUTION_K8S_DOCKER_START_CONFIGMAP: DOCKER_SESSIONS,
  EXECUTION_K8S_DOCKER_STORAGE_CLASS: DOCKER_SESSIONS,
  EXECUTION_K8S_ISOLATION_CHECK_JOB:
    "a fact of the deployment, not a behavior switch: the name of the Job the chart draws while `isolationCheck.enabled`, by which the scheduler finds the Pod whose result it stores and the api knows there is one to show. Only the chart sets it",
  EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE: DOCKER_SESSIONS,
  EXECUTION_K8S_WORKER_MEMORY_REQUEST_MB:
    "an installation setting, not a behavior switch: the chart's `worker.memoryRequestMb` value reaches the scheduler Pod through it, by the path WORKER_MEMORY_MB takes, because how much of a node a worker Pod reserves is the cluster operator's install-time sizing and is read before any setting is. Only the chart sets it",
  EXECUTION_K8S_WORKER_NAMESPACES:
    "a fact of the deployment, not a behavior switch: the namespaces the chart's worker Pods run in, which the api holds a worker's own token to before it can read a setting. No operator sets it",
  EXECUTION_K8S_WORKER_PRIORITY_CLASS_BACKGROUND:
    "an installation setting, not a behavior switch: the name of the PriorityClass the chart's `worker.priorityClasses` creates reaches the scheduler Pod through it, by the path EXECUTION_K8S_WORKER_RUNTIME_CLASS takes, because a cluster-scoped object is the cluster operator's install-time choice and is read before any setting is. Only the chart sets it",
  EXECUTION_K8S_WORKER_PRIORITY_CLASS_PERSON:
    "an installation setting, not a behavior switch: the name of the PriorityClass the chart's `worker.priorityClasses` creates reaches the scheduler Pod through it, by the path EXECUTION_K8S_WORKER_RUNTIME_CLASS takes, because a cluster-scoped object is the cluster operator's install-time choice and is read before any setting is. Only the chart sets it",
  EXECUTION_K8S_WORKER_USER_NAMESPACE:
    "an installation setting, not a behavior switch: the chart's `worker.userNamespace` value reaches the scheduler Pod through it, by the path EXECUTION_K8S_WORKER_RUNTIME_CLASS takes, because how a worker Pod is shaped on the cluster is the cluster operator's install-time choice and is read before any setting is. Only the chart sets it",
  EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS:
    "an installation setting, not a behavior switch: the chart's `worker.vm.runtimeClassName` value reaches the scheduler Pod and the api Pod through it, by the path EXECUTION_K8S_WORKER_RUNTIME_CLASS takes, because the RuntimeClass of the highest worker level is the cluster operator's install-time choice, made before any setting is read, and the api only asks whether it is named. Only the chart sets it",
  EXECUTION_WORKER_LOWEST_ISOLATION:
    "an installation setting, not a behavior switch: the chart's `worker.lowestIsolation` value reaches the scheduler Pod and the api Pod through it, by the path EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS takes, because the level below which no worker of the cluster runs is the cluster operator's install-time choice, made before any setting is read and next to the runtimes it needs; Compose passes the same value to both",
  GIT_HTTP_PROXY_AUTHMETHOD:
    "git's own variable, written into the engine's environment and the worker's own git's, and never read: it makes that git send the egress trace ID to the proxy with its first request. Its value is a code constant, and no operator sets it",
  GIT_SSL_CAINFO: TOOL_TRUST,
  MATPLOTLIBRC:
    "a fact of the image, not a behavior switch: matplotlib's own variable, which the worker's Dockerfile sets to the settings file it ships and the worker hands on to the engine's environment. No operator sets it",
  PACKAGE_ADVISORIES_URL:
    "a fact of the network, not a behavior switch: where the api fetches the list of packages known to be malicious, for an installation that reaches outside only through an address of its own. The operator who narrows the api's outbound addresses sets it beside them. It takes no value that turns the checks off",
  PGPASSWORD:
    "pg's own variable, which the driver sends when DATABASE_URL names no password. The api reads it only to refuse compose.core.yml's public app password, as it does the one in the URL; it sets nothing of Werft's",
  PUSH_SCRATCH_DIR:
    "a fact of the container, not a behavior switch: where Compose and the chart mount the api's disk volume for the pushes it holds. The image's root is read-only and its /tmp memory or small, so the mount alone decides the path, before any setting is read. No operator sets it",
  REQUESTS_CA_BUNDLE: TOOL_TRUST,
  SSL_CERT_FILE: TOOL_TRUST,
  WERFT_DOCKER_DISK_BYTES: DOCKER_SLOT,
  WERFT_DOCKER_SOCKET_GID: DOCKER_SLOT,
  WERFT_HANDOFF_CLOSED: SERVICE_ADDRESSES,
  WERFT_HANDOFF_PROXY: SERVICE_ADDRESSES,
};

/**
 * Service files that index the environment by a variable, each with the
 * number of places that do, so each can read a name no text shows. A file
 * reads through a constant (`X_ENV`) or a helper argument where it can; a
 * file with one more place fails until it is listed here, with the reason in
 * the pull request.
 */
const INDEXES_BY_NAME: Readonly<Record<string, number>> = {
  "apps/control-host/src/api/api-settings.ts": 1,
  "apps/control-host/src/api/installation/installation-hosts.ts": 2,
  "apps/control-host/src/api/readiness.ts": 1,
  "apps/control-host/src/api/slack-config.ts": 2,
  "apps/control-host/src/scheduler/config.ts": 1,
  "apps/control-host/src/scheduler/main.ts": 1,
  "apps/control-host/src/wiring/installation-config.ts": 1,
  "apps/control-host/src/wiring/secret-box.ts": 2,
  "apps/egress-proxy/src/config.ts": 2,
  "apps/worker/src/conversation/config.ts": 1,
  "apps/worker/src/git-environment.ts": 5,
  "apps/worker/src/launch-proof.ts": 1,
  "packages/adapters/execution/kubernetes/src/config.ts": 2,
  "packages/adapters/execution/local-docker/src/config.ts": 1,
  "packages/adapters/runtimes/claude/src/profile.ts": 2,
  "packages/contracts/src/shared/settings.ts": 2,
  "packages/observability/src/tracing/config.ts": 1,
  "packages/platform/src/extensions/builtin/version.ts": 1,
  "packages/platform/src/scheduler/worker-images.ts": 3,
};

/**
 * What service files hand over after the environment that is not a
 * held-names constant (`(environment, installedDescriptors)`): each is a value
 * that is not a list of names, or, where it carries names, those names are
 * already read at the call (a parameter the caller fills from a read, a part
 * of a list read elsewhere). A name list passed any other way is invisible to
 * the scan, so a new identifier fails until it is listed here, or the names
 * move into an `X_ENV`/`X_SETTINGS` constant.
 */
const NOT_NAMES_PASSED: Readonly<
  Record<string, Readonly<Record<string, number>>>
> = {
  "apps/control-host/src/api/api-settings.ts": { installedDescriptors: 1 },
  "apps/control-host/src/api/assembly/environment.ts": { tracingSettings: 1 },
  "apps/control-host/src/api/assembly/installation.ts": {
    componentHosts: 1,
    reportingHosts: 1,
  },
  "apps/control-host/src/api/assembly/internal-api.ts": { counters: 1 },
  "apps/control-host/src/api/installation/installation-hosts.ts": {
    components: 1,
  },
  "apps/control-host/src/api/slack-config.ts": { set: 1 },
  "apps/control-host/src/cli/demo-data.ts": { await: 1 },
  "apps/control-host/src/main.ts": {
    PASS_LOOP_ROLES: 2,
    execution: 2,
    stop: 1,
    telemetry: 1,
  },
  "apps/control-host/src/pass-loop/health.ts": { role: 1 },
  "apps/control-host/src/pass-loop/loop.ts": { role: 1 },
  "apps/control-host/src/scheduler/config.ts": {
    docker: 1,
    installedDescriptors: 1,
  },
  "apps/control-host/src/slack/main.ts": { telemetry: 2 },
  "apps/control-host/src/slack/pass/start.ts": { telemetry: 1 },
  "apps/control-host/src/slack/traced-calls.ts": { telemetry: 1 },
  "apps/control-host/src/wiring/role-telemetry.ts": { service: 1 },
  "apps/worker/src/config.ts": {
    egressCredentialUrl: 1,
    launchTokenPath: 1,
    name: 1,
  },
  "apps/worker/src/conversation/config.ts": { name: 1 },
  "apps/worker/src/workspace.ts": { extra: 1, transport: 1 },
  "packages/adapters/runtimes/claude/src/profile.ts": {
    assertGitEnvironment: 1,
    new: 1,
    telemetryEnvironment: 1,
  },
  "packages/contracts/src/shared/settings.ts": { name: 2 },
};

const root = join(import.meta.dir, "..");

describe("environment variable names", () => {
  test("service code reads no environment variable outside the lists", () => {
    const files = Bun.spawnSync(["git", "ls-files", "apps", "packages"], {
      cwd: root,
    })
      .stdout.toString()
      .split("\n")
      .filter(isServiceFile);
    const texts = files.map((path) => readFileSync(join(root, path), "utf8"));
    const found = new Set(texts.flatMap((text) => [...namesRead(text)]));
    expect(
      againstBaseline(found, {
        seen: SEEN,
        unseen: UNSEEN,
        added: ADDED,
        text: texts.join("\n"),
      }),
    ).toEqual({ added: [], gone: [], nowSeen: [], noReason: [] });
    const indexing: Record<string, number> = {};
    files.forEach((path, at) => {
      const sites = indexSites(texts[at] ?? "");
      if (sites > 0) indexing[path] = sites;
    });
    expect(againstIndexList(indexing, INDEXES_BY_NAME)).toEqual({
      added: [],
      gone: [],
      changed: [],
    });
    const passing: Record<string, Record<string, number>> = {};
    files.forEach((path, at) => {
      const identifiers = unreadIdentifiers(texts[at] ?? "");
      if (Object.keys(identifiers).length > 0) passing[path] = identifiers;
    });
    expect(passing).toEqual(NOT_NAMES_PASSED);
  }, 60_000);

  test("each read form gives its name", () => {
    const forms = {
      "process.env.A_ONE": "A_ONE",
      "Bun.env?.A_TWO": "A_TWO",
      "import.meta.env.A_THREE": "A_THREE",
      "env.A_FOUR": "A_FOUR",
      "environment.A_FIVE": "A_FIVE",
      'env["A_SIX"]': "A_SIX",
      'seconds(environment, "A_SEVEN", 20)': "A_SEVEN",
      'integerSetting(\n  environment,\n  "A_EIGHT",\n  x)': "A_EIGHT",
      "const { A_NINE, A_TEN: ten } = process.env;": "A_NINE A_TEN",
      'const SECRET_KEY_SETTING = "A_ELEVEN";': "A_ELEVEN",
      'const REMOVED_X_ENV = ["A_TWELVE", "B_TWELVE"];': "A_TWELVE B_TWELVE",
      'export const ENV = {\n  one: "A_THIRTEEN",\n  home: "HOME",\n};':
        "A_THIRTEEN",
      "const url = io.env.A_FOURTEEN;": "A_FOURTEEN",
      "const url = io.env?.A_FIFTEEN;": "A_FIFTEEN",
      'setVariables(environment, ["A_SIXTEEN", ...REST, "B_SIXTEEN"])':
        "A_SIXTEEN B_SIXTEEN",
    };
    for (const [code, names] of Object.entries(forms))
      expect([...namesRead(code)].sort()).toEqual(names.split(" ").sort());
  });

  test("an `env:` label is no read", () => {
    expect([...namesRead('{ key: "k", env: "A_ONE" }')]).toEqual([]);
  });

  test("a capitalized word in a string or a property of another object is not a name", () => {
    expect([
      ...namesRead(
        [
          'const code = "ENDPOINT_RETIRED";',
          "const a = options.A_ONE;",
          "const b = config.env2.A_TWO;",
          "const c = env.AB;",
          "const d = mcpServers.notion.env.A_THREE;",
          "const e = [process.env.PATH, env.https_proxy];",
        ].join("\n"),
      ),
    ]).toEqual(["PATH"]);
  });

  test("a name in a comment is not read; a name after code on the same line is", () => {
    expect(
      [
        ...namesRead(
          [
            "// They hold `io.env.A_ONE`.",
            "  /**",
            "   * Reads `environment.A_TWO` and `process.env.A_THREE`.",
            "   */",
            "const url = 'http://a.example'; // a trailing note",
            "const a = environment.A_FOUR;",
            "const b = process.env.A_FIVE; // kept",
          ].join("\n"),
        ),
      ].sort(),
    ).toEqual(["A_FIVE", "A_FOUR"]);
  });

  test("indexing the environment by a variable is counted; a quoted name, a template and another object are not", () => {
    for (const code of [
      "const v = environment[name];",
      "const v = process.env[name] ?? '';",
      "const v = env?.[key];",
      "env[entry.name] = entry.value;",
    ])
      expect(indexSites(code)).toBe(1);
    expect(
      indexSites(
        "const optionalInteger = (name: string) => environment[name];\nconst b = env[key];",
      ),
    ).toBe(2);
    for (const code of [
      'const v = environment["A_ONE"];',
      "const v = env[`A_TWO`];",
      `const v = environment[\`\${role.prefix}_STATUS_FILE\`];`,
      "const v = settings[name];",
      "// environment[name] is how it was",
    ])
      expect(indexSites(code)).toBe(0);
  });

  test("an identifier handed over after the environment must be a held-names constant", () => {
    expect(
      unreadIdentifiers(
        [
          "setVariables(environment, ROLE_VARIABLES);",
          "pick(process.env, WORKER_SETTINGS);",
          "load(env, ENV);",
          'seconds(environment, "A_ONE", 20);',
          'pick(environment, ["A_TWO"]);',
        ].join("\n"),
      ),
    ).toEqual({});
    expect(
      unreadIdentifiers(
        [
          "setVariables(environment, VL_ROLE_NAMES);",
          "seconds(environment, name, 20);",
          "// pick(environment, NAMES);",
        ].join("\n"),
      ),
    ).toEqual({ VL_ROLE_NAMES: 1, name: 1 });
  });

  test("an identifier handed over once more in a file that already hands it over is counted", () => {
    expect(
      unreadIdentifiers(
        [
          "const a = (name: string) => seconds(environment, name, 1);",
          "const b = (name: string) => seconds(process.env, name, 2);",
          "seconds(environment, other, 3);",
        ].join("\n"),
      ),
    ).toEqual({ name: 2, other: 1 });
  });

  test("test, fixture, testkit, docs and generated files are not read; service files are", () => {
    for (const path of [
      "apps/control-host/src/a.test.ts",
      "packages/db/src/a.integration.test.ts",
      "apps/web/src/a.test.tsx",
      "packages/db/src/testing/a.ts",
      "packages/x/src/fixtures/a.ts",
      "packages/x/src/a.fake.ts",
      "packages/x/src/test-a.ts",
      "packages/testkit/src/a.ts",
      "packages/client/src/schema.gen.ts",
      "apps/docs/src/a.ts",
      "tests/a.ts",
      "scripts/a.ts",
    ])
      expect(isServiceFile(path)).toBe(false);
    for (const path of [
      "apps/control-host/src/a.ts",
      "apps/worker/src/a.ts",
      "apps/egress-proxy/src/a.ts",
      "apps/web/src/a.tsx",
      "packages/db/src/a.ts",
    ])
      expect(isServiceFile(path)).toBe(true);
  });

  test("a new name, a gone name, an unseen name now seen and an empty reason each fail", () => {
    const lists = {
      seen: ["A_ONE"],
      unseen: { B_ONE: "built from a prefix" },
      added: {},
      text: 'const x = "B_ONE";',
    };
    const clean = { added: [], gone: [], nowSeen: [], noReason: [] };
    expect(againstBaseline(new Set(["A_ONE"]), lists)).toEqual(clean);
    expect(againstBaseline(new Set(["A_ONE", "C_ONE"]), lists)).toEqual({
      ...clean,
      added: ["C_ONE"],
    });
    expect(againstBaseline(new Set([]), lists)).toEqual({
      ...clean,
      gone: ["A_ONE"],
    });
    expect(againstBaseline(new Set(["A_ONE", "B_ONE"]), lists)).toEqual({
      ...clean,
      nowSeen: ["B_ONE"],
    });
    expect(
      againstBaseline(new Set(["A_ONE", "C_ONE"]), {
        ...lists,
        added: { C_ONE: "the database address, needed before settings" },
      }),
    ).toEqual(clean);
    expect(
      againstBaseline(new Set(["A_ONE", "C_ONE"]), {
        ...lists,
        added: { C_ONE: " " },
      }),
    ).toEqual({ ...clean, noReason: ["C_ONE"] });
  });

  test("an unseen name needs a reason, and one no service text holds is gone", () => {
    const clean = { added: [], gone: [], nowSeen: [], noReason: [] };
    const base = {
      seen: [],
      added: {},
      text: 'prefix: "LOGIN_IP_FAILURE"; env: "MAX_TURN_SECONDS"; MAX_TURN_SECONDS_MAX',
    };
    const held = {
      LOGIN_IP_FAILURE_LIMIT: "built from a prefix",
      MAX_TURN_SECONDS: "carried",
    };
    expect(againstBaseline(new Set(), { ...base, unseen: held })).toEqual(
      clean,
    );
    expect(
      againstBaseline(new Set(), {
        ...base,
        unseen: { ...held, VL_ZZ_ELEVEN: "added later" },
      }),
    ).toEqual({ ...clean, gone: ["VL_ZZ_ELEVEN"] });
    expect(
      againstBaseline(new Set(), {
        ...base,
        unseen: { ...held, MAX_TURN_SECONDS: " " },
      }),
    ).toEqual({ ...clean, noReason: ["MAX_TURN_SECONDS"] });
    expect(
      againstBaseline(new Set(), {
        ...base,
        text: "MAX_TURN_SECONDS_MAX",
        unseen: { MAX_TURN_SECONDS: "carried" },
      }),
    ).toEqual({ ...clean, gone: ["MAX_TURN_SECONDS"] });
  });

  test("a name is traced to a whole word or to the first words of a built name", () => {
    expect(appearsIn("A_LONG_NAME", 'x("A_LONG_NAME")')).toBe(true);
    expect(appearsIn("A_LONG_NAME", "A_LONG_NAME_MAX")).toBe(false);
    expect(appearsIn("LOGIN_IP_FAILURE_LIMIT", '"LOGIN_IP_FAILURE"')).toBe(
      true,
    );
    expect(appearsIn("LOGIN_IP_FAILURE_LIMIT", "LOGIN_IP")).toBe(false);
    expect(appearsIn("VL_ZZ_ELEVEN", "VL_ZZ")).toBe(false);
  });

  test("a service file that begins, stops or adds a place indexing the environment by a variable fails", () => {
    const clean = { added: [], gone: [], changed: [] };
    expect(againstIndexList({ "a.ts": 2 }, { "a.ts": 2 })).toEqual(clean);
    expect(againstIndexList({ "a.ts": 2, "b.ts": 1 }, { "a.ts": 2 })).toEqual({
      ...clean,
      added: ["b.ts"],
    });
    expect(againstIndexList({ "a.ts": 2 }, { "a.ts": 2, "b.ts": 1 })).toEqual({
      ...clean,
      gone: ["b.ts"],
    });
    expect(againstIndexList({ "a.ts": 3 }, { "a.ts": 2 })).toEqual({
      ...clean,
      changed: ["a.ts: listed 2, found 3"],
    });
    expect(againstIndexList({ "a.ts": 1 }, { "a.ts": 2 })).toEqual({
      ...clean,
      changed: ["a.ts: listed 2, found 1"],
    });
  });
});
