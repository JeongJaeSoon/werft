import type { StructuredLogger } from "@werft-ai/observability";
import type { HeartbeatInput, HeartbeatResult } from "@werft-ai/platform";
import { HEARTBEAT_CONNECTIONS, HEARTBEAT_GATHER_WAIT_MS } from "../pool.ts";
import type { Database } from "../queries.ts";
import { heartbeat, heartbeatBatch } from "./heartbeat.ts";

/** What a batch says of one beat; undefined leaves it to its own statement. */
export type BatchAnswer = HeartbeatResult | Error | undefined;

type Waiting = {
  input: HeartbeatInput;
  resolve: (result: HeartbeatResult) => void;
  reject: (error: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
};

/**
 * Gathers beats while every connection is busy and writes them as one batch
 * once one is free: the window is the statement before, with no timer of its
 * own and no count. A beat the batch could not judge, every beat of a batch
 * that failed, and a beat still waiting after gatherWaitMs go once on their
 * own, never into another batch, so one failure costs a beat one batch
 * statement and no more.
 */
export function createBeatBatcher(options: {
  connections: number;
  gatherWaitMs: number;
  batch: (inputs: HeartbeatInput[]) => Promise<BatchAnswer[]>;
  single: (input: HeartbeatInput) => Promise<HeartbeatResult>;
  onBatchError?: (error: unknown, beats: number) => void;
}): (input: HeartbeatInput) => Promise<HeartbeatResult> {
  let queue: Waiting[] = [];
  let running = 0;

  const alone = (beat: Waiting) => {
    options.single(beat.input).then(beat.resolve, beat.reject);
  };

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
      clearTimeout(beat.timer);
      taken.push(beat);
    }
    queue = kept;
    return taken;
  }

  function pump(): void {
    while (running < options.connections && queue.length > 0) {
      const beats = take();
      running += 1;
      options
        .batch(beats.map((beat) => beat.input))
        .then(
          (answers) => {
            beats.forEach((beat, n) => {
              const answer = answers[n];
              if (answer === undefined) alone(beat);
              else if (answer instanceof Error) beat.reject(answer);
              else beat.resolve(answer);
            });
          },
          (error: unknown) => {
            options.onBatchError?.(error, beats.length);
            for (const beat of beats) alone(beat);
          },
        )
        .finally(() => {
          running -= 1;
          pump();
        });
    }
  }

  return (input) =>
    new Promise<HeartbeatResult>((resolve, reject) => {
      const beat: Waiting = { input, resolve, reject };
      beat.timer = setTimeout(() => {
        const at = queue.indexOf(beat);
        if (at < 0) return;
        queue.splice(at, 1);
        alone(beat);
      }, options.gatherWaitMs);
      queue.push(beat);
      pump();
    });
}

/**
 * How heartbeats are written: in batches on the heartbeat's own connections
 * when there are some, each beat the batch leaves going on its own over the
 * API's connections, which the heartbeat's do not wait behind; otherwise one
 * statement each.
 */
export function heartbeatLane(
  db: Database,
  options: { heartbeatDb?: Database; logger?: StructuredLogger },
): (input: HeartbeatInput) => Promise<HeartbeatResult> {
  const beatDb = options.heartbeatDb;
  if (beatDb === undefined) return (input) => heartbeat(db, input);
  return createBeatBatcher({
    connections: HEARTBEAT_CONNECTIONS,
    gatherWaitMs: HEARTBEAT_GATHER_WAIT_MS,
    batch: (inputs) => heartbeatBatch(beatDb, inputs),
    single: (input) => heartbeat(db, input),
    onBatchError: (error, beats) =>
      options.logger?.warn("Heartbeat batch failed; its beats go one by one", {
        event: "heartbeat.batch_failed",
        beats,
        error: error instanceof Error ? error.message : String(error),
      }),
  });
}
