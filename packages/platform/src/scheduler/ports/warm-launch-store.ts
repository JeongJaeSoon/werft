import type {
  ExecutionBackend as ExecutionBackendKind,
  WorkerRuntime,
} from "@werft-ai/contracts";
import type { ImageRuntime } from "@werft-ai/runtime-core";
import type { ExecutionResources } from "./execution-backend.ts";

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

/** The scheduler store's part that keeps warm launches. */
export interface WarmLaunchStore {
  /**
   * Commits a warm launch, or returns null when the warm seats are full, a
   * session in line could launch instead, or no execution slot is free.
   * Takes no execution slot.
   */
  reserveWarm(input: ReserveWarmInput): Promise<StoredWarmLaunch | null>;
  /**
   * Asks a warm launch no session was given to go. False when it has a
   * session, is not warm, or was already asked. Its rows are deleted once its
   * resource is confirmed gone (`confirmExecutionGone`).
   */
  retireWarm(executionId: string): Promise<boolean>;
}
