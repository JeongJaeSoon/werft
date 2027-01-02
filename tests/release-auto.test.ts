import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FRAGMENT_DIR,
  fragmentNames,
  joinSections,
  parseSections,
  withVersion,
} from "../.github/scripts/changelog-release.ts";
import {
  chartVersion,
  effectiveRef,
} from "../.github/scripts/chart-package.ts";

// The merge of the release pull request adds `## vX.Y.Z` to CHANGELOG.md, and
// that push's run releases the pull request's own commit with the images and
// the chart its base passed the rehearsal of main with. These tests hold the
// job graph (order, one approval, no write before it, separate artifacts) and
// the scripts (detect, free, tag, stage) against a fake `gh` and a real git
// repository. Which commit it is and what it passed are release-pr.test.ts's
// and main-rehearsal.test.ts's.

// Many scenes are a chain of git and shell processes.
setDefaultTimeout(30_000);

const root = join(import.meta.dir, "..");
const sha = "0123456789abcdef0123456789abcdef01234567";
const script = (name: string) => join(root, ".github", "scripts", name);

type Job = {
  needs?: string | string[];
  if?: string;
  environment?: string;
  env?: Record<string, string>;
  concurrency?: { group: string; "cancel-in-progress": boolean };
  permissions?: Record<string, string>;
  steps: {
    id?: string;
    name?: string;
    run?: string;
    with?: Record<string, string | number | boolean>;
    env?: Record<string, string>;
  }[];
};

const workflow = Bun.YAML.parse(
  readFileSync(join(root, ".github/workflows/images.yml"), "utf8"),
) as { jobs: Record<string, Job> };
const { jobs } = workflow;

type Graph = Record<string, Pick<Job, "needs" | "if">>;

const needsOf = (name: string, graph: Graph = jobs): string[] => {
  const needs = graph[name]?.needs;
  return needs === undefined ? [] : [needs].flat();
};
const ancestors = (
  name: string,
  graph: Graph = jobs,
  seen = new Set<string>(),
): Set<string> => {
  for (const next of needsOf(name, graph)) {
    if (!seen.has(next)) {
      seen.add(next);
      ancestors(next, graph, seen);
    }
  }
  return seen;
};
// A job and every job that waits on it, however indirectly.
const from = (name: string): string[] =>
  Object.keys(jobs).filter((job) => job === name || ancestors(job).has(name));

// One run of the workflow: the event, the outputs its `if`s read and the job
// that fails, if any.
type Run = {
  event: string;
  ref: string;
  tag?: string;
  fails?: string;
};
const mainRef = "refs/heads/main";
const releasePush: Run = { event: "push", ref: mainRef, tag: "v1.2.3" };
const plainPush: Run = { event: "push", ref: mainRef };
const retry: Run = {
  event: "workflow_dispatch",
  ref: mainRef,
  tag: "v1.2.3",
};
const tagPush: Run = { event: "push", ref: "refs/tags/v1.2.3" };
const daily: Run = { event: "schedule", ref: mainRef };

// What GitHub does with each job's `needs` and `if`. A job whose `if` has no
// status check function waits for every job before it, indirect ones too: one
// skipped or failed job skips it, even past a job in between that ran on
// `always()` (actions/runner#491). `held` lists the jobs skipped only so.
const walk = (run: Run, graph: Graph = jobs) => {
  const result: Record<string, "success" | "failure" | "skipped"> = {};
  const held: string[] = [];
  const outputs: Record<string, Record<string, string>> = {
    plan: { images: "build", chart: "true", ops_bundle: "build" },
    "release-detect": { tag: run.tag ?? "" },
  };
  const visit = (name: string) => {
    if (result[name]) return;
    for (const need of needsOf(name, graph)) visit(need);
    const condition = graph[name]?.if ?? "true";
    const needs = Object.fromEntries(
      needsOf(name, graph).map((need) => [
        need,
        {
          result: result[need],
          outputs: Object.fromEntries(
            Object.entries(outputs[need] ?? {}).map(([key, value]) => [
              key,
              result[need] === "success" ? value : "",
            ]),
          ),
        },
      ]),
    );
    const holds = new Function(
      "github",
      "needs",
      "always",
      "cancelled",
      "contains",
      "fromJSON",
      "startsWith",
      `return (${condition.replace(/needs\.([\w-]+)/g, 'needs["$1"]')});`,
    )(
      { event_name: run.event, ref: run.ref },
      needs,
      () => true,
      () => false,
      (list: string[], item: string) => list.includes(item),
      JSON.parse,
      (value: string, prefix: string) => value.startsWith(prefix),
    );
    const waits = !/\b(always|cancelled|success|failure)\(\)/.test(condition);
    const stopped = [...ancestors(name, graph)].some(
      (before) => result[before] !== "success",
    );
    if (holds && waits && stopped) held.push(name);
    result[name] =
      !holds || (waits && stopped)
        ? "skipped"
        : run.fails === name
          ? "failure"
          : "success";
  };
  Object.keys(graph).forEach(visit);
  return { result, held };
};
const hasTag = "needs.release-detect.outputs.tag != ''";
const releaseJobs = [
  "release-gate",
  "release-stage",
  "release-approve",
  "release-tag",
  "promote-release",
  "chart-publish-release",
  "release-publish",
  "latest-release",
  "pages-release",
  "rehearsal-release",
];

describe("the release jobs of a main run", () => {
  test("nothing but release-detect runs for a main run without a version to release", () => {
    expect(jobs["release-detect"]?.if).toBe(
      "contains(fromJSON('[\"push\",\"workflow_dispatch\"]'), github.event_name) && github.ref == 'refs/heads/main'",
    );
    const detect = jobs["release-detect"]?.steps ?? [];
    const at = detect.findIndex((step) => step.id === "detect");
    expect(detect[at]?.env?.EVENT).toBe("$" + "{{ github.event_name }}");
    for (const step of detect.slice(at + 1)) {
      expect(step).toHaveProperty("if", "steps.detect.outputs.tag != ''");
    }
    for (const name of releaseJobs) {
      expect(jobs[name]?.if).toBe(hasTag);
      expect(needsOf(name)).toContain("release-detect");
    }
  });

  test("no release job waits for a build, main's chain of the same run included", () => {
    for (const name of releaseJobs) {
      expect(
        [...ancestors(name)].filter((before) => !releaseJobs.includes(before)),
      ).toEqual(["release-detect"]);
    }
  });

  test("a manual run stages images up to index-main and promotes no main-<12>", () => {
    const pushOrRetry =
      "contains(fromJSON('[\"push\",\"workflow_dispatch\"]'), github.event_name) && github.ref == 'refs/heads/main'";
    for (const name of ["publish-main", "sources-main", "index-main"]) {
      expect(jobs[name]?.if).toBe(pushOrRetry);
    }
    const push =
      "github.event_name == 'push' && github.ref == 'refs/heads/main'";
    for (const name of ["promote-main", "chart-publish-main"]) {
      expect(jobs[name]?.if).toBe(push);
    }
    expect(jobs["chart-main"]?.if).toBe(
      `needs.plan.outputs.chart != 'false' && ${push}`,
    );
  });

  test("main builds every image as its commit and records the version its digest says", () => {
    const steps = jobs["publish-main"]?.steps ?? [];
    const push = steps.find((s) => s.id === "push");
    expect(push?.with?.["build-args"]).toContain(
      "WERFT_VERSION=${{ github.sha }}\n",
    );
    const record = steps.find((s) => s.name === "Record staged digest");
    expect(record?.env?.VERSION).toBe("${{ github.sha }}");
    expect(record?.run).toContain(
      '.Labels["org.opencontainers.image.version"]',
    );
    expect(record?.run).toContain('"WERFT_VERSION=${VERSION}"');
    expect(record?.run).toContain("version: $version");
    const stage = jobs["release-stage"]?.steps ?? [];
    const stageAt = stage.findIndex((s) => s.run?.includes("release-stage.sh"));
    expect(stageAt).toBeGreaterThanOrEqual(0);
    expect(stageAt).toBeLessThan(
      stage.findIndex((s) => s.run?.includes("image-promote.sh")),
    );
  });

  test("no job of any event is skipped because of a job before it", () => {
    for (const run of [
      releasePush,
      plainPush,
      retry,
      { ...retry, tag: "" },
      tagPush,
      daily,
      { event: "pull_request", ref: "refs/pull/1/merge" },
    ]) {
      expect({ run, held: walk(run).held }).toEqual({ run, held: [] });
    }
  });

  test("a main push and a manual retry run their whole chain", () => {
    const main = [
      ...new Set([...from("publish-main"), ...from("release-detect")]),
    ];
    const notRun = (run: Run, chain: string[]) => {
      const { result } = walk(run);
      return chain.filter((name) => result[name] !== "success").sort();
    };
    expect(notRun(releasePush, main)).toEqual([]);
    // A retry leaves main-<12> and main's chart to the commit's push run.
    expect(notRun(retry, main)).toEqual([
      "chart-main",
      "chart-publish-main",
      "promote-main",
    ]);
    // A tag starts no run, and would publish nothing if it did.
    expect(notRun(tagPush, main)).toEqual([...main].sort());
    expect(walk(plainPush).result["chart-publish-main"]).toBe("success");
    // A release-detect that fails stops no push's main chain.
    expect(
      walk({ ...plainPush, fails: "release-detect" }).result[
        "chart-publish-main"
      ],
    ).toBe("success");
  });

  test("a failed job still stops every publish and release job after it", () => {
    for (const run of [releasePush, retry]) {
      const { result } = walk(run);
      const chain = [...from("publish-main"), ...from("release-detect")].filter(
        (name) => result[name] === "success",
      );
      expect(chain.length).toBeGreaterThan(0);
      for (const failed of Object.keys(jobs)) {
        const after = walk({ ...run, fails: failed }).result;
        for (const name of chain) {
          if (!ancestors(name).has(failed)) continue;
          expect({ failed, name, result: after[name] }).toEqual({
            failed,
            name,
            result: "skipped",
          });
        }
      }
    }
  });

  // The workflow as parsed, with one job changed.
  test("the walk sees a job before a publish that a run does not have", () => {
    const changed = (name: string, change: Partial<Job>): Graph => ({
      ...jobs,
      [name]: { ...jobs[name], ...change },
    });
    for (const name of ancestors("publish-main")) {
      const graph = changed(name, { if: "github.event_name == 'schedule'" });
      expect(walk(releasePush, graph).held).toContain("publish-main");
    }
  });

  test("one approval, in front of every write the release makes", () => {
    const environments = Object.entries(jobs)
      .filter(([, job]) => job.environment !== undefined)
      .map(([name, job]) => [name, job.environment]);
    expect(environments).toEqual([["release-approve", "release"]]);
    const before = ancestors("release-approve");
    for (const name of before) {
      const permissions = jobs[name]?.permissions ?? {};
      if (!name.endsWith("-main") && name !== "release-detect") {
        expect(permissions.contents).not.toBe("write");
      }
    }
    // Everything that writes a version tag, the chart or the Release comes after it.
    for (const name of [
      "promote-release",
      "chart-publish-release",
      "release-tag",
      "release-publish",
      "latest-release",
    ]) {
      expect(ancestors(name).has("release-approve")).toBe(true);
    }
    expect(before.has("promote-release")).toBe(false);
  });

  // A cancelled job, like a failed one, skips every job after it.
  test("a run stopped before the tag leaves nothing of the version, and one stopped after it no published Release", () => {
    const writes = [
      "release-tag",
      "promote-release",
      "chart-publish-release",
      "release-publish",
      "latest-release",
      "pages-release",
      "rehearsal-release",
    ];
    const stops = [...ancestors("release-publish")];
    expect(stops).toContain("release-stage");
    for (const run of [releasePush, retry]) {
      for (const stopped of stops) {
        const { result } = walk({ ...run, fails: stopped });
        // main-<12> is the commit's: a retry has none, and needs none.
        if (result[stopped] !== "failure") continue;
        const made = writes.filter((name) => result[name] === "success");
        const at = writes.indexOf(stopped);
        expect({ stopped, made }).toEqual({
          stopped,
          made: at === -1 ? [] : writes.slice(0, at),
        });
      }
    }
  });

  test("the tag is made after the approval, and what it names is published after it", () => {
    expect(needsOf("release-tag")).toContain("release-approve");
    for (const name of ["promote-release", "chart-publish-release"]) {
      expect(ancestors(name).has("release-tag")).toBe(true);
    }
    expect(jobs["release-tag"]?.permissions).toEqual({
      actions: "read",
      contents: "write",
    });
    // The question comes first, on each attempt that would make the tag.
    expect(jobs["release-tag"]?.steps.map((step) => step.run)).toEqual([
      undefined,
      ".github/scripts/release-auto.sh person",
      ".github/scripts/release-auto.sh tag",
    ]);
    expect(jobs["release-publish"]?.permissions).toEqual({ contents: "write" });
    for (const name of ["promote-release", "chart-publish-release"]) {
      expect(jobs[name]?.permissions?.contents).toBe("read");
    }
  });

  test("the published release dispatches the docs site at its tag, since its GITHUB_TOKEN tag starts no pages.yml run", () => {
    const job = jobs["pages-release"];
    expect(needsOf("pages-release")).toContain("release-publish");
    expect(job?.permissions).toEqual({ actions: "write", contents: "read" });
    const steps = job?.steps ?? [];
    expect(steps.map((step) => step.run)).toEqual([
      undefined,
      '.github/scripts/release-pages.sh "$TAG"',
    ]);
    expect(steps[1]?.env?.TAG).toBe(
      "$" + "{{ needs.release-detect.outputs.tag }}",
    );
    // No release is Latest before its docs site is up.
    expect(needsOf("latest-release")).toContain("pages-release");
    // pages.yml deploys a dispatch only from a v* tag or main.
    const pages = Bun.YAML.parse(
      readFileSync(join(root, ".github/workflows/pages.yml"), "utf8"),
    ) as { on: Record<string, unknown>; jobs: Record<string, { if?: string }> };
    expect(Object.keys(pages.on)).toContain("workflow_dispatch");
    expect(pages.jobs.deploy?.if).toContain(
      "startsWith(github.ref, 'refs/tags/v')",
    );
  });

  test("the published release is installed as an outside operator does, at its tag", () => {
    const job = jobs["rehearsal-release"];
    expect(needsOf("rehearsal-release")).toContain("release-publish");
    expect(job?.permissions).toEqual({ actions: "write" });
    expect(job?.steps.map((step) => step.run)).toEqual([
      'gh workflow run install-rehearsal.yml --ref "$TAG" -f "release_tag=$TAG"',
    ]);
    expect(job?.steps[0]?.env?.TAG).toBe(
      "$" + "{{ needs.release-detect.outputs.tag }}",
    );
  });

  test("it asks for the rehearsal of its base before asking anyone, and takes that run's material alone", () => {
    const gate = jobs["release-gate"];
    expect(needsOf("release-gate")).toEqual(["release-detect"]);
    expect(needsOf("release-stage")).toContain("release-gate");
    expect(needsOf("release-approve")).toContain("release-gate");
    expect(gate?.permissions).toEqual({ contents: "read", actions: "read" });
    for (const step of gate?.steps ?? []) {
      expect(step).not.toHaveProperty("if");
      expect(step).not.toHaveProperty("continue-on-error");
    }
    const runs = gate?.steps.flatMap((step) => step.run ?? []) ?? [];
    expect(runs).toEqual([
      ".github/scripts/release-auto.sh person",
      ".github/scripts/release-auto.sh reviewers",
      expect.stringContaining('.github/scripts/main-rehearsal.sh of "$BASE"'),
      ".github/scripts/release-auto.sh free",
    ]);
    const asked = gate?.steps.find((step) => step.id === "rehearsal");
    expect(asked?.env?.BASE).toBe("${{ needs.release-detect.outputs.base }}");
    const taken = gate?.steps.filter((step) => step.with?.["run-id"]) ?? [];
    expect(
      taken.map((step) => [step.with?.name, step.with?.["run-id"]]),
    ).toEqual(
      ["release-material", "unverified-sources-release"].map((name) => [
        name,
        "${{ steps.rehearsal.outputs.run }}",
      ]),
    );
    // No other job reads another run.
    for (const name of releaseJobs.slice(1)) {
      for (const step of jobs[name]?.steps ?? []) {
        expect(step.with?.["run-id"]).toBeUndefined();
      }
    }
  });

  test("the release's commit, its base and its tag come from release-detect", () => {
    const detect = jobs["release-detect"] as Job & {
      outputs: Record<string, string>;
    };
    expect(detect.outputs).toEqual({
      tag: "${{ steps.detect.outputs.tag }}",
      commit: "${{ steps.source.outputs.commit }}",
      base: "${{ steps.source.outputs.base }}",
    });
    expect(detect.steps.find((step) => step.id === "source")?.run).toBe(
      'bun .github/scripts/release-pr.ts source "$TAG"',
    );
  });

  test("once approved, it asks for a reviewer and the confirmation before it succeeds, with no right to write", () => {
    const approve = jobs["release-approve"];
    expect(needsOf("release-approve")).toContain("release-stage");
    expect(approve?.permissions).toBeUndefined();
    expect(approve?.steps.flatMap((step) => step.run ?? [])).toEqual([
      ".github/scripts/release-auto.sh reviewers",
      'bun .github/scripts/release-pr.ts confirmed "$TAG" "$RELEASE_COMMIT" published chart-out',
    ]);
    for (const step of approve?.steps ?? []) {
      expect(step).not.toHaveProperty("if");
      expect(step).not.toHaveProperty("continue-on-error");
    }
    expect(approve?.steps.flatMap((step) => step.with?.name ?? [])).toEqual([
      "image-digests-published-release",
      "chart-release",
    ]);
    // The summary says what to confirm from the folders those two are made of.
    const stage = jobs["release-stage"]?.steps ?? [];
    expect(stage.at(-1)?.run).toBe(
      'bun .github/scripts/release-pr.ts candidate "$RELEASE_COMMIT" digests chart-out >>"$GITHUB_STEP_SUMMARY"',
    );
    const uploaded = (name: string) =>
      stage.find((step) => step.with?.name === name)?.with?.path;
    expect(uploaded("image-digests-published-release")).toBe("digests/*.json");
    expect(uploaded("chart-release")).toBe("chart-out/");
  });

  test("before the approval the release is held to what was rehearsed", () => {
    const runs = (jobs["release-stage"]?.steps ?? []).map(
      (step) => step.run ?? "",
    );
    const at = (text: string) => {
      const index = runs.findIndex((run) => run.includes(text));
      expect({ text, found: index >= 0 }).toEqual({ text, found: true });
      return index;
    };
    const order = [
      "release-stage.sh rehearsed/published rehearsed/unverified staged",
      'cmp "release/apps/docs/content/docs/run-server/self-hosting/${page}" "rehearsed/docs/${page}"',
      "chart-release.ts rehearsed/chart chart-out deploy/kind/values.yaml",
      "image-promote.sh staged digests check",
      "restorable-runtimes.sh check rehearsed/restorable digests chart-out release-manifest.json",
      "release-pr.ts candidate",
    ].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // The published ones are compared with what was confirmed.
    const promote = jobs["promote-release"]?.steps.map((step) => step.run);
    expect(promote?.at(-1)).toBe("diff -r tested digests");
  });

  test("it promotes the rehearsed digests, and builds none", () => {
    expect(needsOf("latest-release")).toContain("release-publish");
    const stage = jobs["release-stage"]?.steps ?? [];
    expect(stage.flatMap((step) => step.with?.name ?? [])).toEqual([
      "rehearsed",
      "staged-digests-release",
      "image-digests-published-release",
      "chart-release",
    ]);
    for (const name of releaseJobs) {
      const uses = (jobs[name]?.steps as { uses?: string }[]).map(
        (step) => step.uses ?? "",
      );
      expect(uses.join("\n")).not.toContain("docker/build-push-action");
      const runs = jobs[name]?.steps.map((step) => step.run ?? "").join("\n");
      expect(runs).not.toContain("chart-package.ts");
      expect(runs).not.toContain("image-index.sh");
    }
  });

  test("the release's ref, commit and base reach every job whose scripts read them", () => {
    for (const name of [
      "release-stage",
      "release-approve",
      "release-tag",
      "promote-release",
      "release-publish",
    ]) {
      expect(jobs[name]?.env).toEqual({
        TAG: "${{ needs.release-detect.outputs.tag }}",
        RELEASE_REF: "refs/tags/${{ needs.release-detect.outputs.tag }}",
        RELEASE_COMMIT: "${{ needs.release-detect.outputs.commit }}",
        RELEASE_BASE: "${{ needs.release-detect.outputs.base }}",
      });
    }
    // What an operator gets with the release is of its commit.
    const publish = jobs["release-publish"]?.steps ?? [];
    expect(
      publish.find((step) => step.with?.path === "release")?.with?.ref,
    ).toBe("${{ needs.release-detect.outputs.commit }}");
    expect(
      publish.find((step) => step.run?.includes("test-ops-bundle.sh")),
    ).toMatchObject({ "working-directory": "release" });
  });

  test("artifacts of the two chains never share a name", () => {
    const suffix = (name: string) => jobs[name]?.env?.ARTIFACT_SUFFIX ?? "";
    const names = new Map<string, string>();
    const chain = [
      "build",
      "supply-chain",
      "publish-main",
      "sources-main",
      "index-main",
      "promote-main",
      "chart-main",
      "release-gate",
      "release-stage",
      "promote-release",
    ];
    for (const name of chain) {
      for (const step of jobs[name]?.steps ?? []) {
        const uploaded = step.with?.name;
        if (uploaded === undefined || !step.with?.path) continue;
        if (!(step as { uses?: string }).uses?.includes("upload-artifact")) {
          continue;
        }
        const resolved = String(uploaded)
          .replace("${{ env.ARTIFACT_SUFFIX }}", suffix(name))
          .replace("${{ github.job }}", name);
        expect(names.get(resolved)).toBeUndefined();
        names.set(resolved, name);
      }
    }
    expect(names.get("unverified-sources")).toBe("sources-main");
    expect(names.get("rehearsed")).toBe("release-gate");
    expect(names.get("chart")).toBe("chart-main");
    expect(names.get("chart-release")).toBe("release-stage");
    // The release jobs take artifacts by name, so none of the other chain's.
    for (const name of releaseJobs) {
      for (const step of jobs[name]?.steps ?? []) {
        expect(step.with?.pattern).toBeUndefined();
      }
    }
  });
});

describe("release-auto.sh", () => {
  type Reply = { match: string; out?: string; code?: number };

  /** A fake `gh`: the first reply whose `match` is in the argv wins; an array answers one call at a time. */
  const fakeGh = (
    directory: string,
    replies: (Reply & { seq?: [string, number][] })[],
  ) => {
    const log = join(directory, "calls.log");
    const cases = replies
      .map(({ match, out = "", code = 0, seq }, index) => {
        const answers = seq ?? [[out, code]];
        const lines = answers
          .map(
            ([text, status], at) =>
              `    ${at}) printf '%s' '${text.replaceAll("'", "'\\''")}'; [ ${status} = 0 ] || echo "gh: ${text.replaceAll('"', "")}" >&2; exit ${status} ;;`,
          )
          .join("\n");
        return `  *${JSON.stringify(match)}*)
    n=$(cat "${directory}/count.${index}" 2>/dev/null || echo 0)
    echo $((n + 1)) >"${directory}/count.${index}"
    [ "$n" -lt ${answers.length} ] || n=${answers.length - 1}
    case "$n" in
${lines}
    esac ;;`;
      })
      .join("\n");
    mkdirSync(join(directory, "bin"), { recursive: true });
    writeFileSync(
      join(directory, "bin", "gh"),
      `#!/usr/bin/env bash
args="$*"
printf '%s\\n' "\${args//$'\\n'/ }" >>"${log}"
case "$*" in
${cases}
  *) echo "unexpected gh call: $*" >&2; exit 9 ;;
esac
`,
      { mode: 0o755 },
    );
    return () =>
      existsSync(log)
        ? readFileSync(log, "utf8").split("\n").filter(Boolean)
        : [];
  };

  const sh = (
    directory: string,
    args: string[],
    env: Record<string, string>,
    cwd?: string,
  ) => {
    const run = Bun.spawnSync(["bash", ...args], {
      ...(cwd === undefined ? {} : { cwd }),
      env: {
        PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
        HOME: directory,
        GH_REPO: "owner/repo",
        GH_TOKEN: "fake",
        ...env,
      },
    });
    return {
      code: run.exitCode,
      out: run.stdout.toString(),
      err: run.stderr.toString(),
    };
  };

  const sandbox = <T>(use: (directory: string) => T): T => {
    const directory = mkdtempSync(join(tmpdir(), "release-auto-"));
    try {
      return use(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  const absent = {
    match: "git/ref/tags/",
    code: 1,
    out: "Not Found (HTTP 404)",
  };
  const noRelease = { match: "releases?per_page", out: "" };
  /** A tag that is on another commit than the run's. */
  const elsewhere = {
    match: "git/ref/tags/",
    out: `commit ${"e".repeat(40)}`,
  };

  describe("detect", () => {
    const git = (cwd: string, ...args: string[]) => {
      const run = Bun.spawnSync(
        [
          "git",
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@example.test",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd, env: { PATH: process.env.PATH ?? "", HOME: cwd } },
      );
      if (run.exitCode !== 0) throw new Error(run.stderr.toString());
      return run.stdout.toString().trim();
    };
    const changelog = (...headings: string[]) =>
      `# 변경 기록\n\n## 미출시\n\n${headings.map((h) => `## ${h}\n\ntext\n`).join("\n")}`;

    /** Commits `before` then `after` (CHANGELOG bodies) and runs detect on the pair. */
    const detect = (
      before: string | null,
      after: string,
      replies: Reply[] = [absent, noRelease],
      options: {
        zeroBefore?: boolean;
        unrelated?: boolean;
        /** Other files the after commit adds, by path. */
        files?: Record<string, string>;
        /** The tag of a release, on the before commit. */
        released?: string;
        /** A tag made by hand, on the after commit. */
        byHand?: string;
        /** CHANGELOG of a commit before both, and `git tag`'s arguments there. */
        earlier?: { text: string; tag: string[] };
      } = {},
    ) =>
      sandbox((directory) => {
        const repo = join(directory, "repo");
        mkdirSync(repo);
        git(repo, "init", "-q", "-b", "main");
        if (options.earlier) {
          writeFileSync(join(repo, "CHANGELOG.md"), options.earlier.text);
          git(repo, "add", "-A");
          git(repo, "commit", "-q", "-m", "earlier");
          if (options.earlier.tag.length > 0) {
            git(repo, "tag", ...options.earlier.tag);
          }
        }
        writeFileSync(join(repo, "README.md"), "x");
        if (before !== null) writeFileSync(join(repo, "CHANGELOG.md"), before);
        git(repo, "add", "-A");
        git(repo, "commit", "-q", "-m", "before");
        const first = git(repo, "rev-parse", "HEAD");
        writeFileSync(join(repo, "CHANGELOG.md"), after);
        for (const [path, body] of Object.entries(options.files ?? {})) {
          mkdirSync(join(repo, path, ".."), { recursive: true });
          writeFileSync(join(repo, path), body);
        }
        git(repo, "add", "-A");
        git(repo, "commit", "-q", "-m", "after");
        const second = git(repo, "rev-parse", "HEAD");
        git(repo, "remote", "add", "origin", ".");
        if (options.released) git(repo, "tag", options.released, first);
        if (options.byHand) git(repo, "tag", options.byHand, second);
        let beforeSha = first;
        if (options.unrelated) {
          git(repo, "checkout", "-q", "--orphan", "other");
          writeFileSync(join(repo, "o.txt"), "o");
          git(repo, "add", "-A");
          git(repo, "commit", "-q", "-m", "other");
          beforeSha = git(repo, "rev-parse", "HEAD");
          git(repo, "checkout", "-q", "main");
        }
        if (options.zeroBefore) beforeSha = "0".repeat(40);
        const calls = fakeGh(directory, replies);
        const output = join(directory, "github-output");
        const run = sh(
          directory,
          [script("release-auto.sh"), "detect"],
          {
            EVENT: "push",
            BEFORE: beforeSha,
            AFTER: second,
            GITHUB_OUTPUT: output,
          },
          repo,
        );
        return {
          ...run,
          calls: calls(),
          output: existsSync(output) ? readFileSync(output, "utf8") : "",
        };
      });

    const base = changelog("v0.1.1", "v0.1.0");

    test("an ordinary merge releases nothing and asks GitHub nothing", () => {
      const run = detect(base, `${base}\n- an edit\n`);
      expect(run.code).toBe(0);
      expect(run.output).toBe("tag=\n");
      expect(run.calls).toEqual([]);
    });

    test("a new version heading is the release, once its tag and Release are free", () => {
      const run = detect(base, changelog("v0.1.2", "v0.1.1", "v0.1.0"));
      expect(run.code).toBe(0);
      expect(run.output).toBe("tag=v0.1.2\n");
      expect(run.calls.length).toBe(2);
    });

    test("a prerelease heading is a release too", () => {
      const run = detect(base, changelog("v0.2.0-rc.1", "v0.1.1", "v0.1.0"));
      expect(run.output).toBe("tag=v0.2.0-rc.1\n");
    });

    const tagged = [elsewhere, noRelease];
    // GitHub's answers by tag: only v0.1.1 was released.
    const onlyOld = [{ ...elsewhere, match: "git/ref/tags/v0.1.1" }, absent];

    test("editing under a released heading is not a release", () => {
      const after = base.replace("text", "a corrected text");
      const run = detect(base, after, tagged, { released: "v0.1.1" });
      expect(run.code).toBe(0);
      expect(run.output).toBe("tag=\n");
    });

    test.each([
      ["with more in its heading", ["v0.1.1 (2026-12-20)", "v0.1.0"]],
      ["gone", ["v0.1.0"]],
      ["gone under a new one", ["v0.1.2", "v0.1.0"]],
      ["under an older one", ["v0.1.0", "v0.1.1"]],
    ])("a released version %s is refused", (_name, headings) => {
      const run = detect(base, changelog(...headings), undefined, {
        released: "v0.1.1",
      });
      expect(run.code).toBe(1);
      expect(run.err).toMatch(/exactly so|out of order|renamed/);
      expect(run.output).toBe("");
    });

    test("a new heading is the version and nothing else", () => {
      const run = detect(base, changelog("v0.1.2 (soon)", "v0.1.1", "v0.1.0"));
      expect(run.code).toBe(1);
      expect(run.err).toContain('exactly "## v0.1.2"');
    });

    test("more entries under a top version that was never released release it", () => {
      const refused = changelog("v0.1.2", "v0.1.1", "v0.1.0");
      const run = detect(refused, refused.replace("text", "text\n- more"), [
        ...onlyOld,
        noRelease,
      ]);
      expect(run.code).toBe(0);
      expect(run.output).toBe("tag=v0.1.2\n");
      // The same edit under an older version is none.
      const older = detect(
        refused,
        refused.replace(/(## v0\.1\.1\n\n)text/, "$1other"),
      );
      expect(older.output).toBe("tag=\n");
      expect(older.calls).toEqual([]);
    });

    test("a version that was never released goes on under a higher number, and a released one does not", () => {
      const refused = changelog("v0.1.2", "v0.1.1", "v0.1.0");
      const renamed = changelog("v0.2.0", "v0.1.1", "v0.1.0");
      const run = detect(refused, renamed, [...onlyOld, noRelease]);
      expect(run.code).toBe(0);
      expect(run.output).toBe("tag=v0.2.0\n");
      // Its number has a tag that no release made.
      const lost = detect(
        refused,
        renamed,
        [{ ...elsewhere, match: "git/ref/tags/v0.1.2" }, absent, noRelease],
        { byHand: "v0.1.2" },
      );
      expect(lost.output).toBe("tag=v0.2.0\n");
      const released = detect(
        refused,
        renamed,
        [{ ...elsewhere, match: "git/ref/tags/v0.1.2" }, absent, noRelease],
        { released: "v0.1.2" },
      );
      expect(released.code).toBe(1);
      expect(released.err).toContain("renamed");
      const unread = detect(refused, renamed, [
        { match: "git/ref/tags/", code: 1, out: "Server Error (HTTP 500)" },
        noRelease,
      ]);
      expect(unread.code).toBe(1);
      expect(unread.err).toContain("could not look up");
    });

    test("a new heading under the top one is refused", () => {
      const run = detect(base, changelog("v0.1.1", "v0.1.2", "v0.1.0"));
      expect(run.code).toBe(1);
      expect(run.err).toContain("not the top version");
    });

    const byRun = [
      ...["-a", "v0.1.1", "-m"],
      "v0.1.1\n\nCreated by the Images run 1 after the release approval",
    ];
    const whole = changelog("v0.1.2", "v0.1.1", "v0.1.0");
    test.each([
      ["gone", changelog("v0.1.2", "v0.1.0"), whole],
      ["gone from the top", changelog("v0.1.0"), base],
      ["renamed", changelog("v0.1.2", "v0.1.0"), base],
      ["with more in it", changelog("v0.1.1 (soon)", "v0.1.0"), base],
    ])(
      "the heading of a released version, %s, comes back and releases nothing",
      (_name, before, after) => {
        const run = detect(before, after, [], {
          earlier: { text: base, tag: byRun },
        });
        expect(run).toMatchObject({ code: 0, output: "tag=\n", calls: [] });
      },
    );

    test("under the top one, only the heading of a released version comes back", () => {
      const back = (tag: string[], published: string) =>
        detect(
          changelog("v0.1.2", "v0.1.0"),
          whole,
          [{ match: "releases?per_page", out: published }],
          { earlier: { text: base, tag } },
        );
      for (const run of [
        back([], "v0.1.1"),
        back(["v0.1.1"], "v0.1.0"),
        back(["v0.1.0"], "v0.1.0"),
      ]) {
        expect(run).toMatchObject({ code: 1, output: "" });
        expect(run.err).toContain("v0.1.1 is not the top version");
      }
      // Made by hand, and its Release is out.
      expect(back(["v0.1.1"], "v0.1.1")).toMatchObject({
        code: 0,
        output: "tag=\n",
      });
      // In its place, too.
      const misplaced = detect(
        changelog("v0.1.2", "v0.1.0"),
        changelog("v0.1.2", "v0.1.0", "v0.1.1"),
        [],
        { earlier: { text: base, tag: byRun } },
      );
      expect(misplaced).toMatchObject({ code: 1, output: "" });
      expect(misplaced.err).toContain("out of order");
    });

    test.each([
      [
        "two new headings",
        changelog("v0.1.3", "v0.1.2", "v0.1.1", "v0.1.0"),
        "more than one",
      ],
      ["a renamed older heading", changelog("v0.1.2", "v0.1.1"), "renamed"],
      [
        "a duplicated heading",
        changelog("v0.1.2", "v0.1.2", "v0.1.1", "v0.1.0"),
        "more than one section",
      ],
      [
        "a version without three parts",
        changelog("v1.2", "v0.1.1", "v0.1.0"),
        "is not v",
      ],
      [
        "a version with build metadata",
        changelog("v1.2.3+b", "v0.1.1", "v0.1.0"),
        "is not v",
      ],
    ])("%s is refused, not skipped", (_name, after, why) => {
      const run = detect(base, after);
      expect(run.code).toBe(1);
      expect(run.err).toContain(why);
      expect(run.output).toBe("");
    });

    test("a version whose chart label would pass 63 characters is refused", () => {
      // "werft-" + 57 characters is the longest label chart-package.ts accepts.
      const fits = `v0.1.2-${"a".repeat(51)}`;
      const over = `v0.1.2-${"a".repeat(52)}`;
      expect(detect(base, changelog(fits, "v0.1.1", "v0.1.0")).output).toBe(
        `tag=${fits}\n`,
      );
      const run = detect(base, changelog(over, "v0.1.1", "v0.1.0"));
      expect(run.code).toBe(1);
      expect(run.err).toContain("too long");
    });

    test.each([
      ["a prerelease ending in a dash", "v1.2.3-rc-", "must end in"],
      ["a number past uint64", "v18446744073709551616.0.0", "19 or more"],
    ])("%s is refused before anything is published", (_name, heading, why) => {
      const run = detect(base, changelog(heading, "v0.1.1", "v0.1.0"));
      expect(run.code).toBe(1);
      expect(run.err).toContain(why);
    });

    const next = changelog("v0.1.2", "v0.1.1", "v0.1.0");

    test("a version whose tag is on another commit is refused, and says to go above it", () => {
      const run = detect(base, next, tagged);
      expect(run.code).toBe(1);
      expect(run.err).toContain("v0.1.2 already exists on another commit");
      expect(run.err).toContain("Choose a higher number");
      expect(run.output).toBe("");
    });

    test("more entries under a version whose tag is on another commit are refused too", () => {
      const run = detect(next, next.replace("text", "more"), tagged, {
        byHand: "v0.1.2",
      });
      expect(run.code).toBe(1);
      expect(run.err).toContain("already exists on another commit");
    });

    test("a tag that is no release is named, and the release goes on", () => {
      const run = detect(base, next, undefined, { byHand: "v9.9.9" });
      expect(run).toMatchObject({ code: 0, output: "tag=v0.1.2\n" });
      expect(run.err).toContain(
        "::warning::not counted as a release: v9.9.9: ",
      );
      // A merge that releases nothing does not look.
      expect(
        detect(base, `${base}\n- an edit\n`, undefined, { byHand: "v9.9.9" })
          .err,
      ).toBe("");
    });

    test("a version with a draft Release and no tag is refused", () => {
      const run = detect(base, changelog("v0.1.2", "v0.1.1", "v0.1.0"), [
        absent,
        { match: "releases?per_page", out: "991" },
      ]);
      expect(run.code).toBe(1);
      expect(run.err).toContain("Release for v0.1.2 already exists");
    });

    test("a lookup that fails is not an absent tag", () => {
      const run = detect(base, changelog("v0.1.2", "v0.1.1", "v0.1.0"), [
        { match: "git/ref/tags/", code: 1, out: "Server Error (HTTP 500)" },
        noRelease,
      ]);
      expect(run.code).toBe(1);
      expect(run.err).toContain("could not look up");
    });

    test("a first push (no previous commit) is refused rather than read as all-new", () => {
      const run = detect(
        base,
        changelog("v0.1.2", "v0.1.1", "v0.1.0"),
        undefined,
        {
          zeroBefore: true,
        },
      );
      expect(run.code).toBe(1);
      expect(run.err).toContain("no previous commit");
    });

    test("a rewritten history is refused", () => {
      const run = detect(
        base,
        changelog("v0.1.2", "v0.1.1", "v0.1.0"),
        undefined,
        {
          unrelated: true,
        },
      );
      expect(run.code).toBe(1);
      expect(run.err).toContain("rewritten");
    });

    test("a fragment main got after the release's base stops nothing: it is the next release's", () => {
      const fragments = {
        "changelog.d/94S-1.md": "### 운영자가 할 일\n\n- x\n",
        "apps/docs/content/upgrade.d/94S-2/upgrade-compose.mdx": "#### x\n",
      };
      for (const [after, output] of [
        [changelog("v0.1.2", "v0.1.1", "v0.1.0"), "tag=v0.1.2\n"],
        [base, "tag=\n"],
      ] as const) {
        const run = detect(base, after, undefined, { files: fragments });
        expect(run).toMatchObject({ code: 0, output });
      }
    });

    test("a CHANGELOG that did not exist before makes every heading new, so it is refused", () => {
      const run = detect(null, base);
      expect(run.code).toBe(1);
      expect(run.err).toContain("more than one");
    });

    /** One commit with this CHANGELOG, read by a manual run (EVENT). */
    const retry = (
      body: string,
      replies: Reply[] = [absent, noRelease],
      event = "workflow_dispatch",
      releasedTag?: string,
    ) =>
      sandbox((directory) => {
        const repo = join(directory, "repo");
        mkdirSync(repo);
        git(repo, "init", "-q", "-b", "main");
        writeFileSync(join(repo, "CHANGELOG.md"), body);
        git(repo, "add", "-A");
        git(repo, "commit", "-q", "-m", "head");
        git(repo, "remote", "add", "origin", ".");
        if (releasedTag) git(repo, "tag", releasedTag);
        const head = git(repo, "rev-parse", "HEAD");
        const calls = fakeGh(directory, replies);
        const output = join(directory, "github-output");
        const run = sh(
          directory,
          [script("release-auto.sh"), "detect"],
          { EVENT: event, AFTER: head, GITHUB_OUTPUT: output },
          repo,
        );
        return {
          ...run,
          calls: calls(),
          output: existsSync(output) ? readFileSync(output, "utf8") : "",
        };
      });

    describe("a manual run (a retry)", () => {
      test("retries the top version heading when its tag and Release are free", () => {
        const run = retry(base);
        expect(run.code).toBe(0);
        expect(run.out).toContain("release tag: v0.1.1");
        expect(run.output).toBe("tag=v0.1.1\n");
        expect(run.calls.length).toBe(2);
        expect(run.calls[0]).toContain("git/ref/tags/v0.1.1");
      });

      test("a released version is not retried, and that is no failure", () => {
        const out = { match: "releases?per_page", out: "v0.1.1" };
        const tagged = retry(base, [elsewhere, out], undefined, "v0.1.1");
        expect(tagged.code).toBe(0);
        expect(tagged.out).toContain(
          "v0.1.1 is not retried: tag v0.1.1 already exists",
        );
        expect(tagged.out).toContain("release tag: none");
        expect(tagged.output).toBe("tag=\n");
      });

      test("a version with a tag and no published Release, or a draft alone, is not taken for a released one", () => {
        const stopped = retry(
          base,
          [elsewhere, noRelease],
          undefined,
          "v0.1.1",
        );
        expect(stopped.code).toBe(1);
        expect(stopped.err).toContain("Re-run the failed jobs");
        expect(stopped.err).toContain("merge the release pull request");
        const drafted = retry(base, [
          absent,
          { match: "releases?per_page", out: "991" },
        ]);
        expect(drafted.code).toBe(1);
        expect(drafted.err).toContain("a Release for v0.1.1 already exists");
      });

      test("a version whose tag no release made is not taken for a released one", () => {
        const run = sandbox((directory) => {
          const repo = join(directory, "repo");
          mkdirSync(repo);
          git(repo, "init", "-q", "-b", "main");
          git(repo, "commit", "-q", "--allow-empty", "-m", "first");
          git(repo, "tag", "v0.1.1");
          writeFileSync(join(repo, "CHANGELOG.md"), base);
          git(repo, "add", "-A");
          git(repo, "commit", "-q", "-m", "head");
          git(repo, "remote", "add", "origin", ".");
          fakeGh(directory, [elsewhere, noRelease]);
          return sh(
            directory,
            [script("release-auto.sh"), "detect"],
            {
              EVENT: "workflow_dispatch",
              AFTER: git(repo, "rev-parse", "HEAD"),
            },
            repo,
          );
        });
        expect(run.code).toBe(1);
        expect(run.err).toContain("v0.1.1 already exists on another commit");
      });

      test("a lookup that fails stops the run rather than skipping the release", () => {
        const run = retry(base, [
          { match: "git/ref/tags/", code: 1, out: "Server Error (HTTP 500)" },
          noRelease,
        ]);
        expect(run.code).toBe(1);
        expect(run.err).toContain("could not look up");
        expect(run.output).toBe("");
      });

      test("a CHANGELOG with no version heading releases nothing and asks GitHub nothing", () => {
        const run = retry("# 변경 기록\n\n## 미출시\n\n- an edit\n");
        expect(run.code).toBe(0);
        expect(run.output).toBe("tag=\n");
        expect(run.calls).toEqual([]);
      });

      test.each([
        [
          "a top heading that is no version",
          changelog("v1.2", "v0.1.1"),
          "is not v",
        ],
        [
          "a top heading of build metadata",
          changelog("v1.2.3+b", "v0.1.1"),
          "is not v",
        ],
        [
          "a duplicated heading",
          changelog("v0.1.2", "v0.1.2", "v0.1.1"),
          "more than one section",
        ],
      ])("%s is refused", (_name, body, why) => {
        const run = retry(body);
        expect(run.code).toBe(1);
        expect(run.err).toContain(why);
        expect(run.output).toBe("");
      });

      test("only a push and a manual run read a release", () => {
        const run = retry(base, undefined, "schedule");
        expect(run.code).toBe(1);
        expect(run.err).toContain("no release is read from a schedule run");
        expect(run.calls).toEqual([]);
      });
    });
  });

  // The release worker compatibility is tested against.
  test("worker-compat-plan.sh passes over a published Release whose tag is no release", () =>
    sandbox((directory) => {
      const repo = join(directory, "repo");
      const git = (...args: string[]) => {
        const { exitCode, stderr } = Bun.spawnSync(
          ["git", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args],
          { cwd: repo },
        );
        if (exitCode !== 0) throw new Error(stderr.toString());
      };
      mkdirSync(join(repo, ".github/scripts"), { recursive: true });
      writeFileSync(
        join(repo, ".github/scripts/rehearsal-release.sh"),
        `#!/usr/bin/env bash
image='{"image":"i","digest":"d"}'
echo "{\\"commit\\":\\"c\\",\\"images\\":{\\"control-host\\":$image,\\"worker\\":$image,\\"egress-proxy\\":$image}}" >"$2/release-manifest.json"
`,
        { mode: 0o755 },
      );
      writeFileSync(join(repo, "CHANGELOG.md"), "## v1.2.3\n\n## v1.2.2\n");
      git("init", "-q", "-b", "main");
      git("remote", "add", "origin", ".");
      git("add", ".");
      git("commit", "-qm", "x");
      git(
        ...["tag", "-a", "v1.2.3", "-m"],
        "v1.2.3\n\nCreated by the Images run 1 after the release approval",
      );
      git(
        ...["tag", "-a", "v9.9.9", "-m"],
        "v9.9.9\n\nCreated by the Images run 1 after the release approval",
      );
      git("tag", "v1.2.2");
      const plan = (newest: string) => {
        fakeGh(directory, [{ match: "release list", out: newest }]);
        const output = join(directory, "output");
        writeFileSync(output, "");
        const run = sh(
          directory,
          [script("worker-compat-plan.sh")],
          { SUPPORT_WINDOW: "1", GITHUB_OUTPUT: output },
          repo,
        );
        return { ...run, output: readFileSync(output, "utf8") };
      };
      const released = plan("v1.2.3");
      expect(released).toMatchObject({ code: 0, err: "" });
      expect(released.output).toContain('"name":"v1.2.3"');
      const passed = plan("v9.9.9\nv1.2.2\nv1.2.3");
      expect(passed.code).toBe(0);
      expect(passed.output).toBe(released.output);
      for (const other of ["v9.9.9", "v1.2.2"]) {
        expect(passed.out).toMatch(new RegExp(`::warning::.*${other}`));
        const alone = plan(other);
        expect(alone.code).toBe(1);
        expect(alone.output).toBe("");
      }
    }));

  describe("person", () => {
    const personRun = (reply: Partial<Reply>) =>
      sandbox((directory) => {
        const calls = fakeGh(directory, [
          { match: "actions/runs/77", ...reply },
        ]);
        return {
          ...sh(directory, [script("release-auto.sh"), "person"], {
            GITHUB_RUN_ID: "77",
          }),
          calls: calls(),
        };
      });

    test("a person's merge, manual run or re-run goes on", () => {
      const run = personRun({ out: "User:jason User:jason" });
      expect(run).toMatchObject({ code: 0, err: "" });
      // Both the run's and this attempt's.
      expect(run.calls[0]).toContain("[.actor, .triggering_actor]");
      expect(personRun({ out: "User:jason User:kim" }).code).toBe(0);
    });

    test.each([
      "Bot:some-app[bot] Bot:some-app[bot]",
      // An App's merge that a person re-runs, and a person's an App re-runs.
      "Bot:some-app[bot] User:jason",
      "User:jason Bot:some-app[bot]",
      "null:null null:null",
      "User:jason",
      "",
    ])("%j releases nothing", (out) => {
      const run = personRun({ out });
      expect(run.code).toBe(1);
      expect(run.err).toContain("only a person's account starts a release");
    });

    test("one that cannot be read releases nothing", () => {
      const run = personRun({ code: 1, out: "HTTP 502" });
      expect(run.code).toBe(1);
      expect(run.err).toContain("could not read who started run 77");
    });
  });

  describe("reviewers", () => {
    /** The environment's rules as GitHub answers, through the script's own jq. */
    const reviewersRun = (rules: object[]) =>
      sandbox((directory) => {
        mkdirSync(join(directory, "bin"));
        writeFileSync(
          join(directory, "environment.json"),
          JSON.stringify({ name: "release", protection_rules: rules }),
        );
        writeFileSync(
          join(directory, "bin", "gh"),
          `#!/usr/bin/env bash
[ "$1 $2 $3" = "api repos/owner/repo/environments/release --jq" ] || exit 9
jq -r "$4" "${directory}/environment.json"
`,
          { mode: 0o755 },
        );
        return sh(directory, [script("release-auto.sh"), "reviewers"], {});
      });
    const branch = { type: "branch_policy" };

    test("someone to ask lets the release go on", () => {
      const run = reviewersRun([
        branch,
        {
          type: "required_reviewers",
          reviewers: [{ type: "User", reviewer: { login: "kim" } }],
        },
      ]);
      expect(run).toMatchObject({ code: 0, err: "" });
    });

    test.each([
      ["no rule", []],
      ["only a branch rule", [branch]],
      [
        "a rule that names nobody",
        [{ type: "required_reviewers", reviewers: [] }],
      ],
    ])("%s releases nothing", (_, rules) => {
      const run = reviewersRun(rules);
      expect(run.code).toBe(1);
      expect(run.err).toContain("has no required reviewer");
    });

    test("one that cannot be read releases nothing", () =>
      sandbox((directory) => {
        fakeGh(directory, [
          { match: "environments/release", code: 1, out: "HTTP 502" },
        ]);
        const run = sh(directory, [script("release-auto.sh"), "reviewers"], {});
        expect(run.code).toBe(1);
        expect(run.err).toContain("could not read the release environment");
      }));
  });

  describe("tag", () => {
    const tagRun = (replies: (Reply & { seq?: [string, number][] })[]) =>
      sandbox((directory) => {
        const calls = fakeGh(directory, replies);
        return {
          ...sh(directory, [script("release-auto.sh"), "tag"], {
            TAG: "v0.1.2",
            RELEASE_COMMIT: sha,
            // The run's own commit, main's, is not what is tagged.
            GITHUB_SHA: "b".repeat(40),
            GITHUB_RUN_ID: "77",
          }),
          calls: calls(),
        };
      });
    const peeled = (value: string): Reply => ({
      match: "git/tags/tagobj",
      out: value,
    });

    test("creates the annotated tag object, then the ref, then reads the commit back", () => {
      const run = tagRun([
        { match: "-X POST repos/owner/repo/git/tags", out: "tagobj" },
        { match: "-X POST repos/owner/repo/git/refs", out: "{}" },
        peeled(sha),
        absent,
        noRelease,
      ]);
      expect(run.code).toBe(0);
      const writes = run.calls.filter((call) => call.includes("-X POST"));
      expect(writes.length).toBe(2);
      expect(writes[0]).toContain(`object=${sha}`);
      expect(writes[0]).toContain("type=commit");
      expect(writes[0]).toContain("Images run 77 ");
      expect(writes[1]).toContain("ref=refs/tags/v0.1.2");
      expect(writes[1]).toContain("sha=tagobj");
    });

    test("a tag that points anywhere but the approved commit fails", () => {
      const run = tagRun([
        { match: "-X POST repos/owner/repo/git/tags", out: "tagobj" },
        { match: "-X POST repos/owner/repo/git/refs", out: "{}" },
        peeled("f".repeat(40)),
        absent,
        noRelease,
      ]);
      expect(run.code).toBe(1);
      expect(run.err).toContain("not the approved");
    });

    test("a tag or Release made since the approval stops it before anything is written", () => {
      const tagged = tagRun([
        {
          match: "git/ref/tags/",
          seq: [
            ["Not Found (HTTP 404)", 1],
            [elsewhere.out, 0],
          ],
        },
        noRelease,
      ]);
      expect(tagged.code).toBe(1);
      expect(tagged.calls.some((call) => call.includes("-X POST"))).toBe(false);
      const released = tagRun([
        absent,
        { match: "releases?per_page", out: "5" },
      ]);
      expect(released.code).toBe(1);
      expect(released.calls.some((call) => call.includes("-X POST"))).toBe(
        false,
      );
    });

    const existing = (commit: string, run?: number): Reply[] => [
      { match: "git/ref/tags/", out: run ? "tag tagobj" : `commit ${commit}` },
      peeled(
        `${commit} v0.1.2\n\nCreated by the Images run ${run} after the release approval`,
      ),
      noRelease,
    ];

    test("goes on from this run's own tag, and writes nothing", () => {
      const run = tagRun(existing(sha, 77));
      expect(run).toMatchObject({ code: 0, err: "" });
      expect(run.out).toContain(`v0.1.2 is already on ${sha}`);
      expect(run.calls.some((call) => call.includes("-X POST"))).toBe(false);
    });

    test.each([
      ["the commit that added the version", 0, "release"],
      ["a later one", 1, "other"],
    ])(
      "a tag made by hand on the run's commit, %s: detect, free and tag go on only when release-tags.sh counts it",
      (_name, later, counts) =>
        sandbox((directory) => {
          const repo = join(directory, "repo");
          mkdirSync(repo);
          const git = (...args: string[]) => {
            const { exitCode, stdout, stderr } = Bun.spawnSync(
              [
                ...["git", "-c", "user.name=t", "-c", "user.email=t@t.invalid"],
                ...args,
              ],
              { cwd: repo },
            );
            if (exitCode !== 0) throw new Error(`${stderr}`);
            return `${stdout}`.trim();
          };
          git("init", "-q", "-b", "main");
          git("remote", "add", "origin", ".");
          git("commit", "-q", "--allow-empty", "-m", "first");
          writeFileSync(join(repo, "CHANGELOG.md"), "## v0.1.2\n\ntext\n");
          git("add", ".");
          git("commit", "-qm", "release");
          if (later) git("commit", "-q", "--allow-empty", "-m", "fix");
          git("tag", "v0.1.2");
          const head = git("rev-parse", "HEAD");
          const calls = fakeGh(directory, existing(head));
          const ask = (...args: string[]) =>
            sh(
              directory,
              args,
              {
                EVENT: "workflow_dispatch",
                TAG: "v0.1.2",
                RELEASE_COMMIT: head,
                AFTER: head,
                GITHUB_RUN_ID: "77",
              },
              repo,
            );
          const tags = join(root, "scripts/lib/release-tags.sh");
          expect(ask(tags, "is", "v0.1.2").out).toStartWith(counts);
          for (const step of ["detect", "free", "tag"]) {
            const run = ask(script("release-auto.sh"), step);
            expect([step, run.code]).toEqual([step, later]);
            if (later) expect(run.err).toContain("Release a higher number");
          }
          expect(calls().some((call) => call.includes("-X POST"))).toBe(false);
        }),
    );

    test.each([
      [
        "another run's tag, a second release",
        existing(sha, 12),
        "made by Images run 12",
      ],
      [
        "a tag on another commit",
        existing("e".repeat(40)),
        "already exists on another commit",
      ],
      [
        "this run's tag on another commit",
        existing("e".repeat(40), 77),
        "already exists on another commit",
      ],
    ])("stops at %s", (_name, replies, why) => {
      const run = tagRun(replies);
      expect(run.code).toBe(1);
      expect(run.err).toContain(why);
      expect(run.calls.some((call) => call.includes("-X POST"))).toBe(false);
    });

    test("a ref that cannot be created fails and leaves nothing moved", () => {
      const run = tagRun([
        { match: "-X POST repos/owner/repo/git/tags", out: "tagobj" },
        {
          match: "-X POST repos/owner/repo/git/refs",
          code: 1,
          out: "Reference already exists (HTTP 422)",
        },
        absent,
        noRelease,
      ]);
      expect(run.code).toBe(1);
      expect(run.err).toContain("could not create refs/tags/v0.1.2");
      expect(run.err).toContain(
        `git push origin ${sha}:refs/heads/release/candidate-${sha.slice(0, 12)}`,
      );
    });
  });
});

describe("release-stage.sh", () => {
  const apps = ["control-host", "egress-proxy", "worker"];
  const stage = (
    mutate: (dir: string) => void = () => {},
    env: Record<string, string> = {
      RELEASE_REF: "refs/tags/v1.2.3",
      RELEASE_BASE: sha,
    },
  ) => {
    const directory = mkdtempSync(join(tmpdir(), "release-stage-"));
    try {
      for (const sub of ["main", "strict"]) mkdirSync(join(directory, sub));
      for (const app of apps) {
        writeFileSync(
          join(directory, "main", `${app}.json`),
          JSON.stringify({
            app,
            ref: "refs/heads/main",
            digest: `sha256:${"a".repeat(64)}`,
            unverifiedSources: ["lenient"],
            commit: sha,
            version: sha,
            promoted: true,
            tags: [`main-${sha.slice(0, 12)}`],
          }),
        );
        writeFileSync(
          join(directory, "strict", `${app}.json`),
          JSON.stringify(["strict"]),
        );
      }
      mutate(directory);
      const run = Bun.spawnSync(
        [
          "bash",
          script("release-stage.sh"),
          join(directory, "main"),
          join(directory, "strict"),
          join(directory, "out"),
        ],
        { env: { PATH: process.env.PATH ?? "", ...env } },
      );
      // Read before the directory goes.
      const records = Object.fromEntries(
        apps
          .filter((app) => existsSync(join(directory, "out", `${app}.json`)))
          .map((app) => [
            app,
            JSON.parse(
              readFileSync(join(directory, "out", `${app}.json`), "utf8"),
            ),
          ]),
      );
      const record = (app: string) => records[app];
      return {
        code: run.exitCode,
        err: run.stderr.toString(),
        record,
        wrote: existsSync(join(directory, "out", "worker.json")),
      };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  test("keeps main's digest, moves the ref to the tag and keeps where it was built", () => {
    const run = stage();
    expect(run.code).toBe(0);
    for (const app of apps) {
      // Nothing main said of its own tags is left.
      expect(run.record(app)).toEqual({
        app,
        ref: "refs/tags/v1.2.3",
        buildRef: "refs/heads/main",
        digest: `sha256:${"a".repeat(64)}`,
        unverifiedSources: ["strict"],
        commit: sha,
        version: sha,
      });
    }
  });

  test("chart and manifest act on RELEASE_REF when a main run sets it", () => {
    expect(
      effectiveRef({
        RELEASE_REF: "refs/tags/v1.2.3",
        GITHUB_REF: "refs/heads/main",
      }),
    ).toBe("refs/tags/v1.2.3");
    expect(effectiveRef({ GITHUB_REF: "refs/tags/v1.2.3" })).toBe(
      "refs/tags/v1.2.3",
    );
    expect(
      effectiveRef({ RELEASE_REF: "", GITHUB_REF: "refs/heads/main" }),
    ).toBe("refs/heads/main");
    for (const file of ["chart-package.ts", "release-manifest.ts"]) {
      expect(readFileSync(script(file), "utf8")).toMatch(
        /effectiveRef\((process\.)?env\)/,
      );
    }
  });

  test("the staged record then passes the manifest's own ref check", () => {
    // release-manifest.ts requires record.ref === the tag ref; chartVersion
    // takes the same ref, so the tag name is one fact in both.
    expect(
      chartVersion({
        ref: "refs/tags/v1.2.3",
        sha,
        chartYamlVersion: "0.0.0",
        chartName: "werft",
      }).appVersion,
    ).toBe("v1.2.3");
  });

  test("refuses a ref that is not a release tag", () => {
    const run = stage(undefined, {
      RELEASE_REF: "refs/heads/main",
      RELEASE_BASE: sha,
    });
    expect(run.code).toBe(1);
    expect(run.err).toContain("must be a refs/tags/v* ref");
    expect(run.wrote).toBe(false);
  });

  test.each([
    ["published from a tag", { ref: "refs/tags/v0.0.1" }],
    ["of another commit", { commit: "b".repeat(40) }],
    ["built as another commit", { version: "b".repeat(40) }],
    ["built as a release", { version: "v1.2.3" }],
    ["without a version", { version: undefined }],
    ["main only staged", { promoted: false }],
    ["whose digest is none", { digest: "sha256:x" }],
  ])("refuses a record %s", (_name, change) => {
    const run = stage((dir) => {
      const file = join(dir, "main", "worker.json");
      const record = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify({ ...record, ...change }));
    });
    expect(run.code).toBe(1);
    expect(run.err).toContain(
      `worker is not the image main published of ${sha}`,
    );
    expect(run.wrote).toBe(false);
  });

  test("refuses a missing strict source list", () => {
    const run = stage((dir) => rmSync(join(dir, "strict", "worker.json")));
    expect(run.code).toBe(1);
    expect(run.err).toContain("is missing");
  });
});

// Pull requests write changelog fragments; the release pull request
// (tests/release-pr.test.ts) collects them into the heading detect reads.
describe("the changelog fragments", () => {
  const head = "# 변경 기록\n\n## 쓰는 방식\n\n- 규칙\n\n";
  // As the releases before the kinds were written.
  const old = "## v0.5.0\n\n요약.\n\n### 운영자가 할 일\n\n- 옛 항목\n";
  const ops = (entry: string) => `### 운영자가 꼭 할 일\n\n- ${entry}\n`;

  /** CHANGELOG.md with these fragments as v0.6.0. */
  const release = (fragments: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "changelog-release-"));
    try {
      mkdirSync(join(dir, FRAGMENT_DIR));
      writeFileSync(join(dir, FRAGMENT_DIR, "README.md"), "how");
      for (const [name, body] of Object.entries(fragments)) {
        writeFileSync(join(dir, FRAGMENT_DIR, name), body);
      }
      const sections = joinSections(
        fragmentNames(dir).map((name) =>
          parseSections(fragments[name] ?? "", `${FRAGMENT_DIR}/${name}`),
        ),
      );
      return withVersion(head + old, "v0.6.0", sections, undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("become one version section above the newest version, by kind and newest ticket first", () => {
    expect(
      release({
        "94S-990.md": ops("오래된 조각"),
        "94S-1002.md": `### 보안\n\n- 보안 항목\n  - 아래 줄\n\n${ops("새 조각")}`,
        "94S-1003.md": "### 맞지 않는 변경\n\n- 큰 변경\n",
      }),
    ).toBe(
      `${head}## v0.6.0\n\n### 맞지 않는 변경\n\n- 큰 변경\n\n### 운영자가 꼭 할 일\n\n- 새 조각\n- 오래된 조각\n\n### 보안\n\n- 보안 항목\n  - 아래 줄\n\n${old}`,
    );
  });

  test.each([
    [
      "a heading that is no kind",
      { "a.md": "### 추가\n\n- x\n" },
      'a.md:1: "### 추가"',
    ],
    [
      "the section from before the kinds",
      { "a.md": "### 운영자가 할 일\n\n- x\n" },
      'say which kind it is, "### 운영자가 꼭 할 일" when an operator has to act, "### 그 밖" when not',
    ],
    [
      "a version heading",
      { "a.md": "## v9.9.9\n\n- x\n" },
      'a.md:1: "## v9.9.9"',
    ],
    ["text before a heading", { "a.md": "- x\n" }, "a.md:1: text before"],
    ["a section twice", { "a.md": `${ops("x")}${ops("y")}` }, "appears twice"],
    [
      "an empty section",
      { "a.md": "### 보안\n\n" },
      '"### 보안" has no entries',
    ],
    ["an empty fragment", { "a.md": "\n" }, "a.md: no section"],
    ["a file that is no .md", { "a.txt": ops("x") }, "changelog.d/a.txt"],
    [
      "CRLF line endings",
      { "a.md": ops("x").replaceAll("\n", "\r\n") },
      "a.md: CRLF",
    ],
    [
      "a fence closed by a shorter run",
      { "a.md": `${ops("x")}  \`\`\`\`\n  y\n  \`\`\`\n` },
      "a fence-like line inside a code fence",
    ],
    [
      "a fence closed by the other character",
      { "a.md": `${ops("x")}  \`\`\`\n  y\n  ~~~\n` },
      "a fence-like line inside a code fence",
    ],
    [
      "a section heading inside a fence",
      { "a.md": `${ops("x")}  \`\`\`\n### 보안\n  \`\`\`\n` },
      '"### 보안" inside a code fence',
    ],
    [
      "a top-level fence closed at a deeper indent",
      { "a.md": `${ops("x")}  \`\`\`\n  y\n      \`\`\`\n` },
      "a.md:6: a fence-like line inside a code fence",
    ],
    [
      "a relative link",
      { "a.md": ops("[절차](../docs/quickstart.md)") },
      'a.md:3: link "../docs/quickstart.md" is relative',
    ],
    [
      "a reference definition",
      { "a.md": `${ops("[절차][q]")}\n  [q]: https://example.test/q\n` },
      "a.md:3: a reference definition or a bracket",
    ],
    [
      "a reference definition in a quote",
      { "a.md": `${ops("> [q]: ../docs/quickstart.md")}` },
      "a.md:3: a block quote",
    ],
    [
      "a fence closed with a no-break space after it",
      {
        "a.md": `${ops("x")}  \`\`\`\n  y\n  \`\`\`${String.fromCharCode(160)}\n`,
      },
      "a fence-like line inside a code fence",
    ],
    [
      "a fence-like line at another indent inside a fence",
      { "a.md": `${ops("x")}  \`\`\`sh\n   \`\`\`\n  \`\`\`\n` },
      "a.md:5: a fence-like line inside a code fence",
    ],
    [
      "an escaped bracket",
      { "a.md": ops("[q\\]x]: ../docs/quickstart.md") },
      "a.md:3: an escaped backtick or bracket",
    ],
    [
      "an escaped backtick around a link",
      { "a.md": ops("\\`[절차](../docs/quickstart.md)\\`") },
      "a.md:3: an escaped backtick or bracket",
    ],
    ["an HTML comment", { "a.md": ops("x <!-- 메모") }, "a.md:3: raw HTML"],
    ["an HTML block", { "a.md": `${ops("x")}\n  <pre>\n` }, "a.md:5: raw HTML"],
    [
      "a paragraph outside an entry",
      { "a.md": `${ops("x")}\n문단\n` },
      "a.md:5: a line that is neither an entry",
    ],
    [
      "a top-level fence",
      { "a.md": `${ops("x")}\`\`\`\ny\n\`\`\`\n` },
      "a.md:4: a line that is neither an entry",
    ],
    [
      "a section that starts indented",
      { "a.md": "### 그 밖\n\n  이어지는 문장\n" },
      'a.md: "### 그 밖" must start with an entry',
    ],
    [
      "a fence info string with a backtick",
      { "a.md": `${ops("x")}  \`\`\`bad\`info\n  y\n  \`\`\`\n` },
      "a.md:4: a fence info string",
    ],
    [
      "a reference label that runs on to the next line",
      { "a.md": ops("x\n\n  [새 문맥으로\n  계속]: https://example.test") },
      "a.md:5: a reference definition or a bracket",
    ],
    [
      "a line inside a fence less indented than the fence",
      { "a.md": `${ops("x")}  \`\`\`\nfoo\n  \`\`\`\n` },
      "a.md:5: a line inside a code fence is less indented",
    ],
    [
      "a line separator",
      { "a.md": ops(`x${String.fromCharCode(0x2028)}## v999.0.1`) },
      "a.md:3: a control character (a tab too) or line separator",
    ],
    [
      "a reference definition behind a code span",
      { "a.md": ops("[q`]: https://example.test/`x](https://example.test)") },
      "a.md:3: a reference definition",
    ],
    [
      "a blank line between entries",
      { "a.md": `${ops("x")}\n- y\n` },
      "a.md:4: a blank line inside a section",
    ],
    [
      "a blank line inside an entry",
      { "a.md": `${ops("x")}\n  이어서\n` },
      "a.md:4: a blank line inside a section",
    ],
    [
      "a thematic break",
      { "a.md": `${ops("x")}- - -\n` },
      "a.md:4: a thematic break",
    ],
    [
      "a fence after a list marker",
      {
        "a.md": `${ops("x")}- \`\`\`\n  \`\`\`\n  [q]: https://example.test/\n  \`\`\`\n`,
      },
      "a.md:4: a code fence opens on its own line",
    ],
    [
      "a fence indented deeper than an entry",
      { "a.md": `${ops("x")}      \`\`\`sh\n      y\n      \`\`\`\n` },
      "a.md:4: a code fence opens on its own line",
    ],
    [
      "spaces after a list marker",
      { "a.md": "### 그 밖\n-   x\n  ## v999.0.1\n" },
      "a.md:2: more than one space after a list marker",
    ],
    [
      "a tab in the indent",
      { "a.md": `${ops("x")}\t이어서\n` },
      "a.md:4: a control character (a tab too)",
    ],
    [
      "a line of a no-break space inside a fence",
      { "a.md": `${ops("x")}  ~~~\n${String.fromCharCode(160)}\n  ~~~\n` },
      "a.md:5: an indent other than spaces",
    ],
    [
      "a tab after a list marker",
      { "a.md": "### 그 밖\n-\tx\n  ## v0.5.0\n" },
      "a.md:2: a control character (a tab too)",
    ],
    [
      "a heading inside an entry",
      { "a.md": ops("## v0.5.0") },
      "a.md:3: a heading inside an entry",
    ],
    [
      "a setext underline inside an entry",
      { "a.md": `${ops("x")}  ==\n` },
      "a.md:4: a heading inside an entry",
    ],
    [
      "a heading made in a quote",
      { "a.md": "### 그 밖\n- > v0.5.0\n  > ---\n" },
      "a.md:2: a block quote",
    ],
    [
      "inline HTML that closes the list",
      { "a.md": ops("x </li></ul><ol>") },
      "a.md:3: raw HTML",
    ],
    [
      "a code span over two lines hiding a tag",
      { "a.md": "### 보안\n- x `y\n  z` <b>` w\n" },
      "a.md:2: a code span that is not one backtick",
    ],
    [
      "a double-backtick code span",
      { "a.md": ops("``a` b``") },
      "a.md:3: a code span that is not one backtick",
    ],
    [
      "a fence left open",
      { "a.md": `${ops("x")}  \`\`\`sh\n  echo\n` },
      "a.md: a code fence is not closed",
    ],
    [
      "a version heading inside a fence",
      { "a.md": `${ops("x")}  \`\`\`\n## v9.9.9\n  \`\`\`\n` },
      '"## v9.9.9"',
    ],
  ])("%s fails", (_, fragments, message) => {
    expect(() =>
      release({ "ok.md": ops("ok"), ...(fragments as Record<string, string>) }),
    ).toThrow(message);
  });

  test("a fence that closes and an absolute link are kept", () => {
    for (const body of [
      `${ops("x")}  \`\`\`\n  f[a](b)\n  \`\`\`  \n`,
      ops(
        "[절차](https://example.test/a) [위](#v060) `handlers[name](request)`",
      ),
      "### 운영자가 꼭 할 일\n\n- 명령:\n  ```sh\n  run\n  ```\n",
    ]) {
      expect(release({ "a.md": body })).toContain(`## v0.6.0\n\n${body}\n`);
    }
  });

  // CI holds what this repository carries to the format, so a bad fragment
  // fails its own pull request, not the release.
  test("of this repository parse", () => {
    for (const name of fragmentNames(root)) {
      const text = readFileSync(join(root, FRAGMENT_DIR, name), "utf8");
      expect(parseSections(text, name).size).toBeGreaterThan(0);
    }
  });
});
