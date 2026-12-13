import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
      });
    });
    scratch((dir) => {
      expect(
        record(dir, "success", "6", { old: own, new: own }).restorableRuntimes,
      ).toEqual([]);
    });
    scratch((dir) => {
      const other = { ...old, engine: "codex" };
      expect(
        record(dir, "success", "6", { old: other, new: own })
          .restorableRuntimes,
      ).toEqual([]);
    });
  });

  test("a failure, or a pass with no builds read, names none and says where it stopped", () => {
    scratch((dir) => {
      const failed = record(dir, "failure", "6", { old, new: own });
      expect(failed.restorableRuntimes).toEqual([]);
      expect(failed.dropped.reason).toContain("ended failure in stage 6");
    });
    scratch((dir) => {
      const unread = record(dir, "success", "4");
      expect(unread.restorableRuntimes).toEqual([]);
      expect(unread.dropped.reason).toContain("stage 4");
    });
  });
});

describe("the staged worker's runtime", () => {
  const staged = (dir: string) => {
    const path = join(dir, "staged");
    mkdirSync(path);
    writeFileSync(
      join(path, "worker.json"),
      JSON.stringify({ app: "worker", digest: "sha256:abc", runtime: own }),
    );
    return path;
  };
  const merge = (dir: string, entry: unknown) => {
    const path = staged(dir);
    const file = join(dir, "record.json");
    if (entry !== undefined) writeFileSync(file, JSON.stringify(entry));
    const result = run(["merge", file, path]);
    expect(result.code).toBe(0);
    return JSON.parse(readFileSync(join(path, "worker.json"), "utf8"));
  };

  test("takes the builds the record names, as a runtime the chart reads", () => {
    scratch((dir) => {
      const worker = merge(dir, {
        release: "v0.6.5",
        restorableRuntimes: [
          { sdkVersion: "0.3.319", cliVersion: "2.1.319" },
          { sdkVersion: "0.3.334", cliVersion: "2.1.334" },
        ],
        dropped: null,
      });
      // Never the image's own build, which the runtime refuses.
      expect(worker.runtime.restorableRuntimes).toEqual([
        { sdkVersion: "0.3.319", cliVersion: "2.1.319" },
      ]);
      expect(
        parseImageRuntime(JSON.stringify(worker.runtime)).restorableRuntimes,
      ).toEqual([{ sdkVersion: "0.3.319", cliVersion: "2.1.319" }]);
      expect(worker.digest).toBe("sha256:abc");
    });
  });

  test("stays as the image stamped it without a record or with none named", () => {
    scratch((dir) => {
      expect(merge(dir, undefined).runtime).toEqual(own);
    });
    scratch((dir) => {
      expect(
        merge(dir, {
          release: "v0.6.5",
          restorableRuntimes: [],
          dropped: { reason: "x" },
        }).runtime,
      ).toEqual(own);
    });
  });
});

describe("the release note", () => {
  const note = (entry: unknown) =>
    scratch((dir) => {
      const file = join(dir, "record.json");
      if (entry !== undefined) writeFileSync(file, JSON.stringify(entry));
      return run(["note", file]).out.trim();
    });

  test("says the old release's sessions stop only when its build was left out", () => {
    expect(
      note({
        release: "v0.6.5",
        restorableRuntimes: [],
        dropped: { reason: "x" },
      }),
    ).toBe(
      "Sessions opened on v0.6.5 cannot continue on this release and stop: its worker image did not pass the resume test.",
    );
    expect(
      note({
        release: "v0.6.5",
        restorableRuntimes: [{ sdkVersion: "0.3.319", cliVersion: "2.1.319" }],
        dropped: null,
      }),
    ).toBe("");
    expect(note(undefined)).toBe("");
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
      (step) => step.with?.name === "restorable-runtimes",
    );
    expect(upload?.if).toBe("always()");
    expect(runs(compat.resume).join("\n")).toContain(
      'restorable-runtimes.sh record "$OUT" "$OLD" "$OUTCOME"',
    );
  });

  test("both release paths name the builds before the digests are promoted", () => {
    for (const name of ["promote", "promote-release"]) {
      const list = runs(images[name]);
      const merged = list.findIndex((run) =>
        run.includes("restorable-runtimes.sh merge"),
      );
      expect(merged).toBeGreaterThan(-1);
      expect(merged).toBeLessThan(
        list.findIndex((run) => run.includes("image-promote.sh")),
      );
    }
    expect(runs(images["promote-release"]).join("\n")).toMatch(
      /release-stage\.sh[\s\S]*restorable-runtimes\.sh merge/,
    );
    // main's own promotion names none.
    const mainMerge = (images["promote-main"]?.steps ?? []).find((step) =>
      step.run?.includes("restorable-runtimes.sh merge"),
    );
    expect(mainMerge?.if).toBe(
      "startsWith(env.RELEASE_REF || github.ref, 'refs/tags/v')",
    );
  });

  test("both releases publish the note", () => {
    for (const name of ["release", "release-publish"]) {
      expect(runs(images[name]).join("\n")).toContain(
        "restorable-runtimes.sh note",
      );
    }
  });
});
