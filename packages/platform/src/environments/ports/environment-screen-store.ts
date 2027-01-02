import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";
import type { EnvironmentPlan } from "../plan.ts";
import type { EnvironmentBuild } from "../rules.ts";
import type { BlockedPackage, EnvironmentFile } from "./environment-access.ts";
import type { EnvironmentKey } from "./environment-stores.ts";

export type ShownBuild = EnvironmentBuild & {
  id: string;
  plan: EnvironmentPlan;
  commitSha: string;
  finishedAt: Date | null;
  /** The command it stopped at, from 1. */
  stoppedAt: number | null;
  hosts: readonly string[];
  blocked: readonly BlockedPackage[];
  /** What nothing vouches for, without what follows a `?`. */
  unverifiedFiles: readonly string[];
  blockedFiles: readonly {
    file: string;
    reason: NonNullable<EnvironmentFile["reason"]>;
  }[];
};

/**
 * A session asked for the commands that is still at it, or that has a PR open
 * which changes them, whatever it was told since.
 */
export type EnvironmentSession = {
  /** Whether the viewer may see it. */
  seen: boolean;
  sessionId: string;
  /** Null where the viewer is not told of it. */
  agent: { id: string; name: string } | null;
  startedAt: Date;
  pullRequest: { number: number; url: string; branch: string } | null;
};

export type EnvironmentScreenRow = EnvironmentKey & {
  /** Null until the branch was read. */
  plan: EnvironmentPlan | null;
  /** What a session started now runs under; null before the scheduler said. */
  baseHash: string | null;
  askedAt: Date | null;
  wantedAt: Date;
  /** Some agent that uses it may take public packages. */
  packages: boolean;
  /** The workspace's secrets by name. Never leaves the server. */
  secretNames: readonly string[];
  latest: ShownBuild | null;
  /** What sessions start from, where it still fits. */
  ready: ShownBuild | null;
  session: EnvironmentSession | null;
};

export type EnvironmentScreenStore = {
  /** Of the repositories agents use, or of those one agent does. */
  list(of: {
    workspaceId: string;
    viewer: SessionViewer;
    minReleaseAgeDays: number;
    agentId?: string | undefined;
    repositoryId?: string;
  }): Promise<EnvironmentScreenRow[]>;
  /** Whether the session was asked for the repository's commands. */
  asked(of: { sessionId: string; repositoryId: string }): Promise<boolean>;
  /** Those of the agents whose settings block the shell. */
  shellBlocked(agentIds: readonly string[]): Promise<readonly string[]>;
  log(buildId: string): Promise<string>;
  /** Has it prepared again, once there is room. */
  again(key: EnvironmentKey): Promise<void>;
  /** Holds it for one start; false while another's holds it. */
  hold(key: EnvironmentKey): Promise<boolean>;
  /** Lets go of it, with the session that started. */
  release(key: EnvironmentKey, sessionId: string | null): Promise<void>;
};
