import type { LongWorkSettings } from "../workers/ports/worker-unit-of-work.ts";
import {
  type HandoverVerdict,
  handoverCandidates,
  seatHandoversWanted,
} from "./handover.ts";
import { SEAT_RULES, type WaitingSession } from "./launch-order.ts";
import { fieldsOf, type PassWith, refOf } from "./pass-context.ts";
import type {
  BackgroundWaits,
  SchedulerDemand,
} from "./ports/scheduler-store.ts";

type Worker = BackgroundWaits["workers"][number];
type Asked = BackgroundWaits["asked"][number];

/**
 * After idle workers were asked to go and parks brought forward, before any
 * running turn is asked to yield: idle workers whose session left background
 * work running are asked to stop it, capture, and give their slot to a
 * session a person waits on (`seatHandoversWanted`) unless a warm seat the
 * line read says could be given serves them, and asks no longer wanted are
 * taken back. Nothing is stopped here: a worker reads the ask on
 * its poll. The stage reads the line itself, since a pass with no idle
 * worker and no turn to park counts no session that waits. With no worker
 * that could be asked and no ask standing, it reads nothing more, and with
 * nobody in line that asks, it does not read the line.
 */
export async function requestSeatHandovers(
  ctx: PassWith<
    | "backgroundWaits"
    | "inspectDemand"
    | "seatAskerInLine"
    | "requestSeatHandover"
    | "withdrawSeatHandover"
  >,
  line: {
    /** Slots still free once this pass launched what it could. */
    free: number;
    /** Slots on their way back from turns that park to wait on a person. */
    parking: number;
    ownerSharePercent: number;
    long: LongWorkSettings;
    /**
     * Sessions no warm worker could be given to: a warm seat still there is
     * no seat on its way to them.
     */
    warmUnfit: ReadonlySet<string>;
    /** Whether the session would launch had a slot been free. */
    launchable(sessionId: string): Promise<boolean>;
  },
): Promise<void> {
  const { backend, lock, logger, now, options, store, summary } = ctx;
  // Without the idle time workers are started with, none is known to be
  // past it.
  if (options.slotLimit === 0 || ctx.workerIdleSec === null) return;
  const idleSec = ctx.workerIdleSec;
  lock.throwIfAborted();
  const waits = await store.backgroundWaits(backend.kind);
  const candidates = handoverCandidates(waits.workers, idleSec * 1_000);
  if (candidates.length === 0 && waits.asked.length === 0) return;
  const returning = waits.stopping + line.parking;
  let waiting: WaitingSession[] = [];
  let owners: SchedulerDemand["owners"] = [];
  let warm = 0;
  let handedOverLeft = 0;
  lock.throwIfAborted();
  // With nobody in line that asks, no worker is asked, and the asks still
  // standing are taken back, as an empty line has it: the line is not read on.
  if (line.free === 0 && (await store.seatAskerInLine())) {
    lock.throwIfAborted();
    // As many as could be given a slot at all, and every session a person
    // waits on that a worker could be asked for, however far back it stands.
    const could = candidates.length + waits.asked.length;
    ({
      waiting,
      owners,
      warm = 0,
      handedOverLeft = 0,
    } = await store.inspectDemand({
      limit: returning + could,
      longWork: { turnSec: line.long.longTurnSec },
      personFirst: could,
    }));
  }
  let verdict: HandoverVerdict<Worker, Asked>;
  // A session that would not launch takes no slot: it is left out and the
  // line judged again, so no worker is asked for a slot nobody would use.
  for (;;) {
    const takeWarm = waiting.filter((s) => !line.warmUnfit.has(s.sessionId));
    verdict = seatHandoversWanted({
      slotLimit: options.slotLimit,
      ownerSharePercent: line.ownerSharePercent,
      free: line.free,
      returning,
      // A slot handed over and not taken yet is a waiting person's as a warm
      // seat is: the next pass gives it, and nobody is asked for them twice.
      warm: Math.min(warm, takeWarm.length) + handedOverLeft,
      owners,
      waiting,
      idleMs: idleSec * 1_000,
      askAfterWaitMs: SEAT_RULES.yieldAskAfterWaitMs,
      untoldMs: SEAT_RULES.handoverUntoldMs,
      workers: waits.workers,
      asked: waits.asked,
      now: now(),
    });
    const stuck = new Set<string>();
    for (const sessionId of verdict.takers) {
      lock.throwIfAborted();
      if (!(await line.launchable(sessionId))) stuck.add(sessionId);
    }
    if (stuck.size === 0) break;
    waiting = waiting.filter((session) => !stuck.has(session.sessionId));
  }
  const personWaiting = waiting.filter(
    (s) => s.awaitedByPerson === true,
  ).length;
  const routineWaiting = waiting.filter(
    (s) => s.awaitedByRoutine === true,
  ).length;
  for (const asked of verdict.withdraw) {
    lock.throwIfAborted();
    if (!(await store.withdrawSeatHandover(refOf(asked)))) continue;
    summary.seatHandoversWithdrawn.push(refOf(asked));
    logger.info(
      "Background work no longer asked to stop; no person waits for the seat",
      { ...fieldsOf(refOf(asked)), session_id: asked.sessionId },
    );
  }
  let requested = 0;
  for (const worker of [...verdict.ask, ...verdict.spare]) {
    if (requested >= verdict.ask.length) break;
    lock.throwIfAborted();
    const outcome = await store.requestSeatHandover(refOf(worker), idleSec);
    const fields = {
      ...fieldsOf(refOf(worker)),
      session_id: worker.sessionId,
      idle_for_ms: worker.idleForMs,
    };
    if (outcome !== "requested") {
      logger.info("Background work not asked to stop; the next worker's is", {
        ...fields,
        refused: outcome,
      });
      continue;
    }
    requested += 1;
    summary.seatHandoversAsked.push(refOf(worker));
    logger.info("Background work asked to stop; a turn waits for the seat", {
      ...fields,
      person_waiting: personWaiting,
      routine_waiting: routineWaiting,
      returning,
    });
  }
}
