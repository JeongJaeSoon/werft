import { expect, test } from "bun:test";
import {
  EARLY_PACKAGE_WAYS,
  type EarlyPackageWay,
  PACKAGE_REGISTRY_NAMES,
  type PackageRegistry,
} from "@werft-ai/platform";
import {
  JUDGED_ECOSYSTEMS,
  PACKAGE_ECOSYSTEMS,
} from "@werft-ai/system/package-advisories";
import {
  fetchedFileList,
  packageAdvisoryList,
  packageAlerts,
  packageAllowances,
  packageUpdateSessions,
  packageVersions,
  repositoryDependabotAlerts,
  repositoryLockfiles,
  repositoryVulnerablePackages,
  sessionPackageNotices,
  sessionPackageVersions,
  toolVersionList,
} from "../packages/db/src/schema.ts";

/**
 * Every registry, column and early way the package checks deal with, and how
 * each is dealt with. One added to the code without a line here fails.
 */
const REGISTRIES: Record<
  PackageRegistry,
  { judgedAs: (typeof PACKAGE_ECOSYSTEMS)[number] } | { notJudged: string }
> = {
  npm: { judgedAs: "npm" },
  rubygems: { judgedAs: "RubyGems" },
  go: { judgedAs: "Go" },
  pypi: { judgedAs: "PyPI" },
  crates: { judgedAs: "crates.io" },
  maven: { judgedAs: "Maven" },
  gosum: { notJudged: "holds checksums, no module's files" },
  "pypi-files": { notJudged: "PyPI's files, judged as pypi by their name" },
  "crates-files": { notJudged: "crates.io's files, judged as crates" },
  "maven-copy": { notJudged: "no session reads it: it dates Maven's versions" },
  "tools-node": { notJudged: "only what the list of tool versions holds" },
  "tools-github": { notJudged: "only what the list of tool versions holds" },
};

const COLUMNS = {
  package_advisory_list: {
    table: packageAdvisoryList,
    columns: {
      id: "the one row",
      content: "public: the list as published",
      sha256: "of the list",
      generatedAt: "when the list was made",
      triedAt: "when a newer one was last looked for",
      failing: "whether that try failed",
      checkedSha256: "of the list the versions taken were last judged by",
    },
  },
  tool_version_list: {
    table: toolVersionList,
    columns: {
      id: "the one row",
      content: "public: the list as published",
      sha256: "of the list",
      generatedAt: "when the list was made",
      triedAt: "when a newer one was last looked for",
      failing: "whether that try failed",
    },
  },
  fetched_file_list: {
    table: fetchedFileList,
    columns: {
      id: "the one row",
      content: "public: the list as published",
      sha256: "of the list",
      generatedAt: "when the list was made",
      triedAt: "when a newer one was last looked for",
      failing: "whether that try failed",
    },
  },
  package_versions: {
    table: packageVersions,
    columns: {
      registry: "public name",
      name: "a public package's name",
      version: "a public package's version",
      firstInstalledAt: "time",
      lastInstalledAt: "time",
    },
  },
  session_package_versions: {
    table: sessionPackageVersions,
    columns: {
      sessionId: "goes with the session",
      registry: "public name",
      name: "a public package's name",
      version: "a public package's version",
      early: "one of EARLY_WAYS",
      installedAt: "time",
    },
  },
  package_allowances: {
    table: packageAllowances,
    columns: {
      id: "of the allowance",
      workspaceId: "whose sessions it is for",
      registry: "public name",
      name: "a public package's name",
      version: "a public package's version, or * for all",
      reason: "one of PackageHoldReason",
      allowedByUserId: "the owner",
      allowedAt: "time",
      until: "time",
      endedAt: "time it was taken back",
    },
  },
  package_alerts: {
    table: packageAlerts,
    columns: {
      id: "of the alert",
      workspaceId: "whose sessions installed it",
      registry: "public name",
      name: "a public package's name",
      version: "a public package's version",
      advisoryId: "public",
      installedAt: "time, of no named session",
      foundAt: "time",
      resolvedByUserId: "the owner",
      resolvedAt: "time",
    },
  },
  repository_lockfiles: {
    table: repositoryLockfiles,
    columns: {
      workspaceId: "whose repository it is",
      repositoryId: "of the catalog",
      commitSha: "of the default branch",
      versions: "public packages in its lockfiles",
      whole: "whether every lockfile was read",
      readAt: "time",
      triedAt: "time",
      checkedSha256: "of the list they were last judged by",
      updateClaimedAt: "time",
    },
  },
  repository_vulnerable_packages: {
    table: repositoryVulnerablePackages,
    columns: {
      workspaceId: "whose repository it is",
      repositoryId: "of the catalog",
      registry: "public name",
      name: "a public package's name",
      version: "a public package's version",
      severity: "critical or high",
      fixed: "a public package's version",
      advisories: "public",
    },
  },
  repository_dependabot_alerts: {
    table: repositoryDependabotAlerts,
    columns: {
      workspaceId: "whose agents or sessions use the repository",
      repositoryId: "of the catalog",
      state: "one of DependabotAlertsState",
      packages: "of the repository, for the workspace's owners",
      readAt: "time",
      triedAt: "time",
      answeredAt: "time",
    },
  },
  package_update_sessions: {
    table: packageUpdateSessions,
    columns: {
      sessionId: "goes with the session",
      repositoryId: "of the catalog",
      startedAt: "time",
      checks: "one of PullRequestChecks",
      checksAt: "time",
    },
  },
  session_package_notices: {
    table: sessionPackageNotices,
    columns: {
      sessionId: "goes with the session",
      registry: "public name",
      name: "a public package's name",
      version: "a public package's version",
      severity: "critical or high",
      advisoryId: "public",
      fixed: "a public package's version",
      toldAttemptId: "of the session",
      toldAt: "time",
      createdAt: "time",
    },
  },
};

const EARLY_WAYS: Record<EarlyPackageWay, string> = {
  fix: "a reviewed critical or high advisory names it as its fix",
  lockfile: "a lockfile on the team's default branch holds it",
};

test("every registry of the packages route is judged, or says why it is not", () => {
  expect(Object.keys(REGISTRIES).sort()).toEqual(
    [...PACKAGE_REGISTRY_NAMES].sort(),
  );
  const judged = Object.entries(REGISTRIES).flatMap(([name, how]) =>
    "judgedAs" in how ? [[name, how.judgedAs]] : [],
  );
  expect(Object.fromEntries(judged)).toEqual(JUDGED_ECOSYSTEMS);
  expect(judged.map(([, ecosystem]) => ecosystem).sort()).toEqual(
    [...PACKAGE_ECOSYSTEMS].sort(),
  );
});

test("every column the records keep is one named here", () => {
  for (const { table, columns } of Object.values(COLUMNS)) {
    // A table is its columns by name, and drizzle's own `enableRLS`.
    expect(Object.keys(table).filter((key) => key !== "enableRLS")).toEqual(
      Object.keys(columns),
    );
  }
});

test("every way in before the wait is one named here", () => {
  expect(Object.keys(EARLY_WAYS)).toEqual([...EARLY_PACKAGE_WAYS]);
});
