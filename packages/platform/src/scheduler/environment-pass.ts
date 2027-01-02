import {
  type EnvironmentBuildStore,
  environmentDue,
  type RunningEnvironment,
  secretsNamedIn,
} from "../environments/index.ts";
import { launchImagesOf } from "./launch.ts";
import { fieldsOf, type PassContext } from "./pass-context.ts";
import type { ExecutionRef } from "./ports/execution-backend.ts";
import {
  ExecutionRoomError,
  launchSpecFingerprint,
} from "./ports/execution-backend.ts";

/** One still at its commands after this long is taken for one that hangs. */
export const ENVIRONMENT_BUILD_LIMIT_MS = 30 * 60_000;
/**
 * The egress proxies answer within a report or two, once they downloaded
 * again what is compared, or one of them is gone.
 */
export const ENVIRONMENT_WITNESS_LIMIT_MS = 4 * 60_000;

export type EnvironmentLane = {
  store: EnvironmentBuildStore;
  /** What the package rules let through, which a preparation is made under. */
  minReleaseAgeDays(): Promise<number>;
};

/** Each has a container of its own, which is never built a second time. */
export const environmentRefOf = ({ id }: { id: string }): ExecutionRef => ({
  executionId: id,
  generation: 1,
});

/**
 * Before the line is filled, so a session never waits for a preparation: ends
 * the one that stands once it is over, hangs or is in a session's way, and
 * takes its container down. True while it stands.
 */
export async function tendEnvironment(
  ctx: PassContext,
  lane: EnvironmentLane,
  build: RunningEnvironment,
): Promise<boolean> {
  const { backend, lock, logger } = ctx;
  const ended = build.state === "running" ? await endOf(ctx, build) : null;
  lock.throwIfAborted();
  if (ended !== null) {
    logger.info("Repository preparation ended", {
      ...fieldsOf(environmentRefOf(build)),
      reason: ended.why,
      state: ended.state,
    });
    await lane.store.end(build.id, ended.state);
  } else if (build.state === "running" && build.reportedAt === null) {
    return true;
  }
  const { outcome } = await backend.terminate(environmentRefOf(build), {
    waitForExit: false,
  });
  if (outcome === "stopping") return true;
  const volumes = (await backend.listWorkspaces?.()) ?? [];
  for (const { id, sessionId } of volumes) {
    if (sessionId !== build.id) continue;
    await backend.removeWorkspace?.(id, { sessionId });
  }
  // The egress proxies have yet to say what it was refused.
  if (build.state === "running" && ended === null) return true;
  lock.throwIfAborted();
  await lane.store.released(build.id);
  return false;
}

type End = { state: "stopped" | "failed"; why: string };

/** Why one that still runs is to end now; null while it goes on. */
async function endOf(
  ctx: PassContext,
  build: RunningEnvironment,
): Promise<End | null> {
  const { backend, now } = ctx;
  const since = (at: Date) => now().getTime() - at.getTime();
  if (build.reportedAt !== null) {
    return since(build.reportedAt) < ENVIRONMENT_WITNESS_LIMIT_MS
      ? null
      : { state: "stopped", why: "an egress proxy did not answer for it" };
  }
  if (await roomIsNeeded(ctx)) {
    return { state: "stopped", why: "a session needs its room" };
  }
  const seen = await backend.inspect(environmentRefOf(build));
  // Before its repository came down nothing was learned of the repository.
  const broke = build.fetched ? "failed" : "stopped";
  if (!seen.found) return { state: "stopped", why: "its worker is gone" };
  if (seen.stale) return { state: "stopped", why: "the settings changed" };
  if (seen.unschedulable !== undefined) {
    return { state: "stopped", why: "no node has room" };
  }
  if (seen.state === "terminated") {
    // 1 is the worker's own: it could not ask, or say, what it had to.
    return {
      state: seen.exitCode === 1 ? "stopped" : broke,
      why: seen.terminationReason ?? "its worker exited",
    };
  }
  return since(build.startedAt) < ENVIRONMENT_BUILD_LIMIT_MS
    ? null
    : { state: broke, why: "it ran too long" };
}

/** Whether the sessions that run and wait leave no slot for a preparation. */
async function roomIsNeeded({
  options: { slotLimit },
  store,
  summary,
}: PassContext): Promise<boolean> {
  if (summary.waitingForCapacity.length > 0) return true;
  const { activeExecutionCount, waiting } = await store.inspectDemand({
    limit: slotLimit,
  });
  return activeExecutionCount + waiting.length >= slotLimit;
}

/** After the line is filled: prepares one repository in a slot left over. */
export async function startEnvironment(
  ctx: PassContext,
  lane: EnvironmentLane,
): Promise<void> {
  const { backend, lock, logger, now, options, summary } = ctx;
  if (summary.moreToLaunch || (await roomIsNeeded(ctx))) return;
  const available = await launchImagesOf(ctx);
  if ("unresolved" in available) return;
  const [current] = available.pinned;
  if (current === undefined || available.refused.includes(current)) return;
  const { image } = current;
  const due = (
    await lane.store.candidates({
      image,
      minReleaseAgeDays: await lane.minReleaseAgeDays(),
    })
  )
    .filter(
      (one) =>
        environmentDue(now(), {
          ...one,
          stoppedInARow: one.latest?.stops ?? 0,
        }) && secretsNamedIn(one.plan, one.secretNames).length === 0,
    )
    // What somebody asked for first, then whoever has waited longest.
    .sort(
      (a, b) =>
        Number(b.askedAt !== null) - Number(a.askedAt !== null) ||
        a.wantedAt.getTime() - b.wantedAt.getTime(),
    );
  const [next] = due;
  if (next === undefined) return;
  lock.throwIfAborted();
  const build = await lane.store.start(next, {
    image,
    stops: next.latest?.state === "stopped" ? next.latest.stops : 0,
  });
  if (build === null) return;
  const resources =
    ctx.workerLimits === null
      ? options.resources
      : { ...options.resources, workerLimits: ctx.workerLimits };
  const runtime = options.installedIsolation.standard ? "standard" : "default";
  const ref = environmentRefOf(build);
  try {
    await backend.ensureExecution({
      ...ref,
      // Asked only of a resource found standing, which none of its is.
      bootstrapCredentialState: async () => ({
        claimed: false,
        fingerprint: null,
      }),
      environment: true,
      forPerson: false,
      image,
      issueBootstrapNonce: () => lane.store.issueNonce(build.id),
      launchSpec: launchSpecFingerprint(image, resources, runtime),
      operationId: build.operationId,
      resources,
      runtime,
      sessionId: build.id,
      warm: true,
    });
  } catch (error) {
    lock.throwIfAborted();
    const log = error instanceof ExecutionRoomError ? logger.info : logger.warn;
    log.call(logger, "Repository preparation not started", {
      ...fieldsOf(ref),
      error,
    });
    // Whatever was built of it goes with the next pass.
    await lane.store.end(build.id, "stopped");
    return;
  }
  logger.info("Repository preparation started", {
    ...fieldsOf(ref),
    repository_id: next.repositoryId,
  });
}
