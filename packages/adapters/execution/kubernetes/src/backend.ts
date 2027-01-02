import type { ExecutionState, WorkerRuntime } from "@werft-ai/contracts";
import {
  CodedError,
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionBackendCapabilities,
  ExecutionConflictError,
  type ExecutionObservation,
  type ExecutionRef,
  IsolationContractError,
  isolationNetworkOf,
  isolationVerdictOf,
  type LaunchIntent,
  LaunchOutcomeUnknownError,
  LaunchSpecMismatchError,
  LOG_TAIL_READ_BYTES,
  type ManagedExecution,
  type ManagedWorkspace,
  outcomeUnknownOnTimeout,
  type RemovalDeadline,
  type ResourceRef,
  readLogTail,
  staleOf,
  type TerminateExecutionResult,
  type TerminateOptions,
  type WarmLaunchIntent,
  type WorkspaceRemovalResult,
  withoutSecrets,
} from "@werft-ai/platform";
import {
  KubernetesApiError,
  type KubernetesClient,
  type PersistentVolumeClaim,
  type Pod,
} from "./client.ts";
import {
  type KubernetesBackendConfig,
  validateKubernetesConfig,
} from "./config.ts";
import {
  ANNOTATIONS,
  bootstrapFingerprintOf,
  COMPONENTS,
  CONTAINER_NAME,
  ISOLATION_CONTRACT,
  isolationStampFor,
  LABELS,
  nonceSecretFor,
  nonceSecretNameFor,
  nonceSecretNameOf,
  PART_OF,
  podDockerOf,
  podFor,
  podNameFor,
  podRuntimeFor,
  podRuntimeOf,
  proxyHostOf,
  selectorFor,
  sessionMetadataOf,
  workerLimitsOfPod,
  workerSelectorFor,
  workspaceClaimFor,
  workspaceClaimNameFor,
} from "./specs.ts";
import { workspaceCapacity } from "./workspace-capacity.ts";

/** How long `terminate` without `waitForExit` waits for the Pod to go. */
const STOP_WAIT_MS = 5_000;
/** Beyond the grace period, for the kubelet to report the Pod gone. */
const DELETE_SLACK_MS = 60_000;
const POLL_MS = 250;
/**
 * How many request deadlines a Pod may wait for its Secret before a
 * missing one reads as a create that never happened: the Pod's create
 * answer, then the Secret's create.
 */
const SECRET_LANDING_REQUESTS = 2;

/**
 * `repository@sha256:<digest>`, nothing else: the chart pins every image by
 * digest, and the scheduler never asks a registry what a tag means.
 */
const DIGEST_REFERENCE = /^([^@\s]+)@sha256:[a-f0-9]{64}$/;

export class ImageReferenceError extends CodedError {
  constructor(readonly reference: string) {
    super(
      "EXECUTION_UNSUPPORTED",
      `Image ${reference} is not pinned by digest. In kubernetes mode WORKER_IMAGE must be repository@sha256:<digest>; a tag can move under a running session and the scheduler resolves none`,
    );
  }
}

/**
 * The PVC under this session's workspace name is not one this host would
 * mount. Reported, not fixed: it carries the session's working tree.
 */
export class WorkspaceClaimError extends CodedError {
  constructor(
    readonly claim: string,
    readonly reason: string,
  ) {
    super("WORKSPACE_STORAGE_FAILED", `Workspace claim ${claim} ${reason}`);
  }
}

/**
 * Worker Pods, one per launch, each with a nonce Secret it owns and the
 * session's workspace PVC mounted. Mirrors `LocalDockerBackend`'s rules
 * with the Pod UID as `providerRef`; see README.md for the RBAC it needs.
 */
export class KubernetesBackend implements ExecutionBackend {
  readonly kind = "kubernetes" as const;
  private readonly config: KubernetesBackendConfig;
  /**
   * The UID of the claim `assertReplaceable` found, per session; see the
   * Docker backend's `replacementWorkspaces`. The claim's name is fixed per
   * session, so only the UID tells the checked claim from an empty one made
   * under that name since; either way the replacement fails rather than
   * starting on an empty tree. It binds a launch in its own namespace alone:
   * one placed in another was never promised that claim.
   */
  private readonly replacementWorkspaces = new Map<
    string,
    { namespace: string; uid: string }
  >();
  /**
   * The proxy Service's ClusterIP as last resolved. Every launch, replace
   * check and inspect resolves it afresh; an inspect whose lookup fails
   * judges by this one instead of failing the pass.
   */
  private proxyAddress: string | null = null;
  /**
   * Set once the previous namespace held none of this installation's
   * workers or workspaces: no session can come back to it, so it is not
   * read again.
   */
  private previousDrained = false;

  constructor(
    config: KubernetesBackendConfig,
    private readonly client: KubernetesClient,
    private readonly resolveHost: HostResolver = lookupAddresses,
    /** Told of a docker namespace a listing went on without. */
    private readonly onUnreadable: (
      namespace: string,
      error: unknown,
    ) => void = () => {},
  ) {
    this.config = validateKubernetesConfig(config);
  }

  capabilities(): ExecutionBackendCapabilities {
    return { suspend: false };
  }

  /** The reference itself, once it is known to name content by digest. */
  async resolveImage(reference: string): Promise<string> {
    const match = DIGEST_REFERENCE.exec(reference);
    const repository = match?.[1] ?? "";
    // `name:tag@sha256:…` runs the digest, but reads as the tag.
    if (match === null || repository.split("/").at(-1)?.includes(":")) {
      throw new ImageReferenceError(reference);
    }
    return reference;
  }

  ensureExecution(intent: LaunchIntent): Promise<EnsureExecutionResult> {
    return this.ensurePod(intent);
  }

  ensureWarm(intent: WarmLaunchIntent): Promise<EnsureExecutionResult> {
    return this.ensurePod(intent);
  }

  async markWarmGiven(ref: ExecutionRef, sessionId: string): Promise<void> {
    await this.client.patchPodMetadata(
      this.config.namespace,
      podNameFor(ref, this.config.installationId),
      sessionMetadataOf(sessionId),
    );
  }

  private async ensurePod(
    intent: LaunchIntent | WarmLaunchIntent,
  ): Promise<EnsureExecutionResult> {
    const { client } = this;
    const config = this.configIn(await this.namespaceFor(intent));
    const name = podNameFor(intent, config.installationId);
    await this.resolveImage(intent.image);
    const proxyAddress = await this.refreshProxyAddress();
    // Refuses limits this host would refuse before a nonce is spent on them.
    podFor(config, intent, "", "", proxyAddress);
    if (intent.docker === true) {
      await this.leavePreviousDocker(intent, name, config);
    }
    let pvcCapacityBytes: number | undefined;
    if (intent.warm !== true) {
      await this.ensureWorkspace(intent.sessionId, config);
      pvcCapacityBytes = await workspaceCapacity(
        client,
        config.namespace,
        workspaceClaimNameFor(intent.sessionId, config),
      );
    }
    // Two passes at most, as in the Docker backend: the second follows a
    // lost create race and judges the winner by the same rules.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const existing = await client.get(config.namespace, "pods", name);
      if (existing !== null) {
        if (existing.metadata.deletionTimestamp === undefined) {
          const verdict = this.contractVerdictOf(
            existing,
            proxyAddress,
            podRuntimeFor(intent),
            intent.docker === true,
          );
          if (verdict === "newer") {
            throw new IsolationContractError(
              "Pod",
              intent,
              existing.metadata.annotations?.[ANNOTATIONS.isolation],
              ISOLATION_CONTRACT,
            );
          }
          // Ownership first: another launch's Pod is never ours to delete.
          this.assertSameLaunch(intent, existing);
          if (
            verdict === "current" &&
            (await this.holdsAcceptedCredential(intent, existing)) &&
            (await this.canReadItsNonce(intent, existing, config.namespace))
          ) {
            const spec =
              existing.metadata.annotations?.[ANNOTATIONS.launchSpec];
            if (
              intent.launchSpec !== null &&
              spec !== undefined &&
              spec !== intent.launchSpec
            ) {
              throw new LaunchSpecMismatchError(intent, spec);
            }
            return {
              created: false,
              providerRef: uidOf(existing),
              state: stateOf(existing),
            };
          }
          // Older isolation, a credential the registry no longer accepts,
          // or a Pod still waiting on a Secret that never landed: none of
          // them can bind, so it goes and the create path mints anew.
          await this.deleteAndWait(
            existing,
            config.stopTimeoutSeconds,
            config.namespace,
          );
        } else {
          await this.untilGone(
            name,
            uidOf(existing),
            config.stopTimeoutSeconds * 1_000 + DELETE_SLACK_MS,
            config.namespace,
          );
        }
      }
      const secretName = nonceSecretNameFor(name);
      // Minted here and nowhere else; it reaches only the Secret below.
      const nonce = await intent.issueBootstrapNonce();
      let pod: Pod;
      try {
        pod = await outcomeUnknownOnTimeout(intent, () =>
          client.create(
            config.namespace,
            "pods",
            podFor(
              config,
              intent,
              secretName,
              bootstrapFingerprintOf(nonce),
              proxyAddress,
              pvcCapacityBytes,
            ),
          ),
        );
      } catch (error) {
        if (error instanceof KubernetesApiError && error.status === 409) {
          continue;
        }
        throw error;
      }
      const ref = { name, uid: uidOf(pod) };
      try {
        // The Pod exists before its Secret so the Secret can be owned by
        // it. Until the Secret lands the kubelet holds the container in
        // CreateContainerConfigError and retries; a Secret that never
        // lands leaves a Pending Pod the next pass replaces.
        await outcomeUnknownOnTimeout(intent, () =>
          client.create(
            config.namespace,
            "secrets",
            nonceSecretFor(config, intent, ref, secretName, nonce),
          ),
        );
      } catch (error) {
        if (!(error instanceof LaunchOutcomeUnknownError)) {
          await client
            .delete(config.namespace, "pods", name, {
              gracePeriodSeconds: 0,
              uid: ref.uid,
            })
            .catch(() => undefined);
        }
        throw withoutSecrets(error, [nonce]);
      }
      return { created: true, providerRef: ref.uid, state: stateOf(pod) };
    }
    throw new Error(
      `Pod ${name} was taken by another launcher on every attempt`,
    );
  }

  async inspect(ref: ResourceRef): Promise<ExecutionObservation> {
    const found = await this.findPod(ref);
    const observedAt = new Date();
    if (found === null) {
      return { found: false, observedAt, providerRef: null, state: "unknown" };
    }
    const { pod, namespace } = found;
    // Fail closed: a same-named Pod that is not ours is never this
    // execution's healthy resource.
    this.assertOwned(ref, pod);
    const verdict = this.contractVerdictOf(
      pod,
      await this.refreshProxyAddress().catch((error: unknown) => {
        if (this.proxyAddress === null) throw error;
        return this.proxyAddress;
      }),
    );
    if (verdict === "newer") {
      throw new IsolationContractError(
        "Pod",
        ref,
        pod.metadata.annotations?.[ANNOTATIONS.isolation],
        ISOLATION_CONTRACT,
      );
    }
    const state = stateOf(pod);
    const terminated = pod.status?.containerStatuses?.find(
      (s) => s.name === CONTAINER_NAME,
    )?.state?.terminated;
    // The Pod's own reason first: an evicted Pod's container reads as
    // plainly killed, or carries no status at all.
    const terminationReason = pod.status?.reason ?? terminated?.reason;
    const unschedulable =
      state === "pending" ? unschedulableOf(pod) : undefined;
    const logTail =
      state === "terminated" && pod.status?.phase === "Failed"
        ? await this.logTailOf(pod, namespace)
        : undefined;
    const annotations = pod.metadata.annotations ?? {};
    return {
      ...(state === "terminated" && terminated !== undefined
        ? { exitCode: terminated.exitCode }
        : {}),
      ...(state === "terminated" && terminationReason !== undefined
        ? { terminationReason }
        : {}),
      ...(logTail === undefined ? {} : { logTail }),
      ...(unschedulable === undefined ? {} : { unschedulable }),
      credentialFingerprint:
        annotations[ANNOTATIONS.bootstrapFingerprint] ?? null,
      found: true,
      launchSpec: annotations[ANNOTATIONS.launchSpec] ?? null,
      observedAt,
      providerRef: uidOf(pod),
      state,
      workerLimits: workerLimitsOfPod(pod),
      ...staleOf(verdict),
    };
  }

  /**
   * Nothing but the image, the proxy's address and the workspace can refuse
   * a create ahead of time.
   */
  async assertReplaceable(intent: LaunchIntent): Promise<void> {
    await this.resolveImage(intent.image);
    const config = this.configIn(await this.namespaceFor(intent));
    podFor(config, intent, "", "", await this.refreshProxyAddress());
    if (intent.warm === true) return;
    const uid = await this.existingWorkspace(intent.sessionId, config);
    if (uid !== null) {
      this.replacementWorkspaces.set(intent.sessionId, {
        namespace: config.namespace,
        uid,
      });
    }
  }

  async listManaged(): Promise<ManagedExecution[]> {
    const pods: Pod[] = [];
    for (const namespace of await this.liveNamespaces()) {
      pods.push(
        ...(await this.listedIn(namespace, () =>
          this.client.list(
            namespace,
            "pods",
            workerSelectorFor(this.config.installationId),
          ),
        )),
      );
    }
    // Resolved once for the listing; unresolved, no Pod reads as current
    // and each inspect says so.
    const proxyAddress = await this.refreshProxyAddress().catch(
      () => this.proxyAddress,
    );
    const managed: ManagedExecution[] = [];
    for (const pod of pods) {
      const labels = pod.metadata.labels ?? {};
      const executionId = labels[LABELS.executionId];
      const generation = Number(labels[LABELS.generation]);
      if (!executionId || !Number.isInteger(generation)) continue;
      managed.push({
        current:
          proxyAddress !== null &&
          this.contractVerdictOf(pod, proxyAddress) === "current",
        executionId,
        generation,
        providerRef: uidOf(pod),
        sessionId: labels[LABELS.sessionId] ?? null,
        state: stateOf(pod),
      });
    }
    return managed;
  }

  async terminate(
    ref: ResourceRef,
    options: TerminateOptions = {},
  ): Promise<TerminateExecutionResult> {
    const { config, client } = this;
    const name = podNameFor(ref, config.installationId);
    const found = await this.findPod(ref);
    if (found === null) {
      // The name encodes the generation; another one lives under another
      // name. Found only to report it.
      const siblings: Pod[] = [];
      for (const namespace of this.namespacesOf(ref)) {
        siblings.push(
          ...(await client.list(
            namespace,
            "pods",
            workerSelectorFor(config.installationId, {
              [LABELS.executionId]: ref.executionId,
            }),
          )),
        );
      }
      const other = siblings
        .map((p) => Number(p.metadata.labels?.[LABELS.generation]))
        .find((g) => Number.isInteger(g) && g !== ref.generation);
      return other === undefined
        ? { outcome: "absent" }
        : { foundGeneration: other, outcome: "generation_mismatch" };
    }
    const { pod, namespace } = found;
    const labels = pod.metadata.labels ?? {};
    if (labels[LABELS.installation] !== config.installationId) {
      throw new ExecutionConflictError(
        "Pod",
        ref,
        config.installationId,
        labels[LABELS.installation],
      );
    }
    const labelled = Number(labels[LABELS.generation]);
    if (labelled !== ref.generation) {
      return { foundGeneration: labelled, outcome: "generation_mismatch" };
    }
    const uid = uidOf(pod);
    if (options.providerRef !== undefined && uid !== options.providerRef) {
      return { foundProviderRef: uid, outcome: "provider_mismatch" };
    }
    if (pod.metadata.deletionTimestamp === undefined) {
      try {
        await client.delete(namespace, "pods", name, {
          gracePeriodSeconds: config.stopTimeoutSeconds,
          uid,
        });
      } catch (error) {
        // The precondition held the line: the name now means a replacement.
        if (error instanceof KubernetesApiError && error.status === 409) {
          const now = await client.get(namespace, "pods", name);
          return now === null
            ? { outcome: "absent" }
            : { foundProviderRef: uidOf(now), outcome: "provider_mismatch" };
        }
        throw error;
      }
    }
    // The cluster would collect it with the Pod anyway; removing it now
    // keeps the nonce from outliving the terminate.
    await this.removeNonceSecrets(ref, uid, namespace).catch(() => undefined);
    const gone = await this.untilGone(
      name,
      uid,
      options.waitForExit === false
        ? Math.min(STOP_WAIT_MS, config.requestTimeoutMs)
        : config.stopTimeoutSeconds * 1_000 + DELETE_SLACK_MS,
      namespace,
    );
    if (!gone) {
      if (options.waitForExit === false) {
        return { outcome: "stopping", providerRef: uid };
      }
      throw new Error(
        `Pod ${name} (${uid}) was deleted but is still there after its grace period`,
      );
    }
    return { outcome: "terminated", providerRef: uid };
  }

  /** A claim in the previous namespace has the id `<namespace>/<name>`. */
  async listWorkspaces(): Promise<ManagedWorkspace[]> {
    const workspaces: ManagedWorkspace[] = [];
    for (const namespace of this.namespaces()) {
      const claims = await this.listedIn(namespace, () =>
        this.client.list(
          namespace,
          "persistentvolumeclaims",
          selectorFor("workspace", this.config.installationId),
        ),
      );
      for (const claim of claims) {
        if (claim.metadata.deletionTimestamp !== undefined) continue;
        // Undated, it cannot pass the scheduler's age gate, which keeps a
        // launch in flight (claim created, Pod not yet) from being reaped.
        const createdAt = new Date(claim.metadata.creationTimestamp ?? "");
        if (Number.isNaN(createdAt.getTime())) continue;
        workspaces.push({
          ageFixed: claim.metadata.annotations?.[ANNOTATIONS.gcAge] === "fixed",
          createdAt,
          id:
            namespace === this.config.namespace
              ? claim.metadata.name
              : `${namespace}/${claim.metadata.name}`,
          sessionId: claim.metadata.labels?.[LABELS.sessionId] ?? null,
        });
      }
    }
    return workspaces;
  }

  async removeWorkspace(
    workspaceId: string,
    owner?: { sessionId: string },
    deadline?: RemovalDeadline,
  ): Promise<WorkspaceRemovalResult> {
    const { config, client } = this;
    const slash = workspaceId.indexOf("/");
    const namespace =
      slash === -1 ? config.namespace : workspaceId.slice(0, slash);
    const id = workspaceId.slice(slash + 1);
    if (
      namespace !== config.namespace &&
      namespace !== config.previousNamespace &&
      !this.dockerNamespaces().includes(namespace)
    ) {
      return { outcome: "not_ours" };
    }
    // Re-read rather than trusted from the listing: the name may carry
    // another session's claim by now.
    deadline?.throwIfAborted();
    const claim = await client.get(namespace, "persistentvolumeclaims", id);
    if (claim === null || claim.metadata.deletionTimestamp !== undefined) {
      return { outcome: "absent" };
    }
    const labels = claim.metadata.labels ?? {};
    if (
      labels[LABELS.partOf] !== PART_OF ||
      labels[LABELS.component] !== COMPONENTS.workspace ||
      labels[LABELS.installation] !== config.installationId ||
      (owner !== undefined && labels[LABELS.sessionId] !== owner.sessionId)
    ) {
      return { outcome: "not_ours" };
    }
    // Any Pod in the namespace, ours or not: the cluster would only hold
    // the claim in Terminating under it, and a new Pod could not mount it.
    deadline?.throwIfAborted();
    const pods = await client.list(namespace, "pods");
    if (
      pods.some((pod) =>
        (pod.spec.volumes ?? []).some(
          (volume) => volume.persistentVolumeClaim?.claimName === id,
        ),
      )
    ) {
      return { outcome: "in_use" };
    }
    // The name is the session's for good, so the claim read above may be a
    // new one: the UID alone would not tell.
    deadline?.throwIfAborted();
    try {
      const deleted = await client.delete(
        namespace,
        "persistentvolumeclaims",
        id,
        { uid: uidOf(claim) },
      );
      if (deleted === null) return { outcome: "absent" };
    } catch (error) {
      // Recreated since the read; judged again on the next pass.
      if (error instanceof KubernetesApiError && error.status === 409) {
        return { outcome: "in_use" };
      }
      throw error;
    }
    return { outcome: "removed" };
  }

  /**
   * The session's claim, created on first use and checked either way. A
   * claim on its way out is refused: a Pod could not mount it, and the
   * tree it held is going with it.
   */
  private async ensureWorkspace(
    sessionId: string,
    config: KubernetesBackendConfig,
  ): Promise<void> {
    const { client } = this;
    const uid = await this.existingWorkspace(sessionId, config);
    const promised = this.replacementWorkspaces.get(sessionId);
    const checked =
      promised?.namespace === config.namespace ? promised.uid : undefined;
    if (uid !== null) {
      if (checked !== undefined && checked !== uid) {
        throw new WorkspaceClaimError(
          workspaceClaimNameFor(sessionId, config),
          "is not the claim the replacement was checked against; it was recreated since, without the session's tree",
        );
      }
      this.replacementWorkspaces.delete(sessionId);
      return;
    }
    if (checked !== undefined) {
      throw new WorkspaceClaimError(
        workspaceClaimNameFor(sessionId, config),
        "is gone since the replacement was checked against it; a new one would start the session on an empty tree",
      );
    }
    this.replacementWorkspaces.delete(sessionId);
    try {
      await client.create(
        config.namespace,
        "persistentvolumeclaims",
        workspaceClaimFor(config, sessionId),
      );
    } catch (error) {
      // Lost a create race; the winner is judged like any existing claim.
      if (!(error instanceof KubernetesApiError) || error.status !== 409) {
        throw error;
      }
      if ((await this.existingWorkspace(sessionId, config)) === null) {
        throw new WorkspaceClaimError(
          workspaceClaimNameFor(sessionId, config),
          "vanished as it was created",
        );
      }
    }
  }

  /** The session's claim UID once it is known to be fit to mount; null when none. */
  private async existingWorkspace(
    sessionId: string,
    config: KubernetesBackendConfig,
  ): Promise<string | null> {
    const name = workspaceClaimNameFor(sessionId, config);
    const claim = await this.client.get(
      config.namespace,
      "persistentvolumeclaims",
      name,
    );
    if (claim === null) return null;
    const problem = workspaceClaimProblem(claim, sessionId, config);
    if (problem !== null) throw new WorkspaceClaimError(name, problem);
    return uidOf(claim);
  }

  /** The namespaces read: the worker ones, then the docker ones. */
  private namespaces(): string[] {
    return [...this.workerNamespaces(), ...this.dockerNamespaces()];
  }

  /** This one, then the previous one until it empties. */
  private workerNamespaces(): string[] {
    const previous = this.config.previousNamespace ?? null;
    return previous === null || this.previousDrained
      ? [this.config.namespace]
      : [this.config.namespace, previous];
  }

  /** The docker namespace, then the one docker sessions left. */
  private dockerNamespaces(): string[] {
    return [
      this.config.docker?.namespace,
      this.config.previousDockerNamespace,
    ].filter((namespace) => typeof namespace === "string");
  }

  /**
   * `namespaces()`, once the previous worker namespace is seen to hold none
   * of this installation's workers or workspaces; from then on it is not
   * read. No worker is ever launched there without a workspace there.
   */
  private async liveNamespaces(): Promise<string[]> {
    const [, previous] = this.workerNamespaces();
    if (previous === undefined) return this.namespaces();
    const { installationId } = this.config;
    const [pods, claims] = await Promise.all([
      this.client.list(previous, "pods", workerSelectorFor(installationId)),
      this.client.list(
        previous,
        "persistentvolumeclaims",
        selectorFor("workspace", installationId),
      ),
    ]);
    if (pods.length === 0 && claims.length === 0) this.previousDrained = true;
    return this.namespaces();
  }

  /**
   * One namespace's share of a listing. A docker namespace that cannot be read
   * is told of and left out, so the workers and workspaces of ordinary
   * sessions are still cleaned up; any other fails the listing. What is left
   * out is only not seen: a launch missing from a listing is inspected.
   */
  private async listedIn<T>(
    namespace: string,
    list: () => Promise<T[]>,
  ): Promise<T[]> {
    try {
      return await list();
    } catch (error) {
      if (!this.dockerNamespaces().includes(namespace)) throw error;
      this.onUnreadable(namespace, error);
      return [];
    }
  }

  /**
   * Ends this launch's Pod in the docker namespace sessions left: the launch
   * goes on in the current one, and never runs in both.
   */
  private async leavePreviousDocker(
    intent: ExecutionRef & Pick<LaunchIntent, "operationId">,
    name: string,
    config: KubernetesBackendConfig,
  ): Promise<void> {
    const previous = config.previousDockerNamespace ?? null;
    if (previous === null || previous === config.namespace) return;
    const pod = await this.client.get(previous, "pods", name);
    if (pod === null) return;
    this.assertSameLaunch(intent, pod);
    await this.deleteAndWait(pod, config.stopTimeoutSeconds, previous);
  }

  private configIn(namespace: string): KubernetesBackendConfig {
    return namespace === this.config.namespace
      ? this.config
      : { ...this.config, namespace };
  }

  /**
   * Where the session's next worker goes. A docker launch: the docker
   * namespace, whose rules are the ones the gate checked, its workspace
   * brought back from the last checkpoint where the claim is in the one
   * sessions left. Any other: a worker namespace, the previous while the
   * workspace claim is there and not here, as a claim cannot be mounted from
   * another namespace. A warm launch mounts no such claim.
   */
  private async namespaceFor(
    intent: LaunchIntent | WarmLaunchIntent,
  ): Promise<string> {
    if (intent.warm === true) return this.config.namespace;
    // Without docker settings this is the worker namespace, where podFor
    // refuses a docker Pod.
    if (intent.docker === true) {
      return this.config.docker?.namespace ?? this.config.namespace;
    }
    const [current = this.config.namespace, previous] = this.workerNamespaces();
    if (previous === undefined) return current;
    const name = workspaceClaimNameFor(intent.sessionId, this.config);
    const here = await this.client.get(current, "persistentvolumeclaims", name);
    if (here !== null) return current;
    const there = await this.client.get(
      previous,
      "persistentvolumeclaims",
      name,
    );
    return there === null ? current : previous;
  }

  /**
   * Where the launch's Pod may be. One started without docker is never in a
   * docker namespace, so one that cannot be read does not hold it up.
   */
  private namespacesOf(ref: ResourceRef): string[] {
    return ref.docker === false ? this.workerNamespaces() : this.namespaces();
  }

  /** The launch's Pod, this namespace first. */
  private async findPod(
    ref: ResourceRef,
  ): Promise<{ pod: Pod; namespace: string } | null> {
    const name = podNameFor(ref, this.config.installationId);
    for (const namespace of this.namespacesOf(ref)) {
      const pod = await this.client.get(namespace, "pods", name);
      if (pod !== null) return { pod, namespace };
    }
    return null;
  }

  private async removeNonceSecrets(
    ref: ExecutionRef,
    podUid: string,
    namespace: string,
  ): Promise<void> {
    const secrets = await this.client.list(
      namespace,
      "secrets",
      selectorFor("bootstrap", this.config.installationId, {
        [LABELS.executionId]: ref.executionId,
        [LABELS.generation]: String(ref.generation),
      }),
    );
    for (const secret of secrets) {
      if (!secret.metadata.ownerReferences?.some((o) => o.uid === podUid)) {
        continue;
      }
      await this.client.delete(namespace, "secrets", secret.metadata.name, {
        uid: uidOf(secret),
      });
    }
  }

  /** Deletes exactly this Pod, then waits for it to be gone. */
  private async deleteAndWait(
    pod: Pod,
    graceSeconds: number,
    namespace: string,
  ): Promise<void> {
    const uid = uidOf(pod);
    try {
      await this.client.delete(namespace, "pods", pod.metadata.name, {
        gracePeriodSeconds: graceSeconds,
        uid,
      });
    } catch (error) {
      // Already replaced by someone else; the next attempt judges that one.
      if (error instanceof KubernetesApiError && error.status === 409) return;
      throw error;
    }
    if (
      !(await this.untilGone(
        pod.metadata.name,
        uid,
        graceSeconds * 1_000 + DELETE_SLACK_MS,
        namespace,
      ))
    ) {
      throw new Error(
        `Pod ${pod.metadata.name} (${uid}) was deleted for replacement but is still there`,
      );
    }
  }

  /**
   * The end of a failed worker's log, or undefined when there is none to
   * read. `pods/log` reaches every Pod in the namespace, the api's and the
   * proxy's too, so the labels are checked here rather than trusted to the
   * caller. A read that fails costs only the tail, never the inspect.
   */
  private async logTailOf(
    pod: Pod,
    namespace: string,
  ): Promise<string | undefined> {
    const labels = pod.metadata.labels ?? {};
    if (
      labels[LABELS.partOf] !== PART_OF ||
      labels[LABELS.component] !== COMPONENTS.worker ||
      labels[LABELS.installation] !== this.config.installationId
    ) {
      return undefined;
    }
    return readLogTail(async (tailLines) => {
      const log = await this.client.podLog(namespace, pod.metadata.name, {
        container: CONTAINER_NAME,
        limitBytes: LOG_TAIL_READ_BYTES,
        tailLines,
      });
      if (log === null) return null;
      // The server cuts at `limitBytes` from the front of the lines asked
      // for: a read that fills it hit the cut.
      const output = new TextEncoder().encode(log);
      return { cut: output.length >= LOG_TAIL_READ_BYTES, output };
    });
  }

  /** Whether the Pod `uid` names is gone from under `name` within `ms`. */
  private async untilGone(
    name: string,
    uid: string,
    ms: number,
    namespace: string,
  ): Promise<boolean> {
    const deadline = Date.now() + ms;
    for (;;) {
      const now = await this.client.get(namespace, "pods", name);
      if (now === null || now.metadata.uid !== uid) return true;
      if (Date.now() >= deadline) return false;
      await Bun.sleep(POLL_MS);
    }
  }

  /**
   * A Pod that has started read its env already; one still Pending needs
   * its Secret to exist and be its own, or it can never start. A young one
   * without it may be another call's launch between its two creates, so it
   * is left for the next pass rather than replaced under that call.
   */
  private async canReadItsNonce(
    intent: ExecutionRef,
    pod: Pod,
    namespace: string,
  ): Promise<boolean> {
    if (pod.status?.phase !== undefined && pod.status.phase !== "Pending") {
      return true;
    }
    const name = nonceSecretNameOf(pod);
    const secret =
      name === null ? null : await this.client.get(namespace, "secrets", name);
    if (
      secret !== null &&
      secret.metadata.deletionTimestamp === undefined &&
      (secret.metadata.ownerReferences ?? []).some(
        (owner) => owner.uid === pod.metadata.uid,
      )
    ) {
      return true;
    }
    const createdAt = Date.parse(pod.metadata.creationTimestamp ?? "");
    const young =
      Number.isFinite(createdAt) &&
      Date.now() - createdAt <=
        SECRET_LANDING_REQUESTS * this.config.requestTimeoutMs;
    if (name !== null && secret === null && young) {
      throw new LaunchOutcomeUnknownError(intent, {
        cause: new Error(
          `Pod ${pod.metadata.name} has no nonce Secret yet; the launch that created it may still be writing it`,
        ),
      });
    }
    return false;
  }

  /** Same rule as the Docker backend: judged by label against the registry. */
  private async holdsAcceptedCredential(
    intent: Pick<LaunchIntent, "bootstrapCredentialState">,
    pod: Pod,
  ): Promise<boolean> {
    const held = pod.metadata.annotations?.[ANNOTATIONS.bootstrapFingerprint];
    if (held === undefined) return true;
    const accepted = await intent.bootstrapCredentialState();
    if (accepted.claimed) return true;
    return accepted.fingerprint !== null && held === accepted.fingerprint;
  }

  private assertSameLaunch(
    intent: ExecutionRef & Pick<LaunchIntent, "operationId">,
    pod: Pod,
  ): void {
    const operationId = pod.metadata.annotations?.[ANNOTATIONS.operationId];
    if (
      operationId !== intent.operationId ||
      pod.metadata.labels?.[LABELS.installation] !== this.config.installationId
    ) {
      throw new ExecutionConflictError(
        "Pod",
        intent,
        intent.operationId,
        operationId,
      );
    }
  }

  private assertOwned(ref: ExecutionRef, pod: Pod): void {
    const labels = pod.metadata.labels ?? {};
    if (
      labels[LABELS.installation] !== this.config.installationId ||
      labels[LABELS.executionId] !== ref.executionId ||
      Number(labels[LABELS.generation]) !== ref.generation
    ) {
      throw new ExecutionConflictError(
        "Pod",
        ref,
        `${this.config.installationId}/${ref.executionId}/g${ref.generation}`,
        `${labels[LABELS.installation]}/${labels[LABELS.executionId]}/g${labels[LABELS.generation]}`,
      );
    }
  }

  /**
   * One address or nothing: a headless Service would answer with proxy Pod
   * addresses, which change under a running worker.
   */
  private async refreshProxyAddress(): Promise<string> {
    const host = proxyHostOf(this.config);
    let addresses: string[];
    try {
      addresses = await this.resolveHost(host);
    } catch (error) {
      throw new Error(`Egress proxy ${host} does not resolve`, {
        cause: error,
      });
    }
    const unique = [...new Set(addresses)];
    const [address] = unique;
    if (unique.length !== 1 || address === undefined) {
      throw new Error(
        `Egress proxy ${host} resolves to ${unique.length === 0 ? "no address" : unique.join(", ")}; it must name a Service with one ClusterIP`,
      );
    }
    this.proxyAddress = address;
    return address;
  }

  /**
   * `runtime` is the one the launch asks for; left out, the Pod is judged by
   * the runtime it was launched for.
   */
  private contractVerdictOf(
    pod: Pod,
    proxyAddress: string,
    runtime: WorkerRuntime = podRuntimeOf(pod),
    docker: boolean = podDockerOf(pod),
  ): ReturnType<typeof isolationVerdictOf> {
    const verdict = isolationVerdictOf(
      pod.metadata.annotations?.[ANNOTATIONS.isolation],
      ISOLATION_CONTRACT,
      isolationStampFor(this.config, proxyAddress, runtime, docker),
      [
        pod.metadata.annotations?.[ANNOTATIONS.isolationNetwork],
        isolationNetworkOf(this.config, proxyAddress),
      ],
    );
    // Another runtime than the launch asks for is no Pod of that launch, even
    // when both runtimes name the same RuntimeClass.
    return verdict === "current" && podRuntimeOf(pod) !== runtime
      ? "settings"
      : verdict;
  }
}

/** Every address a host name resolves to, as the scheduler's resolver answers. */
export type HostResolver = (host: string) => Promise<string[]>;

/**
 * Through libc, which asks every time: Bun's default resolver keeps an
 * answer for its TTL, which would hand a launch a proxy address the Service
 * no longer has (see packages/system's resolveEveryTime).
 */
export async function lookupAddresses(host: string): Promise<string[]> {
  const found = await Bun.dns.lookup(host, { backend: "libc" });
  return found.map(({ address }) => address);
}

/** What is wrong with the claim under this session's name, or null. */
export function workspaceClaimProblem(
  claim: PersistentVolumeClaim,
  sessionId: string,
  config: KubernetesBackendConfig,
): string | null {
  if (claim.metadata.deletionTimestamp !== undefined) {
    return "is being deleted; the session's tree is going with it";
  }
  const labels = claim.metadata.labels ?? {};
  if (
    labels[LABELS.partOf] !== PART_OF ||
    labels[LABELS.component] !== COMPONENTS.workspace ||
    labels[LABELS.installation] !== config.installationId ||
    labels[LABELS.sessionId] !== sessionId
  ) {
    return (
      `is not this session's workspace (installation=${labels[LABELS.installation] ?? "<none>"}, ` +
      `session=${labels[LABELS.sessionId] ?? "<none>"})`
    );
  }
  const size = claim.metadata.annotations?.[ANNOTATIONS.workspaceSize];
  if (size !== String(config.workspaceSizeBytes)) {
    return (
      `was created with ${size ?? "<no size>"} bytes, not ${config.workspaceSizeBytes}; ` +
      "this session keeps it until the claim is resized or retired deliberately, or the previous setting is restored"
    );
  }
  return null;
}

/** Bounds what one log line carries of the scheduler's message. */
const UNSCHEDULABLE_MESSAGE_MAX = 1_000;

/**
 * The Kubernetes scheduler found no node for the Pod: its PodScheduled
 * condition, which carries the same words as the FailedScheduling event.
 */
export function unschedulableOf(pod: Pod): { message: string } | undefined {
  const scheduled = pod.status?.conditions?.find(
    (condition) => condition.type === "PodScheduled",
  );
  if (scheduled?.status !== "False" || scheduled.reason !== "Unschedulable") {
    return undefined;
  }
  return {
    message: (scheduled.message ?? "").slice(0, UNSCHEDULABLE_MESSAGE_MAX),
  };
}

/** Pod phase → the platform's execution state. */
export function stateOf(pod: Pod): ExecutionState {
  if (pod.metadata.deletionTimestamp !== undefined) return "terminating";
  switch (pod.status?.phase) {
    case undefined:
    case "Pending":
      return "pending";
    case "Running":
      return "running";
    case "Succeeded":
    case "Failed":
      return "terminated";
    default:
      return "unknown";
  }
}

function uidOf(object: { metadata: { name: string; uid?: string } }): string {
  const uid = object.metadata.uid;
  if (!uid) throw new Error(`${object.metadata.name} carries no uid`);
  return uid;
}
