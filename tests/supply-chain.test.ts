import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { copyFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Audit,
  applyExceptions,
  blocking,
  findings,
  type GhsaRange,
  LOCKFILES,
  lockedVersions,
  parseExceptions,
} from "../.github/scripts/npm-audit.ts";

// Only a high or critical vulnerability with
// a fix available blocks; one without a fix is reported.

const root = join(import.meta.dir, "..");

const lockText = `{
  "lockfileVersion": 1,
  "workspaces": { "": { "name": "root" } },
  "packages": {
    "left": ["left@1.0.0", "", {}, "sha512-a"],
    "right": ["right@2.1.0", "", {}, "sha512-b"],
    "a/right": ["right@1.4.0", "", {}, "sha512-c"],
    "@scope/pkg": ["@scope/pkg@3.0.0", "", {}, "sha512-d"],
    "@werft-ai/storage": ["@werft-ai/storage@workspace:packages/storage"],
  },
}`;

const advisory = (id: string, severity: string, range: string) => ({
  url: `https://github.com/advisories/${id}`,
  title: id,
  severity,
  vulnerable_versions: range,
});
const ghsa = (name: string, range: string, fix: string | null): GhsaRange => ({
  package: { ecosystem: "npm", name },
  vulnerable_version_range: range,
  first_patched_version: fix,
});

describe("npm-audit", () => {
  test("audits every tracked bun.lock", () => {
    const listed = Bun.spawnSync(["git", "ls-files", "-z", "*bun.lock"], {
      cwd: root,
    });
    if (listed.exitCode !== 0) throw new Error(listed.stderr.toString());
    const dirs = listed.stdout
      .toString()
      .split("\0")
      .filter(Boolean)
      .map((path) => path.replace(/\/?bun\.lock$/, "") || ".");
    expect([...LOCKFILES].sort()).toEqual(dirs.sort());
  });

  test("reads every locked version, skipping workspaces", () => {
    const locked = lockedVersions(lockText);
    expect(
      Object.fromEntries([...locked].map(([k, v]) => [k, [...v]])),
    ).toEqual({
      left: ["1.0.0"],
      right: ["2.1.0", "1.4.0"],
      "@scope/pkg": ["3.0.0"],
    });
  });

  test("a fix is the patched version of the range holding the locked version", () => {
    const audit: Audit = {
      right: [advisory("GHSA-aaaa-aaaa-aaaa", "high", ">=1.0.0 <2.2.0")],
      left: [advisory("GHSA-bbbb-bbbb-bbbb", "critical", "<=1.0.0")],
      "@scope/pkg": [advisory("GHSA-cccc-cccc-cccc", "moderate", "*")],
    };
    const ranges = new Map([
      [
        "GHSA-aaaa-aaaa-aaaa",
        [
          ghsa("right", ">= 1.0.0, < 1.5.0", "1.5.0"),
          // The 2.x line has no fix yet.
          ghsa("right", ">= 2.0.0, < 2.2.0", null),
        ],
      ],
      ["GHSA-bbbb-bbbb-bbbb", [ghsa("left", "<= 1.0.0", null)]],
    ]);
    const list = findings(audit, lockedVersions(lockText), ranges);
    expect(list.map((f) => [f.package, f.version, f.fix])).toEqual([
      ["right", "2.1.0", null],
      ["right", "1.4.0", "1.5.0"],
      ["left", "1.0.0", null],
    ]);
    expect(blocking(list).map((f) => `${f.package}@${f.version}`)).toEqual([
      "right@1.4.0",
    ]);
  });

  test("a range semver cannot place still counts the package's fix", () => {
    const list = findings(
      { left: [advisory("GHSA-dddd-dddd-dddd", "high", "<2.0.0")] },
      lockedVersions(lockText),
      new Map([
        ["GHSA-dddd-dddd-dddd", [ghsa("left", "not a range", "2.0.0")]],
      ]),
    );
    expect(list.map((f) => f.fix)).toEqual(["2.0.0"]);
  });

  test("an advisory the database does not describe is an error, not a pass", () => {
    expect(() =>
      findings(
        { left: [advisory("GHSA-eeee-eeee-eeee", "high", "*")] },
        lockedVersions(lockText),
        new Map(),
      ),
    ).toThrow("no affected ranges for GHSA-eeee-eeee-eeee");
  });

  test("an exception applies to its id and package until it expires", () => {
    const list = findings(
      {
        left: [advisory("GHSA-ffff-ffff-ffff", "high", "*")],
        right: [advisory("GHSA-ffff-ffff-ffff", "high", "*")],
      },
      lockedVersions(lockText),
      new Map([
        [
          "GHSA-ffff-ffff-ffff",
          [ghsa("left", "< 9", "9.0.0"), ghsa("right", "< 9", "9.0.0")],
        ],
      ]),
    );
    const exceptions = parseExceptions(
      JSON.stringify([
        {
          id: "GHSA-ffff-ffff-ffff",
          package: "left",
          reason: "not reachable",
          expires: "2026-10-01",
        },
      ]),
    );
    const before = applyExceptions(list, exceptions, "2026-10-01");
    expect(blocking(before).map((f) => f.package)).toEqual(["right", "right"]);
    expect(before[0]?.excepted).toBe("not reachable");
    // One for a copy inside an image says nothing of a lockfile's.
    const inImage = exceptions.map((entry) => ({ ...entry, path: "/x" }));
    expect(
      blocking(applyExceptions(list, inImage, "2026-10-01")).map(
        (f) => f.package,
      ),
    ).toEqual(["left", "right", "right"]);
    const after = applyExceptions(list, exceptions, "2026-10-02");
    expect(blocking(after).map((f) => f.package)).toEqual([
      "left",
      "right",
      "right",
    ]);
  });

  test("an exception without a reason or a date is refused", () => {
    expect(() =>
      parseExceptions('[{"id":"CVE-1","package":"x","expires":"2026-10-01"}]'),
    ).toThrow("has no reason");
    expect(() =>
      parseExceptions(
        '[{"id":"CVE-1","package":"x","reason":"r","expires":"soon"}]',
      ),
    ).toThrow("not YYYY-MM-DD");
    expect(
      parseExceptions(
        readFileSync(
          join(root, ".github/vulnerability-exceptions.json"),
          "utf8",
        ),
      ),
    ).toBeArray();
  });
});

describe("supply-chain-verdict.sh", () => {
  // A copy under its own .github, so each case brings its exceptions file.
  const verdict = async (
    results: Record<string, string>,
    noVerdict: string,
    exceptions = "[]",
    env: Record<string, string> = {},
    scope = "all",
  ) => {
    const directory = await mkdtemp(join(tmpdir(), "supply-chain-"));
    const script = join(directory, ".github/scripts/supply-chain-verdict.sh");
    await mkdir(join(directory, ".github/scripts"), { recursive: true });
    await copyFile(
      join(root, ".github/scripts/supply-chain-verdict.sh"),
      script,
    );
    await writeFile(
      join(directory, ".github/vulnerability-exceptions.json"),
      exceptions,
    );
    for (const [scan, result] of Object.entries(results))
      await writeFile(join(directory, `${scan}.txt`), `${result}\n`);
    const run = Bun.spawnSync(["bash", script, directory, noVerdict, scope], {
      env: { PATH: process.env.PATH ?? "", ...env },
    });
    return { code: run.exitCode, out: run.stdout.toString() };
  };
  const all = (result: string) => ({
    "control-host-amd64": result,
    "control-host-arm64": result,
    "worker-amd64": result,
    "worker-arm64": result,
    "egress-proxy-amd64": result,
    "egress-proxy-arm64": result,
    npm: result,
  });

  test("PR scans require all amd64 images and dependencies, but not arm64", async () => {
    const scans = Object.fromEntries(
      Object.entries(all("clean")).filter(([name]) => !name.endsWith("arm64")),
    );
    expect((await verdict(scans, "fail", "[]", {}, "amd64")).code).toBe(0);
    delete scans["worker-amd64"];
    expect((await verdict(scans, "warn", "[]", {}, "amd64")).code).toBe(1);
  });

  test("a dependency-only scope requires its audit and rejects unknown scopes", async () => {
    expect(
      (await verdict({ npm: "clean" }, "fail", "[]", {}, "dependencies")).code,
    ).toBe(0);
    expect((await verdict({}, "warn", "[]", {}, "dependencies")).code).toBe(1);
    expect(
      (await verdict(all("clean"), "fail", "[]", {}, "unexpected")).code,
    ).toBe(2);
  });

  test("passes when every scan is clean", async () => {
    expect((await verdict(all("clean"), "fail")).code).toBe(0);
  });

  test("fails on a fixable finding, whatever the event", async () => {
    for (const mode of ["warn", "fail"]) {
      const run = await verdict(
        { ...all("clean"), "worker-arm64": "found 2" },
        mode,
      );
      expect(run.code).toBe(1);
      expect(run.out).toContain("::error::worker-arm64: 2 high or critical");
    }
  });

  test("a scan without an answer warns or fails by event", async () => {
    const results = { ...all("clean"), npm: "error" };
    expect((await verdict(results, "warn")).code).toBe(0);
    expect((await verdict(results, "fail")).code).toBe(1);
  });

  test("a missing result fails even where outages only warn", async () => {
    const { "worker-arm64": _, ...rest } = all("clean");
    const run = await verdict(rest, "warn");
    expect(run.code).toBe(1);
    expect(run.out).toContain("::error::worker-arm64: no result");
  });

  test("the pinned dind image is judged arch by arch on its own, and no other scope waits on it", async () => {
    for (const arch of ["amd64", "arm64"]) {
      const scan = `docker-slot-${arch}`;
      const judge = (results: Record<string, string>) =>
        verdict(results, "fail", "[]", {}, scan);
      expect((await judge({ [scan]: "clean" })).code).toBe(0);
      for (const results of [{ [scan]: "found 1" }, { [scan]: "error" }, {}]) {
        const run = await judge(results);
        expect(run.code).toBe(1);
        expect(run.out).toContain(`::error::${scan}: `);
      }
    }
    // A release retry is a manual run, and its image verdict has scope `all`.
    for (const event of ["push", "schedule", "workflow_dispatch"]) {
      const run = await verdict(
        { ...all("clean"), "docker-slot-arm64": "found 1" },
        "fail",
        "[]",
        { GITHUB_EVENT_NAME: event },
      );
      expect(run.code).toBe(0);
      expect(run.out).not.toContain("docker-slot");
    }
  });

  test("a result without its arch stands in for neither", async () => {
    const { "worker-amd64": _, "worker-arm64": __, ...rest } = all("clean");
    const run = await verdict({ ...rest, worker: "clean" }, "warn");
    expect(run.code).toBe(1);
    expect(run.out).toContain("::error::worker-amd64: no result");
    expect(run.out).toContain("::error::worker-arm64: no result");
  });

  test("an exception without a reason fails even a clean run", async () => {
    const run = await verdict(
      all("clean"),
      "warn",
      '[{"id":"CVE-1","package":"openssl","reason":"","expires":"2099-01-01"}]',
    );
    expect(run.code).toBe(1);
    expect(run.out).toContain("every entry needs id, package, reason");
    const valid =
      '[{"id":"CVE-1","package":"openssl","reason":"r","expires":"2099-01-01"}]';
    expect((await verdict(all("clean"), "fail", valid)).code).toBe(0);
  });

  test("[보안] an exception's path is one in the image, and no other key passes for it", async () => {
    const judged = async (more: Record<string, unknown>) =>
      (
        await verdict(
          all("clean"),
          "fail",
          JSON.stringify([
            {
              id: "GHSA-aaaa-aaaa-aaaa",
              package: "tar",
              reason: "r",
              expires: "2099-01-01",
              ...more,
            },
          ]),
        )
      ).code;
    expect(await judged({ path: "/app/x/package.json" })).toBe(0);
    for (const more of [
      { path: "" },
      { path: "app/x" },
      { path: null },
      { paths: ["/app/x"] },
      { Path: "/app/x" },
    ]) {
      expect(await judged(more)).toBe(1);
    }
  });

  test("refuses an unknown mode", async () => {
    expect((await verdict(all("clean"), "maybe")).code).toBe(2);
  });

  describe("image build plan", () => {
    const plan = (images: string, result: string, event = "pull_request") => ({
      IMAGES_PLAN: images,
      IMAGES_PLAN_RESULT: "success",
      IMAGES_BUILD_RESULT: result,
      GITHUB_EVENT_NAME: event,
    });
    const npmOnly = { npm: "clean" };

    test("a planned build passes only as success with every scan", async () => {
      const ok = await verdict(
        all("clean"),
        "warn",
        "[]",
        plan("build", "success"),
      );
      expect(ok.code).toBe(0);
      for (const result of ["failure", "cancelled", "skipped", ""]) {
        const run = await verdict(
          all("clean"),
          "warn",
          "[]",
          plan("build", result),
        );
        expect(run.code).toBe(1);
        expect(run.out).toContain("build was planned");
      }
    });

    test("scan artifacts do not rescue a planned build that failed", async () => {
      const run = await verdict(
        all("clean"),
        "warn",
        "[]",
        plan("build", "failure"),
      );
      expect(run.code).toBe(1);
    });

    test("a planned build with a missing scan still fails", async () => {
      const { "worker-arm64": _, ...rest } = all("clean");
      const run = await verdict(rest, "warn", "[]", plan("build", "success"));
      expect(run.code).toBe(1);
      expect(run.out).toContain("::error::worker-arm64: no result");
    });

    test("a planner that did not succeed fails, even with a valid output", async () => {
      for (const planResult of ["failure", "cancelled", "skipped", ""]) {
        for (const [images, build] of [
          ["skip", "skipped"],
          ["build", "success"],
        ] as const) {
          const run = await verdict(
            images === "skip" ? { npm: "clean" } : all("clean"),
            "warn",
            "[]",
            { ...plan(images, build), IMAGES_PLAN_RESULT: planResult },
          );
          expect(run.code).toBe(1);
          expect(run.out).toContain("image build plan finished");
        }
      }
    });

    test("an empty, missing or unknown plan fails", async () => {
      for (const images of ["", "none", "BUILD", "[]"]) {
        const run = await verdict(
          all("clean"),
          "warn",
          "[]",
          plan(images, "skipped"),
        );
        expect(run.code).toBe(1);
        expect(run.out).toContain("no valid image build plan");
      }
    });

    test("a skipped build judges only the npm audit", async () => {
      expect(
        (await verdict(npmOnly, "fail", "[]", plan("skip", "skipped"))).code,
      ).toBe(0);
      const missing = await verdict({}, "warn", "[]", plan("skip", "skipped"));
      expect(missing.code).toBe(1);
      expect(missing.out).toContain("::error::npm: no result");
    });

    test("a finding stops only the pull request that changes what the images take in", async () => {
      const judged = async (env: Record<string, string>) => {
        const run = await verdict({ npm: "found 1" }, "warn", "[]", env);
        return [run.code, run.out.match(/::(error|warning)::npm: 1 high/)?.[1]];
      };
      expect(await judged(plan("skip", "skipped"))).toEqual([0, "warning"]);
      expect(
        await judged({
          ...plan("skip", "skipped", "push"),
          GITHUB_REF: "refs/heads/main",
        }),
      ).toEqual([1, "error"]);
      const built = await verdict(
        { ...all("clean"), npm: "found 1" },
        "warn",
        "[]",
        plan("build", "success"),
      );
      expect(built.code).toBe(1);
      expect(built.out).toContain("::error::npm: 1 high or critical");
    });

    test("a planned build cannot pass with dependency scans alone", async () => {
      const run = await verdict(
        npmOnly,
        "fail",
        "[]",
        plan("build", "success"),
        "dependencies",
      );
      expect(run.code).toBe(1);
      expect(run.out).toContain("requires image scans");
    });

    // publish-main scans the digests a main push publishes, so `build` scans
    // nothing there, and `supply-chain` judges the npm audit.
    test("a main push with a planned build leaves the image scans to publish-main", async () => {
      const input = {
        ...plan("build", "success", "push"),
        GITHUB_REF: "refs/heads/main",
      };
      const run = (results: Record<string, string>, env = input) =>
        verdict(results, "warn", "[]", env, "dependencies");
      expect((await run(npmOnly)).code).toBe(0);
      expect((await run({ npm: "found 1" })).code).toBe(1);
      // Only a main push whose build succeeded: anything else is the old rule.
      for (const env of [
        { ...input, GITHUB_REF: "refs/tags/v1.2.3" },
        { ...input, GITHUB_REF: "refs/heads/feature" },
        { ...input, GITHUB_EVENT_NAME: "pull_request" },
        { ...input, GITHUB_EVENT_NAME: "schedule" },
        { ...input, IMAGES_BUILD_RESULT: "failure" },
        { ...input, IMAGES_BUILD_RESULT: "skipped" },
      ]) {
        const refused = await run(npmOnly, env);
        expect(refused.code).toBe(1);
      }
      // With the full scope it still wants the build's results.
      const full = await verdict(npmOnly, "warn", "[]", input, "all");
      expect(full.code).toBe(1);
      expect(full.out).toContain("no result");
    });

    test("a main push publish needs only the npm audit from supply-chain", async () => {
      // No IMAGES_PLAN: the publish jobs judge without a plan.
      expect(
        (await verdict(npmOnly, "fail", "[]", {}, "dependencies")).code,
      ).toBe(0);
      expect(
        (await verdict({ npm: "error" }, "fail", "[]", {}, "dependencies"))
          .code,
      ).toBe(1);
      const publish = Bun.YAML.parse(
        readFileSync(join(root, ".github/workflows/images.yml"), "utf8"),
      ) as {
        jobs: Record<string, { steps?: { name?: string; run?: string }[] }>;
      };
      const answered = publish.jobs["publish-main"]?.steps?.find(
        (step) => step.name === "Every scan answered",
      );
      expect(answered?.run).toBe(
        ".github/scripts/supply-chain-verdict.sh supply-chain-results fail dependencies",
      );
    });

    test("a main prose push may skip, but a tag or another branch may not", async () => {
      const input = {
        ...plan("skip", "skipped", "push"),
        GITHUB_REF: "refs/heads/main",
      };
      expect((await verdict(npmOnly, "fail", "[]", input)).code).toBe(0);
      for (const ref of ["refs/tags/v1.2.3", "refs/heads/feature", ""]) {
        expect(
          (await verdict(npmOnly, "fail", "[]", { ...input, GITHUB_REF: ref }))
            .code,
        ).toBe(1);
      }
    });

    test("skipping is for pull requests whose build really was skipped", async () => {
      for (const [event, result] of [
        ["push", "skipped"],
        ["schedule", "skipped"],
        ["workflow_dispatch", "skipped"],
        ["pull_request", "success"],
        ["pull_request", "failure"],
        ["pull_request", ""],
      ] as const) {
        const run = await verdict(
          npmOnly,
          "warn",
          "[]",
          plan("skip", result, event),
        );
        expect(run.code).toBe(1);
      }
    });
  });
});

describe("images.yml supply-chain", () => {
  type Job = {
    needs?: string | string[];
    if?: string;
    steps?: {
      name?: string;
      run?: string;
      env?: Record<string, string>;
      with?: { name?: string; pattern?: string };
    }[];
  };
  const workflow = Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows/images.yml"), "utf8"),
  ) as { on: Record<string, unknown>; jobs: Record<string, Job> };
  const job = workflow.jobs["supply-chain"];

  test("is one job, on pull requests, judging every build", () => {
    // Branch protection requires it by this name.
    expect(Object.keys(workflow.on)).toContain("pull_request");
    expect(job?.needs).toEqual(["plan", "build"]);
    // Skipped would count as passed.
    expect(job?.if).toBe("always()");
    expect(job?.steps?.some((step) => step.run?.includes("npm-audit.ts"))).toBe(
      true,
    );
    expect(existsSync(join(root, ".github/workflows/supply-chain.yml"))).toBe(
      false,
    );
  });

  test("scans the one dind image the chart pins, on both arches, in the daily and manual runs", async () => {
    const scan = workflow.jobs["docker-slot-scan"] as Job & {
      strategy?: { matrix?: { arch?: string[] } };
    };
    expect(scan.if).toBe(
      "needs.plan.outputs.images == 'build' && contains(fromJSON('[\"schedule\",\"workflow_dispatch\"]'), github.event_name)",
    );
    expect(scan.strategy?.matrix?.arch).toEqual(["amd64", "arm64"]);
    const command = scan.steps?.find(
      (s) => s.name === "Vulnerability scan",
    )?.run;
    if (!command) throw new Error("no docker-slot scan step");
    // The step as written, with image-scan.sh replaced by one that echoes.
    const dir = mkdtempSync(join(tmpdir(), "docker-slot-scan-"));
    const runIn = (helpers: string) => {
      mkdirSync(join(dir, "deploy/helm/werft/templates"), { recursive: true });
      mkdirSync(join(dir, ".github/scripts"), { recursive: true });
      writeFileSync(
        join(dir, "deploy/helm/werft/templates/_helpers.tpl"),
        helpers,
      );
      writeFileSync(
        join(dir, ".github/scripts/image-scan.sh"),
        'echo "scan $*"\n',
        { mode: 0o755 },
      );
      const run = Bun.spawnSync(["bash", "-c", command], {
        cwd: dir,
        env: { ARCH: "arm64", PATH: process.env.PATH ?? "" },
      });
      return { code: run.exitCode, out: run.stdout.toString() };
    };
    const chartHelpers = readFileSync(
      join(root, "deploy/helm/werft/templates/_helpers.tpl"),
      "utf8",
    );
    const pinned = chartHelpers.match(/docker:[^"]*-dind@sha256:[a-f0-9]{64}/g);
    expect(pinned).toHaveLength(1);
    expect(runIn(chartHelpers)).toEqual({
      code: 0,
      out: `scan docker-slot-arm64 ${pinned?.[0]} vulnerabilities\n`,
    });
    expect(runIn("no pin").code).toBe(1);
    expect(runIn(`${chartHelpers}\n"${pinned?.[0]}"`).code).toBe(1);
    rmSync(dir, { force: true, recursive: true });
    // The job judges what it scanned; a finding fails it.
    const verdict = scan.steps?.at(-1);
    expect(verdict?.env).toEqual({ ARCH: "${{ matrix.arch }}" });
    expect(verdict?.run).toBe(
      '.github/scripts/supply-chain-verdict.sh vulnerabilities fail "docker-slot-${ARCH}"',
    );
  });

  test("the daily issue reports the dind scans beside the image verdict", () => {
    const report = workflow.jobs["vulnerability-report"]?.steps ?? [];
    const scan = workflow.jobs["docker-slot-scan"]?.steps ?? [];
    const upload = scan.find((step) => step.with?.name)?.with?.name;
    const patterns = report.flatMap((step) => step.with?.pattern ?? []);
    expect(
      patterns.some((pattern) =>
        new Bun.Glob(pattern).match(
          (upload ?? "").replace("${{ matrix.arch }}", "arm64"),
        ),
      ),
    ).toBe(true);
    // The step as written, with the issue script replaced by one that prints.
    const dir = mkdtempSync(join(tmpdir(), "vulnerability-report-"));
    mkdirSync(join(dir, ".github/scripts"), { recursive: true });
    mkdirSync(join(dir, "vulnerabilities"));
    writeFileSync(
      join(dir, ".github/scripts/upsert-ci-issue.sh"),
      'cat "$4"\necho "$1 $5"\n',
      { mode: 0o755 },
    );
    writeFileSync(
      join(dir, "vulnerabilities/docker-slot-arm64.txt"),
      "found 18\n",
    );
    const run = Bun.spawnSync(
      ["bash", "-e", "-c", report.at(-1)?.run ?? "exit 1"],
      {
        cwd: dir,
        env: {
          PATH: process.env.PATH ?? "",
          SUPPLY_CHAIN: "success",
          DOCKER_SLOT_SCAN: "failure",
        },
      },
    );
    rmSync(dir, { force: true, recursive: true });
    expect(run.stdout.toString()).toContain("| docker-slot-arm64 | found 18 |");
    expect(run.stdout.toString()).toContain(
      "| docker-slot-amd64 | no result |",
    );
    // Each scan is a check of its own, and the failure is told first.
    expect(
      run.stdout.toString().match(/^(success|failure) \S+$/gm) ?? [],
    ).toEqual(["failure docker-slot-scan", "success supply-chain"]);
  });

  test("the build runs by the plan and the verdict reads plan and result", () => {
    const plan = workflow.jobs.plan as Job & {
      outputs?: Record<string, string>;
    };
    expect(plan.outputs?.images).toBe("${{ steps.images.outputs.images }}");
    expect(workflow.jobs.build?.needs).toBe("plan");
    // The job runs wherever the plan builds, a main push included: a skipped
    // build skips every job after supply-chain, through its always()
    // (actions/runner#491), and main stops publishing. A main push builds in
    // publish-main alone, so here it gets one stand-in leg that runs no step
    // and succeeds.
    expect(workflow.jobs.build?.if).toBe(
      "needs.plan.outputs.images == 'build'",
    );
    const matrix = (
      workflow.jobs.build as Job & {
        strategy?: { matrix?: Record<string, string> };
      }
    ).strategy?.matrix;
    const mainPush =
      "github.event_name == 'push' && github.ref == 'refs/heads/main' && '[\"none\"]'";
    expect(matrix?.app).toContain(mainPush);
    expect(matrix?.arch).toContain(mainPush);
    const steps = workflow.jobs.build?.steps ?? [];
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) {
      expect([
        "matrix.app != 'none'",
        "always() && matrix.app != 'none'",
        // The layer cache to write, which a pull request never asks.
        "matrix.app != 'none' && github.event_name != 'pull_request'",
      ]).toContain((step as { if?: string }).if ?? "");
    }
    const verdict = job?.steps?.find((step) =>
      step.run?.includes("supply-chain-verdict.sh"),
    );
    expect(verdict?.env?.IMAGES_PLAN).toBe("${{ needs.plan.outputs.images }}");
    expect(verdict?.env?.IMAGES_PLAN_RESULT).toBe("${{ needs.plan.result }}");
    expect(verdict?.env?.IMAGES_BUILD_RESULT).toBe("${{ needs.build.result }}");
    // The planner decides with the same script CI does.
    expect(JSON.stringify(plan.steps)).toContain("ci-plan.sh");
  });

  test("a pull request builds the images only when it changes an image input", () => {
    const step = (workflow.jobs.plan?.steps ?? []).find(
      (s) => (s as { id?: string }).id === "images",
    );
    const command = step?.run;
    if (!command) throw new Error("no images plan step");
    expect(step?.env).toEqual({
      DOCS_ONLY: "${{ steps.plan.outputs.docs_only }}",
      EVENT: "${{ github.event_name }}",
    });
    // paths: ci-plan.sh's list in RUNNER_TEMP; null when it wrote none.
    const decide = (
      event: string,
      paths: string[] | null,
      docsOnly = "false",
    ) => {
      const dir = mkdtempSync(join(tmpdir(), "images-plan-"));
      try {
        if (paths) {
          writeFileSync(
            join(dir, "ci-paths"),
            paths.map((path) => `${path}\0`).join(""),
          );
        }
        const output = join(dir, "output");
        writeFileSync(output, "");
        const run = Bun.spawnSync(["bash", "-e", "-c", command], {
          env: {
            PATH: Bun.env.PATH ?? "",
            RUNNER_TEMP: dir,
            GITHUB_OUTPUT: output,
            EVENT: event,
            DOCS_ONLY: docsOnly,
          },
        });
        if (run.exitCode !== 0) return `exit ${run.exitCode}`;
        return readFileSync(output, "utf8").trim();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const source = [
      "apps/control-host/src/api/x.ts",
      "apps/worker/src/workspace.ts",
      "apps/web/src/main.tsx",
      "packages/db/src/y.ts",
      "tests/images.test.ts",
    ];
    expect(decide("pull_request", source)).toBe("images=skip");
    // Every file and folder a Dockerfile takes from the repository but
    // Werft's own source: a finding only warns a pull request that skips.
    const ownSource = /^(apps|packages)(\/(web|testkit)|\/[^/]+\/src(\/.+)?)?$/;
    const taken = ["control-host", "worker", "egress-proxy"].flatMap((app) => {
      const file = readFileSync(join(root, `apps/${app}/Dockerfile`), "utf8");
      const copied = [...file.matchAll(/^COPY (.+)$/gm)]
        .map(([, line]) => (line as string).split(/\s+/))
        .filter((words) => !words.some((word) => word.startsWith("--from=")))
        .flatMap((words) =>
          words.filter((word) => !word.startsWith("--")).slice(0, -1),
        );
      const mounted = [...file.matchAll(/type=bind,source=([^,\s]+)/g)].map(
        ([, path]) => path as string,
      );
      return [...copied, ...mounted]
        .filter((path) => !ownSource.test(path))
        .map((path) => {
          // `x.g[z]` takes x.gz when it is there: the build fetches it.
          const named = path.replace(/\[(.)\]/g, "$1");
          if (named !== path) return named;
          return statSync(join(root, path)).isDirectory()
            ? `${path}/new`
            : path;
        });
    });
    expect(taken).toContain("apps/worker/python-requirements.txt");
    expect(taken).toContain("package-advisories-v1.gz");
    for (const input of [
      ...new Set(taken),
      "scripts/agent-sdk-compat/bun.lock",
      "apps/worker/src/image-runtime.ts",
      ".github/scripts/image-tools-session.ts",
      ".github/scripts/npm-audit.ts",
      ".github/scripts/package-advisories-fetch.sh",
      "apps/worker/Dockerfile",
      ".dockerignore",
      "bun.lock",
      "package.json",
      "packages/db/package.json",
      "THIRD_PARTY_NOTICES.md",
      "scripts/third-party-notices.ts",
      "scripts/image-packages.ts",
      "scripts/image-prune.sh",
      "apps/worker/git-hooks/werft-hook",
      "apps/worker/managed-settings.json",
      "packages/adapters/runtimes/registry/src/index.ts",
      ".github/workflows/images.yml",
      ".github/scripts/image-smoke.sh",
      ".github/scripts/supply-chain-verdict.sh",
      ".github/vulnerability-exceptions.json",
    ]) {
      expect({
        input,
        plan: decide("pull_request", [...source, input]),
      }).toEqual({ input, plan: "images=build" });
    }
    // No list: ci-plan.sh kept the full plan.
    expect(decide("pull_request", null)).toBe("images=build");
    expect(decide("pull_request", ["README.md"], "true")).toBe("images=skip");
    // Every other event builds whatever changed, as before.
    for (const event of ["push", "schedule", "workflow_dispatch"]) {
      expect(decide(event, source)).toBe("images=build");
    }
    expect(decide("push", ["README.md"], "true")).toBe("images=skip");
    expect(decide("pull_request", source, "")).toBe("exit 1");
  });

  test("a publish waits for it and judges its own digest the same way", () => {
    for (const name of ["publish-main"]) {
      const publish = workflow.jobs[name];
      // Every image is built as the run's one version (image-version).
      expect(publish?.needs).toEqual([
        "build",
        "supply-chain",
        "image-version",
      ]);
      // always() would publish past a failed verdict.
      expect(publish?.if).not.toContain("always()");
      const runs = publish?.steps?.map((step) => step.run ?? "") ?? [];
      const scan = runs.find((run) => run.includes("image-scan.sh"));
      expect(scan).toContain('if [ "$result" != clean ]; then');
      // `supply-chain` only warns on a main push whose scan got no answer.
      const verdict = runs.findIndex((run) =>
        run.includes("supply-chain-verdict.sh supply-chain-results fail"),
      );
      expect(verdict).toBeGreaterThan(-1);
      expect(verdict).toBeLessThan(
        runs.findIndex((run) => run.includes("image-smoke.sh")),
      );
    }
  });
});
