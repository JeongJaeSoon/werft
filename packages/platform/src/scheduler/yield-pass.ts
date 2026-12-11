import {
  InstallationConfigUnavailableError,
  readSetting,
} from "../limits/index.ts";
import type { LongWorkSettings } from "../workers/ports/worker-unit-of-work.ts";
import { SEAT_RULES, type WaitingSession } from "./launch-order.ts";
import {
  DEFAULT_TURN_YIELDS_PER_PASS,
  type TurnYieldSettings,
} from "./options.ts";
import { fieldsOf, type PassWith, refOf } from "./pass-context.ts";
import type { SlotTurn } from "./ports/scheduler-store.ts";
import { type YieldVerdict, yieldsWanted } from "./yield.ts";

/**
 * After the free slots were filled and idle workers asked to go: turns that
 * ran long are asked to give their slot to another owner's session that
 * would launch in it, and turns asked before that are no longer wanted to
 * are let off. Nothing is cut here: a worker reads the ask on its poll and
 * stops before its turn's next tool. A setting that cannot be read skips
 * the stage and leaves what was asked as it is.
 */
export async function requestYields(
  ctx: PassWith<
    | "idleWorkers"
    | "inspectDemand"
    | "requestTurnYield"
    | "runningTurns"
    | "withdrawTurnYield"
  >,
  line: {
    /** Slots still free once this pass launched what it could. */
    free: number;
    /** Slots on their way back from turns that park to wait on a person. */
    parking: number;
    ownerSharePercent: number;
    long: LongWorkSettings;
    /** Whether the session would launch had a slot been free. */
    launchable(sessionId: string): Promise<boolean>;
  },
): Promise<void> {
  const { backend, lock, logger, now, options, store, summary } = ctx;
  if (options.slotLimit === 0) return;
  let settings: TurnYieldSettings;
  try {
    settings = await readSetting(
      options.turnYield ?? {
        enabled: SEAT_RULES.turnYieldEnabled,
        holdSec: SEAT_RULES.slotHoldSec,
      },
    );
  } catch (error) {
    if (!(error instanceof InstallationConfigUnavailableError)) throw error;
    logger.warn("Turn yields skipped: the setting cannot be read", {
      setting: error.key,
    });
    return;
  }
  lock.throwIfAborted();
  // A turn that yields is carried on as long work only if it ran long
  // work's turn time, so no turn sooner is asked: it would wait in line as
  // short work and ask another turn in its turn.
  const afterSec = line.long.longTurnSec;
  const turns = await store.runningTurns({
    backend: backend.kind,
    afterSec: Math.max(afterSec, settings.holdSec),
  });
  // No turn ran that long and none was asked: the usual pass ends here.
  if (turns.length === 0) return;
  const perPassCap = options.turnYieldsPerPass ?? DEFAULT_TURN_YIELDS_PER_PASS;
  let waiting: WaitingSession[] = [];
  let returning = 0;
  let owners: Awaited<ReturnType<typeof store.inspectDemand>>["owners"] = [];
  if (settings.enabled) {
    lock.throwIfAborted();
    returning =
      (await store.idleWorkers(backend.kind)).stopping.length + line.parking;
    lock.throwIfAborted();
    // As many of each owner's source as could be given a slot at all.
    const demand = await store.inspectDemand({
      limit: line.free + returning + turns.length,
      longWork: { turnSec: afterSec },
    });
    ({ waiting, owners } = demand);
  }
  let verdict: YieldVerdict;
  // A session that would not launch takes no slot: it is left out and the
  // line judged again, so no turn is asked for a slot nobody would use.
  for (;;) {
    verdict = yieldsWanted({
      enabled: settings.enabled,
      afterMs: afterSec * 1_000,
      askAfterWaitMs: SEAT_RULES.yieldAskAfterWaitMs,
      holdMs: settings.holdSec * 1_000,
      slotLimit: options.slotLimit,
      ownerSharePercent: line.ownerSharePercent,
      free: line.free,
      returning,
      owners,
      waiting,
      turns,
      perPassCap,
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
  const turnOf = new Map<string, SlotTurn>(
    turns.map((turn) => [turn.sessionId, turn]),
  );
  for (const sessionId of verdict.withdraw) {
    const turn = turnOf.get(sessionId);
    if (turn === undefined) continue;
    lock.throwIfAborted();
    if (!(await store.withdrawTurnYield(turn))) continue;
    summary.yieldsWithdrawn.push(refOf(turn));
    logger.info("Turn let off its yield; its slot is no longer wanted", {
      ...fieldsOf(refOf(turn)),
      session_id: sessionId,
    });
  }
  for (const sessionId of verdict.ask) {
    const turn = turnOf.get(sessionId);
    if (turn === undefined) continue;
    lock.throwIfAborted();
    const outcome = await store.requestTurnYield(turn);
    const fields = {
      ...fieldsOf(refOf(turn)),
      session_id: sessionId,
      ran_ms: turn.ranMs,
    };
    if (outcome !== "requested") {
      logger.info("Turn not asked to yield", { ...fields, refused: outcome });
      continue;
    }
    summary.yieldsRequested.push(refOf(turn));
    logger.info(
      "Turn asked to yield before its next tool; another owner's session waits for its slot",
      { ...fields, launchable_waiting: waiting.length, returning },
    );
  }
}
