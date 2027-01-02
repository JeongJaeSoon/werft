import type { EnvironmentPlan } from "./plan.ts";

const DAY_MS = 86_400_000;
/**
 * The rule a preparation's downloads are judged by, in its `baseHash`: what
 * was made under another is never started from, whichever release reads it.
 */
const RULE = "2:";
export const environmentBaseHash = (of: string): string => `${RULE}${of}`;
export const isRuledEnvironment = (baseHash: string): boolean =>
  baseHash.startsWith(RULE);
/** One that no longer matched what it downloaded is made anew this soon. */
const DISCARDED_FOR_MS = DAY_MS;
/** A preparation older than this is made anew, and one unused so long goes. */
export const ENVIRONMENT_KEPT_MS = 7 * DAY_MS;
/** A session asked for the commands that waits longer for a person lets go. */
export const ENVIRONMENT_ASK_WAITS_MS = DAY_MS;
/** One that asked for more addresses than these is not kept. */
export const ENVIRONMENT_FILES_MAX = 2_000;
const FIRST_RETRY_MS = 5 * 60_000;
const LAST_RETRY_MS = 6 * 60 * 60_000;

/**
 * How a preparation ended. `outside`: nothing says that some file it asked for
 * is what it should be, so what it made is not kept. `stopped`: a session
 * needed the room. That says nothing of the repository, so it is never told as
 * a failure.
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
  /** What it downloaded had changed when a session was to start from it. */
  discarded: boolean;
  /** Something was blocked, and until when where that is known. */
  blockedUntil: Date | "unknown" | null;
};

/** When the same commands are worth another try; null for no such time. */
function againFrom(latest: EnvironmentBuild): number | null {
  const { state, blockedUntil, discarded, startedAt } = latest;
  if (state === "outside" || blockedUntil === "unknown") return null;
  if (blockedUntil !== null) return blockedUntil.getTime();
  return (
    startedAt.getTime() + (discarded ? DISCARDED_FOR_MS : ENVIRONMENT_KEPT_MS)
  );
}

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
  const again = againFrom(latest);
  return (
    latest.planHash !== plan.hash ||
    latest.baseHash !== repository.baseHash ||
    (again !== null && now.getTime() >= again)
  );
}

/**
 * The day a preparation is made again though nothing changed; null where that
 * is not known, as of a repository nobody used since.
 */
export function environmentAgainAt(
  repository: Parameters<typeof environmentDue>[1],
): Date | null {
  const at = repository.latest && againFrom(repository.latest);
  return at !== null &&
    environmentDue(new Date(at), repository) &&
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
