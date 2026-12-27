import type { ProxyLogger } from "./logger.ts";

// What this proxy starts and waits for nowhere. Many sessions share the
// process, and a failure nothing caught ends it (`logUncaught`), so each is
// caught here and ends only what it was for. unawaited.test.ts fails for one
// started any other way.

/**
 * The line of a failure that ends only what it was for. Its message may say
 * what was asked for or with which key, so the line has its name and where in
 * the code it came from.
 */
export function failedAlone(
  logger: ProxyLogger,
  work: string,
  error: unknown,
): void {
  const { name, stack } =
    error instanceof Error ? error : { name: "error", stack: undefined };
  logger.error("Work in the proxy failed; only what it served ends", {
    work,
    error: name,
    at: /^\s+at .*?([\w.-]+:\d+:\d+)\)?$/m.exec(stack ?? "")?.[1] ?? null,
  });
}

/** Runs `work`; `failed` ends what it was for, and is never told a success. */
export function unawaited(
  logger: ProxyLogger,
  name: string,
  work: () => unknown,
  failed: () => void = () => {},
): void {
  const told = (error: unknown) => failedAlone(logger, name, error);
  (async () => {
    await work();
  })()
    .catch((error: unknown) => {
      // Closed before it is told: a line that cannot be written holds nothing open.
      try {
        failed();
      } finally {
        told(error);
      }
    })
    .catch(() => {});
}

/** As `unawaited`, `ms` from now. */
export function later(
  logger: ProxyLogger,
  name: string,
  ms: number,
  failed: () => void,
  work: () => unknown,
): ReturnType<typeof setTimeout> {
  return setTimeout(() => unawaited(logger, name, work, failed), ms);
}

/**
 * `send` as one a caller need not wait for: it never rejects, and is in
 * `sending` until it is over.
 */
export function awaited<A extends unknown[]>(
  logger: ProxyLogger,
  name: string,
  sending: Set<Promise<void>>,
  send: (...args: A) => Promise<void>,
): (...args: A) => Promise<void> {
  return (...args) => {
    const sent: Promise<void> = send(...args)
      .catch((error: unknown) => failedAlone(logger, name, error))
      .finally(() => sending.delete(sent));
    sending.add(sent);
    return sent;
  };
}
