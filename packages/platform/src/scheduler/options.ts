import type { ImageRuntime } from "@werft-ai/runtime-core";
import type { Setting } from "../limits/index.ts";
import type { LongWorkSettings } from "../workers/ports/worker-unit-of-work.ts";
import type { EnvironmentLane } from "./environment-pass.ts";
import type {
  ExecutionBackend,
  ExecutionRef,
  ExecutionResources,
  InstalledIsolation,
  WorkerLimits,
} from "./ports/execution-backend.ts";
import type { SchedulerStore, WorkspaceTtls } from "./ports/scheduler-store.ts";

/** A kill not observed within this is reported unknown. */
export const TERMINATE_DEADLINE_MS = 30_000;

/**
 * Whether a running turn is asked to give its slot up, never sooner than a
 * session keeps its slot (`holdSec`). How long it runs first is long work's
 * turn time.
 */
export type TurnYieldSettings = {
  enabled: boolean;
  holdSec: number;
};

/**
 * How many times one launch may be rebuilt before the scheduler gives up on
 * it. Three covers a teardown that needed a retry and a create that failed
 * once; a launch that needs more is being judged replaceable by something
 * that will judge its replacement the same way.
 */
export const DEFAULT_REPLACEMENT_LIMIT = 3;

/**
 * How long a `stopped` session keeps its workspace before GC may take it.
 * Long enough that a session stopped for the night comes back to its volume;
 * past it, a resume restores from the checkpoint instead, and a session that
 * has none had nothing a resume could have used.
 */
export const DEFAULT_STOPPED_WORKSPACE_TTL_MS = 24 * 60 * 60 * 1_000;

/**
 * How long a `paused` session with a restorable checkpoint keeps its
 * workspace, from when it paused. Its resume restores that checkpoint over
 * whatever the volume holds, so past this the volume is only disk.
 */
export const DEFAULT_PAUSED_WORKSPACE_TTL_MS = 24 * 60 * 60 * 1_000;

/**
 * How long an active session keeps its workspace once no worker serves it.
 * Past it, with a checkpoint that covers its last turn, the volume is only
 * disk: its next input restores that checkpoint on a new one.
 */
export const DEFAULT_DETACHED_WORKSPACE_TTL_MS = 24 * 60 * 60 * 1_000;

/**
 * Detached sessions one pass takes the workspace of. The first pass after an
 * upgrade meets every volume kept until then, and each removal is a call to
 * the provider inside the pass's time; the others go in later passes.
 */
export const DETACHED_RECLAIM_BATCH = 100;

/**
 * How long a claimed resource on an older isolation contract is left to
 * finish its turn before it is replaced anyway. The control host
 * derives it from the installation's turn limit; this covers callers that
 * do not.
 */
export const DEFAULT_DRAIN_DEADLINE_MS = 30 * 60_000;

/**
 * How long a launch's resource waits for a node with room while holding its
 * slot. Past it the slot goes back to the line and the session queues again
 * behind everyone already waiting; its input never fails for the wait. Room
 * may be missing for that one resource alone (its volume bound to a full
 * zone or a node that is gone) while other sessions could run.
 */
export const ROOM_WAIT_BEFORE_SLOT_RETURN_MS = 15 * 60_000;

/**
 * How many pass intervals a pass goes on reserving launches for, from its
 * first one, before it leaves the rest of the line to the next pass. While a
 * pass launches, no exited worker's slot comes back and no kill is carried
 * out, so a long line must not keep one pass at it; two intervals is what a
 * pass may take without anyone noticing it was not one.
 */
export const LAUNCH_PASS_INTERVALS = 2;

/**
 * How many starts a pass has out at the provider at once, step 1's rebuilds
 * and step 3's launches together. Not how much work is taken: the slots
 * decide that. With this many out, the next rebuild or the next session in
 * line waits until one of them has answered, so one start that hangs does
 * not hold up what comes behind it. Each start may hold a database client,
 * so the scheduler's pool grows by as many.
 */
export const LAUNCH_STARTS_AT_ONCE = 4;

/**
 * How long a warm launch that failed keeps its warm seat before another is
 * started in its place: a worker that dies at once would otherwise be started
 * again on every pass. As long as a bootstrap credential lives, which is how
 * often one that does not fail is started anew.
 */
export const WARM_RETRY_MS = 10 * 60_000;

/** Past its turn limit a draining worker still finalizes and checkpoints. */
export const DRAIN_FINALIZE_GRACE_MS = 5 * 60_000;

/**
 * How long past its idle time a worker leaves the background work its
 * session left running before it stops it: the worker's own
 * `OUTSIDE_TURN_CHECKPOINT.idleBackgroundGraceMs`.
 */
export const IDLE_BACKGROUND_WAIT_MS = 30 * 60_000;

/**
 * How long from its session's last turn end a worker whose checkpoint does
 * not cover every turn it ran is left to capture and go by itself, before a
 * replacement no security reason asks for takes it down: its idle time, the
 * time it leaves background work running, and what a drain gives to
 * finalize. By then it would have stopped that work, captured and gone, so
 * one still there keeps failing its capture. `workerIdleSec` is what this
 * pass starts workers with, not what that worker was started with: a launch
 * does not record it, so the time is off by as much as the setting moved
 * since. Without it no worker is known to be past its time.
 */
export function uncoveredWaitMs(workerIdleSec: number | null): number {
  return workerIdleSec === null
    ? Number.POSITIVE_INFINITY
    : workerIdleSec * 1_000 + IDLE_BACKGROUND_WAIT_MS + DRAIN_FINALIZE_GRACE_MS;
}

/** What a replacement drain reads of a claimed worker before it asks. */
export type ReplacementDrainFacts = {
  /** A drain was asked of it before. */
  asked: boolean;
  /** A turn is open on its session, or it is still starting up. */
  busy: boolean;
  /** Its checkpoint does not cover every turn it ran. */
  uncovered: boolean;
  /** How long since its session's last turn ended, on the storage clock. */
  idleForMs: number;
  /** See `uncoveredWaitMs`; null asks at once. */
  waitMs: number | null;
};

/**
 * Whether a replacement leaves the worker unasked this pass. A drain asked
 * of an idle worker stops its background work at once and captures once, and
 * a capture that fails leaves its session to an operator; unasked, it takes
 * the turns its session gets and goes by itself once it has captured.
 */
export function replacementWaits(facts: ReplacementDrainFacts): boolean {
  return (
    facts.waitMs !== null &&
    !facts.asked &&
    !facts.busy &&
    facts.uncovered &&
    facts.idleForMs < facts.waitMs
  );
}

/**
 * How long a kill may stay `stopping` after its first stop went out: the
 * backend's stop grace plus one request. A stop the daemon took has ended in
 * a SIGKILL by then, so one still standing was never delivered. The control
 * host derives it from the backend's own timeouts; this is their default.
 */
export const DEFAULT_STOP_DEADLINE_MS = 120_000 + 30_000;

/**
 * Failed attempts before a launch is given up on. With the backoff
 * below, four retries wait 30s, 1m, 2m and 4m: a daemon restart or a slow
 * image pull gets through, while an image that does not exist hands its slot
 * back in under ten minutes instead of holding it for good.
 */
export const DEFAULT_LAUNCH_FAILURE_LIMIT = 5;
export const DEFAULT_LAUNCH_RETRY_BASE_MS = 30_000;
export const DEFAULT_LAUNCH_RETRY_CAP_MS = 10 * 60_000;

/** The wait after the `failures`-th failure: doubling from `baseMs`, capped. */
export function launchRetryDelayMs(
  failures: number,
  baseMs: number = DEFAULT_LAUNCH_RETRY_BASE_MS,
  capMs: number = DEFAULT_LAUNCH_RETRY_CAP_MS,
): number {
  const exponent = Math.max(0, failures - 1);
  // 2^31 already dwarfs any cap; bounding the exponent keeps it finite.
  return Math.min(capMs, baseMs * 2 ** Math.min(exponent, 31));
}

export type SchedulerLogger = {
  error(message: string, fields?: Readonly<Record<string, unknown>>): void;
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

/**
 * What the egress proxy did to a worker's claim, read from the worker's log
 * tail. `not_allowlisted`: the proxy's allowlist did not name the gateway,
 * `said` being what the worker printed for it. `unconfirmed`: a 403 that
 * was not the gateway's, but not the allowlist's either.
 */
export type ProxyRefusal =
  | {
      kind: "not_allowlisted";
      said: "HTTP 403" | "destination is not allowlisted";
    }
  | { kind: "unconfirmed" };

/** The proxy refusal's line with nothing about any one deployment. */
export function proxyRefusalText(refusal: ProxyRefusal): string {
  return refusal.kind === "unconfirmed"
    ? "the worker's bootstrap-claim was answered with HTTP 403 before it reached the gateway; if the egress proxy refused it, its Egress denied log line has the reason."
    : `the egress proxy refused the worker's bootstrap-claim (${refusal.said}): its WORKER_GATEWAY_URL must name the same host and port as the scheduler's.`;
}

export type SchedulerOptions = {
  backend: ExecutionBackend;
  /** See `DEFAULT_DRAIN_DEADLINE_MS`. */
  drainDeadlineMs?: number;
  /** The configured reference; each new launch is pinned to what it names. */
  image: string;
  /**
   * What `image` runs, from its build. Without it every launch takes `image`
   * as before; with it each launch takes the image its checkpoint matches
   * (`selectWorkerImage`), and one no image matches is stopped.
   */
  imageRuntime?: ImageRuntime;
  /**
   * The worker runtimes this installation has. Required, so a caller that
   * leaves it out fails to compile instead of launching every worker in the
   * standard one: each launch takes the runtime its session's plan names.
   */
  installedIsolation: InstalledIsolation;
  /** Older images after `image`, newest first, for sessions sealed on them. */
  olderImages?: readonly { image: string; runtime: ImageRuntime }[];
  /**
   * Listed images no session launches on, newest first: a session only they
   * restore is stopped as `runtime_retired`. When every image is retracted
   * `image` is one of them, and nothing launches.
   */
  retractedImages?: readonly { image: string; runtime: ImageRuntime }[];
  /**
   * The engine a session's runtime kind runs on (the codec descriptor's
   * `checkpointEngine`). With it each session launches on an image of its
   * own engine only; without it any listed image is a candidate.
   */
  engineOfKind?: (kind: string) => string | undefined;
  /** Repositories prepared in a slot no session needs. Left out, none is. */
  environments?: EnvironmentLane;
  /** Failed attempts per launch before it is given up on; see the default. */
  launchFailureLimit?: number;
  /** First backoff after a failed attempt; doubles per failure up to the cap. */
  launchRetryBaseMs?: number;
  launchRetryCapMs?: number;
  logger: SchedulerLogger;
  now?: () => Date;
  /**
   * The interval the caller runs passes at. With it, a pass that has been
   * reserving launches for `LAUNCH_PASS_INTERVALS` of it reserves no more and
   * says `moreToLaunch`; the caller then runs the next pass at once, which
   * reclaims and kills before it goes on down the line. Left out, a pass
   * launches until the line or the free slots run out.
   */
  passIntervalMs?: number;
  /**
   * The line the operator reads when the egress proxy turned a worker's claim
   * away; the composition root adds where its deployment documents the fix.
   * Left out, `proxyRefusalText`.
   */
  proxyRefusalNotice?: (refusal: ProxyRefusal) => string;
  /** Replacements per launch before it is closed instead; see the default. */
  replacementLimit?: number;
  resources: ExecutionResources;
  /**
   * The worker limits a launch reserved now is pinned to, read once per
   * pass; left out, `resources.workerLimits` is that value. While a read
   * fails nothing without limits of its own is built, and nothing running
   * is judged against them: what runs keeps the limits it was started with.
   */
  workerLimits?: Setting<WorkerLimits>;
  /**
   * How long a worker built this pass waits for input before it ends, read
   * once per pass and not stored with the launch: a running worker keeps
   * the value it was started with. Left out, the worker keeps its own
   * default. While a read fails nothing is built, rebuilds included.
   */
  workerIdleSec?: Setting<number>;
  slotLimit: number;
  /**
   * How many workers a pass keeps started ahead of any session, beside the
   * slots, read once per pass; left out, none. A backend without `ensureWarm`
   * keeps none. While a read fails none is started and none taken down for
   * being one too many.
   */
  warmSeats?: Setting<number>;
  /**
   * The percent of the slots from which an owner runs many (`ownerThreshold`),
   * read once per pass; left
   * out, `SEAT_RULES.ownerSharePercent`. While a read fails nothing is
   * launched.
   */
  ownerSharePercent?: Setting<number>;
  /**
   * What makes work long, read once per pass;
   * left out, `SEAT_RULES`'s. While a read fails nothing is launched.
   */
  longWork?: Setting<LongWorkSettings>;
  /**
   * Whether a turn that ran long is asked to give its slot to another
   * owner's waiting session; read once per
   * pass; left out, `SEAT_RULES`'s. While a read fails no turn is asked and
   * none asked is let off; launches go on.
   */
  turnYield?: Setting<TurnYieldSettings>;
  /**
   * How long stopped, paused and detached sessions keep their workspaces,
   * read once per reclaim; left out, the defaults
   * (`DEFAULT_STOPPED_WORKSPACE_TTL_MS`, `DEFAULT_PAUSED_WORKSPACE_TTL_MS`,
   * `DEFAULT_DETACHED_WORKSPACE_TTL_MS`). While a read fails none of their
   * workspaces is reclaimed.
   */
  workspaceTtls?: Setting<WorkspaceTtls>;
  /**
   * How old a listed workspace must be before a reclaim judges it, in
   * seconds: a launch makes its workspace before its worker, and a younger
   * one may be such a launch's. Left out, `DEFAULT_WORKSPACE_GC_MIN_AGE_SEC`.
   */
  workspaceGcMinAgeSec?: number;
  /**
   * The longer age an installation once set, in seconds, for the workspaces
   * not known to be made under the fixed one (`ManagedWorkspace.ageFixed`),
   * read once per reclaim; null where none was set. While a read fails no
   * listed workspace is reclaimed.
   */
  workspaceGcSetAgeSec?: Setting<number | null>;
  /**
   * Shutdown: the pass stops where it would stop on losing its lock, so
   * nothing is reserved or launched after it and the next pass re-observes
   * whatever was in flight.
   */
  stop?: AbortSignal;
  /** See `DEFAULT_STOP_DEADLINE_MS`. */
  stopDeadlineMs?: number;
  store: SchedulerStore;
};

export type ReclaimOptions = Pick<
  SchedulerOptions,
  | "backend"
  | "logger"
  | "store"
  | "workspaceTtls"
  | "workspaceGcMinAgeSec"
  | "workspaceGcSetAgeSec"
>;

/**
 * `launched` is in line order, and so are the `failedLaunches` step 3 adds,
 * after step 1's. What the starts add to the other lists (rebuilds, kills,
 * room waits, give-ups) and step 1's failures are in the order they ended.
 */
export type SchedulerRunSummary = {
  /** true when another pass held the lock and this one did nothing. */
  skipped: boolean;
  activeAfter: number;
  activeBefore: number;
  /** Executions whose row lists them as live but the provider had lost. */
  failedLaunches: ExecutionRef[];
  /**
   * Claimed resources on an older isolation contract left running this pass
   * because their turn has not ended. Their worker is handed no
   * new turn; each is replaced once its turn ends or the deadline passes.
   */
  draining: ExecutionRef[];
  /**
   * Claimed resources replaced this pass with their turn still open: the
   * drain deadline passed first. Each is also in `replaced`.
   */
  drainsOverdue: ExecutionRef[];
  /**
   * Claimed resources left running this pass with no drain asked: no turn
   * is open, their checkpoint does not cover every turn they ran, and no
   * security reason replaces them. Each takes the turns its session gets and
   * is replaced once it has captured or `uncoveredWaitMs` has passed.
   */
  replacementsWaiting: ExecutionRef[];
  /**
   * true when the configured image could not be pinned, so no session was
   * admitted this pass. A fault: sessions wait on it until someone looks.
   */
  imageUnresolved: boolean;
  /**
   * Pinned images left out this pass because a worker on them claimed under
   * another combination than configured. A fault, like `imageUnresolved`.
   */
  imagesRefused: string[];
  /** Sessions stopped before launch: no configured image matches their checkpoint. */
  heldIncompatible: string[];
  /** Sessions stopped before launch: only a retracted image restores their checkpoint. */
  heldRetired: string[];
  /** Sessions passed over: no listed image runs their engine. */
  waitingForEngine: string[];
  launched: ExecutionRef[];
  /** Launches a session took over from a worker started ahead of it. */
  warmGiven: ExecutionRef[];
  /** Workers started ahead of any session. */
  warmStarted: ExecutionRef[];
  /**
   * Workers started ahead whose start failed or that exited with no session.
   * Not a fault of the pass: each session still launches on its own.
   */
  warmFailed: ExecutionRef[];
  /** Workers started ahead asked to go with no session given. */
  warmRetired: ExecutionRef[];
  /**
   * true when the pass stopped launching at its time (`passIntervalMs`) with
   * slots still free and sessions still in line. Not a fault and not in the
   * exit code: the next pass, run at once, goes on with them.
   */
  moreToLaunch: boolean;
  /**
   * Launches left alone this pass because their last failed attempt still
   * holds the next one back. Each keeps its slot while it waits; the exit
   * code carries them, since a launch that is failing is work undone.
   */
  launchesBackingOff: ExecutionRef[];
  /**
   * Launches given up on this pass after failing as many times as the limit
   * allows: their queued input failed with `LAUNCH_FAILED` and their kill
   * was written. The slot comes back once the kill is confirmed.
   */
  launchesQuarantined: ExecutionRef[];
  /**
   * Unclaimed launches whose resource waits for room the provider does not
   * have (`ExecutionObservation.unschedulable`). Each keeps its slot.
   */
  waitingForCapacity: ExecutionRef[];
  /**
   * Launches whose resource waited `ROOM_WAIT_BEFORE_SLOT_RETURN_MS` for a
   * node with room: their kill was written and their slot goes back once it
   * is confirmed. Their queued input stays queued and their sessions queue
   * again from then.
   */
  slotsReturnedForRoom: ExecutionRef[];
  /**
   * Idle workers asked to go this pass so a launch waiting for room gets
   * theirs, or a session waiting for a slot gets one. Each stops at its next
   * poll; its session waits for its next input, as after an idle timeout.
   */
  idleWorkersStopped: ExecutionRef[];
  /**
   * Turns waiting on a person whose park time this pass brought to now, so
   * a session waiting for a slot gets theirs. Each parks at the next pass
   * over due requests and goes on once it is answered.
   */
  parksHastened: ExecutionRef[];
  /**
   * Idle workers asked this pass to stop the background work their session
   * left running, so a session a person waits on gets their slot. Each
   * stops it at its next poll and goes once it has captured; one whose
   * capture fails stays, and its session goes on there.
   */
  seatHandoversAsked: ExecutionRef[];
  /** Workers asked on an earlier pass, not told yet, and let off on this one. */
  seatHandoversWithdrawn: ExecutionRef[];
  /**
   * Running turns asked this pass to stop before their next tool, so a
   * session of another owner gets their slot. Each goes on by itself in a
   * turn of its own.
   */
  yieldsRequested: ExecutionRef[];
  /** Turns asked on an earlier pass and let off on this one. */
  yieldsWithdrawn: ExecutionRef[];
  /**
   * Launches the provider had no room to build this pass
   * (`ExecutionRoomError`): nothing was built, nothing counted, the slot is
   * held, and the next pass tries again.
   */
  waitingForRoom: ExecutionRef[];
  /**
   * Unclaimed launches whose resource was to be built again on a retracted
   * image: given back instead, so their sessions choose an image afresh.
   */
  launchesRetracted: ExecutionRef[];
  /**
   * Unclaimed launches whose session's engine no configured image runs any
   * more: given back unbuilt, so their sessions wait for an image of it.
   */
  launchesEngineDropped: ExecutionRef[];
  /**
   * Unclaimed launches reserved with worker limits the scheduler no longer
   * runs: given back unbuilt, so the next reservation takes the current ones.
   */
  launchesLimitsChanged: ExecutionRef[];
  /**
   * Unclaimed launches whose session was marked for a takeover since: given
   * back unbuilt and uncounted, so their sessions wait for it without a slot.
   */
  launchesAwaitingTakeover: ExecutionRef[];
  orphansTerminated: ExecutionRef[];
  /** Orphans the provider would not terminate; each still holds a slot. */
  orphansUnresolved: ExecutionRef[];
  /**
   * Orphans asked to stop and still winding down. Not a failure, but each
   * still holds a slot until a later pass finds it gone.
   */
  orphansStopping: ExecutionRef[];
  /** Exited resources whose reclaim failed; each row stays `terminating`. */
  reclaimFailed: ExecutionRef[];
  /** Rows whose reconcile threw; they stay live and are retried next pass. */
  reconcileFailed: ExecutionRef[];
  /** Intents re-ensured after the resource was missing or not yet observed. */
  reensured: ExecutionRef[];
  /** Resources torn down and built again; see `ReplaceReason` for why. */
  replaced: ExecutionRef[];
  /**
   * Launches that have been rebuilt as many times as the limit allows and
   * would need it again. Each is left exactly as it is — its slot, its
   * resource — and reported every pass until someone looks: something keeps
   * rejecting what the scheduler builds, and building it once more is not
   * the answer.
   */
  replacementsExhausted: ExecutionRef[];
  slotLimit: number;
  terminatedObserved: ExecutionRef[];
  /** Kill intents carried out this pass; each is also in terminatedObserved. */
  killed: ExecutionRef[];
  /** Kill intents the provider did not carry out; each row keeps its slot. */
  killFailed: ExecutionRef[];
  /**
   * Kill intents whose resource was asked to stop and is still draining its
   * turn. Not a failure: each keeps its slot, and a later pass confirms it
   * gone without having waited on it.
   */
  killsStopping: ExecutionRef[];
  /**
   * Isolation resources (worker networks) the backend could neither remove
   * nor repair. A fault: each one is either a leaked address pool or a
   * worker cut off from its egress, so the exit code carries it.
   */
  networksFailed: string[];
  /** Worker networks whose execution was gone, removed by this pass. */
  networksReclaimed: string[];
  /** Worker networks that had lost their egress proxy and were given it back. */
  networksRepaired: string[];
  /** true when the backend could not even list its worker networks. */
  networkScanFailed: boolean;
  /**
   * true when this pass skipped a step, the launches or the reclaim of
   * listed workspaces, because an installation setting it needs could not
   * be read. The rest of the pass still ran; the exit code carries it as a
   * failure.
   */
  settingsUnread: boolean;
  /** Sessions this pass wrote a new launch plan for. */
  launchPlansWritten: string[];
  /** Of those, the sessions the plan holds: the installation lacks their runtime. */
  launchPlansHeld: string[];
  /**
   * true when planning threw, or a session's plan could not be written. The
   * launches went on with the plans already written; the exit code carries
   * it as a failure.
   */
  planFailed: boolean;
  /** Terminate receipts flipped to unknown because the kill took too long. */
  terminationsOverdue: number;
  /**
   * true when GC could not even draw up its candidate list — listing the
   * workspaces or asking the store which sessions are retained threw. Nothing
   * was removed, and unlike the outcomes below this is a fault, not a
   * judgement, so the exit code carries it.
   */
  workspaceScanFailed: boolean;
  /**
   * Workspaces the backend listed, every one of them, young or not. The
   * sessions of the old enough ones go to the store in one query.
   */
  workspacesScanned: number;
  /** Workspaces whose removal threw; neither reclaimed nor deliberately kept. */
  workspacesFailed: string[];
  /** Workspaces of finished sessions, reclaimed by this pass. */
  workspacesReclaimed: string[];
  /**
   * Workspaces GC decided to reclaim and deliberately left alone: still
   * mounted, or no longer this installation's. Not part of the exit code — a
   * volume mounted by a container that is still shutting down is the normal
   * state during a teardown, and the next pass takes it.
   */
  workspacesUnresolved: string[];
};
