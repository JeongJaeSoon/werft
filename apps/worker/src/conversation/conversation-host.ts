import { writeFile } from "node:fs/promises";
import {
  CONVERSATION_RUNTIME_TURN_CONCURRENCY,
  type ConversationRuntimeTurn,
  type ConversationTopicId,
  type ConversationTurnResult,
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
  /** How many turns run at once. */
  concurrency?: number;
  now?: () => number;
};

/**
 * The conversation runtime's loop: take a turn, run it in its topic's
 * session, report it. Turns of different topics run at once, up to the
 * runtime's concurrency, and a topic's turns one after another; while as
 * many run as may, no turn is asked for. Between polls, sessions whose topic
 * has been idle for its lifetime are dropped, and at stop all are.
 */
export class ConversationHost {
  private readonly stopping = new AbortController();
  // Each topic's turn running here, until it ends. The queue hands a topic
  // one turn at a time; this holds whatever the queue does, so two turns
  // never share a topic's engine.
  private readonly topicRuns = new Map<ConversationTopicId, Promise<void>>();
  private running = 0;

  constructor(private readonly deps: ConversationHostDeps) {}

  /**
   * Stops taking turns and cuts those running; `run` returns once they are
   * reported. A poll the control host refuses for good ends `run` with that
   * error after the exit delay, unless a stop comes first.
   */
  stop(reason: string): void {
    if (this.stopping.signal.aborted) return;
    this.deps.logger.info("conversation_runtime.stopping", { reason });
    this.stopping.abort();
  }

  async run(): Promise<void> {
    const { source, logger, sessions } = this.deps;
    const retryMs = this.deps.retryMs ?? 2_000;
    const concurrency =
      this.deps.concurrency ?? CONVERSATION_RUNTIME_TURN_CONCURRENCY;
    let refused: WorkerGatewayRequestError | undefined;
    // The turns taken and not yet reported.
    const serving = new Set<Promise<void>>();
    // What a process before this one left is no topic of this one's.
    await sessions.reset();
    logger.info("conversation_runtime.started");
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
            turn_id: turnId,
            error: messageOf(error),
          }),
        )
        .finally(() => serving.delete(served));
      serving.add(served);
    }
    // A run that ends on a refused poll cuts its turns as a stop does: every
    // turn taken is reported, or given up, before the sessions go.
    this.stopping.abort();
    await Promise.all(serving);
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
    const { logger, runner } = this.deps;
    const now = this.deps.now ?? (() => performance.now());
    // Ids only: neither the input nor the answer is logged.
    const fields = {
      turn_id: turn.turn_id,
      lease_id: turn.lease_id,
      agent_id: turn.scope.agent_id,
      topic_id: turn.scope.topic_id,
      model: turn.model,
    };
    const result = await this.inTopic(turn.scope.topic_id, async () => {
      this.running += 1;
      // How many turns run now, this one counted.
      logger.info("conversation_turn.started", {
        ...fields,
        in_flight: this.running,
      });
      const startedAt = now();
      let ran: ConversationTurnResult;
      try {
        ran = await runner.run(turn, this.stopping.signal);
      } catch (error) {
        logger.error("conversation_turn.runner_failed", {
          ...fields,
          error: messageOf(error),
        });
        ran = { outcome: "failed", reason: "runtime_failed" };
      } finally {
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
