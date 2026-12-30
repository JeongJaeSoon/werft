import { WORKER_EXIT_LEASE_LOST } from "@werft-ai/contracts";
import {
  capacityFound,
  capacityShortageOf,
  stillWithoutRoom,
  waitForCapacity,
} from "./capacity.ts";
import { confirmGone, exitEndReason, kill, killRequested } from "./kill.ts";
import {
  giveBackCause,
  launchFailed,
  limitsChanged,
  reensure,
  runsRetracted,
  supersedingImage,
} from "./launch.ts";
import {
  DRAIN_FINALIZE_GRACE_MS,
  type ProxyRefusal,
  proxyRefusalText,
  uncoveredWaitMs,
} from "./options.ts";
import {
  fieldsOf,
  keyOf,
  type PassContext,
  pinnedTo,
  refOf,
  resourceRefOf,
  seenIncarnation,
  storedIntentOf,
  storedSpecOf,
  unknownObservation,
} from "./pass-context.ts";
import type {
  ExecutionObservation,
  ManagedExecution,
  TerminateExecutionResult,
} from "./ports/execution-backend.ts";
import type {
  ActiveExecution,
  StoredLaunchIntent,
} from "./ports/scheduler-store.ts";
import { replace, teardown } from "./replace.ts";
import { markGiven } from "./warm-pass.ts";

// The worker's error line for a claim answered with a refusal that is not the
// gateway's. A proxy of an earlier release answers in words, which follow the
// status only from a worker that relays them; an older one prints it alone.
const CLAIM_REFUSED =
  /POST \/bootstrap-claim failed with (?:HTTP 403|([a-z][a-z_]*))(?:: ([^\n]*))?/;
const NOT_ALLOWLISTED = "egress denied: destination is not allowlisted";

/**
 * Whether a worker died before its claim because the egress proxy turned its
 * gateway call away. The worker prints an answer's error code in place of the
 * status: the gateway's own codes are upper case and the proxy's lower case,
 * so either of those or a bare 403 on the claim is the proxy's. Nothing is
 * copied from the tail, which may carry whatever the worker printed.
 */
function proxyRefusalOf(logTail: string | undefined): ProxyRefusal | undefined {
  const refused = logTail?.match(CLAIM_REFUSED);
  if (!refused) return undefined;
  const [, code, said] = refused;
  if (
    code === undefined
      ? said !== undefined && !said.startsWith(NOT_ALLOWLISTED)
      : code !== "address_not_allowed"
  ) {
    // Another refusal of the proxy's (an address it never dials) or another
    // hop's answer: the allowlist is not the fix.
    return { kind: "unconfirmed" };
  }
  return {
    kind: "not_allowlisted",
    said: said === undefined ? "HTTP 403" : "destination is not allowlisted",
  };
}

// The worker's own line for a lease it lost (`apps/worker`, worker-host.ts).
const OWNERSHIP_LOST_LINE = /[^\n]*"event":"worker\.ownership\.lost"[^\n]*/g;

/**
 * Why a worker that exited for a lost lease lost it: the cause, and what the
 * gateway answered the heartbeat that lost it, read from the worker's last
 * `worker.ownership.lost` line. Only a status and an error code are lifted,
 * each in its fixed shape: no text is copied from the tail. They are null
 * from a worker that prints neither or lost the lease another way, and all
 * three are for any other exit, whatever its tail says.
 */
function ownershipLossOf(observed: ExecutionObservation): {
  cause: "worker.ownership.lost" | null;
  heartbeat_code: string | null;
  heartbeat_status: number | null;
} {
  if (observed.exitCode !== WORKER_EXIT_LEASE_LOST) {
    return { cause: null, heartbeat_code: null, heartbeat_status: null };
  }
  const line = observed.logTail?.match(OWNERSHIP_LOST_LINE)?.at(-1);
  const status = line?.match(/"heartbeat_status":(\d{3})[,}]/)?.[1];
  return {
    cause: "worker.ownership.lost",
    heartbeat_code:
      line?.match(/"heartbeat_code":"([A-Z_]{1,64})"/)?.[1] ?? null,
    heartbeat_status: status === undefined ? null : Number(status),
  };
}

/** Step 1: reconcile rows against the provider. */
export async function reconcileRows(ctx: PassContext): Promise<void> {
  const { backend, lock, logger, store, summary } = ctx;
  const active = await store.listActiveExecutions(backend.kind);
  summary.activeBefore = active.length;
  const unchanged = await stillRunning(ctx, active);
  for (const execution of active) {
    if (unchanged.has(execution)) continue;
    const ref = refOf(execution);
    try {
      await reconcile(ctx, execution);
    } catch (error) {
      // Not one row's failure: the whole pass stops (see `PassLock`).
      lock.throwIfAborted();
      // A resource-local failure (ownership conflict, a stuck inspect) must
      // not take the rest of the pass down with it. The row stays live, so
      // it keeps its slot until a later pass resolves it.
      summary.reconcileFailed.push(ref);
      logger.error("Reconciling execution failed; row left as is", {
        ...fieldsOf(ref),
        error,
        session_id: execution.sessionId,
      });
    }
  }
}

/**
 * The launches `reconcile` would only record as still running, told from one
 * listing and one read of the kill requests, and recorded in one write: with
 * thousands of workers up, three statements and a provider call for each is
 * most of a pass. Only a claimed launch last recorded running, whose very
 * resource the listing shows running under the current isolation contract,
 * with nothing asked of it and nothing that would drain it. Every other one
 * is inspected as before, so nothing is removed or rebuilt on a listing's
 * word. One that ends after the listing is found by the next pass, as one
 * that ends after its inspect is.
 */
async function stillRunning(
  ctx: PassContext,
  active: readonly ActiveExecution[],
): Promise<Set<ActiveExecution>> {
  const { backend, lock, logger, now, store } = ctx;
  const unchanged = new Set<ActiveExecution>();
  if (active.length === 0) return unchanged;
  let managed: ManagedExecution[];
  try {
    managed = await backend.listManaged();
  } catch (error) {
    lock.throwIfAborted();
    // Each inspect says what is wrong with the provider, row by row.
    logger.warn("Listing execution resources failed; each is inspected", {
      error,
    });
    return unchanged;
  }
  const observedAt = now();
  const listed = new Map<string, ManagedExecution | null>();
  for (const resource of managed) {
    const key = keyOf(resource);
    // Two under one launch: neither is taken at the listing's word.
    listed.set(key, listed.has(key) ? null : resource);
  }
  // Read after the listing, as each row's is after its inspect: a terminate
  // that committed while the pass was out at the provider is seen.
  const asked = new Set(
    (await store.listKillRequests(backend.kind)).map(keyOf),
  );
  for (const execution of active) {
    const resource = listed.get(keyOf(resourceRefOf(execution)));
    if (execution.warm && resource?.sessionId === null) {
      await markGiven(ctx, execution);
    }
    if (
      resource == null ||
      resource.state !== "running" ||
      !resource.current ||
      resource.providerRef !== execution.providerRef ||
      execution.backend !== backend.kind ||
      !execution.claimed ||
      execution.observedState !== "running" ||
      execution.desiredState === "terminated" ||
      asked.has(keyOf(execution)) ||
      execution.capacityWaitSince !== null ||
      // Its limits are on the resource alone, which only an inspect reads.
      (execution.resources?.workerLimits == null &&
        ctx.workerLimits !== null) ||
      limitsChanged(ctx, execution) ||
      (await runsRetracted(ctx, execution)) ||
      (await supersedingImage(ctx, execution)) !== null
    ) {
      continue;
    }
    unchanged.add(execution);
  }
  if (unchanged.size > 0) {
    lock.throwIfAborted();
    await store.recordStillRunning([...unchanged].map(refOf), observedAt);
  }
  return unchanged;
}

async function reconcile(
  ctx: PassContext,
  execution: ActiveExecution,
): Promise<void> {
  const { backend, lock, logger, now, store, summary } = ctx;
  const ref = refOf(execution);
  if (execution.backend !== backend.kind) {
    // The store is scoped; a row leaking through anyway must never be
    // recreated on this provider.
    logger.error("Execution row belongs to another backend; skipping", {
      ...fieldsOf(ref),
      row_backend: execution.backend,
      session_id: execution.sessionId,
    });
    return;
  }
  if (await killRequested(ctx, execution)) {
    await kill(ctx, execution);
    return;
  }
  const observed = await backend.inspect(resourceRefOf(execution));
  if (observed.logTail !== undefined) {
    // Every path below may remove the resource, and its output with it;
    // this line is where the tail survives. Logged again by each pass
    // that still finds the resource.
    logger.warn("Execution resource failed; log tail kept", {
      ...fieldsOf(ref),
      // Named here so the cause reads off this line without the tail.
      ...ownershipLossOf(observed),
      exit_code: observed.exitCode ?? null,
      log_tail: observed.logTail,
      provider_ref: observed.providerRef,
      session_id: execution.sessionId,
      termination_reason: observed.terminationReason ?? null,
    });
  }
  const shortage = capacityShortageOf(execution, observed);
  if (
    execution.capacityWaitSince !== null &&
    shortage === undefined &&
    !stillWithoutRoom(execution, observed)
  ) {
    await capacityFound(ctx, execution, observed);
  }
  const up = observed.found && observed.state !== "terminated";
  if (up && (await killRequested(ctx, execution))) {
    // A terminate that committed while the pass was out at the provider
    // must not wait for the next pass: the receipt's deadline is running
    // and the resource is still doing work.
    await kill(ctx, execution);
    return;
  }
  if (
    observed.found &&
    !execution.claimed &&
    execution.launchFailureCount > 0 &&
    storedIntentOf(execution) !== null &&
    observed.credentialFingerprint != null &&
    observed.credentialFingerprint !== execution.nonceFingerprint
  ) {
    // Left behind by an attempt that failed: recording the failure revoked
    // the credential it was built with, so it can never bind. It is
    // cleared away, not replaced — a replacement would spend the
    // replacement budget on what is one launch failing, and read a stale
    // or expired resource as the reason — and the launch is built again
    // once its backoff allows. Judged before any replacement reason for
    // that same cause.
    if (!(await teardown(ctx, execution, "failed_attempt", observed))) return;
    lock.throwIfAborted();
    await store.recordObservation(ref, unknownObservation(now()));
    await reensure(ctx, execution, execution.pendingReplacement ?? "missing");
    return;
  }
  const outdated = up ? await outdatedBy(ctx, execution, observed) : [];
  if (outdated.length > 0) {
    // A claimed one finishes its turn first (`drained`); an unclaimed one
    // goes now. Recorded under a reason every scheduler reads: a value an
    // older one does not know fails its whole pass, and a rollback lands on
    // one while an interrupted teardown leaves the record on the row.
    if (
      execution.claimed &&
      !(await drained(ctx, execution, observed, outdated))
    ) {
      return;
    }
    await replace(ctx, execution, "stale_isolation", observed);
    return;
  }
  if (
    up &&
    !execution.claimed &&
    execution.nonceExpiresAt !== null &&
    execution.nonceExpired &&
    // Waiting for room holds the credential open; a resource whose wait
    // began only after it expired is waited on, not replaced.
    shortage === undefined
  ) {
    // The bootstrap door shut before anyone came through it. The resource
    // cannot be handed a second credential while it runs — the one it holds
    // is fixed in its environment — so leaving it up would keep a slot and
    // a session that nothing can ever bind. It is replaced instead.
    //
    // `claimed` is a snapshot taken before the provider was inspected, so a
    // worker may have bound itself since. Revoking decides and shuts the
    // door in one write: it loses to a claim that got there first, and once
    // it wins no claim can follow, so the teardown never orphans a binding.
    lock.throwIfAborted();
    if (await store.revokeBootstrapNonce(ref)) {
      logger.warn("Launch nonce expired before the resource claimed", {
        ...fieldsOf(ref),
        nonce_expires_at: execution.nonceExpiresAt.toISOString(),
        provider_ref: observed.providerRef,
        session_id: execution.sessionId,
        state: observed.state,
      });
      // The revoke just emptied the registry; that is the state the
      // record is fenced on, not the snapshot read before it.
      await replace(ctx, execution, "nonce_expired", observed, null);
      return;
    }
    // A worker came through the door while this pass was inspecting. It
    // owns the session now, so the resource is left alone and handled below
    // like any other live one.
    logger.info("Expired launch had already been claimed; left running", {
      ...fieldsOf(ref),
      provider_ref: observed.providerRef,
      session_id: execution.sessionId,
    });
  }
  if (
    up &&
    !execution.claimed &&
    observed.credentialFingerprint != null &&
    observed.credentialFingerprint !== execution.nonceFingerprint
  ) {
    // The resource holds a credential the registry rotated past — a
    // create that landed after a later pass had already issued anew, and
    // whose pass never got to judge it. `ensureExecution` catches
    // this when it is the one adopting; this catches what it did not get
    // to. A launch that accepts no credential at all (a replacement
    // recorded by a pass that died before its teardown, a revoke whose
    // replace never ran) lands here too: what is up under it is the old
    // resource, not the replacement — the pending branch below must not
    // settle it. `replace` records the request with a write fenced on this
    // very fingerprint, so a credential issued anew since the snapshot is
    // never the one it shuts the door on. A resource without the label is
    // not judged here at all.
    logger.warn(
      "Execution resource holds a credential the launch no longer accepts",
      {
        ...fieldsOf(ref),
        provider_ref: observed.providerRef,
        session_id: execution.sessionId,
        state: observed.state,
      },
    );
    await replace(ctx, execution, "credential_mismatch", observed);
    return;
  }
  const spec = storedSpecOf(execution);
  if (
    up &&
    !execution.claimed &&
    spec !== null &&
    observed.launchSpec != null &&
    observed.launchSpec !== spec
  ) {
    // Built from something other than what the launch was reserved with.
    // Nothing the scheduler creates does that — a create reads its spec
    // from the row — so this is a resource another hand put there, or a
    // pending replacement whose rebuild is not what is up. Either way it
    // is not this launch, and once replaced it will be. A claimed one has
    // a worker bound and is left to finish; a resource without the label
    // cannot be judged.
    logger.warn("Execution resource runs another launch spec", {
      ...fieldsOf(ref),
      provider_ref: observed.providerRef,
      session_id: execution.sessionId,
      state: observed.state,
    });
    await replace(ctx, execution, "spec_mismatch", observed);
    return;
  }
  const builtWith =
    observed.credentialFingerprint ?? execution.nonceFingerprint;
  if (
    observed.found &&
    observed.state === "terminated" &&
    !execution.claimed &&
    storedIntentOf(execution) !== null &&
    builtWith !== null &&
    builtWith === execution.nonceFingerprint
  ) {
    // No worker ever bound to it, so nothing ran: this is a launch that
    // failed, not a session that finished. Reading it as an exit would
    // hand the session a new launch with a fresh count, and a worker that
    // crashes on boot would cycle through generations forever. Only a
    // resource built with the credential the launch accepts now is judged
    // here — a replacement that died, too, which would otherwise spend the
    // replacement budget below. The old resource a replacement is tearing
    // down had its credential revoked when the replacement was recorded.
    // The failure is fenced on that credential and revokes it, so the same
    // dead resource is never counted twice.
    // One whose image or engine left the configuration since it was
    // reserved, or whose session was marked for a takeover since, exits
    // because there is nothing it can claim, not because it fails: it is
    // cleared and given back as its rebuild would be, so that exit never
    // counts toward quarantine and its queued input is kept.
    const stored = storedIntentOf(execution);
    if (
      stored !== null &&
      (await giveBackCause(ctx, execution, stored)) !== null
    ) {
      if (!(await teardown(ctx, execution, "failed_attempt", observed))) return;
      lock.throwIfAborted();
      await store.recordObservation(ref, unknownObservation(now()));
      await reensure(ctx, execution, execution.pendingReplacement ?? "missing");
      return;
    }
    const refused = proxyRefusalOf(observed.logTail);
    const refusal =
      refused === undefined
        ? undefined
        : (ctx.options.proxyRefusalNotice ?? proxyRefusalText)(refused);
    const outcome = await launchFailed(
      ctx,
      execution,
      `resource exited before a worker claimed it (exit code ${observed.exitCode ?? "unknown"}${observed.terminationReason === undefined ? "" : `, ${observed.terminationReason}`})${refusal === undefined ? "" : `: ${refusal}`}`,
      builtWith,
    );
    if (outcome === "quarantined") return;
    if (outcome === "backing_off") {
      // A pending replacement stays recorded: the next pass finds the
      // resource gone and rebuilds once the backoff allows.
      if (await teardown(ctx, execution, "failed_attempt", observed)) {
        lock.throwIfAborted();
        await store.recordObservation(ref, unknownObservation(now()));
      }
      return;
    }
    // Refused: since the rows were read a worker bound, the launch was
    // asked to go, or another pass opened an attempt of its own. Asked to
    // go — say a claim refused it for recovery — it is carried out now,
    // never rebuilt. Otherwise the newer attempt may have adopted this very
    // resource on the same credential, so an ordinary exit here would
    // release that attempt's slot and start the session over with a fresh
    // count. The next pass reads the launch as it is now and judges the
    // exit from there.
    if (await killRequested(ctx, execution)) {
      await kill(ctx, execution);
      return;
    }
    logger.info("Unclaimed exit left for the next pass; launch moved on", {
      ...fieldsOf(ref),
      session_id: execution.sessionId,
    });
    return;
  }
  if (
    !observed.found &&
    !execution.claimed &&
    execution.observedState === "unknown" &&
    execution.nonceFingerprint !== null &&
    storedIntentOf(execution) !== null
  ) {
    // An ensure the provider never answered kept its credential for this
    // look. Nothing landed, so the launch did fail after all
    // and it is counted now — a create that never takes cannot hold its
    // slot forever. Fenced on that credential, which the record revokes:
    // a create landing later is torn down as a failed attempt.
    // Also where a give-back for a gone image or engine (above) resumes
    // after the host stopped between its teardown and its rebuild: it is
    // given back now, still not counted.
    if (
      (await giveBackCause(
        ctx,
        execution,
        storedIntentOf(execution) as StoredLaunchIntent,
      )) !== null
    ) {
      await reensure(ctx, execution, execution.pendingReplacement ?? "missing");
      return;
    }
    await launchFailed(
      ctx,
      execution,
      "the provider never answered the launch and no resource was created",
      execution.nonceFingerprint,
    );
    return;
  }
  if (shortage !== undefined) {
    // Created and waiting for a node with room. Ensuring it again changes
    // nothing, and replacing it waits for the same room.
    lock.throwIfAborted();
    await store.recordObservation(ref, observed);
    await waitForCapacity(ctx, execution, shortage.message);
    return;
  }
  const running = up && observed.state !== "pending";
  // A replacement an earlier pass committed to and did not get to finish:
  // its teardown half happened, or the host died between the two halves.
  // A claimed launch is never rebuilt, so its flag says nothing.
  const pending = execution.claimed ? null : execution.pendingReplacement;
  if (pending !== null) {
    // Whatever is up here is neither stale nor past its credential, or it
    // would have been taken above: it is the replacement itself, built by
    // a pass that died before it could say so.
    if (observed.state === "pending" || !observed.found) {
      // Created and never started: ensure adopts and starts it. Or gone:
      // the teardown half is done and only the create is left. Either way
      // it is not a rebuild, so it is not counted — asking again would
      // spend the replacement budget on a create that failed, which is a
      // launch failure and is counted as one.
      await reensure(ctx, execution, pending);
      return;
    }
    if (observed.state === "running" || observed.state === "suspended") {
      // Only a state that proves the replacement viable settles it. A
      // resource on its way out (`terminating`) or in a state the provider
      // cannot name would be settled straight into the ordinary exit path,
      // which is the loss this record exists to prevent.
      lock.throwIfAborted();
      await store.settleReplacement(ref, execution.replacementCount);
      await store.recordObservation(ref, observed);
      logger.info("Pending replacement found already running; settled", {
        ...fieldsOf(ref),
        provider_ref: observed.providerRef,
        reason: pending,
        replacement_count: execution.replacementCount,
        session_id: execution.sessionId,
      });
      return;
    }
    // Stopped, going, or unknown: whatever is there is the old resource,
    // and the intent still has to be rebuilt.
    // Reading an exited one as an ordinary exit here is exactly what would
    // lose the replacement and hand the session a new launch.
    await replace(ctx, execution, pending, observed);
    return;
  }
  if (running) {
    await store.recordObservation(ref, observed);
    return;
  }
  if (observed.found && observed.state === "terminated") {
    // Mark, reclaim, then record. `terminating` keeps the row live so a
    // failed or interrupted removal is retried, and tells the next pass
    // that an absent resource means "reclaimed", not "relaunch me".
    lock.throwIfAborted();
    await store.recordObservation(ref, {
      ...observed,
      state: "terminating",
    });
    // A worker's own word that it gave its lease up goes down before the
    // removal erases it, so a pass that dies after it loses nothing.
    if (exitEndReason(observed) !== undefined) {
      await store.recordLeaseGivenUp(ref);
    }
    lock.throwIfAborted();
    let outcome: TerminateExecutionResult;
    try {
      // Pinned to the exited resource that was inspected, like `teardown`:
      // under the same name there may by now be a replacement another
      // pass built, and reclaiming that would also release its binding.
      outcome = await backend.terminate(
        resourceRefOf(execution),
        pinnedTo(observed),
      );
    } catch (error) {
      logger.error("Reclaiming exited execution resource failed", {
        ...fieldsOf(ref),
        error,
        session_id: execution.sessionId,
      });
      summary.reclaimFailed.push(ref);
      return;
    }
    if (outcome.outcome !== "terminated" && outcome.outcome !== "absent") {
      // The resource was left untouched, so the slot stays occupied; the
      // row remains `terminating` and the next pass tries again — and for
      // a replacement, judges it on its own merits.
      logger.error("Reclaiming exited execution resource left it in place", {
        ...fieldsOf(ref),
        ...(outcome.outcome === "generation_mismatch"
          ? { found_generation: outcome.foundGeneration }
          : outcome.outcome === "provider_mismatch"
            ? { found_provider_ref: outcome.foundProviderRef }
            : {}),
        outcome: outcome.outcome,
        session_id: execution.sessionId,
      });
      summary.reclaimFailed.push(ref);
      return;
    }
    // The one place the slot and the session come back, so an exit the
    // scheduler sees is accounted exactly like one the gateway sees. The
    // terminate is pinned to the exited resource, but a replacement built
    // under the same name after its check reads as the same success; the
    // incarnation it was created with is what tells them apart.
    if (
      !(await confirmGone(
        ctx,
        execution,
        seenIncarnation(execution, observed),
        exitEndReason(observed),
      ))
    ) {
      return;
    }
    summary.terminatedObserved.push(ref);
    logger.info("Execution exited; resource reclaimed", {
      ...fieldsOf(ref),
      exit_code: observed.exitCode ?? null,
      session_id: execution.sessionId,
      termination_reason: observed.terminationReason ?? null,
    });
    return;
  }
  if (!observed.found && execution.observedState === "terminating") {
    // The previous pass removed the resource but crashed before recording.
    // Or another pass is between removing it and creating its replacement:
    // the row this pass read is the only incarnation it can speak for.
    if (!(await confirmGone(ctx, execution, seenIncarnation(execution)))) {
      return;
    }
    summary.terminatedObserved.push(ref);
    return;
  }
  if (!observed.found && execution.claimed) {
    // A worker traded this launch's nonce for a binding and its resource
    // is gone. Re-creating it would put a second container on a session an
    // attempt still owns, so the binding is ended instead.
    if (!(await confirmGone(ctx, execution, seenIncarnation(execution)))) {
      return;
    }
    summary.terminatedObserved.push(ref);
    logger.warn("Claimed execution resource vanished; binding released", {
      ...fieldsOf(ref),
      previous_state: execution.observedState,
      session_id: execution.sessionId,
    });
    return;
  }
  // Row says live but the provider has nothing, or has a resource that was
  // created and never started. The stored intent covers both: ensure is
  // idempotent and starts a pending resource it already owns.
  await reensure(ctx, execution, "missing");
}

type Outdated =
  | "image_superseded"
  | "isolation_contract"
  | "isolation_network"
  | "isolation_settings"
  | "retracted_image"
  | "worker_limits";

/** What a worker is not left to run past its turn time for. */
const CUT_AT_DEADLINE: ReadonlySet<Outdated> = new Set([
  "isolation_contract",
  "isolation_network",
  "retracted_image",
]);

/**
 * Every reason a resource that is up has to go, gathered before anything
 * is judged on them: `drained` sets its deadline from all of them, so the
 * order they are found in decides nothing. An unclaimed resource goes at
 * once whatever the reason, so the first is enough for it.
 */
async function outdatedBy(
  ctx: PassContext,
  execution: ActiveExecution,
  observed: ExecutionObservation,
): Promise<Outdated[]> {
  const { logger } = ctx;
  const ref = refOf(execution);
  const outdated: Outdated[] = [];
  if (observed.stale) {
    // The resource runs under an isolation contract this host no longer
    // promises, and an upgrade cannot reach inside a running resource. It
    // is torn down here and re-created from the stored intent.
    logger.warn("Execution resource predates the isolation contract", {
      ...fieldsOf(ref),
      provider_ref: observed.providerRef,
      session_id: execution.sessionId,
      state: observed.state,
    });
    outdated.push(
      observed.networkMoved === true
        ? "isolation_network"
        : observed.settingsOnly === true
          ? "isolation_settings"
          : "isolation_contract",
    );
    if (!execution.claimed) return outdated;
  }
  if (limitsChanged(ctx, execution, observed)) {
    // Its worker runs the turn time and retries it was started with, and
    // the owner has moved on from them. An unclaimed one is given back, not
    // rebuilt — a rebuild would start the worker on the same pinned limits
    // — so its session's next launch takes the current ones. One reserved
    // before they were pinned is rebuilt, and starts with the current ones.
    logger.warn("Execution resource runs other worker limits", {
      ...fieldsOf(ref),
      claimed: execution.claimed,
      provider_ref: observed.providerRef,
      session_id: execution.sessionId,
      state: observed.state,
    });
    outdated.push("worker_limits");
    if (!execution.claimed) return outdated;
  }
  if (await runsRetracted(ctx, execution)) {
    // Retracted after it was built. Neither is built again on that image;
    // the session chooses an image anew, or stops when none restores it.
    logger.warn("Execution resource runs a retracted worker image", {
      ...fieldsOf(ref),
      claimed: execution.claimed,
      image: execution.image,
      provider_ref: observed.providerRef,
      session_id: execution.sessionId,
      state: observed.state,
    });
    outdated.push("retracted_image");
    // Its session moves off it too, but under that reason's deadline.
    return outdated;
  }
  const next = await supersedingImage(ctx, execution);
  if (next !== null) {
    // Its session's next launch takes another image. The turn it runs ends
    // on the image it started on, however long it runs; an idle one goes
    // now.
    logger.info("Execution resource runs an image its session moves off", {
      ...fieldsOf(ref),
      image: execution.image,
      next_image: next,
      provider_ref: observed.providerRef,
      session_id: execution.sessionId,
      state: observed.state,
    });
    outdated.push("image_superseded");
  }
  return outdated;
}

/**
 * A claimed resource cannot be rebuilt, only torn down and its session
 * handed to a new launch, so tearing it down mid-turn would leave that
 * turn unknown for an operator. Its worker is asked to take no
 * new turn instead, and it goes once the one it runs has ended. True when
 * the teardown may go ahead now: nothing is left open, or the deadline
 * passed first. Only an older contract, a moved proxy address or credential
 * port, or a retracted image sets one, the worker's own turn time, so a host
 * whose turn limit was lowered since does not cut a longer turn short; any
 * other reason waits for the turn however long it runs. The deadline counts from the first request, also when the
 * reason that sets it came later. Under those other reasons a worker with no
 * turn open whose checkpoint does not cover every turn it ran is not asked
 * at all (`replacementWaits`): asked, it would stop the background work its
 * session left running and capture once. It is replaced once it has
 * captured, or `uncoveredWaitMs` after its last turn ended.
 */
async function drained(
  ctx: PassContext,
  execution: ActiveExecution,
  observed: ExecutionObservation,
  outdated: readonly Outdated[],
): Promise<boolean> {
  const { lock, logger, store, summary } = ctx;
  const ref = refOf(execution);
  const limits = execution.resources?.workerLimits ?? observed.workerLimits;
  const urgent = outdated.some((reason) => CUT_AT_DEADLINE.has(reason));
  const drainDeadlineMs = !urgent
    ? null
    : limits == null
      ? ctx.drainDeadlineMs
      : limits.maxTurnSeconds * 1_000 + DRAIN_FINALIZE_GRACE_MS;
  lock.throwIfAborted();
  const drain = await store.requestDrain(
    ref,
    drainDeadlineMs,
    urgent ? null : uncoveredWaitMs(ctx.workerIdleSec),
  );
  // The binding moved on since the rows were read; the next pass sees
  // what the launch is now.
  if (drain === null) return false;
  if (drain.awaitsCheckpoint) {
    summary.replacementsWaiting.push(ref);
    logger.info("Claimed execution left to checkpoint before its replacement", {
      ...fieldsOf(ref),
      reasons: outdated,
      session_id: execution.sessionId,
    });
    return false;
  }
  if (!drain.busy) return true;
  const fields = {
    ...fieldsOf(ref),
    deadline_ms: drainDeadlineMs,
    // How long the old build has run on since it was first asked to go.
    draining_for_ms: drain.requestedForMs,
    reasons: outdated,
    session_id: execution.sessionId,
  };
  if (!drain.overdue) {
    summary.draining.push(ref);
    logger.info("Claimed execution draining before its replacement", fields);
    return false;
  }
  summary.drainsOverdue.push(ref);
  logger.warn(
    "Drain deadline passed with the worker still busy; replacing anyway",
    fields,
  );
  return true;
}
