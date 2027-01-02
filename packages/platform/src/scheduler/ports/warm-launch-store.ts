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
 * The warm seats a setting or a store said, as a count of seats: none for a
 * value that is not a finite number of zero or more, and whole seats only.
 * The side that starts and gives them and the side that asks for handovers
 * both count by it: a NaN or negative count would leave the seats on their
 * way back uncounted and ask workers anyway, and an infinite one would seat
 * every person and ask none.
 */
export function warmSeats(count: number | undefined): number {
  return count !== undefined && Number.isFinite(count) && count > 0
    ? Math.floor(count)
    : 0;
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

/** A warm launch no session was given, as a pass judges whether it stays. */
export type StandingWarmLaunch = StoredWarmLaunch & {
  /** It was asked to go (`retireWarm`), and its resource is not confirmed gone. */
  asked: boolean;
  /** Its worker can still claim: it holds a credential whose time is not up. */
  claimable: boolean;
  /**
   * Its worker failed to start or exited, and it keeps its warm seat until
   * then so none is started in its place; `over` once that time has passed.
   */
  failed: "waiting" | "over" | null;
  /** The provider had no room for it when a pass last looked. */
  waitsForRoom: boolean;
};

/** `reserveLaunch`'s input for a worker already up; no slot limit holds it. */
export type GiveWarmInput = Omit<
  ReserveLaunchInput,
  "launchPlan" | "runtime" | "slotLimit" | "takesHandedOver"
> & {
  launchPlan: { installed: InstalledIsolation };
  /**
   * Also to a session that could go on from its own volume as that is, and
   * then restores its checkpoint instead, without what that leaves out.
   */
  leaveVolume?: boolean;
};

/** The scheduler store's part that keeps warm launches. */
export interface WarmLaunchStore {
  /**
   * Commits a warm launch, or returns null when the warm seats are full or no
   * execution slot is free. Takes no execution slot. A pass asks only once it
   * read the line to its end: what could launch in the free slot has.
   */
  reserveWarm(input: ReserveWarmInput): Promise<StoredWarmLaunch | null>;
  /** The warm launches of `backend` no session was given, oldest first. */
  standingWarm(backend: ExecutionBackendKind): Promise<StandingWarmLaunch[]>;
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
