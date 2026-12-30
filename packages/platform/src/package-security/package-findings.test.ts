import { describe, expect, test } from "bun:test";
import {
  type AdvisoryLine,
  readAdvisoryList,
  writeAdvisoryList,
} from "@werft-ai/system/package-advisories";
import type {
  GitHubCommitCi,
  GitHubDependabotAlert,
} from "../action/ports/github-api.ts";
import {
  type GitHubLockfileReadGate,
  GitHubPermissionError,
} from "../github/ports/github-gate.ts";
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
  {
    kind: "malicious",
    ecosystem: "npm",
    name: "bar-utils",
    id: "MAL-2",
    versions: ["2.0.0"],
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
  /** The repositories worked out, and those left for the next pass. */
  worked: string[];
  forgotten: string[];
  logged: string[];
};
type Unchecked = Awaited<
  ReturnType<PackageFindingsStore["uncheckedRepositories"]>
>[number];

const WORKSPACE = crypto.randomUUID();
const repositoryOf = (
  repositoryId: string,
  versions: RepositoryLockedVersion[] = [],
): Unchecked => ({
  workspaceId: WORKSPACE,
  repositoryId,
  commitSha: `head of ${repositoryId}`,
  versions,
});

function harness(
  locked: RepositoryLockedVersion[] | null,
  taken: PackageVersion[] = [],
  repositories: Unchecked[] = [],
  /** By repository, the lockfile its default branch has; null, unreadable. */
  lockfiles: Record<string, string | null> = {},
) {
  const saved: Record<string, unknown> = {};
  const calls: Calls = {
    notices: [],
    alerts: [],
    checked: [],
    worked: [],
    forgotten: [],
    logged: [],
  };
  /** The parts of the store that are down, and the names an alert fails for. */
  const down = new Set<string>();
  const failing = (part: string) => {
    if (down.has(part)) throw new Error(`${part} is down`);
  };
  const store = {
    trackRepositories: async () => failing("track"),
    claimLockfileReads: async () => {
      failing("lockfiles");
      return Object.keys(lockfiles).map((repositoryId) => ({
        workspaceId: WORKSPACE,
        repositoryId,
        commitSha: null,
      }));
    },
    saveLockfiles: async ({ repositoryId }, { versions, whole }) => {
      saved[repositoryId] = { versions, whole };
    },
    claimChecksReads: async () => {
      failing("checks");
      return [];
    },
    uncheckedRepositories: async (_sha256, limit, after) => {
      failing("unchecked");
      const from = repositories.findIndex(
        ({ repositoryId }) => repositoryId === after?.repositoryId,
      );
      return repositories.slice(from + 1, from + 1 + limit);
    },
    saveVulnerable: async ({ repositoryId }) => {
      failing(repositoryId);
      calls.worked.push(repositoryId);
    },
    forgetChecked: async ({ repositoryId }) =>
      void calls.forgotten.push(repositoryId),
    installsChecked: async (sha256: string) => calls.checked.includes(sha256),
    markInstallsChecked: async (sha256: string) =>
      void calls.checked.push(sha256),
    versionsTaken: async (after: PackageVersion | null, limit: number) => {
      const from = after === null ? 0 : taken.indexOf(after) + 1;
      return taken.slice(from, from + limit);
    },
    raiseAlerts: async (versions) => {
      for (const { name, version, advisoryId } of versions) {
        failing(`${name}@${version}`);
        calls.alerts.push(`${name}@${version} ${advisoryId}`);
      }
    },
    lockedOfSession: async () => locked,
    addNotices: async (_session: string, packages) =>
      void calls.notices.push(...packages.map(({ name }) => name)),
  } satisfies Partial<PackageFindingsStore>;
  let advisories: { sha256: string; list: NonNullable<typeof list> } | null = {
    sha256: "one",
    list: list as NonNullable<typeof list>,
  };
  const stopping = new AbortController();
  const findings = createPackageFindings({
    stopping: stopping.signal,
    store: store as unknown as PackageFindingsStore,
    gate: {
      lockfileRead: async ({ repositoryId }) =>
        ({
          getRepository: async () => ({ id: 1, defaultBranch: "main" }),
          getBranchHead: async () => ({ commitSha: "head" }),
          history: {
            files: async () => ({
              files: [{ path: "package-lock.json", sha: "blob", size: 1 }],
              whole: true,
            }),
          },
          readBlob: async () => {
            const text = lockfiles[repositoryId];
            if (text == null) throw new Error("not read");
            return new TextEncoder().encode(text);
          },
        }) as unknown as Awaited<
          ReturnType<GitHubLockfileReadGate["lockfileRead"]>
        >,
      pullRequestChecksRead: async () => null,
      dependabotAlertsRead: async () => null,
    },
    advisories: async () => advisories,
    logger: { warn: (message) => void calls.logged.push(message) },
  });
  return {
    calls,
    saved,
    down,
    stopping,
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

describe("the lockfiles of repositories", () => {
  const lockfile = (packages: Record<string, string>) =>
    JSON.stringify({
      lockfileVersion: 3,
      packages: Object.fromEntries(
        Object.entries(packages).map(([name, version]) => [
          `node_modules/${name}`,
          {
            version,
            resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
          },
        ]),
      ),
    });

  test("are kept with what a registry could serve, each saying whether all was read, but for one that could not be", async () => {
    const { calls, saved, findings } = harness([], [], [], {
      down: null,
      odd: lockfile({
        fine: "1.0.0",
        "nul\u0000": "1.0.0",
        "half\ud800": "1.0.0",
        ["n".repeat(513)]: "1.0.0",
        long: `1.0.0-${"v".repeat(256)}`,
      }),
      broken: "{",
    });
    // A session's versions are told of though a lockfile was not read.
    await findings.tookPackages("s", TOOK);
    expect(saved).toEqual({
      odd: { versions: [["npm", "fine", "1.0.0"]], whole: true },
      broken: { versions: [], whole: false },
    });
    expect(calls.notices).toEqual(["example-lib"]);
  });

  test("and the checks of pull requests that GitHub has not answered for are not waited for as the server stops", async () => {
    const key = { workspaceId: WORKSPACE, repositoryId: "app" };
    for (const due of ["lockfiles", "checks"]) {
      const stopping = new AbortController();
      const done: string[] = [];
      const silence = () => {
        setTimeout(() => stopping.abort(), 5);
        return new Promise<never>(() => {});
      };
      await createPackageFindings({
        stopping: stopping.signal,
        store: {
          trackRepositories: async () => {},
          claimLockfileReads: async () =>
            due === "lockfiles" ? [{ ...key, commitSha: null }] : [],
          claimChecksReads: async () =>
            due === "checks"
              ? [{ ...key, sessionId: "s", pullRequest: 1 }]
              : [],
          saveLockfiles: async () => void done.push("lockfiles"),
          saveChecks: async () => void done.push("checks"),
        } as unknown as PackageFindingsStore,
        gate: {
          lockfileRead: silence,
          pullRequestChecksRead: silence,
        } as unknown as Parameters<typeof createPackageFindings>[0]["gate"],
        advisories: async () => null,
        logger: { warn: (message) => void done.push(message) },
      }).pass();
      expect([due, stopping.signal.aborted, done]).toEqual([due, true, []]);
    }
  });
});

describe("a pass", () => {
  const MALICIOUS = [
    npm("foo-utils", "1.0.6"),
    npm("bar-utils", "2.0.0"),
    npm("foo-utils", "1.0.5"),
  ];
  const ALERTS = ["foo-utils@1.0.6 MAL-1", "bar-utils@2.0.0 MAL-2"];
  const many = Array.from({ length: 23 }, (_, at) => repositoryOf(`r${at}`));

  test("works out every other repository, and tells of what is malicious, where one repository fails", async () => {
    const { calls, down, findings } = harness([], MALICIOUS, many);
    down.add("r0").add("r11");
    await findings.pass();
    expect(calls.worked).toEqual(
      many
        .map(({ repositoryId }) => repositoryId)
        .filter((id) => id !== "r0" && id !== "r11"),
    );
    expect(calls.forgotten).toEqual(["r0", "r11"]);
    expect(calls).toMatchObject({ alerts: ALERTS, checked: ["one"] });
    expect(calls.logged).toHaveLength(2);
  });

  test.each(["track", "lockfiles", "checks", "unchecked"])(
    "tells of what is malicious with the %s part down",
    async (part) => {
      const { calls, down, findings } = harness([], MALICIOUS);
      down.add(part);
      await findings.pass();
      expect(calls).toMatchObject({ alerts: ALERTS, checked: ["one"] });
    },
  );

  test("raises the other alerts where one fails, and that one at a later pass", async () => {
    const { calls, down, findings } = harness([], MALICIOUS);
    down.add("foo-utils@1.0.6");
    await findings.pass();
    expect(calls).toMatchObject({ alerts: ALERTS.slice(1), checked: [] });
    down.clear();
    await findings.pass();
    expect(calls.alerts).toContain("foo-utils@1.0.6 MAL-1");
    expect(calls.checked).toEqual(["one"]);
  });

  test("looks at every version taken, however many there are", async () => {
    const taken = Array.from({ length: 4_100 }, (_, at) =>
      npm(`safe-${at}`, "1.0.0"),
    );
    const { calls, findings } = harness([], [...taken, ...MALICIOUS]);
    await findings.pass();
    expect(calls).toMatchObject({ alerts: ALERTS, checked: ["one"] });
  });

  test("that was stopped does not say it checked every version", async () => {
    const taken = Array.from({ length: 2_000 }, (_, at) =>
      npm(`safe-${at}`, "1.0.0"),
    );
    const { calls, findings, stopping } = harness([], [...taken, ...MALICIOUS]);
    stopping.abort();
    await findings.pass();
    expect(calls).toMatchObject({ alerts: [], checked: [] });
  });
});

describe("the Dependabot alerts of repositories", () => {
  const ALERT: GitHubDependabotAlert = {
    ecosystem: "NPM",
    name: "lib",
    requirement: "= 2.3.0",
    severity: "HIGH",
    fixed: "2.3.2",
    advisory: { id: "GHSA-1", summary: "One" },
    pullRequest: null,
  };
  type Answer =
    | GitHubDependabotAlert[]
    | null
    | "no app"
    // GitHub never answers, for the alerts or for the token to ask with.
    | "silent"
    | "no token"
    | Error;

  /** Reads those of `answers`, by repository, till none is due. */
  async function read(
    answers: Record<string, Answer>,
    /** Aborted soon after GitHub is asked about one it never answers for. */
    stopping = new AbortController(),
  ) {
    const due = Object.keys(answers);
    const saved: Record<string, unknown> = {};
    const logged: string[] = [];
    const silence = () => {
      // Once the others were answered.
      setTimeout(() => stopping.abort(), 5);
      return new Promise<never>(() => {});
    };
    const findings = createPackageFindings({
      stopping: stopping.signal,
      store: {
        releaseDependabotRead: async ({
          repositoryId,
        }: {
          repositoryId: string;
        }) => void due.push(repositoryId),
        claimDependabotReads: async (limit: number) =>
          due
            .splice(0, limit)
            .map((repositoryId) => ({ workspaceId: WORKSPACE, repositoryId })),
        saveDependabotAlerts: async (
          { repositoryId }: { repositoryId: string },
          state: string,
          packages?: { name: string }[],
        ) => {
          saved[repositoryId] = packages
            ? [state, ...packages.map(({ name }) => name)]
            : state;
        },
      } as unknown as PackageFindingsStore,
      gate: {
        dependabotAlertsRead: async ({
          repositoryId,
        }: {
          repositoryId: string;
        }) => {
          const answer = answers[repositoryId] as Answer;
          if (answer instanceof GitHubPermissionError) throw answer;
          if (answer === "no token") return silence();
          return answer === "no app"
            ? null
            : {
                getDependabotAlerts: async () => {
                  if (answer === "silent") return silence();
                  if (answer instanceof Error) throw answer;
                  return answer;
                },
              };
        },
      } as unknown as Parameters<typeof createPackageFindings>[0]["gate"],
      advisories: async () => null,
      logger: { warn: (message) => void logged.push(message) },
    });
    await findings.readDependabotAlerts();
    return { saved, logged, left: due.length, due };
  }

  test("are kept, or why there are none, and only a failure is logged", async () => {
    const { saved, logged } = await read({
      read: [ALERT, { ...ALERT, name: "n".repeat(513) }],
      clean: [],
      off: null,
      elsewhere: "no app",
      refused: new GitHubPermissionError("vulnerability_alerts"),
      down: new Error("no answer"),
    });
    expect(saved).toEqual({
      read: ["read", "lib"],
      clean: ["read"],
      off: "off",
      elsewhere: "off",
      refused: "not_permitted",
      down: "failed",
    });
    expect(logged).toHaveLength(1);
  });

  const many = (first: Answer) =>
    Object.fromEntries(
      Array.from({ length: 23 }, (_, at) => [`r${at}`, at === 0 ? first : []]),
    );

  test("are read till none is due, past a repository that refuses", async () => {
    const refusal = new GitHubPermissionError("vulnerability_alerts");
    expect((await read(many(refusal))).left).toBe(0);
  });

  test("wait for the next pass once GitHub fails, or the server stops", async () => {
    expect((await read(many(new Error("no answer")))).left).toBe(13);
    const stopped = new AbortController();
    stopped.abort();
    expect((await read(many([]), stopped)).left).toBe(23);
  });

  test.each(["silent", "no token"] as const)(
    "that GitHub has not answered for as the server stops are not waited for, and due again: %s",
    async (answer) => {
      expect(await read({ clean: [], waited: answer })).toMatchObject({
        saved: { clean: ["read"] },
        logged: [],
        due: ["waited"],
      });
    },
  );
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
