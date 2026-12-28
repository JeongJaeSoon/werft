/** Lets what else waits on this thread run, between two pieces of long work. */
export const breathe = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));
