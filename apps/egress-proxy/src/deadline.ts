/** Bounds a promise that has no deadline of its own; the loser is dropped. */
export function withDeadline<T>(
  pending: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), Math.max(0, ms));
    timer.unref();
  });
  return Promise.race([pending, deadline]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
