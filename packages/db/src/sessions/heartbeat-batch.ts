import type { StructuredLogger } from "@werft-ai/observability";
import type { HeartbeatInput, HeartbeatResult } from "@werft-ai/platform";
import { HEARTBEAT_CONNECTIONS } from "../pool.ts";
import type { Database } from "../queries.ts";
import { heartbeatBatch } from "./heartbeat.ts";

/** What a batch says of one beat; undefined leaves it to the next batch. */
export type BatchAnswer = HeartbeatResult | Error | undefined;

type Waiter = {
  resolve: (result: HeartbeatResult) => void;
  reject: (error: unknown) => void;
  gone: AbortSignal | undefined;
  drop: () => void;
  beat: Waiting;
};

type Waiting = {
  // The attempt and the token: only the same bearer's beats stand in for
  // each other, so no request is answered with a beat another caller sent.
  key: string;
  input: HeartbeatInput;
  waiters: Waiter[];
  // Its batch failed once; a second failure is its answer.
  retried: boolean;
  // Batches in a row that skipped its rows since it was sent. Skipped once,
  // it starts one more batch as that batch ends; skipped again, it goes only
  // with a batch a fresh beat starts, so a row held for long is not asked
  // for again and again.
  skips: number;
  // A beat of its key came while it was out in a batch, whether that beat
  // stands in line, replaced another one there, or already went in a batch
  // of its own: back from a batch that skipped it, it counts as fresh, as if
  // that beat had replaced it.
  overtaken: boolean;
};

export type BeatBatcher = {
  beat(input: HeartbeatInput, gone?: AbortSignal): Promise<HeartbeatResult>;
  /** How many beats wait for a batch. */
  waiting(): number;
};

/**
 * Gathers beats while every connection is busy and writes them as one batch
 * once one is free: the window is the statement before, with no timer and no
 * count. A beat waits in line however long that takes. A newer beat of the
 * same attempt and token takes the place of one still in line, and its
 * answer is both requests'; a request whose caller is gone leaves the line.
 * A beat a batch skipped goes once more in a batch of its own, then with the
 * next one a fresh beat starts, and every beat of a failed batch goes into
 * one more before its failure is the answer.
 */
export function createBeatBatcher(options: {
  connections: number;
  batch: (inputs: HeartbeatInput[]) => Promise<BatchAnswer[]>;
  onBatchError?: (error: unknown, beats: number) => void;
}): BeatBatcher {
  let queue: Waiting[] = [];
  const out = new Set<Waiting>();
  let running = 0;

  const settle = (beat: Waiting, answer: (waiter: Waiter) => void) => {
    for (const waiter of beat.waiters) {
      waiter.gone?.removeEventListener("abort", waiter.drop);
      answer(waiter);
    }
    beat.waiters = [];
  };

  // Back to the front of the line in the order they were taken, or onto a
  // newer beat of their own that came meanwhile.
  function again(beats: Waiting[], failed: boolean): void {
    const back: Waiting[] = [];
    for (const beat of beats) {
      if (beat.waiters.length === 0) continue;
      const newer = queue.find((queued) => queued.key === beat.key);
      if (newer !== undefined) {
        for (const waiter of beat.waiters) waiter.beat = newer;
        newer.waiters.unshift(...beat.waiters);
        continue;
      }
      beat.retried ||= failed;
      beat.skips = failed || beat.overtaken ? 0 : beat.skips + 1;
      beat.overtaken = false;
      back.push(beat);
    }
    queue.unshift(...back);
  }

  // A second beat of a session already taken waits for the next batch.
  function take(): Waiting[] {
    const taken: Waiting[] = [];
    const kept: Waiting[] = [];
    const sessions = new Set<string>();
    for (const beat of queue) {
      const session = beat.input.fence.sessionId.toLowerCase();
      if (sessions.has(session)) {
        kept.push(beat);
        continue;
      }
      sessions.add(session);
      taken.push(beat);
    }
    queue = kept;
    return taken;
  }

  function pump(): void {
    while (
      running < options.connections &&
      queue.some((beat) => beat.skips < 2)
    ) {
      const beats = take();
      for (const taken of beats) out.add(taken);
      running += 1;
      options
        .batch(beats.map((beat) => beat.input))
        .then(
          (answers) => {
            again(
              beats.filter((_, n) => answers[n] === undefined),
              false,
            );
            beats.forEach((beat, n) => {
              const answer = answers[n];
              if (answer instanceof Error) {
                settle(beat, (waiter) => waiter.reject(answer));
              } else if (answer !== undefined) {
                settle(beat, (waiter) => waiter.resolve(answer));
              }
            });
          },
          (error: unknown) => {
            options.onBatchError?.(error, beats.length);
            for (const beat of beats) {
              if (beat.retried) settle(beat, (waiter) => waiter.reject(error));
            }
            again(
              beats.filter((beat) => !beat.retried),
              true,
            );
          },
        )
        .finally(() => {
          for (const taken of beats) out.delete(taken);
          running -= 1;
          pump();
        });
    }
  }

  function beat(
    input: HeartbeatInput,
    gone?: AbortSignal,
  ): Promise<HeartbeatResult> {
    return new Promise<HeartbeatResult>((resolve, reject) => {
      if (gone?.aborted) {
        reject(gone.reason);
        return;
      }
      const key = `${input.fence.attemptId}:${Buffer.from(input.tokenHash).toString("hex")}`;
      for (const taken of out) {
        if (taken.key === key) taken.overtaken = true;
      }
      let queued = queue.find((waiting) => waiting.key === key);
      if (queued === undefined) {
        queued = {
          key,
          input,
          waiters: [],
          retried: false,
          skips: 0,
          overtaken: false,
        };
        queue.push(queued);
      } else {
        Object.assign(queued, { input, retried: false, skips: 0 });
      }
      const waiter: Waiter = {
        resolve,
        reject,
        gone,
        beat: queued,
        // Not a refusal: nobody is left to read the answer. A beat a batch
        // already holds is written all the same.
        drop: () => {
          const { beat } = waiter;
          beat.waiters = beat.waiters.filter((other) => other !== waiter);
          if (beat.waiters.length === 0) {
            queue = queue.filter((other) => other !== beat);
          }
          reject(gone?.reason);
        },
      };
      queued.waiters.push(waiter);
      gone?.addEventListener("abort", waiter.drop, { once: true });
      pump();
    });
  }

  return { beat, waiting: () => queue.length };
}

/**
 * How heartbeats are written: in batches, on the heartbeat's own connections
 * when there are some and on the API's otherwise. A beat never leaves the
 * connections its lane was given.
 */
export function heartbeatLane(
  db: Database,
  options: { heartbeatDb?: Database; logger?: StructuredLogger },
): BeatBatcher["beat"] {
  const beatDb = options.heartbeatDb ?? db;
  return createBeatBatcher({
    connections: HEARTBEAT_CONNECTIONS,
    batch: (inputs) => heartbeatBatch(beatDb, inputs),
    onBatchError: (error, beats) =>
      options.logger?.warn("Heartbeat batch failed; its beats go again once", {
        event: "heartbeat.batch_failed",
        beats,
        error: error instanceof Error ? error.message : String(error),
      }),
  }).beat;
}
