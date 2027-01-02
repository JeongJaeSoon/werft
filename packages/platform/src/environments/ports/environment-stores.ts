import type { EnvironmentPlan } from "../plan.ts";
import type { EnvironmentBuild, EnvironmentBuildState } from "../rules.ts";

export type EnvironmentKey = { workspaceId: string; repositoryId: string };

/** What the API keeps of each repository the workspace's agents use. */
export type EnvironmentPlanStore = {
  /** Takes up the repositories agents use now, and lets go of the others. */
  track(): Promise<void>;
  /** Those whose branch is to be looked at, each taken by one caller. */
  claimReads(
    limit: number,
  ): Promise<(EnvironmentKey & { branch: string; commitSha: string | null })[]>;
  savePlan(
    key: EnvironmentKey,
    read: { branch: string; commitSha: string; plan: EnvironmentPlan },
  ): Promise<void>;
  /** Has a pushed branch looked at next; how many repositories it is of. */
  pushed(push: {
    /** GitHub's own number of it. */
    repositoryId: number;
    ref: string;
  }): Promise<number>;
  /** Drops the preparations no session starts from any more; how many. */
  forget(): Promise<number>;
  /**
   * The addresses each repository's last preparation could not verify, of
   * those not kept for it.
   */
  unverified(): Promise<(EnvironmentKey & { urls: string[] })[]>;
  /** Has it prepared again at the next chance. */
  ask(key: EnvironmentKey): Promise<void>;
  /** Which of these preparations still have a use for their file. */
  standing(ids: readonly string[]): Promise<Set<string>>;
  /** Drops those made before `madeBefore` whose file is not among `stored`. */
  lost(stored: readonly string[], madeBefore: Date): Promise<void>;
};

/** One preparation as the scheduler runs it. */
export type RunningEnvironment = {
  id: string;
  operationId: string;
  image: string;
  state: EnvironmentBuildState;
  /** Its repository came down, so how it ends says something of that. */
  fetched: boolean;
  /** Its worker is done; the egress proxies have yet to say their part. */
  reportedAt: Date | null;
  startedAt: Date;
};

/** A repository with what decides when it is prepared. */
export type EnvironmentFacts = EnvironmentKey & {
  plan: EnvironmentPlan;
  commitSha: string;
  baseHash: string;
  askedAt: Date | null;
  wantedAt: Date;
  latest: (EnvironmentBuild & { stops: number }) | null;
  /** The workspace's secrets by name. Never leaves the server. */
  secretNames: readonly string[];
};

export type EnvironmentBuildStore = {
  /** The one preparation whose container may still stand. */
  standing(): Promise<RunningEnvironment | null>;
  /** The repositories with something to prepare, as `image` would run it. */
  candidates(of: {
    image: string;
    minReleaseAgeDays: number;
  }): Promise<EnvironmentFacts[]>;
  /** Null where another one stands. */
  start(
    facts: EnvironmentFacts,
    of: { image: string; stops: number },
  ): Promise<RunningEnvironment | null>;
  issueNonce(id: string): Promise<string>;
  /** Ends one whose worker did not; no-op once it has ended. */
  end(id: string, state: "stopped" | "failed"): Promise<void>;
  /** Its container is gone. */
  released(id: string): Promise<void>;
};
