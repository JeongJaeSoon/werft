import { createHash } from "node:crypto";
import {
  type ExecutionBackend as ExecutionBackendKind,
  type ExecutionState,
  SECURITY_LEVEL_VALUES,
  type SecurityLevel,
  type WorkerRuntime,
} from "@werft-ai/contracts";
import { CodedError } from "@werft-ai/runtime-core";
import {
  MAX_PROVIDER_RETRIES,
  MAX_TURN_SECONDS_CEILING,
} from "../../limits/index.ts";

/** What the worker is started with for its turns, as worker env. */
export type WorkerLimits = {
  maxTurnSeconds: number;
  providerMaxRetries: number;
};

export type ExecutionResources = {
  /** Fractional CPUs, e.g. 1.5. */
  cpus: number;
  memoryBytes: number;
  pidsLimit: number;
  /**
   * Absent on a launch reserved before they were pinned; its worker is
   * started with the host's current ones.
   */
  workerLimits?: WorkerLimits;
};

/**
 * A durable launch intent: the row committed before any provider call. The
 * same intent handed to `ensureExecution` twice must yield one provider
 * resource, so every field the provider needs is derived from it.
 */
export type LaunchIntent = {
  executionId: string;
  /** Idempotency key for the provider create call; unique per intent. */
  operationId: string;
  sessionId: string;
  generation: number;
  /**
   * What `resolveImage` pinned when the launch was reserved, so the same
   * execution and generation never runs other content after a rollout. A
   * launch reserved before the pin existed carries the host's configured
   * reference instead, and `launchSpec` is then null.
   */
  image: string;
  resources: ExecutionResources;
  /**
   * Which runtime the worker is launched in. Absent on a launch reserved
   * before it was kept, which runs in the standard one: `launchRuntimeOf`.
   */
  runtime?: WorkerRuntime;
  /**
   * The worker gets a docker daemon of its own, in the highest level's VM.
   * Absent is none; nothing plans one while the docker gate stays shut.
   */
  docker?: boolean;
  /**
   * The launch was reserved for a person's work (`launchForPerson`), not
   * for background work. A backend that ranks its resources puts a person's
   * ahead; absent counts as a person's.
   */
  forPerson?: boolean;
  /**
   * The launch's worker was started ahead of its session (`ensureWarm`), on a
   * volume of its own that goes with it: built again, it gets such a volume
   * too, and the session's own stays as it is.
   */
  warm?: boolean;
  /**
   * How long the worker waits for input before it ends, as the pass that
   * builds it read it. Not stored with the launch, so a changed value never
   * makes a running worker one to replace. Absent, the worker keeps its own
   * default.
   */
  idleTimeoutSeconds?: number;
  /**
   * `launchSpecFingerprint` of the stored image and resources, for the
   * backend to label the resource with and to hold an existing one against
   * before adopting it. Null for a launch reserved before the spec was
   * stored: nothing durable says what it should run, so nothing is judged.
   */
  launchSpec: string | null;
  /**
   * Mints the one-time bootstrap credential for a resource that is about to
   * be created, and returns the plaintext. Only the resource ever holds it;
   * the registry keeps a hash. A backend calls this from the create path
   * alone — issuing invalidates whatever the launch held before, so adopting
   * a resource that already exists must not cut its worker off.
   */
  issueBootstrapNonce: () => Promise<string>;
  /**
   * Which credential the registry accepts for this launch right now. A
   * backend asks before adopting a resource it did not create in this call:
   * one that holds any other credential can never bind, so it is replaced
   * instead of adopted. Reading never issues anything, and rejects
   * a launch the registry no longer holds, so nothing is torn down for a
   * launch that could not be created again.
   */
  bootstrapCredentialState: () => Promise<LaunchCredentialState>;
};

/** A `LaunchIntent` for a worker started before any session is given to it. */
export type WarmLaunchIntent = Omit<LaunchIntent, "sessionId" | "warm"> & {
  sessionId: null;
  warm: true;
};

/**
 * `claimed`: a worker already traded the credential for a binding, so the
 * resource is bound and its fingerprint no longer matters. Otherwise
 * `fingerprint` is `launchNonceFingerprint` of the stored hash, or null when
 * the launch holds no credential (never issued, or revoked).
 */
export type LaunchCredentialState =
  | { claimed: true }
  | { claimed: false; fingerprint: string | null };

export type ExecutionRef = {
  executionId: string;
  generation: number;
};

/** What a backend is asked for a launch's resource by. */
export type ResourceRef = ExecutionRef & {
  /**
   * False for a launch known to have been started without `docker`: a backend
   * need not look where only those with it run. Absent, nobody can tell, and a
   * place that cannot be read is an error, not an absence.
   */
  docker?: boolean;
};

export type ExecutionObservation = {
  /** `unknown` with `found: false` means the provider has no such resource. */
  state: ExecutionState;
  found: boolean;
  providerRef: string | null;
  observedAt: Date;
  exitCode?: number;
  /** Why a terminated resource ended, as the provider names it (`OOMKilled`). */
  terminationReason?: string;
  /**
   * A pending resource the provider has no room to place: for Kubernetes, a
   * Pod the scheduler marked Unschedulable. `message` is the provider's own
   * words (`0/1 nodes are available: 1 Insufficient memory.`), for the
   * operator's log. Absent when it has room or the backend cannot tell.
   */
  unschedulable?: { message: string };
  /**
   * The bounded end of a failed resource's output, read before anything
   * removes it. Logged, and matched for the proxy's refusal of a claim
   * (`proxyRefusalOf`); never copied anywhere else: it may carry whatever
   * the worker printed.
   */
  logTail?: string;
  /**
   * The resource exists but was created under an older isolation contract,
   * so it does not have the guarantees this control host now promises. The
   * scheduler replaces it rather than reporting it healthy.
   */
  stale?: boolean;
  /**
   * With `stale`: the resource's stamp names this host's contract version,
   * and only the settings it was built under differ. Absent when the stamp
   * names an older version or cannot be read, which is how the scheduler
   * also reads a backend that never says.
   */
  settingsOnly?: boolean;
  /**
   * With `stale`: the resource's stamp names this host's contract version,
   * and where it reaches the egress proxy (the proxy's address or the
   * credential port) differs from today's. It has lost its route, which
   * `settingsOnly` has not.
   */
  networkMoved?: boolean;
  /**
   * The fingerprint the resource was labelled with at creation, for the
   * scheduler to hold against `ActiveExecution.nonceFingerprint`: a running
   * resource whose credential the registry no longer accepts can never bind
   * and is replaced. Null when the resource carries no label (it predates
   * the label, and cannot be judged); absent when the backend has no such
   * label at all.
   */
  credentialFingerprint?: string | null;
  /**
   * The `launchSpec` the resource was labelled with at creation, for the
   * scheduler to hold against the stored spec. Null when it carries no such
   * label; absent when the backend has no such label at all.
   */
  launchSpec?: string | null;
  /**
   * The limits the resource's worker was started with, read from its env:
   * what bounds the turn it runs now. Null when the env holds none or no
   * valid pair; absent when the backend cannot read it.
   */
  workerLimits?: WorkerLimits | null;
};

export type EnsureExecutionResult = {
  /** false when an earlier call already created the resource. */
  created: boolean;
  providerRef: string;
  state: ExecutionState;
};

export type TerminateExecutionResult =
  | { outcome: "terminated"; providerRef: string }
  | { outcome: "absent" }
  // A resource with that execution id exists but belongs to another
  // generation; it was left untouched.
  | { outcome: "generation_mismatch"; foundGeneration: number }
  // The name resolves to a resource other than the one the caller inspected
  // (`TerminateOptions.providerRef`): something replaced it in between, and
  // it was left untouched.
  | { outcome: "provider_mismatch"; foundProviderRef: string }
  // Asked to stop and still winding down (`TerminateOptions.waitForExit`
  // false); a later terminate finds it gone or removes what is left.
  | { outcome: "stopping"; providerRef: string };

export type TerminateOptions = {
  /**
   * The provider's own id of the resource the caller decided to terminate.
   * The name a ref resolves to is deterministic, so between an inspect and
   * the terminate it can come to name a replacement — one another pass
   * built, whose worker may already have bound. Given, the terminate
   * refuses anything but that exact resource.
   */
  providerRef?: string;
  /**
   * False returns `stopping` instead of waiting out a resource that is still
   * winding down. A busy worker spends up to its whole stop grace draining
   * its turn, and a scheduling pass that waited on it would admit nothing
   * meanwhile and outlast its own deadline. Default true.
   */
  waitForExit?: boolean;
};

export type ManagedExecution = ExecutionRef & {
  providerRef: string;
  sessionId: string | null;
  state: ExecutionState;
  /**
   * Built under the isolation contract this host promises now, as far as the
   * listing shows. False for an older or a newer one, and whenever the
   * listing cannot tell: the scheduler then inspects the resource, as it
   * does before it removes or rebuilds anything.
   */
  current: boolean;
};

export type ExecutionBackendCapabilities = {
  suspend: boolean;
};

/**
 * A per-session workspace resource the backend created and is responsible
 * for reclaiming: a Docker volume, or a Kubernetes PVC. Nothing reclaims it
 * when its session ends; workspace GC does, through `removeWorkspace`.
 */
export type ManagedWorkspace = {
  /** What `removeWorkspace` takes; for Docker, the volume name. */
  id: string;
  /** null when the resource carries no session label and cannot be judged. */
  sessionId: string | null;
  createdAt: Date;
  /**
   * Made by a release whose workspace GC age no installation sets. Without it
   * the workspace may be from one that did, and the age set there holds.
   */
  ageFixed?: boolean;
};

export type WorkspaceRemovalResult = {
  /**
   * `in_use` and `not_ours` are both "left alone on purpose": something still
   * holds the resource, or it is not this installation's to remove.
   */
  outcome: "removed" | "absent" | "in_use" | "not_ours";
};

/** Throws once the attempt may send nothing more. An `AbortSignal` is one. */
export type RemovalDeadline = Pick<AbortSignal, "throwIfAborted">;

export interface ExecutionBackend {
  readonly kind: ExecutionBackendKind;
  capabilities(): ExecutionBackendCapabilities;
  /**
   * A reference to exactly the content `reference` names right now, which
   * this backend can launch again later and get the same thing — for Docker,
   * the image id. Refuses an image it would refuse to launch. Called before
   * a launch is reserved, and the result is stored with it.
   */
  resolveImage(reference: string): Promise<string>;
  /** Idempotent: creates the resource for `intent` or finds the one it made. */
  ensureExecution(intent: LaunchIntent): Promise<EnsureExecutionResult>;
  /**
   * `ensureExecution` for a worker with no session yet, on a volume that goes
   * with it. Optional as a pair with `markWarmGiven`: a backend that cannot
   * give a running worker a session leaves both out, and none is started
   * ahead there whatever the warm seats are set to.
   */
  ensureWarm?(intent: WarmLaunchIntent): Promise<EnsureExecutionResult>;
  /**
   * Marks a warm worker's resource as the session's it was given, as
   * `ensureExecution` marks one built for a session. Idempotent, and nothing
   * when the resource is gone.
   */
  markWarmGiven?(ref: ExecutionRef, sessionId: string): Promise<void>;
  inspect(ref: ResourceRef): Promise<ExecutionObservation>;
  /** Every resource this backend created, whether or not a row still exists. */
  listManaged(): Promise<ManagedExecution[]>;
  /**
   * Stops and removes the resource only when its generation matches, and,
   * when `options.providerRef` is given, only that very resource.
   */
  terminate(
    ref: ResourceRef,
    options?: TerminateOptions,
  ): Promise<TerminateExecutionResult>;
  /**
   * Refuses unless this intent could be created right now. Replacing a
   * resource destroys the running one first, so the scheduler asks before
   * the teardown rather than discovering at create time that there is
   * nothing to replace it with. Optional: a backend with nothing to check
   * ahead of time leaves it out.
   */
  assertReplaceable?(intent: LaunchIntent): Promise<void>;
  /**
   * Workspaces this backend created and still holds. Optional as a pair: a
   * backend whose workspaces are reclaimed by the platform underneath it
   * leaves both out, and the scheduler then runs no workspace GC at all.
   * Implementations leave out what they cannot date; the scheduler judges
   * the age of the rest.
   */
  listWorkspaces?(): Promise<ManagedWorkspace[]>;
  /**
   * Removes it only if it is still this installation's and unused, and —
   * when `owner` is given — still the workspace of that session. GC judged
   * the session, not the name, so a name that now carries another session's
   * workspace is `not_ours`. `deadline` is asked before every request, the
   * removal above all: once it throws, the session may have a new workspace
   * under the same name.
   */
  removeWorkspace?(
    id: string,
    owner?: { sessionId: string },
    deadline?: RemovalDeadline,
  ): Promise<WorkspaceRemovalResult>;
  /**
   * Brings the per-execution isolation resources the backend created back in
   * line with the executions that still exist: removes the ones whose
   * execution is gone, repairs the ones whose attachments were lost.
   * Optional: a backend with no such resources leaves it out. Throws only
   * when it could not even list them.
   */
  reconcileNetworks?(): Promise<NetworkReconcileResult>;
}

export type NetworkReconcileResult = {
  /** Resources removed because nothing uses them any more. */
  removed: string[];
  /** Resources whose attachments had to be restored. */
  repaired: string[];
  /** Resources left as they are because the repair or removal failed. */
  failed: Array<{ id: string; error: string }>;
};

/**
 * What a launch was reserved to run, as one value a label can carry and a
 * row can recompute. Versioned so a change to what goes in never makes an
 * old label look like a new one: v1 is a launch reserved before the worker
 * limits were pinned, and its label still matches its row. v3 is a launch
 * reserved with the runtime it runs in; one without it keeps its v1 or v2.
 */
export function launchSpecFingerprint(
  image: string,
  resources: ExecutionResources,
  runtime?: WorkerRuntime,
): string {
  const { workerLimits } = resources;
  if (runtime !== undefined) {
    return digestOf([
      "launch-spec/v3",
      image,
      resources.cpus,
      resources.memoryBytes,
      resources.pidsLimit,
      workerLimits?.maxTurnSeconds ?? null,
      workerLimits?.providerMaxRetries ?? null,
      runtime,
    ]);
  }
  const shape: unknown[] =
    workerLimits === undefined
      ? ["launch-spec/v1", image]
      : ["launch-spec/v2", image];
  shape.push(resources.cpus, resources.memoryBytes, resources.pidsLimit);
  if (workerLimits !== undefined) {
    shape.push(workerLimits.maxTurnSeconds, workerLimits.providerMaxRetries);
  }
  return digestOf(shape);
}

function digestOf(shape: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex");
}

/** The runtime a launch runs in; one reserved before it was kept ran standard. */
export function launchRuntimeOf(intent: {
  runtime?: WorkerRuntime | null;
}): WorkerRuntime {
  return intent.runtime ?? "standard";
}

/**
 * What a current isolation stamp holds where one from before the worker
 * limits were pinned held those limits.
 */
export const WORKER_LIMITS_PINNED = "worker-limits:pinned";

/**
 * A backend's isolation stamp: its contract version and a fingerprint of the
 * fields that shape its boundary. Every running worker whose stamp differs
 * reads as stale, so neither part may change by accident.
 */
export function isolationStampOf(
  contract: number,
  fields: readonly unknown[],
): string {
  const digest = createHash("sha256")
    .update(JSON.stringify(fields))
    .digest("hex")
    .slice(0, 16);
  return `${contract}:${digest}`;
}

/**
 * A fingerprint of where a worker reaches its proxy: the proxy URL, the
 * address behind it when the backend pins one, and the credential port. It
 * is a hash and nothing else, and the URL's userinfo is dropped before
 * hashing, so neither a label nor a log line can carry what a proxy URL
 * carries. Buckets, regions and capacities are not in it: a worker whose
 * only difference from today's settings is one of those has not lost its
 * route.
 */
export function isolationNetworkOf(
  config: { egressCredentialPort: number; egressProxyUrl: string },
  proxyAddress: string | null = null,
): string {
  let url = config.egressProxyUrl;
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    url = parsed.href;
  } catch {
    // Hashed as it is: never shown, so an unparsable one costs nothing.
  }
  return createHash("sha256")
    .update(JSON.stringify([url, proxyAddress, config.egressCredentialPort]))
    .digest("hex")
    .slice(0, 16);
}

/**
 * `value` as worker limits, or null when it is not a pair a worker would
 * start with: within the bounds the installation setting takes, which also
 * keeps a drain deadline built from the turn a valid database interval.
 */
export function workerLimitsOf(value: {
  maxTurnSeconds: unknown;
  providerMaxRetries: unknown;
}): WorkerLimits | null {
  const { maxTurnSeconds, providerMaxRetries } = value;
  if (
    !Number.isSafeInteger(maxTurnSeconds) ||
    (maxTurnSeconds as number) < 1 ||
    (maxTurnSeconds as number) > MAX_TURN_SECONDS_CEILING ||
    !Number.isSafeInteger(providerMaxRetries) ||
    (providerMaxRetries as number) < 0 ||
    (providerMaxRetries as number) > MAX_PROVIDER_RETRIES
  ) {
    return null;
  }
  return {
    maxTurnSeconds: maxTurnSeconds as number,
    providerMaxRetries: providerMaxRetries as number,
  };
}

/**
 * `value` as launch limits, or a throw naming what is wrong. Every limit has
 * to be a real bound: Docker reads 0 (and for pids, -1) as "no limit".
 */
export function parseExecutionResources(value: unknown): ExecutionResources {
  if (typeof value !== "object" || value === null) {
    throw new Error(
      `Execution resources ${JSON.stringify(value)} are not an object`,
    );
  }
  const { cpus, memoryBytes, pidsLimit, workerLimits } = value as Record<
    string,
    unknown
  >;
  if (typeof cpus !== "number" || !Number.isFinite(cpus) || cpus <= 0) {
    throw new Error(
      `Execution resources cpus ${String(cpus)} is not a positive number`,
    );
  }
  for (const [name, limit] of [
    ["memoryBytes", memoryBytes],
    ["pidsLimit", pidsLimit],
  ] as const) {
    if (!Number.isSafeInteger(limit) || (limit as number) < 1) {
      throw new Error(
        `Execution resources ${name} ${String(limit)} is not a positive integer`,
      );
    }
  }
  const resources: ExecutionResources = {
    cpus,
    memoryBytes: memoryBytes as number,
    pidsLimit: pidsLimit as number,
  };
  if (workerLimits === undefined) return resources;
  const limits =
    typeof workerLimits === "object" && workerLimits !== null
      ? workerLimitsOf(workerLimits as WorkerLimits)
      : null;
  if (limits === null) {
    throw new Error(
      `Execution resources workerLimits ${JSON.stringify(workerLimits)} are not a turn of whole seconds and a retry count`,
    );
  }
  return { ...resources, workerLimits: limits };
}

/**
 * The resource under this launch's name was built from another image or
 * other limits than the launch was reserved with. It is refused rather than
 * adopted, and not removed here: it may hold a credential a worker is
 * presenting right now, and only the scheduler's fenced replacement can
 * take it away without racing that claim.
 */
export class LaunchSpecMismatchError extends Error {
  constructor(
    readonly ref: ExecutionRef,
    readonly found: string,
  ) {
    super(
      `Resource for execution ${ref.executionId} generation ${ref.generation} carries launch spec ${found}, not the one its launch was reserved with; left for the scheduler to replace`,
    );
    this.name = "LaunchSpecMismatchError";
  }
}

/**
 * The launch asks for the highest runtime and the installation names none.
 * Nothing is built: a launch is never run in a weaker fence than it asked
 * for. It fails as any launch that cannot be built does.
 */
export class HighestRuntimeUnavailableError extends CodedError {
  readonly reason = "highest_unavailable" as const;

  constructor(ref: ExecutionRef) {
    super(
      "RUNTIME_UNAVAILABLE",
      `Execution ${ref.executionId} generation ${ref.generation} asks for the highest runtime and this installation has none (highest_unavailable)`,
    );
  }
}

/**
 * Refuses a launch at the highest runtime when `installed` has none: nothing
 * is built, and a launch is never run in a weaker fence than it asks for.
 * Compose installs have no runtime to choose, so only `highest` is refused
 * there. The scheduler plans a standard agent on `default` for them; a launch
 * that carries `standard` anyway (a row from before plans) runs in the
 * daemon's own runtime as well.
 */
export function assertRuntimeInstalled(
  intent: Pick<LaunchIntent, "executionId" | "generation" | "runtime">,
  installed: { readonly highest: boolean },
): void {
  if (launchRuntimeOf(intent) === "highest" && !installed.highest) {
    throw new HighestRuntimeUnavailableError(intent);
  }
}

/** Which levels above `reduced` an installation prepared a runtime for. */
export type InstalledIsolation = {
  /** Absent until the installation supplies a Docker backend. */
  readonly docker?: boolean;
  readonly standard: boolean;
  readonly highest: boolean;
  /**
   * The level no worker is launched below; unset is `reduced`. A session that
   * would launch below it is held.
   */
  readonly lowest?: SecurityLevel;
  /** The RuntimeClass of each runtime prepared, for the launch record. */
  readonly runtimeClassNames?: {
    readonly standard?: string;
    readonly highest?: string;
  };
};

/** The installation's lowest level: `reduced` when it names none. */
export const lowestOf = (installed: InstalledIsolation): SecurityLevel =>
  installed.lowest ?? "reduced";

/**
 * Which runtimes the installation prepared, read without building a backend.
 * It says only what was prepared: the two RuntimeClass names, whichever
 * backend runs the workers. A name left unset is a runtime not prepared, so
 * Compose, whose workers run in the Docker daemon's own runtime, prepared
 * neither. `EXECUTION_WORKER_LOWEST_ISOLATION` names the lowest level, and a
 * value that is not a level throws: a typo must not lower it silently.
 */
export function installedIsolation(
  environment: Readonly<Record<string, string | undefined>>,
): InstalledIsolation {
  const standard = environment.EXECUTION_K8S_WORKER_RUNTIME_CLASS?.trim();
  const highest = environment.EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS?.trim();
  const lowest =
    environment.EXECUTION_WORKER_LOWEST_ISOLATION?.trim() || "reduced";
  if (!(SECURITY_LEVEL_VALUES as readonly string[]).includes(lowest)) {
    throw new Error(
      `EXECUTION_WORKER_LOWEST_ISOLATION must be one of ${SECURITY_LEVEL_VALUES.join(", ")}, not ${JSON.stringify(lowest)}`,
    );
  }
  return {
    standard: Boolean(standard),
    highest: Boolean(highest),
    lowest: lowest as SecurityLevel,
    runtimeClassNames: {
      ...(standard ? { standard } : {}),
      ...(highest ? { highest } : {}),
    },
  };
}

/**
 * The provider has no room for the launch's resource right now, because a
 * ceiling it was configured with is reached or it ran out of something a
 * worker that ends gives back, and it built nothing. Not a
 * failure: the launch keeps its slot, nothing is counted or backed off, and
 * a later pass tries again once something on the host has given room back.
 */
export class ExecutionRoomError extends Error {
  constructor(
    ref: ExecutionRef,
    readonly reason: string,
  ) {
    super(
      `No room for execution ${ref.executionId} generation ${ref.generation}: ${reason}; left for a later pass`,
    );
    this.name = "ExecutionRoomError";
  }
}

/**
 * The provider did not answer a call that may have created or started the
 * resource, so whether it did is unknown. A timeout is not a refusal: the
 * scheduler counts no launch failure and keeps the credential, and the next
 * pass's inspect decides — adopting what landed, creating what did not.
 */
export class LaunchOutcomeUnknownError extends Error {
  constructor(ref: ExecutionRef, options: { cause: unknown }) {
    super(
      `Launch of execution ${ref.executionId} generation ${ref.generation} got no answer from the provider (${
        options.cause instanceof Error
          ? options.cause.message
          : String(options.cause)
      }); left for the next pass to inspect`,
      options,
    );
    this.name = "LaunchOutcomeUnknownError";
  }
}
