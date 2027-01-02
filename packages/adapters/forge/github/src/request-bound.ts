import type { Octokit } from "@octokit/core";

/** What is left of the request this work is for; none outside one. */
export type RequestBound = () =>
  | { remainingMs(): number; signal: AbortSignal }
  | undefined;

type Bounded = { signal?: AbortSignal; remainingMs?: () => number };

/**
 * `octokit`, its requests cut once the one that made them has passed its
 * deadline. Read as a request is made: it may then wait in a queue that
 * another request drains.
 */
export function boundedBy<Client extends Octokit>(
  octokit: Client,
  bound: RequestBound | undefined,
): Client {
  if (bound === undefined) return octokit;
  octokit.hook.before("request", (options) => {
    const within = bound();
    if (within === undefined) return;
    const request = options.request as Bounded & { shared?: boolean };
    request.remainingMs = () => within.remainingMs();
    // What others wait for too is not theirs to cut.
    if (request.shared !== true) request.signal = within.signal;
  });
  return octokit;
}

/** Whether a wait of `seconds` still ends inside the request it is for. */
export const fitsRequest = (options: { request?: object }, seconds: number) =>
  seconds * 1000 <
  ((options.request as Bounded | undefined)?.remainingMs?.() ??
    Number.POSITIVE_INFINITY);
