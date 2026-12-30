import {
  type AdvisoryList,
  JUDGED_ECOSYSTEMS,
  type JudgedRegistry,
  packageNameKey,
  packageVersionKey,
  packageVersionOrder,
} from "@werft-ai/system/package-advisories";
import type {
  RepositoryLockedVersion,
  VulnerablePackage,
} from "./ports/package-records.ts";

export const ecosystemOf = (registry: string) =>
  Object.hasOwn(JUDGED_ECOSYSTEMS, registry)
    ? JUDGED_ECOSYSTEMS[registry as JudgedRegistry]
    : null;

/** What stands for the same version however a lockfile or a registry spells it. */
export function packageKey(
  registry: string,
  name: string,
  version?: string,
): string {
  const ecosystem = ecosystemOf(registry);
  return JSON.stringify(
    ecosystem === null
      ? [registry, name, version]
      : [
          registry,
          packageNameKey(ecosystem, name),
          version && packageVersionKey(ecosystem, version),
        ],
  );
}

/**
 * Those of the versions with a known serious vulnerability that has a fix,
 * each with the one version that fixes all of its own.
 */
export function vulnerableAmong(
  list: Pick<AdvisoryList, "vulnerabilities">,
  versions: readonly RepositoryLockedVersion[],
): VulnerablePackage[] {
  return versions.flatMap(([registry, name, version]) => {
    const ecosystem = ecosystemOf(registry);
    if (ecosystem === null) return [];
    const found = list
      .vulnerabilities(ecosystem, name, version)
      .sort((a, b) => a.severity.localeCompare(b.severity));
    const [worst] = found;
    if (worst === undefined) return [];
    const fixed = found
      .map((one) => one.fixed)
      .reduce((a, b) => (packageVersionOrder(ecosystem, a, b) >= 0 ? a : b));
    return [
      {
        registry,
        name,
        version,
        severity: worst.severity,
        // The list spells a Go version without the `v` the go command asks for.
        fixed: ecosystem === "Go" ? `v${fixed}` : fixed,
        advisories: found.map(({ id, summary }) => ({ id, summary })),
      },
    ];
  });
}
