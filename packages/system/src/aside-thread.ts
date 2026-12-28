import { Worker } from "node:worker_threads";

/** How long past its limit a run may take to say so before its thread goes. */
const STOP_GRACE_MS = 500;

/** What a thread answered, or why no answer came. */
export type ThreadAnswer<Answer> =
  | { readonly answer: Answer }
  | { readonly unanswered: "timeout" | "broke" };

export type AsideThread<Request, Answer> = {
  /** One at a time: the caller holds the others back. */
  run(
    request: Request,
    limitMs: number,
    transfer?: ArrayBuffer[],
  ): Promise<ThreadAnswer<Answer>>;
};

/**
 * A thread that runs `entry`, started now, which answers each message with
 * one. A run past its limit or a break drops it and starts another.
 */
export function asideThread<Request, Answer>(
  entry: URL,
): AsideThread<Request, Answer> {
  // None of this process's environment: what is read there is not trusted.
  const start = () => {
    const worker = new Worker(entry, { env: {} });
    worker.unref();
    // An idle thread that breaks fails no run; the next one finds it gone.
    const gone = () => {
      if (idle === worker) idle = undefined;
    };
    worker.on("error", gone);
    worker.on("exit", gone);
    return worker;
  };
  let idle: Worker | undefined = start();
  return {
    run(request, limitMs, transfer = []) {
      return new Promise((resolve) => {
        const worker = idle ?? start();
        idle = undefined;
        worker.ref();
        const end = (next: () => Worker) => {
          clearTimeout(timer);
          worker.off("error", broke);
          worker.off("exit", broke);
          worker.off("message", answered);
          idle = next();
        };
        const stop = (unanswered: "timeout" | "broke") => {
          void worker.terminate().catch(() => undefined);
          end(start);
          resolve({ unanswered });
        };
        const broke = () => stop("broke");
        const answered = (answer: Answer) => {
          worker.unref();
          end(() => worker);
          resolve({ answer });
        };
        const timer = setTimeout(
          () => stop("timeout"),
          limitMs + STOP_GRACE_MS,
        );
        worker.on("error", broke);
        worker.on("exit", broke);
        worker.on("message", answered);
        worker.postMessage(request, transfer);
      });
    },
  };
}
