import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseImageRuntime } from "@werft-ai/runtime-core";

const root = join(import.meta.dir, "..");
const SCRIPT = join(root, ".github", "scripts", "restorable-runtimes.sh");

const own = {
  engine: "claude",
  sdkVersion: "0.3.334",
  cliVersion: "2.1.334",
  profileDigestScheme: 2,
};
const old = { ...own, sdkVersion: "0.3.319", cliVersion: "2.1.319" };

function run(args: string[]) {
  const result = Bun.spawnSync(["bash", SCRIPT, ...args]);
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

function scratch<T>(body: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "restorable-"));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A compat run's out dir: the stage it reached and, once read, both builds. */
function compatOut(dir: string, stage: string, builds?: unknown): string {
  const out = join(dir, "compat");
  mkdirSync(out);
  writeFileSync(join(out, "stage"), `${stage}\n`);
  if (builds !== undefined) {
    writeFileSync(join(out, "builds.json"), JSON.stringify(builds));
  }
  return out;
}

const record = (
  dir: string,
  outcome: string,
  stage: string,
  builds?: unknown,
) =>
  JSON.parse(
    run(["record", compatOut(dir, stage, builds), "v0.6.5", outcome]).out,
  );

describe("the resume test's record", () => {
  test("names the old build only when the test passed and the build is not the new one's", () => {
    scratch((dir) => {
      expect(record(dir, "success", "6", { old, new: own })).toEqual({
        release: "v0.6.5",
        restorableRuntimes: [{ sdkVersion: "0.3.319", cliVersion: "2.1.319" }],
        dropped: null,
        none: null,
      });
    });
    for (const [before, none] of [
      [own, "v0.6.5 runs the same build"],
      [{ ...old, engine: "codex" }, "v0.6.5 runs another engine"],
    ] as const) {
      scratch((dir) => {
        expect(record(dir, "success", "6", { old: before, new: own })).toEqual({
          release: "v0.6.5",
          restorableRuntimes: [],
          dropped: null,
          none,
        });
      });
    }
  });

  test("a failure names none and says where it stopped", () => {
    scratch((dir) => {
      const failed = record(dir, "failure", "6", { old, new: own });
      expect(failed.restorableRuntimes).toEqual([]);
      expect(failed.dropped.reason).toContain("ended failure in stage 6");
      expect(failed.none).toBeNull();
    });
  });

  test("a pass that left no builds to read makes no record", () => {
    scratch((dir) => {
      const result = run(["record", compatOut(dir, "6"), "v0.6.5", "success"]);
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
    });
  });
});

const names = (release: string, ...builds: (typeof own)[]) => ({
  release,
  restorableRuntimes: builds.map(({ sdkVersion, cliVersion }) => ({
    sdkVersion,
    cliVersion,
  })),
  dropped: null,
  none: null,
});
const dropped = {
  ...names("v0.6.5"),
  dropped: { reason: "the test failed" },
};
const older = { ...own, sdkVersion: "0.3.270", cliVersion: "2.1.270" };
const build = ({ sdkVersion, cliVersion }: typeof own) => ({
  sdkVersion,
  cliVersion,
});

/**
 * The records as actions/download-artifact leaves the artifacts a pattern
 * matches: one straight in the path, several in a folder each. A string is a
 * file's text as it is.
 */
function downloaded(dir: string, records: unknown[]): string {
  const path = join(dir, "restorable");
  mkdirSync(path);
  for (const [i, entry] of records.entries()) {
    const folder =
      records.length === 1 ? path : join(path, `restorable-runtimes-${i}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "restorable-runtimes.json"),
      typeof entry === "string" ? entry : JSON.stringify(entry),
    );
  }
  return path;
}

describe("the staged worker's runtime", () => {
  const merge = (dir: string, records: string) => {
    const path = join(dir, "staged");
    mkdirSync(path);
    const file = join(path, "worker.json");
    writeFileSync(
      file,
      JSON.stringify({ app: "worker", digest: "sha256:abc", runtime: own }),
    );
    const result = run(["merge", records, path]);
    return { ...result, worker: JSON.parse(readFileSync(file, "utf8")) };
  };

  test("takes the builds the records name, from one artifact or several", () => {
    for (const [records, builds] of [
      [[names("v0.6.5", old)], [old]],
      // Never the image's own build, which the runtime refuses.
      [[names("v0.6.5", old, own)], [old]],
      [
        [names("v0.6.5", old), names("v0.6.4", older)],
        [older, old],
      ],
      [[names("v0.6.5", old), dropped], [old]],
    ] as const) {
      scratch((dir) => {
        const { code, worker } = merge(dir, downloaded(dir, [...records]));
        expect(code).toBe(0);
        expect(worker.runtime.restorableRuntimes).toEqual(builds.map(build));
        expect(
          parseImageRuntime(JSON.stringify(worker.runtime)).restorableRuntimes,
        ).toEqual(builds.map(build));
        expect(worker.digest).toBe("sha256:abc");
      });
    }
  });

  test("stays as the image stamped it when the record says why it names none", () => {
    for (const [entry, why] of [
      [run(["record-no-release"]).out, "no release before this one"],
      [{ ...names("v0.6.5"), none: "the same build" }, "the same build"],
      [dropped, "the test failed"],
    ] as const) {
      scratch((dir) => {
        const { code, out, worker } = merge(dir, downloaded(dir, [entry]));
        expect(code).toBe(0);
        expect(out).toContain(why);
        expect(worker.runtime).toEqual(own);
      });
    }
  });

  test("a record that is missing, unreadable or without a reason stops every command", () => {
    for (const records of [
      [],
      [""],
      ["{"],
      [names("v0.6.5")],
      [{ ...names("v0.6.5"), restorableRuntimes: [{ sdkVersion: "0.3.319" }] }],
      [names("v0.6.5", old), ""],
    ]) {
      scratch((dir) => {
        const path = downloaded(dir, records);
        const { code, err, worker } = merge(dir, path);
        expect([records, code]).toEqual([records, 1]);
        expect(err).toContain("::error::");
        expect(worker.runtime).toEqual(own);
        expect(run(["note", path]).code).toBe(1);
      });
    }
    // The download makes no folder when nothing matches.
    scratch((dir) => {
      expect(merge(dir, join(dir, "restorable")).code).toBe(1);
    });
  });
});

describe("the candidate, before the approval", () => {
  type Listed = (typeof own)[] | undefined;
  const check = (
    records: unknown[],
    {
      worker,
      chart,
      manifest,
    }: Record<"worker" | "chart" | "manifest", Listed>,
  ) =>
    scratch((dir) => {
      const runtime = (listed: Listed) =>
        listed === undefined
          ? own
          : { ...own, restorableRuntimes: listed.map(build) };
      const write = (path: string, value: unknown) => {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), JSON.stringify(value));
      };
      write("published/worker.json", { runtime: runtime(worker) });
      write("werft/files/release-images.json", [{ runtime: runtime(chart) }]);
      write("chart-out/werft-0.6.6.values.yaml", {});
      const tar = Bun.spawnSync(
        ["tar", "-czf", "chart-out/werft-0.6.6.tgz", "werft"],
        { cwd: dir },
      );
      expect(tar.exitCode).toBe(0);
      write("release-manifest.json", { workerRuntime: runtime(manifest) });
      return run([
        "check",
        downloaded(dir, records),
        join(dir, "published"),
        join(dir, "chart-out"),
        join(dir, "release-manifest.json"),
      ]);
    });
  const all = (listed: Listed) => ({
    worker: listed,
    chart: listed,
    manifest: listed,
  });

  test("passes when all three list the builds the records name", () => {
    const both = [names("v0.6.5", old), names("v0.6.4", older)];
    expect(check([names("v0.6.5", old)], all([old])).code).toBe(0);
    expect(check(both, all([older, old])).code).toBe(0);
    expect(check([dropped], all(undefined)).code).toBe(0);
  });

  test("stops when any of the three lost one, or lists one no record names", () => {
    for (const [where, name] of [
      ["worker", "worker.json"],
      ["chart", "the chart"],
      ["manifest", "the release manifest"],
    ] as const) {
      const result = check([names("v0.6.5", old)], {
        ...all([old]),
        [where]: undefined,
      });
      expect([where, result.code]).toEqual([where, 1]);
      expect(result.err.match(/and (.*) lists/g)).toEqual([
        `and ${name} lists`,
      ]);
    }
    expect(check([dropped], all([old])).code).toBe(1);
    expect(check([], all(undefined)).code).toBe(1);
  });
});

describe("the release note", () => {
  const note = (...records: unknown[]) =>
    scratch((dir) => run(["note", downloaded(dir, records)]).out.trim());

  test("says the old release's sessions stop only when its build was left out", () => {
    const line = "v0.6.5에서 연 세션은 이 판에서 이어 가지 못하고 멈춥니다.";
    expect(note(dropped)).toBe(line);
    expect(note(names("v0.6.4", older), dropped)).toBe(line);
    expect(note(names("v0.6.5", old))).toBe("");
  });
});

describe("where the release takes the record", () => {
  type Step = {
    id?: string;
    if?: string;
    name?: string;
    run?: string;
    uses?: string;
    with?: Record<string, string>;
    env?: Record<string, string>;
    "continue-on-error"?: boolean;
  };
  type Job = {
    "continue-on-error"?: boolean;
    steps?: Step[];
  };
  const parse = (file: string) =>
    Bun.YAML.parse(readFileSync(join(root, file), "utf8")) as {
      jobs: Record<string, Job>;
    };
  const compat = parse(".github/workflows/worker-compat.yml").jobs;
  const images = parse(".github/workflows/images.yml").jobs;
  const rehearsal = parse(".github/workflows/main-rehearsal.yml").jobs;
  const runs = (job: Job | undefined) =>
    (job?.steps ?? []).map((step) => step.run ?? "");

  test("a failed resume test shows red but never fails the run that gates the release", () => {
    expect(compat.resume?.["continue-on-error"]).toBe(true);
    expect(compat.compat?.["continue-on-error"]).toBeUndefined();
    const steps = compat.resume?.steps ?? [];
    const test = steps.find((step) => step.id === "run");
    expect(test?.env?.COMPAT_RESUME).toBe("1");
    expect(test?.run).toBe("tests/compat/run.sh");
    const upload = steps.find(
      (step) => step.with?.path === "restorable/restorable-runtimes.json",
    );
    expect(upload?.if).toBe("always()");
    // A name for each leg, which the release's pattern matches.
    expect(upload?.with?.name).toBe(
      "restorable-runtimes-${{ matrix.old.name }}-${{ matrix.engine }}",
    );
    expect(upload?.with?.["if-no-files-found"]).toBe("error");
    expect(runs(compat.resume).join("\n")).toContain(
      'restorable-runtimes.sh record "$OUT" "$OLD" "$OUTCOME"',
    );
  });

  test("a run with no release to resume from leaves the record that says so", () => {
    const steps = (compat.plan?.steps ?? []).filter(
      (step) => step.if !== undefined,
    );
    expect(steps.map((step) => step.if)).toEqual([
      "steps.plan.outputs.olds == '[]'",
      "steps.plan.outputs.olds == '[]'",
    ]);
    expect(steps[0]?.run).toContain(
      "restorable-runtimes.sh record-no-release >restorable/restorable-runtimes.json",
    );
    expect(steps[1]?.with).toEqual({
      name: "restorable-runtimes-none",
      path: "restorable/restorable-runtimes.json",
      "if-no-files-found": "error",
    });
  });

  test("every job that reads the records downloads them all and may not pass without", () => {
    const own = {
      pattern: "restorable-runtimes-*",
      path: "material/restorable",
    };
    // A release reads the records of the rehearsal its images passed.
    const handed = { name: "rehearsed", path: "rehearsed" };
    for (const [job, from, command] of [
      [rehearsal.package, own, "merge material/restorable material/published"],
      [
        rehearsal.package,
        own,
        "check material/restorable material/published material/chart material/release-manifest.json",
      ],
      [
        images["release-stage"],
        handed,
        "check rehearsed/restorable digests chart-out release-manifest.json",
      ],
      [images["release-publish"], handed, "note rehearsed/restorable >note.md"],
    ] as const) {
      const steps = job?.steps ?? [];
      const download = steps.findIndex((step) => step.with?.path === from.path);
      const read = steps.findIndex((step) =>
        step.run?.includes(`restorable-runtimes.sh ${command}`),
      );
      expect(steps[download]?.with).toEqual(from);
      expect([command, read > download]).toEqual([command, true]);
      for (const step of [steps[download], steps[read]]) {
        expect(step).not.toHaveProperty("continue-on-error");
        expect(step).not.toHaveProperty("if");
      }
    }
  });

  test("the candidate is checked as release-publish will write it, before its summary", () => {
    const write = (published: string) =>
      `bun .github/scripts/release-manifest.ts ${published} chart-out release-manifest.json`;
    expect(runs(images["release-publish"])).toContain(write("published"));
    const stage = runs(images["release-stage"]);
    const at = stage.findIndex((text) =>
      text.startsWith(`${write("digests")}\n`),
    );
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(
      stage.findIndex((text) => text.includes("release-pr.ts candidate")),
    );
  });

  test("the rehearsal upgrades to what it hands a release: nothing adds a build after it", () => {
    expect(runs(rehearsal.package).join("\n")).toMatch(
      /restorable-runtimes\.sh merge[\s\S]*chart-package\.ts[\s\S]*release-manifest\.ts[\s\S]*restorable-runtimes\.sh check/,
    );
    const workflow = readFileSync(
      join(root, ".github/workflows/images.yml"),
      "utf8",
    );
    expect(workflow).not.toContain("restorable-runtimes.sh merge");
    for (const script of [
      "tests/test-ops-runtime/upgrade.sh",
      "deploy/kind/upgrade.sh",
    ]) {
      const text = readFileSync(join(root, script), "utf8");
      expect(text).toContain("restorable-runtimes.sh");
      expect(text).not.toMatch(/restorableRuntimes\s*[:=]/);
    }
  });
});
