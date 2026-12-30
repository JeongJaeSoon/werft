import { packageVersionOrder } from "@werft-ai/system/package-advisories";
import type { GitHubDependabotAlert } from "../action/ports/github-api.ts";
import type {
  DependabotPackage,
  VulnerablePackage,
} from "./ports/package-records.ts";
import { ecosystemOf, packageKey } from "./vulnerable-packages.ts";

/** GitHub's ecosystems, by the names the rest of Werft has for their registries. */
const REGISTRY_OF: Readonly<Record<string, string>> = {
  NPM: "npm",
  PIP: "pypi",
  RUBYGEMS: "rubygems",
  GO: "go",
  MAVEN: "maven",
  RUST: "crates",
};
const SEVERITY_OF = { CRITICAL: "critical", HIGH: "high" } as const;

/** Both as one: the graver severity, the higher fix, and every advisory once. */
function together<T extends VulnerablePackage>(a: T, b: VulnerablePackage): T {
  const [worse, other] =
    a.severity.localeCompare(b.severity) <= 0 ? [a, b] : [b, a];
  const known = new Set(worse.advisories.map(({ id }) => id));
  // Maven's order reads any version of numbers and dots.
  const ecosystem = ecosystemOf(a.registry) ?? "Maven";
  return {
    ...a,
    severity: worse.severity,
    fixed:
      packageVersionOrder(ecosystem, a.fixed, b.fixed) >= 0 ? a.fixed : b.fixed,
    advisories: [
      ...worse.advisories,
      ...other.advisories.filter(({ id }) => !known.has(id)),
    ],
  };
}

/** The packages with a serious vulnerability that has a fix, each version once. */
export function dependabotPackages(
  alerts: readonly GitHubDependabotAlert[],
): DependabotPackage[] {
  const found = new Map<string, DependabotPackage>();
  for (const { severity: said, fixed, pullRequest, ...alert } of alerts) {
    if (fixed === null || (said !== "CRITICAL" && said !== "HIGH")) continue;
    const registry =
      REGISTRY_OF[alert.ecosystem] ?? alert.ecosystem.toLowerCase();
    // The go command writes a version with a `v`, which GitHub leaves out.
    const written = (version: string) =>
      registry === "go" ? `v${version.replace(/^v/, "")}` : version;
    const exact = /^=\s*(\S+)$/.exec(alert.requirement ?? "")?.[1];
    const one: DependabotPackage = {
      registry,
      name: alert.name,
      version: exact ? written(exact) : (alert.requirement ?? ""),
      exact: exact !== undefined,
      severity: SEVERITY_OF[said],
      fixed: written(fixed),
      advisories: [alert.advisory],
      pullRequest,
    };
    const key = packageKey(registry, one.name, one.version);
    const same = found.get(key);
    found.set(
      key,
      same
        ? {
            ...together(same, one),
            pullRequest: same.pullRequest ?? pullRequest,
          }
        : one,
    );
  }
  return [...found.values()];
}

/** A package to update, by which of the two found it. */
export type PackageToUpdate = VulnerablePackage & {
  /** Sessions took it and the lockfiles still hold it. */
  taken: boolean;
  /** Dependabot alerts of it. */
  alerted: boolean;
  /** Dependabot's open pull request for it: nothing else is to update it. */
  pullRequest: DependabotPackage["pullRequest"];
};

/**
 * The packages sessions took and those Dependabot alerts of, each once. An
 * alert that names no one version is of the versions known by that name.
 */
export function withAlerts(
  taken: readonly VulnerablePackage[],
  alerts: readonly DependabotPackage[],
): PackageToUpdate[] {
  const found = new Map<string, PackageToUpdate>();
  const byName = new Map<string, string[]>();
  const add = (key: string, one: PackageToUpdate) => {
    const same = found.get(key);
    if (same === undefined) {
      const name = packageKey(one.registry, one.name);
      byName.set(name, [...(byName.get(name) ?? []), key]);
    }
    found.set(
      key,
      same
        ? {
            ...together(same, one),
            alerted: true,
            pullRequest: same.pullRequest ?? one.pullRequest,
          }
        : one,
    );
  };
  for (const one of taken) {
    add(packageKey(one.registry, one.name, one.version), {
      ...one,
      taken: true,
      alerted: false,
      pullRequest: null,
    });
  }
  const exactFirst = [...alerts].sort(
    (a, b) => Number(b.exact) - Number(a.exact),
  );
  for (const { exact, ...alert } of exactFirst) {
    const { registry, name, version } = alert;
    const known = exact ? undefined : byName.get(packageKey(registry, name));
    for (const key of known ?? [packageKey(registry, name, version)]) {
      add(key, { ...alert, taken: false, alerted: true });
    }
  }
  return [...found.values()];
}
