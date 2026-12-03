/**
 * Runs `task` over `items` in order, at most `limits.count` at once and,
 * by `size`, at most `limits.bytes` of them at once. An item larger than
 * `limits.bytes` runs alone. No item starts after one has failed; the first
 * failure is thrown once those already started have settled.
 */
export async function withinUploadBudget<T>(
  items: readonly T[],
  limits: { readonly count: number; readonly bytes: number },
  size: (item: T) => number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  let running = 0;
  let held = 0;
  let failure: { error: unknown } | undefined;
  await new Promise<void>((resolve) => {
    const pump = () => {
      while (
        failure === undefined &&
        next < items.length &&
        running < limits.count
      ) {
        const item = items[next] as T;
        const bytes = size(item);
        if (running > 0 && held + bytes > limits.bytes) break;
        next += 1;
        running += 1;
        held += bytes;
        Promise.resolve()
          .then(() => task(item))
          .catch((error: unknown) => {
            failure ??= { error };
          })
          .finally(() => {
            running -= 1;
            held -= bytes;
            pump();
          });
      }
      if (running === 0 && (failure !== undefined || next >= items.length)) {
        resolve();
      }
    };
    pump();
  });
  if (failure !== undefined) throw failure.error;
}
