/**
 * Says once at start that a public address is unset. The start does not wait
 * for the database: a failed read warns with `failed` and is tried again on a
 * timer. Settles after the first attempt.
 */
export function sayUnsetAddress(deps: {
  read: () => Promise<string | null>;
  unset: () => void;
  failed: (fields: { error_name: string }) => void;
  retryMs: number;
}): Promise<void> {
  return deps.read().then(
    (address) => {
      if (address === null) deps.unset();
    },
    (error: unknown) => {
      deps.failed({
        error_name: error instanceof Error ? error.name : typeof error,
      });
      setTimeout(() => void sayUnsetAddress(deps), deps.retryMs).unref();
    },
  );
}
