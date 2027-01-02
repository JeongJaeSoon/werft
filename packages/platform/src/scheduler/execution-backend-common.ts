import {
  ENV,
  egressCredentialUrlOf,
  noProxyValueFor,
} from "@werft-ai/contracts/execution";
import { CodedError } from "@werft-ai/runtime-core";
import { SecretScrubber } from "@werft-ai/system";
import { sessionObjectPrefix } from "../checkpoints/index.ts";
import { environmentScope } from "../environments/index.ts";
import {
  type ExecutionObservation,
  type ExecutionRef,
  type LaunchIntent,
  LaunchOutcomeUnknownError,
  type WorkerLimits,
} from "./ports/execution-backend.ts";

/** A provider API answered with an error status. */
export class BackendApiError extends CodedError {
  constructor(
    api: string,
    readonly status: number,
    readonly method: string,
    readonly path: string,
    readonly body: string,
  ) {
    super(
      "EXECUTION_BACKEND_FAILED",
      `${api} API ${method} ${path} failed with ${status}: ${body}`,
      { source: "execution_backend", sourceCode: String(status) },
    );
  }
}

/** A provider API call got no answer in time. */
export class BackendTimeoutError extends CodedError {
  constructor(
    api: string,
    readonly method: string,
    readonly path: string,
    readonly timeoutMs: number,
  ) {
    super(
      "EXECUTION_BACKEND_TIMEOUT",
      `${api} API ${method} ${path} did not answer within ${timeoutMs}ms`,
      { source: "execution_backend" },
    );
  }
}

/** What stands under an execution's name belongs to another launch or installation. */
export class ExecutionConflictError extends CodedError {
  constructor(
    unit: "Container" | "Pod",
    ref: ExecutionRef,
    expected: string,
    found: string | undefined,
  ) {
    super(
      "EXECUTION_CONFLICT",
      `${unit} for execution ${ref.executionId} generation ${ref.generation} belongs to ${found ?? "<none>"}, not ${expected}`,
    );
  }
}

/**
 * A worker built under an isolation contract this host does not know.
 * Adopting it would trust a boundary we cannot check, replacing it would
 * swap it for a weaker one, so the pass refuses it and says so.
 */
export class IsolationContractError extends CodedError {
  constructor(
    unit: "Container" | "Pod",
    ref: ExecutionRef,
    found: string | undefined,
    known: number,
  ) {
    super(
      "ISOLATION_FAILED",
      `${unit} for execution ${ref.executionId} generation ${ref.generation} carries isolation ${found ?? "<none>"}, newer than this control host's ${known}; roll forward or remove it deliberately`,
    );
  }
}

/**
 * A provider call that may have created or started the worker and got no
 * answer: whether it took is for the next pass's inspect to say.
 */
export async function outcomeUnknownOnTimeout<T>(
  ref: ExecutionRef,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof BackendTimeoutError) {
      throw new LaunchOutcomeUnknownError(ref, { cause: error });
    }
    throw error;
  }
}

/**
 * An API error can quote the request it refused, and the scheduler logs the
 * message: each secret is blanked out of it first.
 */
export function withoutSecrets(
  error: unknown,
  secrets: readonly string[],
): unknown {
  if (!(error instanceof Error)) return error;
  const scrubber = new SecretScrubber(secrets);
  error.message = scrubber.forLog(error.message);
  if (error instanceof BackendApiError) {
    // `body` is a readonly field in the type, not in the object.
    Object.assign(error, { body: scrubber.forLog(error.body) });
  }
  return error;
}

/**
 * `newer` is neither: the stamp says a control host we do not know built the
 * worker, and nothing here can tell whether its network and proxy are the
 * ones this host would demand. Both adopting it and replacing it are wrong.
 * `settings` and `network` are stale too, under this very contract: only
 * the settings it was built under moved, or the proxy's address or the
 * credential port did, which a worker cannot keep running without. A moved
 * stamp on a resource with no network fingerprint to tell the two apart is
 * `stale`: not knowing is the safe side. So is a stamp of any other shape.
 * Only an older contract, a moved network or a retracted image cuts a
 * running turn at a deadline, so any other change a worker must not keep
 * running under raises the contract, not only the stamp.
 *
 * `network` is the fingerprint the resource was labelled with, if any, and
 * the one this host computes now.
 */
export function isolationVerdictOf(
  stamp: string | undefined,
  contract: number,
  current: string,
  network: readonly [labelled: string | undefined, current: string],
): "current" | "network" | "newer" | "settings" | "stale" {
  if (stamp === undefined) return "stale";
  const version = Number(stamp.split(":")[0]);
  if (!Number.isInteger(version) || version < 1) return "stale";
  if (version > contract) return "newer";
  if (stamp === current) return "current";
  if (version !== contract || !/^[1-9]\d*:[0-9a-f]{16}$/.test(stamp)) {
    return "stale";
  }
  const [labelled, now] = network;
  if (labelled === undefined) return "stale";
  return labelled === now ? "settings" : "network";
}

/** What an inspect reports of a resource's isolation verdict. */
export function staleOf(
  verdict: "current" | "network" | "settings" | "stale",
): Pick<ExecutionObservation, "networkMoved" | "settingsOnly" | "stale"> {
  if (verdict === "current") return {};
  if (verdict === "network") return { networkMoved: true, stale: true };
  return verdict === "settings"
    ? { settingsOnly: true, stale: true }
    : { stale: true };
}

const LOG_TAIL_LINES = [200, 20, 1];
const LOG_TAIL_BYTES = 8 * 1024;
/** What one read of a worker's log may return. */
export const LOG_TAIL_READ_BYTES = 64 * 1024;

/**
 * The end of a worker's log, or undefined when there is none to read. `read`
 * asks for the last `lines` lines, at most `LOG_TAIL_READ_BYTES` of them, and
 * says whether it hit that cut; null is no log. A read that fails costs only
 * the tail, never the inspect.
 */
export async function readLogTail(
  read: (lines: number) => Promise<{ output: Uint8Array; cut: boolean } | null>,
): Promise<string | undefined> {
  let last: Uint8Array = new Uint8Array();
  // A read cut at the limit holds the start of the lines asked for, not
  // their end: it is asked again for fewer lines.
  for (const lines of LOG_TAIL_LINES) {
    let found: { output: Uint8Array; cut: boolean } | null;
    try {
      found = await read(lines);
    } catch {
      return undefined;
    }
    if (found === null) return undefined;
    last = found.output;
    if (!found.cut) {
      if (last.length === 0) return undefined;
      return new TextDecoder().decode(last.subarray(-LOG_TAIL_BYTES));
    }
  }
  // One last line longer than a read: its end is out of reach, so its start
  // is kept and says so rather than passing for the end.
  return `${new TextDecoder().decode(last.subarray(0, LOG_TAIL_BYTES))}\n[log tail cut: the last line is longer than ${LOG_TAIL_READ_BYTES} bytes; its end was not read]\n`;
}

/** The settings both backends hand a worker the same way. */
export type WorkerEnvironmentSettings = {
  egressCredentialPort: number;
  egressProxyUrl: string;
  gatewayUrl: string;
  homeDir: string;
  logFormat?: string | undefined;
  logLevel?: string;
  objectStore: { bucket: string; region: string };
  stopTimeoutSeconds: number;
  workerLimits?: WorkerLimits;
};

type WorkerEnvironmentIntent = Pick<
  LaunchIntent,
  "environment" | "executionId" | "generation" | "idleTimeoutSeconds"
> & {
  /** Null for a worker started ahead of any session. */
  sessionId: string | null;
  resources?: Pick<LaunchIntent["resources"], "workerLimits">;
};

/** The worker env before the workspace entries, which differ per backend. */
export function workerEnvironmentHead(
  settings: WorkerEnvironmentSettings,
  intent: WorkerEnvironmentIntent,
): Array<[string, string]> {
  return [
    [ENV.executionGeneration, String(intent.generation)],
    [ENV.executionId, intent.executionId],
    [ENV.gatewayUrl, settings.gatewayUrl],
    [ENV.egressCredentialUrl, egressCredentialUrlOf(settings)],
    [ENV.home, settings.homeDir],
  ];
}

/** The worker env after the workspace entries. */
export function workerEnvironmentTail(
  settings: WorkerEnvironmentSettings,
  intent: WorkerEnvironmentIntent,
): Array<[string, string]> {
  // A launch reserved before the limits were pinned starts with the host's.
  const workerLimits = intent.resources?.workerLimits ?? settings.workerLimits;
  const entries: Array<[string, string]> = [
    [ENV.httpProxy, settings.egressProxyUrl],
    [ENV.httpProxyLower, settings.egressProxyUrl],
    [ENV.httpsProxy, settings.egressProxyUrl],
    [ENV.httpsProxyLower, settings.egressProxyUrl],
    [ENV.noProxy, noProxyValueFor(settings)],
    [ENV.noProxyLower, noProxyValueFor(settings)],
    // Without it a script's node:http request looks its destination up
    // itself, on a network where only the proxy can.
    [ENV.nodeUseEnvProxy, "1"],
    // No object store credential or endpoint: the worker reaches its
    // objects through the proxy's object store route.
    [ENV.objectBucket, settings.objectStore.bucket],
    // With no session yet there is no prefix to name: the claim answers it.
    ...(intent.sessionId === null
      ? []
      : ([
          [
            ENV.objectPrefix,
            intent.environment === true
              ? environmentScope(intent.sessionId)
              : sessionObjectPrefix(intent.sessionId),
          ],
        ] satisfies Array<[string, string]>)),
    ...(intent.environment === true
      ? ([[ENV.environmentBuild, "true"]] satisfies Array<[string, string]>)
      : []),
    [ENV.objectRegion, settings.objectStore.region],
    [ENV.stopGrace, String(settings.stopTimeoutSeconds)],
  ];
  if (intent.idleTimeoutSeconds !== undefined) {
    entries.push([ENV.idleTimeout, String(intent.idleTimeoutSeconds)]);
  }
  if (workerLimits !== undefined) {
    entries.push(
      [ENV.maxTurnSeconds, String(workerLimits.maxTurnSeconds)],
      [ENV.providerMaxRetries, String(workerLimits.providerMaxRetries)],
    );
  }
  if (settings.logFormat !== undefined) {
    entries.push([ENV.logFormat, settings.logFormat]);
  }
  if (settings.logLevel !== undefined) {
    entries.push([ENV.logLevel, settings.logLevel]);
  }
  return entries;
}

/**
 * The runtimes accept any decimal spelling of uid 0 ("00", "000:1000"), so
 * the parsed number is compared, not the string.
 */
export function checkWorkerUser(user: string): void {
  const [uid, gid] = user.split(":");
  if (
    !uid ||
    !/^\d+$/.test(uid) ||
    Number(uid) === 0 ||
    (gid !== undefined && (!/^\d+$/.test(gid) || Number(gid) === 0))
  ) {
    throw new Error(`Worker user ${user} must be a numeric non-root uid[:gid]`);
  }
}

export function checkWorkerDirs(homeDir: string, workspaceDir: string): void {
  if (!homeDir.startsWith("/") || !workspaceDir.startsWith("/")) {
    throw new Error("homeDir and workspaceDir must be absolute paths");
  }
  if (homeDir === workspaceDir) {
    throw new Error("homeDir and workspaceDir must differ");
  }
}

export function checkEgressCredentialPort(port: number, proxy: URL): void {
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    String(port) === proxy.port
  ) {
    throw new Error(
      `EXECUTION_EGRESS_CREDENTIAL_PORT ${port} must be a port other than the proxy's own`,
    );
  }
}

export function checkObjectStoreAccess(objectStore: {
  bucket: string;
  region: string;
}): void {
  // Names only in these messages, never the values: they end up in logs.
  for (const [name, value] of [
    ["AWS_REGION", objectStore.region],
    ["S3_BUCKET", objectStore.bucket],
  ] as const) {
    if (value.trim() === "" || /[\s=]/.test(value)) {
      throw new Error(`${name} must be a single non-empty token`);
    }
  }
}
