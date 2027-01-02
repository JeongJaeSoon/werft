import { lstat, mkdir } from "node:fs/promises";
import { WORKER_EXIT_LEASE_LOST } from "@werft-ai/contracts";
import { imageVersion, startProcess } from "@werft-ai/observability";

import { createWorkerHost } from "./composition.ts";
import { type WorkerEnvironment, workerConfigFromEnv } from "./config.ts";
import { createConsoleLogger, WORKER_SERVICE } from "./console-logger.ts";
import { podTokenAt } from "./launch-proof.ts";
import { denySameUserInspection } from "./process-hardening.ts";
import { prepareRepository } from "./repository-preparation.ts";
import { SecretScrubber, scrubbingLogger } from "./secret-scrubber.ts";
import { createWorkerLogLines } from "./telemetry/log-lines.ts";
import type { WorkerHost, WorkerRunSummary } from "./worker-host.ts";
import type { WorkspaceLimitEvidence } from "./workspace-limit-mode.ts";
import { WorkspaceObserver } from "./workspace-observer.ts";

const DRAIN_SIGNALS = ["SIGTERM", "SIGINT"] as const;

/**
 * EXECUTION_WORKSPACE_QUOTA=off leaves no kernel quota, so the measurement is
 * what holds the limit: it stops the turn whatever the console's
 * WORKSPACE_ENFORCE says, and measures at most once a minute.
 */
export function measuredOnlyLimits(evidence: WorkspaceLimitEvidence): {
  observer: { minimumIntervalMs?: number };
  host: { enforce?: "fail" };
} {
  if (evidence.localQuota !== "off") return { observer: {}, host: {} };
  return { observer: { minimumIntervalMs: 60_000 }, host: { enforce: "fail" } };
}

/**
 * The worker process. It owns one session for as long as its lease holds, and
 * a signal here means "wind down", not "die": the drain the host runs is what
 * turns a container stop into a released session rather than an expired lease.
 */
export async function main(
  environment: NodeJS.ProcessEnv & WorkerEnvironment = process.env,
  onHost?: (host: WorkerHost) => void,
): Promise<WorkerRunSummary> {
  const config = workerConfigFromEnv(environment);
  await verifyWorkspace(config.runtime.cwd);
  const logLines = createWorkerLogLines();
  const logger = createConsoleLogger({
    level: environment.LOG_LEVEL,
    service: WORKER_SERVICE,
    version: imageVersion(environment),
    forward: logLines.forward,
  });
  const measured = measuredOnlyLimits(config.workspace.evidence);
  const observer = new WorkspaceObserver(
    {
      root: config.workspace.mountDir,
      evidence: config.workspace.evidence,
      ...measured.observer,
    },
    logger,
  );
  observer.start();
  const host = createWorkerHost(config, {
    logger,
    logLines: logLines.lines,
    workspaceQuota: {
      observer,
      limits: config.workspace.quota,
      ...measured.host,
    },
  });
  onHost?.(host);
  const release = drainOnSignals(host);
  try {
    return await host.runLoop();
  } finally {
    release();
    observer.stop();
  }
}

/** Hands each drain signal to the host until the returned function is called. */
export function drainOnSignals(host: Pick<WorkerHost, "drain">): () => void {
  const handlers = DRAIN_SIGNALS.map((signal) => {
    const handler = () => host.drain(`received ${signal}`);
    process.on(signal, handler);
    return { signal, handler } as const;
  });
  return () => {
    for (const { signal, handler } of handlers) {
      process.off(signal, handler);
    }
  };
}

/**
 * Checked before the session is claimed, because everything after the claim
 * costs somebody a turn. The root is the backend's mount point, so a missing
 * one means the two disagree about where the workspace is. What goes in it
 * is decided after the claim, from its workspace descriptor (`workspace.ts`).
 */
export async function verifyWorkspace(directory: string): Promise<void> {
  // The Kubernetes backend mounts the volume one level up: a fresh volume's
  // own root belongs to root, and git refuses a repository whose top
  // directory another user owns. Only the leaf is made, so a missing mount
  // still fails here.
  await mkdir(directory).catch(() => undefined);
  // lstat: a link the last engine left there would move the checkout off
  // the volume.
  const found = await lstat(directory).catch(() => null);
  if (found?.isDirectory() !== true) {
    throw new Error(
      `Workspace directory ${directory} does not exist; set WORKER_WORKSPACE_DIR to the path the execution backend mounts`,
    );
  }
}

/** Non-zero only when the session was left in a state somebody has to resolve. */
export function exitCodeFor(summary: WorkerRunSummary): number {
  if (summary.outcome === "lease_lost") return WORKER_EXIT_LEASE_LOST;
  return summary.outcome === "failed" ? 1 : 0;
}

/**
 * Writes the worker's last line, with nothing in it of what the process was
 * started with or, once it has a session, of what that session holds.
 */
export function uncaughtLog(
  environment: NodeJS.ProcessEnv,
  host: () => Pick<WorkerHost, "secrets"> | undefined,
  podTokenPath?: string,
): NonNullable<Parameters<typeof startProcess>[1]> {
  const atStart = new SecretScrubber(
    [environment.WORKER_BOOTSTRAP_NONCE],
    podTokenAt(podTokenPath),
  );
  const logger = scrubbingLogger(
    createConsoleLogger({
      level: environment.LOG_LEVEL,
      service: WORKER_SERVICE,
      version: imageVersion(environment),
      write: (line) => console.error(line),
    }),
    () => host()?.secrets ?? atStart,
  );
  return (message, { event, error }) => logger.error(event, { message, error });
}

if (import.meta.main) {
  // First: before the launch environment is read and long before anything
  // that could read this process back is started.
  denySameUserInspection();
  const environment: NodeJS.ProcessEnv & WorkerEnvironment = process.env;
  if (environment.WORKER_ENVIRONMENT_BUILD === "true") {
    // Nothing of it is kept half done, so a stop has nothing to wait for.
    for (const signal of DRAIN_SIGNALS) {
      process.once(signal, () => process.exit(1));
    }
    startProcess(
      { service: WORKER_SERVICE },
      uncaughtLog(environment, () => undefined),
    );
    const logger = createConsoleLogger({
      level: environment.LOG_LEVEL,
      service: WORKER_SERVICE,
      version: imageVersion(environment),
    });
    await prepareRepository(workerConfigFromEnv(environment), logger);
    process.exit(0);
  }
  let host: WorkerHost | undefined;
  startProcess(
    { service: WORKER_SERVICE },
    uncaughtLog(process.env, () => host),
  );
  // Exits rather than waiting for the event loop to drain: a request the
  // shutdown stopped waiting for inside the stop grace would otherwise keep
  // the process alive for its full timeout, into the launcher's SIGKILL.
  process.exit(
    exitCodeFor(
      await main(process.env, (made) => {
        host = made;
      }),
    ),
  );
}
