import { describe, expect, test } from "bun:test";
import {
  type AdvisoryLine,
  readAdvisoryList,
  writeAdvisoryList,
} from "@werft-ai/system/package-advisories";
import type { GitHubCommitCi } from "../action/ports/github-api.ts";
import { checksOf, createPackageFindings } from "./package-findings.ts";
import type { PackageFindingsStore } from "./ports/package-findings-store.ts";
import type { RepositoryLockedVersion } from "./ports/package-records.ts";
import type { PackageVersion } from "./ports/package-security-store.ts";
import { vulnerableAmong } from "./vulnerable-packages.ts";

const flaw = (
  ecosystem: AdvisoryLine["ecosystem"],
  name: string,
  id: string,
  severity: "critical" | "high",
  version: string,
  affected: string[],
): AdvisoryLine => ({
  kind: "fix",
  ecosystem,
  name,
  id,
  version,
  flaw: { severity, affected, summary: `About ${id}` },
});

const LINES: AdvisoryLine[] = [
  flaw("npm", "example-lib", "GHSA-1", "high", "2.3.2", ["2.3.0", "2.3.1"]),
  flaw("npm", "example-lib", "GHSA-2", "critical", "2.3.1", ["2.3.0"]),
  flaw("Go", "example.com/mod", "GHSA-3", "high", "1.2.0", ["1.1.0"]),
  {
    kind: "malicious",
    ecosystem: "npm",
    name: "foo-utils",
    id: "MAL-1",
    versions: ["1.0.6"],
  },
];
const list = readAdvisoryList(
  writeAdvisoryList(LINES, {
    generated_at: "2026-12-27T00:00:00.000Z",
    sources: {},
  }),
);
if (list === null) throw new Error("the list did not read back");

describe("the vulnerable versions among those given", () => {
  test("come with every advisory, the worst first, and the one version that fixes all", () => {
    expect(
      vulnerableAmong(list, [
        ["npm", "example-lib", "2.3.0"],
        ["npm", "example-lib", "2.3.2"],
        ["npm", "other", "2.3.0"],
        ["go", "example.com/mod", "v1.1.0"],
      ]),
    ).toMatchObject([
      {
        name: "example-lib",
        version: "2.3.0",
        severity: "critical",
        fixed: "2.3.2",
        advisories: [
          { id: "GHSA-2", summary: "About GHSA-2" },
          { id: "GHSA-1" },
        ],
      },
      // As the go command writes a version.
      { registry: "go", version: "v1.1.0", fixed: "v1.2.0" },
    ]);
  });
});

describe("the checks of a pull request", () => {
  const ci = (
    runs: [status: string, conclusion: string | null][],
    truncated = false,
  ) =>
    ({
      checkRuns: runs.map(([status, conclusion]) => ({ status, conclusion })),
      workflowRuns: [],
      truncated,
    }) as unknown as GitHubCommitCi;

  test("fail with one that failed, and pass with none left", () => {
    const passed = ["completed", "success"] as [string, string];
    const failed = ["completed", "timed_out"] as [string, string];
    const running = ["in_progress", null] as [string, null];
    expect(checksOf(ci([]))).toBeNull();
    expect(checksOf(ci([passed, ["completed", "skipped"]]))).toBe("passing");
    expect(checksOf(ci([passed, running]))).toBe("running");
    expect(checksOf(ci([passed], true))).toBe("running");
    expect(checksOf(ci([running, failed]))).toBe("failing");
  });
});

type Calls = {
  notices: unknown[];
  alerts: string[];
  checked: string[];
};

function harness(
  locked: RepositoryLockedVersion[] | null,
  taken: PackageVersion[] = [],
) {
  const calls: Calls = { notices: [], alerts: [], checked: [] };
  const store = {
    trackRepositories: async () => {},
    claimLockfileReads: async () => [],
    claimChecksReads: async () => [],
    uncheckedRepositories: async () => [],
    installsChecked: async (sha256: string) => calls.checked.includes(sha256),
    markInstallsChecked: async (sha256: string) =>
      void calls.checked.push(sha256),
    versionsTaken: async (after: PackageVersion | null) =>
      after === null ? taken : [],
    raiseAlerts: async (versions) =>
      void calls.alerts.push(
        ...versions.map(
          ({ name, version, advisoryId }) => `${name}@${version} ${advisoryId}`,
        ),
      ),
    lockedOfSession: async () => locked,
    addNotices: async (_session: string, packages) =>
      void calls.notices.push(...packages.map(({ name }) => name)),
  } satisfies Partial<PackageFindingsStore>;
  let advisories: { sha256: string; list: NonNullable<typeof list> } | null = {
    sha256: "one",
    list: list as NonNullable<typeof list>,
  };
  const findings = createPackageFindings({
    store: store as unknown as PackageFindingsStore,
    gate: {
      lockfileRead: async () => null,
      pullRequestChecksRead: async () => null,
    },
    advisories: async () => advisories,
    logger: { warn: () => {} },
  });
  return {
    calls,
    findings,
    noList: () => {
      advisories = null;
    },
  };
}

const npm = (name: string, version: string): PackageVersion => ({
  registry: "npm",
  name,
  version,
});
const TOOK = [npm("example-lib", "2.3.0"), npm("safe", "1.0.0")];

describe("what follows from a session taking packages", () => {
  test("its agent is told of a vulnerable version its repositories did not hold", async () => {
    const { calls, findings } = harness([["npm", "safe", "1.0.0"]]);
    await findings.tookPackages("s", TOOK);
    expect(calls).toMatchObject({ notices: ["example-lib"], alerts: [] });
  });

  test("not of one they held already, nor while what they held is unknown", async () => {
    for (const locked of [
      [["npm", "example-lib", "2.3.0"]] as RepositoryLockedVersion[],
      null,
    ]) {
      const { calls, findings } = harness(locked);
      await findings.tookPackages("s", TOOK);
      expect(calls.notices).toEqual([]);
    }
  });

  test("a version the proxy let through and the newest list says is malicious raises an alert", async () => {
    const { calls, findings, noList } = harness([]);
    await findings.tookPackages("s", [npm("foo-utils", "1.0.6")]);
    expect(calls.alerts).toEqual(["foo-utils@1.0.6 MAL-1"]);
    noList();
    await findings.tookPackages("s", [npm("foo-utils", "1.0.6")]);
    expect(calls.alerts).toHaveLength(1);
  });
});

test("a pass checks every version taken against a list once", async () => {
  const { calls, findings } = harness(
    [],
    [npm("foo-utils", "1.0.6"), npm("foo-utils", "1.0.5")],
  );
  await findings.pass();
  await findings.pass();
  expect(calls).toMatchObject({
    alerts: ["foo-utils@1.0.6 MAL-1"],
    checked: ["one"],
  });
});
