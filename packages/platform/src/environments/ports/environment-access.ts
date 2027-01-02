import type { EnvironmentPlan } from "../plan.ts";
import type { EnvironmentKey } from "./environment-stores.ts";

/** One preparation, as its worker's credential stands for it. */
export type PreparationRun = EnvironmentKey & {
  id: string;
  commitSha: string;
  plan: EnvironmentPlan;
  /** Its repository was fetched: nothing gives it that again. */
  fetched: boolean;
};

export type EnvironmentPackage = {
  registry: string;
  name: string;
  version: string;
  early: "fix" | "lockfile" | null;
};

/** A package the rules kept from a preparation; `*` is every version. */
export type BlockedPackage = {
  name: string;
  version: string;
  reason: "known_malware" | "release_too_new";
};

/** What the worker of a preparation says came of it. */
export type EnvironmentOutcome = {
  log: string;
  arch: string;
} & (
  | { kind: "made"; sha256: string; size: number }
  /** `at` is the command it stopped at, from 1; null before the first. */
  | { kind: "failed"; at: number | null; exitCode: number | null }
);

/**
 * What a proxy refused this address from `forMs` ago until `endedMs` ago: the
 * address may be another worker's since.
 */
export type EnvironmentQuestion = {
  id: string;
  client: string;
  forMs: number;
  endedMs: number;
};

export type EnvironmentWitness = {
  id: string;
  /**
   * False when it lost a record, started after the preparation did, or could
   * not get an answer a registry owed: that says nothing of the repository.
   */
  complete: boolean;
  /** The hosts it refused. */
  hosts: readonly string[];
  /** It refused a package, or a repository. */
  refused: boolean;
};

/** What is asked with a preparation's own credentials, never a session's. */
export type EnvironmentRunStore = {
  /** Trades the one-time credential, once, for the one that goes on. */
  claim(nonceHash: Uint8Array): Promise<
    | (PreparationRun & {
        token: string;
        traceId: string;
      })
    | null
  >;
  /** Null for any other token and once it ended. */
  run(tokenHash: Uint8Array): Promise<PreparationRun | null>;
  /** Shuts the repository to it. */
  fetched(tokenHash: Uint8Array): Promise<boolean>;
  /** Keeps what it took; false for a token that is none of a preparation. */
  took(
    tokenHash: Uint8Array,
    packages: readonly EnvironmentPackage[],
  ): Promise<boolean>;
  /** Keeps a package it was refused; false for a token of anything else. */
  held(tokenHash: Uint8Array, block: BlockedPackage): Promise<boolean>;
  /** Whether the egress trace id is a preparation's. */
  traced(traceHash: Uint8Array): Promise<boolean>;
  /** Holds its requests to the address first seen; null for no such id. */
  bind(
    traceHash: Uint8Array,
    client: string,
  ): Promise<"bound" | "elsewhere" | null>;
  /**
   * Keeps what the worker says. It ends once every egress proxy that ran
   * meanwhile said what it refused (`witnessed`).
   */
  finish(tokenHash: Uint8Array, outcome: EnvironmentOutcome): Promise<boolean>;
  /** What an egress proxy has yet to say of one that finished. */
  asked(proxy: string): Promise<EnvironmentQuestion | null>;
  witnessed(proxy: string, witness: EnvironmentWitness): Promise<void>;
};

/** What a session may start from. */
export type SessionEnvironment = {
  id: string;
  workspaceId: string;
  sha256: string;
  size: number;
  /** When it was made. */
  madeAt: Date;
  packages: readonly EnvironmentPackage[];
};

export type SessionEnvironmentStore = {
  /**
   * The preparation the session's attempt may start the repository from:
   * only of its own workspace, of a repository its agent may use now, and
   * made under what the session runs under. Null for anything else.
   */
  find(of: {
    sessionId: string;
    attemptId: string;
    repositoryId: string;
    minReleaseAgeDays: number;
    /** Absent, asked again for one already judged by it. */
    arch?: string;
  }): Promise<SessionEnvironment | null>;
  /** The repository one is of; null for none. */
  repositoryOf(id: string): Promise<string | null>;
  /** The session works on the repository, prepared or not: it stays in use. */
  wanted(of: { sessionId: string; repositoryId: string }): Promise<void>;
  /** The session starts from it: its packages are the session's too. */
  used(sessionId: string, environment: SessionEnvironment): Promise<void>;
};
