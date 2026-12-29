import {
  currentDeadline,
  currentRequestSignal,
  RequestDeadlineExceededError,
} from "../request-deadline.ts";

/**
 * Runs what it is given `width` at once, the rest in the order they came.
 * One whose client hangs up or whose deadline passes while it waits leaves
 * the line, refused as the pool refuses such a one.
 */
export function inTurn(width: number) {
  let free = width;
  const waiting: (() => void)[] = [];
  const line = () =>
    new Promise<void>((resolve, reject) => {
      const signal = currentRequestSignal();
      const done = () => {
        signal?.removeEventListener("abort", leave);
        letGo?.();
      };
      const enter = () => {
        done();
        resolve();
      };
      const leave = () => {
        waiting.splice(waiting.indexOf(enter), 1);
        done();
        reject(new RequestDeadlineExceededError());
      };
      const letGo = currentDeadline()?.hold(leave);
      waiting.push(enter);
      if (signal?.aborted) leave();
      else signal?.addEventListener("abort", leave);
    });
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (free > 0) free -= 1;
    else await line();
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}
