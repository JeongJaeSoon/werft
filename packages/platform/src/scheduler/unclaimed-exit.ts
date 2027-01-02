const UNCLAIMED_EXIT = "resource exited before a worker claimed it (exit code ";

/** What the launch's row keeps of a resource that ended with no worker bound. */
export const unclaimedExit = (observed: {
  exitCode?: number;
  terminationReason?: string;
}): string =>
  `${UNCLAIMED_EXIT}${observed.exitCode ?? "unknown"}${observed.terminationReason === undefined ? "" : `, ${observed.terminationReason}`})`;

/**
 * How many workers of a launch in a row end as `leftUnclaimed` says before its
 * session is stopped over a connection no replica could read. One may have
 * met a store or key service that was away for a moment.
 */
export const UNCLAIMED_EXITS_TO_STOP = 2;

/**
 * Whether a launch last failed because its worker asked for the session until
 * it gave up asking, with no replica giving it: such a worker exits with 0.
 * Any other end of a launch says nothing of the session.
 */
export const leftUnclaimed = (lastLaunchError: string | null): boolean =>
  lastLaunchError !== null &&
  [")", ","].some((next) =>
    lastLaunchError.startsWith(`${UNCLAIMED_EXIT}0${next}`),
  );
