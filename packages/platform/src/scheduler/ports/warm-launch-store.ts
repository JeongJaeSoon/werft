import type {
  ExecutionBackend as ExecutionBackendKind,
  WorkerRuntime,
} from "@werft-ai/contracts";
import type { ImageRuntime } from "@werft-ai/runtime-core";
import type {
  ExecutionResources,
  InstalledIsolation,
} from "./execution-backend.ts";
import type {
  ReserveLaunchInput,
  StoredLaunchIntent,
} from "./scheduler-store.ts";

/**
 * The generation a warm launch's resource is started under, and what its rows
 * hold until a session is given: a filler, not a generation. A session's
 * launches start at 1, so it never meets one of theirs.
 */
export const WARM_BOOT_GENERATION = 0;

/**
 * The generation a launch's resource is named and labelled with, and its
 * worker claims by. A warm launch takes its session's generation in the rows
 * when it is given one; the resource already up keeps this.
 */
export function bootGeneration(launch: {
  generation: number;
  warm?: boolean;
}): number {
  return launch.warm ? WARM_BOOT_GENERATION : launch.generation;
}

/**
 * A launch for a worker started ahead of any session. Until a session is
 * given it is a launch row and a resource, not an execution slot.
 */
export type ReserveWarmInput = {
  backend: ExecutionBackendKind;
  /** Already pinned by `ExecutionBackend.resolveImage`. */
  image: string;
  imageRuntime?: ImageRuntime;
  now: Date;
  resources: ExecutionResources;
  /** What a standard session with no docker runs in on this installation. */
  runtime: WorkerRuntime;
  /** Warm launches that may stand without a session; one more is refused. */
  warmSeats: number;
  /** Execution slots; a warm launch is reserved only while one is free. */
  slotLimit: number;
};

/** What a warm launch runs for as long as it lives. */
export type StoredWarmLaunch = {
  executionId: string;
  operationId: string;
  image: string;
  resources: ExecutionResources;
  runtime: WorkerRuntime;
};

/** `reserveLaunch`'s input for a worker already up; no slot limit holds it. */
export type GiveWarmInput = Omit<
  ReserveLaunchInput,
  "launchPlan" | "runtime" | "slotLimit"
> & { launchPlan: { installed: InstalledIsolation } };

/** The scheduler store's part that keeps warm launches. */
export interface WarmLaunchStore {
  /**
   * Commits a warm launch, or returns null when the warm seats are full, a
   * session in line could launch instead, or no execution slot is free.
   * Takes no execution slot.
   */
  reserveWarm(input: ReserveWarmInput): Promise<StoredWarmLaunch | null>;
  /**
   * Gives the session a warm launch that runs exactly what this input and the
   * session's plan ask for, in place of `reserveLaunch` and under its checks.
   * Null when none does, or when the session's files are on its volume alone.
   * From then on the launch holds an execution slot, whether or not one was
   * free.
   */
  giveWarm(input: GiveWarmInput): Promise<StoredLaunchIntent | null>;
  /**
   * Asks a warm launch no session was given to go. False when it has a
   * session, is not warm, or was already asked. Its rows are deleted once its
   * resource is confirmed gone (`confirmExecutionGone`).
   */
  retireWarm(executionId: string): Promise<boolean>;
}
