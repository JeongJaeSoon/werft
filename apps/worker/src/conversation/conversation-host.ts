import { writeFile } from "node:fs/promises";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationRuntimeTurn,
  type ConversationTopicId,
  type ConversationTurnId,
  type ConversationTurnResult,
  WORKER_HEARTBEAT_INTERVAL_MS,
} from "@werft-ai/contracts";
import { isRetryable, WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import type { WorkerLogger } from "../console-logger.ts";
import { messageOf } from "../message-of.ts";
import type { TopicSessions } from "./topic-sessions.ts";
import type { ConversationTurnRunner } from "./turn-runner.ts";
import type { ConversationTurnSource } from "./turn-source.ts";

/**
 * How long a poll refused for good is waited out before the process ends, so
 * a restart policy that restarts at once cannot turn a revoked bearer into a
 * tight loop of refused polls.
 */
export const PERMANENT_POLL_EXIT_DELAY_MS = 30_000;

/**
 * How long a stopped runtime may take to end: its running turns run on until
 * their leases end, and one still running then is cut and reported. The
 * chart's termination grace and Compose's stop grace are this.
 */
export const STOP_GRACE_SECONDS = CONVERSATION_TURN_LEASE_MS / 1_000 + 15;

/** An answer of the control host that asking again will not change. */
function refusedForGood(error: unknown): error is WorkerGatewayRequestError {
  return error instanceof WorkerGatewayRequestError && !isRetryable(error);
}

export type ConversationHostDeps = {
  source: ConversationTurnSource;
  runner: ConversationTurnRunner;
  sessions: TopicSessions;
  logger: WorkerLogger;
  /** Written after each answered poll; `main.ts --health` reads it. */
  statusFile?: string;
  /** How long to wait after a failed poll or report before the next try. */
  retryMs?: number;
  /** The wait before ending on a poll refused for good. */
  exitDelayMs?: number;
  /** How often the leases held are told, and how long one beat may take. */
  beatIntervalMs?: number;
  now?: () => number;
};

type HeldTurn = {
  turn: ConversationRuntimeTurn;
  fields: Record<string, unknown>;
  /** Cuts the turn the control host says this runtime holds no longer. */
  lost: AbortController;
};

/**
 * The conversation runtime's loop: take a turn, run it in its topic's
 * session, report it. Turns of different topics run at once, as many as its
 * sessions have room for, and a topic's turns one after another; while as
 * many run as may, no turn is asked for. Between polls, sessions whose topic
 * has been idle for its lifetime are dropped, and at stop all are. While any
 * turn is held, its lease is kept by beats.
 */
export class ConversationHost {
  private readonly stopping = new AbortController();
  // Cuts every running turn at once: a run that ends on a refused poll.
  private readonly cutting = new AbortController();
  // Each topic's turn running here, until it ends. The queue hands a topic
  // one turn at a time; this holds whatever the queue does, so two turns
  // never share a topic's engine.
  private readonly topicRuns = new Map<ConversationTopicId, Promise<void>>();
  private running = 0;
  // Each turn taken and not yet reported, whether it runs, waits for its
  // topic or is being reported: what every beat names.
  private readonly held = new Map<ConversationTurnId, HeldTurn>();
  private readonly beatsEnd = new AbortController();
  // A turn just taken is told at once, not at the next beat's time.
  private beatNow = false;
  private wakeBeats: (() => void) | undefined;

  constructor(private readonly deps: ConversationHostDeps) {}

  /**
   * Stops taking turns. Those running run on, and one still running when its
   * lease ends is cut; `run` returns once they are reported. A poll the
   * control host refuses for good ends `run` with that error after the exit
   * delay, unless a stop comes first, and cuts the turns running at once.
   */
  stop(reason: string): void {
    if (this.stopping.signal.aborted) return;
    this.deps.logger.info("conversation_runtime.stopping", {
      reason,
      in_flight: this.running,
    });
    this.stopping.abort();
  }

  async run(): Promise<void> {
    const { source, logger, sessions } = this.deps;
    const retryMs = this.deps.retryMs ?? 2_000;
    // Never more turns than sessions: a new topic would find no idle one to
    // drop for room.
    const concurrency = sessions.room;
    let refused: WorkerGatewayRequestError | undefined;
    // The turns taken and not yet reported.
    const serving = new Set<Promise<void>>();
    // What a process before this one left is no topic of this one's.
    await sessions.reset();
    logger.info("conversation_runtime.started");
    const beats = this.beats();
    while (!this.stopping.signal.aborted) {
      let turn: ConversationRuntimeTurn | null;
      if (serving.size >= concurrency) {
        // No turn is taken that could not start: one of these ends first.
        await Promise.race(serving);
        continue;
      }
      await this.sweep();
      try {
        turn = await source.next(this.stopping.signal);
        await this.touchStatus();
      } catch (error) {
        if (this.stopping.signal.aborted) break;
        if (refusedForGood(error)) {
          const exitDelayMs =
            this.deps.exitDelayMs ?? PERMANENT_POLL_EXIT_DELAY_MS;
          logger.error("conversation_runtime.poll_refused", {
            status: error.status,
            code: error.code,
            action: "permanent error, exiting",
            exit_delay_ms: exitDelayMs,
          });
          await this.pause(exitDelayMs);
          // A stop that cut the wait short is an operator's, not a failure.
          if (!this.stopping.signal.aborted) refused = error;
          break;
        }
        logger.warn("conversation_runtime.poll_failed", {
          error: messageOf(error),
        });
        await this.pause(retryMs);
        continue;
      }
      if (turn === null) continue;
      const turnId = turn.turn_id;
      const served = this.serve(turn)
        .catch((error) =>
          logger.error("conversation_turn.serve_failed", {
            conversation_turn_id: turnId,
            error: messageOf(error),
          }),
        )
        .finally(() => serving.delete(served));
      serving.add(served);
    }
    // A run that ends on a refused poll cuts its turns, whose reports the
    // control host would refuse too. Every turn taken is reported, or given
    // up, before the sessions go.
    if (refused !== undefined) this.cutting.abort();
    this.stopping.abort();
    await Promise.all(serving);
    // Every turn is reported: none is held to beat for.
    this.beatsEnd.abort();
    this.wakeBeats?.();
    await beats;
    await sessions.dropAll().catch((error) =>
      logger.error("conversation_runtime.sessions_not_dropped", {
        error: messageOf(error),
      }),
    );
    logger.info("conversation_runtime.stopped");
    if (refused !== undefined) throw refused;
  }

  private async sweep(): Promise<void> {
    await this.deps.sessions.sweep().catch((error) =>
      this.deps.logger.error("conversation_runtime.sessions_not_swept", {
        error: messageOf(error),
      }),
    );
  }

  private async serve(turn: ConversationRuntimeTurn): Promise<void> {
    // Ids only: neither the input nor the answer is logged.
    const fields = {
      conversation_turn_id: turn.turn_id,
      lease_id: turn.lease_id,
      agent_id: turn.scope.agent_id,
      topic_id: turn.scope.topic_id,
      model: turn.model,
    };
    const lost = new AbortController();
    this.held.set(turn.turn_id, { turn, fields, lost });
    this.beatNow = true;
    this.wakeBeats?.();
    try {
      await this.runAndReport(turn, fields, lost.signal);
    } finally {
      this.held.delete(turn.turn_id);
    }
  }

  private async runAndReport(
    turn: ConversationRuntimeTurn,
    fields: Record<string, unknown>,
    lost: AbortSignal,
  ): Promise<void> {
    const { logger, runner } = this.deps;
    const now = this.deps.now ?? (() => performance.now());
    const result = await this.inTopic(turn.scope.topic_id, async () => {
      this.running += 1;
      // How many turns run now, this one counted.
      logger.info("conversation_turn.started", {
        ...fields,
        in_flight: this.running,
      });
      const startedAt = now();
      const cut = this.cutOf(turn, lost);
      let ran: ConversationTurnResult;
      try {
        ran = await runner.run(turn, cut.signal);
      } catch (error) {
        logger.error("conversation_turn.runner_failed", {
          ...fields,
          error: messageOf(error),
        });
        ran = { outcome: "failed", reason: "runtime_failed" };
      } finally {
        cut.release();
        this.running -= 1;
      }
      logger.info("conversation_turn.ended", {
        ...fields,
        outcome: ran.outcome,
        ...(ran.outcome === "failed"
          ? { reason: ran.reason, detail: ran.detail }
          : {}),
        duration_ms: Math.round(now() - startedAt),
      });
      return ran;
    });
    // Outside its topic's order: the topic's next turn does not wait for a
    // report that is tried again.
    await this.report(turn, result, fields);
  }

  /**
   * What cuts a turn: after a stop, its lease's end, past which the control
   * host has closed it; at once, the end of a run on a refused poll, or a
   * beat's word that the turn is held no longer.
   *
   * The timer compares the API's `lease_expires_at` with this runtime's clock:
   * a clock more than 15 s behind the API's cuts too late, and the process
   * is killed first (the stop grace outlasts a lease by 15 s). No answer is lost by that, since the control
   * host has closed the turn as `lease_expired` and would refuse it anyway.
   */
  private cutOf(
    turn: ConversationRuntimeTurn,
    lost: AbortSignal,
  ): {
    signal: AbortSignal;
    release: () => void;
  } {
    const leaseEnded = new AbortController();
    const stopping = this.stopping.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onStop = () => {
      timer = setTimeout(
        () => leaseEnded.abort(),
        Math.max(0, Date.parse(turn.lease_expires_at) - Date.now()),
      );
    };
    if (stopping.aborted) onStop();
    else stopping.addEventListener("abort", onStop, { once: true });
    return {
      signal: AbortSignal.any([leaseEnded.signal, this.cutting.signal, lost]),
      release: () => {
        clearTimeout(timer);
        stopping.removeEventListener("abort", onStop);
      },
    };
  }

  /** Runs `work` once the topic's turn running here, if any, has ended. */
  private async inTopic<T>(
    topicId: ConversationTopicId,
    work: () => Promise<T>,
  ): Promise<T> {
    const before = this.topicRuns.get(topicId);
    const mine = before === undefined ? work() : before.then(work);
    const ended = mine.then(
      () => undefined,
      () => undefined,
    );
    this.topicRuns.set(topicId, ended);
    try {
      return await mine;
    } finally {
      if (this.topicRuns.get(topicId) === ended) this.topicRuns.delete(topicId);
    }
  }

  /**
   * Until the control host has it or says it will not take it. A report that
   * cannot arrive is given up at the lease's end, when the control host has
   * closed the turn itself, and one it refuses for good is given up at once.
   */
  private async report(
    turn: ConversationRuntimeTurn,
    result: ConversationTurnResult,
    fields: Record<string, unknown>,
  ): Promise<void> {
    const retryMs = this.deps.retryMs ?? 2_000;
    const leaseEnds = Date.parse(turn.lease_expires_at);
    for (;;) {
      try {
        const reported = await this.deps.source.report(turn, result);
        this.deps.logger.info("conversation_turn.reported", {
          ...fields,
          reported,
        });
        return;
      } catch (error) {
        if (refusedForGood(error)) {
          this.deps.logger.error("conversation_turn.report_abandoned", {
            ...fields,
            status: error.status,
            code: error.code,
            action: "permanent error, not sent again",
          });
          return;
        }
        if (Date.now() >= leaseEnds) {
          this.deps.logger.error("conversation_turn.report_abandoned", {
            ...fields,
            error: messageOf(error),
          });
          return;
        }
        this.deps.logger.warn("conversation_turn.report_failed", {
          ...fields,
          error: messageOf(error),
        });
        await Bun.sleep(retryMs);
      }
    }
  }

  /**
   * While any turn is held, tells the control host every lease held: at once
   * when a turn is taken, then each interval. One beat is out at a time and
   * is given up past the interval; the control host still applies it if it
   * arrives. A beat that fails is one missed: the turns run on, since a lease
   * the control host stops hearing of ends by itself. A turn it says this
   * runtime holds no longer is cut, so its topic's next turn starts.
   */
  private async beats(): Promise<void> {
    const { logger, source } = this.deps;
    const intervalMs = this.deps.beatIntervalMs ?? WORKER_HEARTBEAT_INTERVAL_MS;
    let due = 0;
    let failing = false;
    while (!this.beatsEnd.signal.aborted) {
      if (this.held.size === 0) {
        await this.beatsWait(undefined);
        continue;
      }
      if (!this.beatNow && Date.now() < due) {
        await this.beatsWait(due - Date.now());
        continue;
      }
      this.beatNow = false;
      due = Date.now() + intervalMs;
      try {
        const lost = await source.beat(
          [...this.held.values()].map((held) => held.turn),
          AbortSignal.any([
            this.beatsEnd.signal,
            AbortSignal.timeout(intervalMs),
          ]),
        );
        if (failing) logger.info("conversation_runtime.beat_restored");
        failing = false;
        for (const turnId of lost) {
          const held = this.held.get(turnId);
          if (held === undefined) continue;
          this.held.delete(turnId);
          logger.warn("conversation_turn.lost", held.fields);
          held.lost.abort();
        }
      } catch (error) {
        if (this.beatsEnd.signal.aborted) break;
        if (!failing) {
          logger.warn("conversation_runtime.beat_failed", {
            error: messageOf(error),
            ...(error instanceof WorkerGatewayRequestError
              ? { status: error.status, code: error.code }
              : {}),
          });
        }
        failing = true;
      }
    }
  }

  /** Until `ms` pass, or a turn is taken, or the beats end. */
  private async beatsWait(ms: number | undefined): Promise<void> {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wakeBeats = undefined;
        resolve();
      };
      const timer = ms === undefined ? undefined : setTimeout(done, ms);
      this.wakeBeats = done;
    });
  }

  private async touchStatus(): Promise<void> {
    if (this.deps.statusFile === undefined) return;
    await writeFile(
      this.deps.statusFile,
      JSON.stringify({ polled_at: new Date().toISOString() }),
    ).catch(() => undefined);
  }

  /** A wait the stop cuts short. */
  private async pause(ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      const signal = this.stopping.signal;
      function done() {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      }
      signal.addEventListener("abort", done, { once: true });
    });
  }
}
