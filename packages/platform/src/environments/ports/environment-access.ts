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
  /** When it may be had, as an ISO time; absent where that is not known. */
  until?: string;
};

/**
 * One request of a preparation to an address that is no package registry, and
 * what came. `listed`: Werft's list of files says it is what it should be.
 * `compared`: the workspace allows its address, and it is downloaded again
 * before a session starts from it. `unverified`: nothing says what it is.
 * The first two alone are in what is kept.
 */
export type EnvironmentFile = {
  verdict: "listed" | "compared" | "unverified" | "blocked";
  /** Why it was blocked: taken off the list, or not what the list says. */
  reason: "withdrawn" | "differs" | null;
  method: string;
  /** With its query, which may hold a secret: shown to nobody. */
  url: string;
  userAgent: string | null;
  accept: string | null;
  /** Null for one that was never sent on. */
  status: number | null;
  /** Where a redirect led, as `url`. */
  location: string | null;
  /** The headers that name what came. */
  told: string | null;
  /** Of what came; null where nothing did. */
  sha256: string | null;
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
        /** The egress proxy reads its downloads, under an authority it is to trust. */
        ruled: boolean;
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
  /**
   * The running preparation whose id this is, asked from the address it is
   * held to; null for any other, and for one made under an earlier rule.
   */
  asking(
    traceHash: Uint8Array,
    client: string,
  ): Promise<{ id: string; workspaceId: string } | null>;
  /**
   * Keeps what a proxy saw it ask for, before that proxy's `witnessed`.
   * False once it ended or the proxy said its part.
   */
  sawFiles(
    proxy: string,
    id: string,
    files: readonly EnvironmentFile[],
  ): Promise<boolean>;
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
  /** The addresses Werft's list vouched for when it was made. */
  listed: readonly string[];
  /** Some of its files are downloaded again first. */
  compares: boolean;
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
  /** Its files to download again, and how long its commands took. */
  compared(id: string): Promise<{ files: EnvironmentFile[]; setupMs: number }>;
  /** No session starts from it any more. */
  discard(id: string): Promise<void>;
  /** The repository one is of; null for none. */
  repositoryOf(id: string): Promise<string | null>;
  /** The session works on the repository, prepared or not: it stays in use. */
  wanted(of: { sessionId: string; repositoryId: string }): Promise<void>;
  /** The session starts from it: its packages are the session's too. */
  used(sessionId: string, environment: SessionEnvironment): Promise<void>;
};
