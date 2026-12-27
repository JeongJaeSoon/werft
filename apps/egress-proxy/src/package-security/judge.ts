import type {
  AdvisoryList,
  PackageEcosystem,
} from "@werft-ai/system/package-advisories";
import type { DefaultBranchVersions } from "./default-branch.ts";

export type Release = {
  /** When it was published, in ms; undefined when that cannot be read. */
  at?: number | undefined;
  /** Its files' hashes, as `packageHashes` spells them. */
  hashes?: readonly string[] | undefined;
};

/** Why a version is taken before it has waited. */
export type EarlyWay = "fix" | "lockfile";

/** Why a version waits though a lockfile on the default branch holds it. */
export type LockfileMiss = "no_hash" | "other_hash" | "not_compared";

export type Verdict =
  | { kind: "take"; early?: EarlyWay }
  | { kind: "malicious"; id: string; everyVersion: boolean }
  | {
      kind: "young";
      at: number | undefined;
      lockfile?: LockfileMiss | undefined;
    };

/** The wait on new releases; null when the installation has it off. */
export type Wait = { days: number; cutoff: number } | null;

/** The registries judged, by the ecosystem the advisory list files them in. */
export const JUDGED_ECOSYSTEMS = {
  npm: "npm",
  rubygems: "RubyGems",
  go: "Go",
  pypi: "PyPI",
  crates: "crates.io",
  maven: "Maven",
} as const satisfies Record<string, PackageEcosystem>;
export type JudgedRegistry = keyof typeof JUDGED_ECOSYSTEMS;

const algorithmOf = (hash: string) => hash.split(":", 1)[0];

export type PackageJudge = ReturnType<typeof createPackageJudge>;

/**
 * Whether one package's versions may be installed. A version known to be
 * malicious never is, whatever else holds; a young one waits, but for one
 * that fixes a serious vulnerability or is, by its hash, the one a lockfile on
 * the team's default branch holds.
 */
export function createPackageJudge({
  advisories,
  registry,
  name,
  wait,
  defaultBranch,
  hashesOf,
}: {
  advisories: AdvisoryList | null;
  registry: JudgedRegistry;
  name: string;
  wait: Wait;
  /** Asked only once a young version is met. */
  defaultBranch: () => Promise<DefaultBranchVersions | null>;
  /** Asked for a release that came without hashes, once they are needed. */
  hashesOf?:
    | ((version: string) => Promise<readonly string[] | null>)
    | undefined;
}) {
  const ecosystem = JUDGED_ECOSYSTEMS[registry];

  /** The advisory on `version`, or without one, on every version. */
  const malicious = (version?: string) => {
    const found = advisories?.malicious(ecosystem, name, version) ?? null;
    return found === null ? null : { kind: "malicious" as const, ...found };
  };

  async function verdict(version: string, release: Release): Promise<Verdict> {
    const bad = malicious(version);
    if (bad !== null) return bad;
    const { at } = release;
    if (wait === null || (at !== undefined && at <= wait.cutoff)) {
      return { kind: "take" };
    }
    if (advisories?.fix(ecosystem, name, version)) {
      return { kind: "take", early: "fix" };
    }
    const locked = (await defaultBranch())?.hashesOf(ecosystem, name, version);
    if (!locked) return { kind: "young", at };
    if (locked.size === 0) return { kind: "young", at, lockfile: "no_hash" };
    const hashes = release.hashes ?? (await hashesOf?.(version)) ?? [];
    if (hashes.some((hash) => locked.has(hash))) {
      return { kind: "take", early: "lockfile" };
    }
    // Hashes of different algorithms say nothing of each other.
    const algorithms = new Set(hashes.map(algorithmOf));
    const compared = [...locked].some((hash) =>
      algorithms.has(algorithmOf(hash)),
    );
    return {
      kind: "young",
      at,
      lockfile: compared ? "other_hash" : "not_compared",
    };
  }

  return {
    registry,
    name,
    wait,
    malicious,
    /** Whether the list names any version of the package. */
    named: advisories?.names(ecosystem, name) === true,
    verdict,
    /** The versions of a listing that are not to be offered, and why. */
    async withheld(
      releases: ReadonlyMap<string, Release>,
    ): Promise<Map<string, Exclude<Verdict, { kind: "take" }>>> {
      const held = new Map<string, Exclude<Verdict, { kind: "take" }>>();
      for (const [version, release] of releases) {
        const judged = await verdict(version, release);
        if (judged.kind !== "take") held.set(version, judged);
      }
      return held;
    },
  };
}
