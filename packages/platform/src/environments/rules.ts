import type { EnvironmentPlan } from "./plan.ts";

const DAY_MS = 86_400_000;
/** A preparation older than this is made anew, and one unused so long goes. */
export const ENVIRONMENT_KEPT_MS = 7 * DAY_MS;
/** A session asked for the commands that waits longer for a person lets go. */
export const ENVIRONMENT_ASK_WAITS_MS = DAY_MS;
const FIRST_RETRY_MS = 5 * 60_000;
const LAST_RETRY_MS = 6 * 60 * 60_000;

/**
 * How a preparation ended. `outside`: it asked for an address that is no
 * public package registry, so what it made may lack that file and is not
 * kept. `stopped`: a session needed the room. That says nothing of the
 * repository, so it is never told as a failure.
 */
export const ENVIRONMENT_BUILD_STATES = [
  "running",
  "ready",
  "failed",
  "outside",
  "stopped",
] as const;
export type EnvironmentBuildState = (typeof ENVIRONMENT_BUILD_STATES)[number];

export type EnvironmentBuild = {
  state: EnvironmentBuildState;
  /** `EnvironmentPlan.hash` it was made from. */
  planHash: string;
  /** What else it was made under: the image, the network, the package rules. */
  baseHash: string;
  startedAt: Date;
};

/** Whether the repository is to be prepared now, its room aside. */
export function environmentDue(
  now: Date,
  repository: {
    plan: Pick<EnvironmentPlan, "commands" | "hash">;
    baseHash: string;
    /** When a manager last asked for it. */
    askedAt: Date | null;
    /** When a session last used the repository, or its plan changed. */
    wantedAt: Date;
    /** The latest preparation. */
    latest: EnvironmentBuild | null;
    /** How many in a row, up to the latest, were stopped for a session. */
    stoppedInARow: number;
  },
): boolean {
  const { plan, latest, askedAt, wantedAt } = repository;
  const since = (at: Date) => now.getTime() - at.getTime();
  if (plan.commands.length === 0 || latest?.state === "running") return false;
  if (latest !== null && askedAt !== null && askedAt > latest.startedAt) {
    return true;
  }
  if (since(wantedAt) >= ENVIRONMENT_KEPT_MS) return false;
  if (latest === null) return true;
  if (latest.state === "stopped") {
    // Each stop doubles the wait, so an installation that is always busy is
    // not for ever starting what it cannot finish.
    const wait = FIRST_RETRY_MS * 2 ** (repository.stoppedInARow - 1);
    return since(latest.startedAt) >= Math.min(wait, LAST_RETRY_MS);
  }
  if (latest.planHash !== plan.hash) return true;
  // The same commands would ask for the same address again.
  if (latest.state === "outside") return false;
  return (
    latest.baseHash !== repository.baseHash ||
    since(latest.startedAt) >= ENVIRONMENT_KEPT_MS
  );
}

/**
 * The day a preparation is made again though nothing changed; null where that
 * is not known, as of a repository nobody used since.
 */
export function environmentAgainAt(
  repository: Parameters<typeof environmentDue>[1],
): Date | null {
  if (repository.latest === null) return null;
  const at = repository.latest.startedAt.getTime() + ENVIRONMENT_KEPT_MS;
  return environmentDue(new Date(at), repository) &&
    !environmentDue(new Date(at - 1), repository)
    ? new Date(at)
    : null;
}

/**
 * Whether a session may start from a preparation. One made from an earlier
 * plan is used, and the session's own setup run makes up the difference; one
 * made under another image, CPU, network or package rule is not.
 */
export const environmentFits = (
  made: { baseHash: string; arch: string },
  session: { baseHash: string; arch: string },
): boolean => made.baseHash === session.baseHash && made.arch === session.arch;
