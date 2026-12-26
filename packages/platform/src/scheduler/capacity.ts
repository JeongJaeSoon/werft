import { ROOM_WAIT_BEFORE_SLOT_RETURN_MS } from "./options.ts";
import { fieldsOf, type PassWith, refOf } from "./pass-context.ts";
import type {
  ExecutionObservation,
  ExecutionRoomError,
} from "./ports/execution-backend.ts";
import type {
  ActiveExecution,
  IdleWorkers,
  PersonWaits,
} from "./ports/scheduler-store.ts";
import { giveWarmRoom } from "./warm-pass.ts";

type CapacityPass = PassWith<
  | "clearCapacityWait"
  | "confirmExecutionGone"
  | "hastenPark"
  | "idleWorkers"
  | "recordCapacityWait"
  | "recordRoomWait"
  | "requestIdleStop"
  | "retireWarm"
  | "returnSlotAfterRoomWait"
  | "standingWarm"
>;

/**
 * The provider's reason an unclaimed launch's resource has no room, or
 * undefined when it is not waiting for room.
 */
export function capacityShortageOf(
  execution: ActiveExecution,
  observed: ExecutionObservation,
): { message: string } | undefined {
  if (execution.claimed || !observed.found || observed.state !== "pending") {
    return undefined;
  }
  return observed.unschedulable;
}

/**
 * The last pass had no room to build the launch (`waitForRoom` left it
 * pending with nothing built) and nothing has been built since: its wait
 * goes on, and the ensure this pass makes decides whether it ends.
 */
export function stillWithoutRoom(
  execution: ActiveExecution,
  observed: ExecutionObservation,
): boolean {
  return (
    !observed.found &&
    !execution.claimed &&
    execution.observedState === "pending" &&
    execution.providerRef === null
  );
}

/**
 * The resource waits for room: the wait is recorded and logged and room is
 * asked for. Never replaced meanwhile: a rebuilt resource waits for the same
 * room. Its input is never failed for the wait, but past
 * `ROOM_WAIT_BEFORE_SLOT_RETURN_MS` its slot goes back to the line: room
 * may be missing for this resource alone, and another session could run in
 * the slot. Once given back it asks nothing more of idle workers, and
 * neither does the session's next launch while it waits for room, if it
 * took its slot within that time again.
 */
export async function waitForCapacity(
  ctx: CapacityPass,
  execution: ActiveExecution,
  message: string,
): Promise<void> {
  const { lock, logger, store, summary } = ctx;
  const ref = refOf(execution);
  lock.throwIfAborted();
  const wait = await store.recordCapacityWait(ref, message);
  // A worker bound, or the launch moved on, since the rows were read.
  if (wait === null) return;
  const fields = {
    ...fieldsOf(ref),
    unschedulable_reason: message,
    session_id: execution.sessionId,
    waiting_since: wait.since.toISOString(),
    waited_ms: wait.waitedMs,
  };
  if (wait.began) {
    logger.warn("Execution waiting for capacity; no node has room", fields);
  } else if (wait.previousMessage !== message) {
    logger.warn("Execution still waiting for capacity", fields);
  }
  if (wait.waitedMs >= ROOM_WAIT_BEFORE_SLOT_RETURN_MS) {
    lock.throwIfAborted();
    if (
      await store.returnSlotAfterRoomWait(ref, ROOM_WAIT_BEFORE_SLOT_RETURN_MS)
    ) {
      summary.slotsReturnedForRoom.push(ref);
      logger.warn(
        "Execution waited long for a node with room; its slot goes back to the line",
        { ...fields, slot_return_after_ms: ROOM_WAIT_BEFORE_SLOT_RETURN_MS },
      );
    }
    return;
  }
  summary.waitingForCapacity.push(ref);
  // Its last launch already waited out its time for room. Room missing for
  // it alone never comes from stopping someone's idle worker; room short for
  // everyone comes anyway, as idle workers end on their own idle time.
  if (execution.afterRoomReturn) return;
  await makeRoom(ctx, execution);
}

/** The wait ended: the resource has room now, or is no longer pending. */
export async function capacityFound(
  ctx: CapacityPass,
  execution: ActiveExecution,
  observed: ExecutionObservation,
): Promise<void> {
  const ref = refOf(execution);
  ctx.lock.throwIfAborted();
  const waitedMs = await ctx.store.clearCapacityWait(ref);
  if (waitedMs === null) return;
  ctx.logger.info("Execution waited for capacity and found it", {
    ...fieldsOf(ref),
    found: observed.found,
    session_id: execution.sessionId,
    state: observed.state,
    waited_ms: waitedMs,
  });
}

/** What one pass reads of a full slot limit. */
export type SlotPressure = {
  slotLimit: number;
  /** Slots still free once this pass has launched what it could. */
  free: number;
  /** Waiting sessions that would have launched had a slot been free. */
  launchableBlocked: number;
  /** Workers already on their way out: room that is coming. */
  stopping: number;
};

export type IdleStopVerdict =
  | { kind: "request"; count: number }
  | {
      kind: "none";
      why: "no_slots" | "room_free" | "no_demand" | "room_on_its_way";
    };

/**
 * How many idle workers a full slot limit asks to go: one for each session
 * that would launch in the room, less the workers already going. Which ones
 * is the store's call, under its lock.
 */
export function idleStopsWanted(pressure: SlotPressure): IdleStopVerdict {
  const { free, launchableBlocked, slotLimit, stopping } = pressure;
  if (slotLimit === 0) return { kind: "none", why: "no_slots" };
  if (free > 0) return { kind: "none", why: "room_free" };
  if (launchableBlocked === 0) return { kind: "none", why: "no_demand" };
  if (stopping >= launchableBlocked) {
    return { kind: "none", why: "room_on_its_way" };
  }
  return { kind: "request", count: launchableBlocked - stopping };
}

/**
 * Makes room for sessions that wait because every slot is taken: the
 * workers idle longest are asked to go, as many as `idleStopsWanted` says.
 * One that took input or owes a checkpoint since it was listed is refused
 * by the store and the next is asked instead. Returns how many were asked.
 */
export async function makeSlotRoom(
  ctx: CapacityPass,
  workers: IdleWorkers,
  pressure: Omit<SlotPressure, "stopping">,
): Promise<number> {
  const { lock, logger, store, summary } = ctx;
  const verdict = idleStopsWanted({
    ...pressure,
    stopping: workers.stopping.length,
  });
  if (verdict.kind === "none") return 0;
  let asked = 0;
  for (const worker of workers.idle) {
    if (asked >= verdict.count) break;
    const ref = refOf(worker);
    lock.throwIfAborted();
    const outcome = await store.requestIdleStop(ref);
    const fields = {
      ...fieldsOf(ref),
      session_id: worker.sessionId,
      idle_since: worker.idleSince.toISOString(),
    };
    if (outcome !== "requested") {
      logger.info("Idle worker not asked to stop; the next one is", {
        ...fields,
        refused: outcome,
      });
      continue;
    }
    asked += 1;
    summary.idleWorkersStopped.push(ref);
    logger.info("Idle worker asked to stop; a session waits for its slot", {
      ...fields,
      reason: "slot_pressure",
      launchable_waiting: pressure.launchableBlocked,
      stopping: workers.stopping.length,
    });
  }
  return asked;
}

/**
 * After idle workers were asked to go: turns that hold a slot while they
 * wait on a person park now instead of at their park time, the longest
 * waiting first, one for each session that would still launch in the room
 * (`idleStopsWanted`, with the slots already on their way back counted as
 * stopping). Only the park time moves here; the pass that parks due
 * requests judges and opens the park. Returns the slots on their way back
 * from person waits: parks open already and the ones brought forward.
 */
export async function hastenParks(
  ctx: CapacityPass,
  waits: PersonWaits,
  pressure: SlotPressure,
): Promise<number> {
  const { lock, logger, store, summary } = ctx;
  const verdict = idleStopsWanted({
    ...pressure,
    stopping: pressure.stopping + waits.parking,
  });
  if (verdict.kind === "none") return waits.parking;
  let hastened = 0;
  for (const wait of waits.later) {
    if (hastened >= verdict.count) break;
    const ref = refOf(wait);
    lock.throwIfAborted();
    const fields = {
      ...fieldsOf(ref),
      session_id: wait.sessionId,
      asked_at: wait.askedAt.toISOString(),
    };
    if (!(await store.hastenPark(wait))) {
      logger.info("Park time not brought forward; the next turn's is", fields);
      continue;
    }
    hastened += 1;
    summary.parksHastened.push(ref);
    logger.info(
      "Turn waiting on a person parks now; a session waits for its slot",
      {
        ...fields,
        reason: "slot_pressure",
        launchable_waiting: pressure.launchableBlocked,
        parking: waits.parking,
      },
    );
  }
  return waits.parking + hastened;
}

/**
 * The provider had no room to build the launch and built nothing. Counted on
 * every pass it lasts and said once when it begins. Nothing is asked to make
 * room: it waits for a worker to end on its own. The slot stays held, so the
 * launch keeps its place ahead of sessions that have none yet, for as long
 * as the wait lasts.
 */
export async function waitForRoom(
  ctx: CapacityPass,
  execution: Pick<ActiveExecution, "executionId" | "generation" | "sessionId">,
  error: ExecutionRoomError,
): Promise<void> {
  const ref = refOf(execution);
  ctx.lock.throwIfAborted();
  const wait = await ctx.store.recordRoomWait(ref, error.reason);
  // A worker bound, or the launch moved on, since the rows were read.
  if (wait === null) return;
  const fields = {
    ...fieldsOf(ref),
    reason: error.reason,
    session_id: execution.sessionId,
    waiting_since: wait.since.toISOString(),
    waited_ms: wait.waitedMs,
  };
  if (wait.began) {
    ctx.logger.warn("Execution waiting for room; nothing was built", fields);
  }
  ctx.summary.waitingForRoom.push(ref);
}

/**
 * Makes room for a launch that waits for it, called on every pass while it
 * waits: a worker started ahead of any session goes first (`giveWarmRoom`),
 * and with none left the worker idle longest is asked to go. One at a time — while
 * one is on its way out nothing more is asked, and a launch still without
 * room once it has gone asks for the next. A worker with a turn open, a person's answer awaited included, is
 * never one: only a worker no turn will be cut on is idle.
 */
async function makeRoom(
  ctx: CapacityPass,
  execution: ActiveExecution,
): Promise<void> {
  const { lock, logger, store, summary } = ctx;
  if (await giveWarmRoom(ctx)) return;
  lock.throwIfAborted();
  const workers = await store.idleWorkers(execution.backend);
  if (workers.stopping.length > 0) return;
  for (const worker of workers.idle) {
    const ref = refOf(worker);
    lock.throwIfAborted();
    if ((await store.requestIdleStop(ref)) !== "requested") continue;
    summary.idleWorkersStopped.push(ref);
    logger.info("Idle worker asked to stop; a launch waits for its room", {
      ...fieldsOf(ref),
      reason: "node_capacity",
      session_id: worker.sessionId,
      idle_since: worker.idleSince.toISOString(),
      for_execution_id: execution.executionId,
      for_session_id: execution.sessionId,
    });
    return;
  }
}
