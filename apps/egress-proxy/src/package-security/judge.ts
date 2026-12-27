import type {
  AdvisoryList,
  PackageEcosystem,
} from "@werft-ai/system/package-advisories";
import type { DefaultBranchVersions } from "./default-branch.ts";

/** What a registry says of one version. */
export type Release = {
  /** When it was published, in ms; undefined when that cannot be read. */
  at?: number | undefined;
  /** Its files' hashes, as `packageHashes` spells them. */
  hashes?: readonly string[] | undefined;
};

/** Why a version is taken before it has waited. */
export type EarlyWay = "fix" | "lockfile";

export type Verdict =
  | { kind: "take"; early?: EarlyWay }
  | { kind: "malicious"; id: string; everyVersion: boolean }
  | { kind: "young"; at: number | undefined };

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

export type PackageJudge = ReturnType<typeof createPackageJudge>;

/**
 * Whether one package's versions may be installed. A version known to be
 * malicious never is, whatever else holds; a young one waits, but for one
 * that fixes a serious vulnerability or stands in the team's default branch.
 */
export function createPackageJudge({
  advisories,
  registry,
  name,
  wait,
  defaultBranch,
}: {
  advisories: AdvisoryList | null;
  registry: JudgedRegistry;
  name: string;
  wait: Wait;
  /** Asked only once a young version is met. */
  defaultBranch: () => Promise<DefaultBranchVersions | null>;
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
    const { at, hashes = [] } = release;
    if (wait === null || (at !== undefined && at <= wait.cutoff)) {
      return { kind: "take" };
    }
    if (advisories?.fix(ecosystem, name, version)) {
      return { kind: "take", early: "fix" };
    }
    const taken = await defaultBranch();
    return taken?.has(ecosystem, name, version, hashes)
      ? { kind: "take", early: "lockfile" }
      : { kind: "young", at };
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
