import { z } from "zod";

export const workspaceEnforceSchema = z.enum(["warn", "fail", "off"]);
export type WorkspaceEnforce = z.infer<typeof workspaceEnforceSchema>;
export const DEFAULT_WORKSPACE_ENFORCE: WorkspaceEnforce = "warn";

export const DEFAULT_WORKER_USER = "1000:1000";
export const DEFAULT_INSTALLATION_ID = "local";
export const DEFAULT_WORKSPACE_QUOTA_MB = 4096;
/**
 * A checkpoint restore holds two copies of the 256 MiB bundle limit beside
 * up to 256 MiB of untracked files, pack indexes and thin-pack delta bases.
 * A smaller quota cannot resume a checkpoint the limits admit.
 */
export const MIN_WORKSPACE_QUOTA_MB = 1024;
export const DEFAULT_WORKSPACE_GC_MIN_AGE_SEC = 3600;

/**
 * Who a worker Pod's own service account token must be made out to: a token
 * with this audience registers a worker here and opens nothing else.
 */
export const WORKER_ENROLL_AUDIENCE = "werft-worker";
/** Where a worker finds that token. Absent, it registers with its nonce. */
export const WORKER_ENROLL_TOKEN_PATH = "/var/run/secrets/werft/worker/token";

const KUBERNETES_NAME_PART = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** `value` as it stands inside a Kubernetes object's name; throws when it cannot. */
export function kubernetesNamePart(kind: string, value: string): string {
  // Also a label value, so the 63-character bound applies here too.
  if (!KUBERNETES_NAME_PART.test(value)) {
    throw new Error(
      `${kind} ${value} cannot be used in a Kubernetes name (lowercase letters, digits and '-', at most 63)`,
    );
  }
  return value;
}

/** The Pod a launch runs in. Deterministic per launch, so a retried create collides instead of doubling. */
export function podNameFor(
  launch: { executionId: string; generation: number },
  installationId: string,
): string {
  return `ap-worker-${installationId}-${kubernetesNamePart("Execution id", launch.executionId)}-g${launch.generation}`;
}

/** Names shared by worker containers and Pods; values come from each launch. */
export const ENV = {
  bootstrapNonce: "WORKER_BOOTSTRAP_NONCE",
  launchFingerprint: "WORKER_LAUNCH_FINGERPRINT",
  executionGeneration: "WORKER_EXECUTION_GENERATION",
  executionId: "WORKER_EXECUTION_ID",
  environmentBuild: "WORKER_ENVIRONMENT_BUILD",
  gatewayUrl: "WORKER_GATEWAY_URL",
  egressCredentialUrl: "WORKER_EGRESS_CREDENTIAL_URL",
  home: "HOME",
  workspaceDir: "WORKER_WORKSPACE_DIR",
  workspaceMountDir: "WORKER_WORKSPACE_MOUNT_DIR",
  workspaceQuotaBytes: "WORKER_WORKSPACE_QUOTA_BYTES",
  workspaceQuotaInodes: "WORKER_WORKSPACE_QUOTA_INODES",
  workspacePvcCapacityBytes: "WORKER_WORKSPACE_PVC_CAPACITY_BYTES",
  workspaceQuotaMode: "WORKER_WORKSPACE_QUOTA_MODE",
  workspaceEnforcedByStorage: "WORKER_WORKSPACE_ENFORCED_BY_STORAGE",
  // Tools read different spellings; network isolation enforces the boundary.
  httpProxy: "HTTP_PROXY",
  httpProxyLower: "http_proxy",
  httpsProxy: "HTTPS_PROXY",
  httpsProxyLower: "https_proxy",
  noProxy: "NO_PROXY",
  noProxyLower: "no_proxy",
  // Bun's node:http and node:https, and Node itself, follow the proxy
  // variables only when this says so; Bun's fetch follows them anyway.
  nodeUseEnvProxy: "NODE_USE_ENV_PROXY",
  objectBucket: "S3_BUCKET",
  objectPrefix: "WORKER_OBJECT_PREFIX",
  objectRegion: "AWS_REGION",
  stopGrace: "WORKER_STOP_GRACE_SEC",
  idleTimeout: "WORKER_IDLE_TIMEOUT_SEC",
  maxTurnSeconds: "WORKER_MAX_TURN_SEC",
  providerMaxRetries: "WORKER_PROVIDER_MAX_RETRIES",
  logFormat: "LOG_FORMAT",
  logLevel: "LOG_LEVEL",
} as const;

export const NO_PROXY_VALUE = "localhost,127.0.0.1,::1";

/** Credential routes use the proxy's host directly, on a separate port. */
export function egressCredentialUrlOf(config: {
  egressCredentialPort: number;
  egressProxyUrl: string;
}): string {
  const url = new URL(config.egressProxyUrl);
  url.port = String(config.egressCredentialPort);
  return url.toString().replace(/\/$/, "");
}

/** The proxy's credential routes must bypass the forward proxy itself. */
export function noProxyValueFor(config: { egressProxyUrl: string }): string {
  return `${NO_PROXY_VALUE},${new URL(config.egressProxyUrl).hostname}`;
}
