import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const label = "ci-main-failure";
const title = "CI: a push run on main failed";

type Issue = {
  number: number;
  label: string;
  title: string;
  state: "OPEN" | "CLOSED";
  body: string;
  comments: string[];
};

/**
 * A `gh` that keeps its issues in a file, so one script run sees what the one
 * before it left. `api` answers by the path's prefix from `api.json`, through
 * the call's own --jq; a path nobody declared fails.
 */
const fakeGh = `#!/usr/bin/env bun
const { readFileSync, writeFileSync } = require("node:fs");
const dir = process.env.FAKE_GH;
const issues = JSON.parse(readFileSync(dir + "/issues.json", "utf8"));
const [group, verb, ...rest] = process.argv.slice(2);
const flag = (name) => rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined;
const issue = issues.find((one) => String(one.number) === rest[0]);
const body = flag("--body-file") && readFileSync(flag("--body-file"), "utf8");
if (group === "api") {
  const replies = JSON.parse(readFileSync(dir + "/api.json", "utf8"));
  const path = Object.keys(replies).find((prefix) => verb.startsWith(prefix));
  if (!path) { console.error("gh: Not Found (HTTP 404) " + verb); process.exit(1); }
  const jq = Bun.spawnSync(["jq", "-r", flag("--jq") ?? "."], { stdin: Buffer.from(JSON.stringify(replies[path])) });
  process.stdout.write(jq.stdout);
  process.exit(jq.exitCode);
} else if (group === "label") {
} else if (verb === "list") {
  console.log(JSON.stringify(issues.filter((one) => one.label === flag("--label")).reverse()));
} else if (verb === "create") {
  const number = issues.length + 1;
  issues.push({ number, label: flag("--label"), title: flag("--title"), state: "OPEN", body, comments: [] });
  console.log("https://github.com/octo/repo/issues/" + number);
} else if (!issue) {
  throw new Error("no issue " + rest[0]);
} else if (verb === "edit") issue.body = body;
else if (verb === "comment") issue.comments.push(flag("--body"));
else if (verb === "reopen") issue.state = "OPEN";
else if (verb === "close") {
  issue.state = "CLOSED";
  issue.comments.push(flag("--comment"));
} else throw new Error("unexpected gh " + verb);
writeFileSync(dir + "/issues.json", JSON.stringify(issues));
`;

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "ci-issue-upsert-"));
  writeFileSync(join(directory, "gh"), fakeGh);
  chmodSync(join(directory, "gh"), 0o755);
  writeFileSync(join(directory, "report.md"), "<!-- marker -->\nit broke\n");
  have([]);
});
afterEach(() => rmSync(directory, { force: true, recursive: true }));

const have = (issues: Issue[]) =>
  writeFileSync(join(directory, "issues.json"), JSON.stringify(issues));
const issues = (): Issue[] =>
  JSON.parse(readFileSync(join(directory, "issues.json"), "utf8"));
/** The checks' table rows, each as [check, now, failures, first, latest]. */
const table = (issue: Issue | undefined) =>
  (issue?.body.split("| --- | --- | --- | --- | --- |\n")[1] ?? "")
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .replace(/\[(\d+)\]\([^)]*\)/g, "$1")
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );

function script(
  command: string[],
  env: Record<string, string> = {},
  api: Record<string, unknown> = {},
) {
  writeFileSync(join(directory, "api.json"), JSON.stringify(api));
  const run = Bun.spawnSync(command, {
    cwd: root,
    env: {
      ...process.env,
      FAKE_GH: directory,
      GH_REPO: "octo/repo",
      GH_RETRY_DELAY: "0",
      GITHUB_REF: "refs/heads/main",
      PATH: `${directory}:${process.env.PATH}`,
      ...env,
    },
  });
  return {
    code: run.exitCode,
    out: run.stdout.toString(),
    err: run.stderr.toString(),
  };
}

const report = join(root, ".github/scripts/upsert-ci-issue.sh");
/** The report of a run with that id, as the workflows call it. */
function tell(
  runId: number,
  result: string,
  checks: string[] = [],
  env: Record<string, string> = {},
) {
  const args =
    result === "passed"
      ? [label, ...checks]
      : [label, title, join(directory, "report.md"), ...checks];
  const { code, out, err } = script([report, result, ...args], {
    GITHUB_RUN_ID: String(runId),
    GITHUB_RUN_ATTEMPT: "1",
    ...env,
  });
  expect({ code, err }).toEqual({ code: 0, err: "" });
  return out;
}

describe("upsert-ci-issue.sh", () => {
  test("one issue per signal: a repeat updates its count, a pass closes it, the next failure reopens it", () => {
    expect(tell(1, "failure")).toBe(
      "created https://github.com/octo/repo/issues/1\n",
    );
    expect(tell(2, "failure")).toBe("updated #1\n");
    expect(tell(3, "cancelled")).toBe("updated #1\n");
    expect(issues()).toHaveLength(1);
    // The repeats left no comment: the table has the count and the latest run.
    expect(issues()[0]).toMatchObject({ state: "OPEN", title, comments: [] });
    expect(issues()[0]?.body).toStartWith("<!-- marker -->\nit broke\n");
    expect(table(issues()[0])).toEqual([[title, "**failing**", "3", "1", "3"]]);

    expect(tell(4, "success")).toBe("closed #1\n");
    expect(issues()[0]).toMatchObject({
      state: "CLOSED",
      comments: [
        "Passed on main: https://github.com/octo/repo/actions/runs/4/attempts/1",
      ],
    });
    expect(tell(5, "success")).toBe("");

    expect(tell(6, "failure")).toBe("reopened #1\n");
    expect(issues()).toHaveLength(1);
    expect(issues()[0]?.state).toBe("OPEN");
    expect(table(issues()[0])).toEqual([[title, "**failing**", "4", "1", "6"]]);
  });

  test("a run of a branch or a pull request touches no issue, whatever it ended as", () => {
    tell(1, "failure");
    const before = issues();
    for (const ref of ["refs/heads/some-work", "refs/pull/7/merge"]) {
      for (const result of ["failure", "success", "passed"]) {
        expect(tell(2, result, [], { GITHUB_REF: ref })).toBe(
          `not a run of main (${ref}): no issue is touched\n`,
        );
      }
    }
    expect(issues()).toEqual(before);
  });

  test("checks that share an issue: it stays open until each has passed", () => {
    tell(1, "failure", ["worker", "Images"]);
    expect(tell(2, "success", ["Images"])).toBe("updated #1\n");
    expect(issues()[0]?.state).toBe("OPEN");
    expect(table(issues()[0])).toEqual([
      ["worker", "**failing**", "1", "1", "1"],
      ["Images", "passed in 2", "1", "1", "1"],
    ]);
    // Another check joining is news, and an edit alone would tell nobody.
    tell(3, "failure", ["e2e"]);
    tell(4, "failure", ["e2e", "worker"]);
    expect(issues()[0]?.comments).toEqual([
      "Now failing on main as well: e2e. https://github.com/octo/repo/actions/runs/3/attempts/1",
    ]);
    tell(5, "success", ["worker"]);
    expect(issues()[0]?.state).toBe("OPEN");
    expect(tell(6, "success", ["e2e"])).toBe("closed #1\n");
  });

  test("a run told twice counts once, and an old run that ends late clears no newer failure", () => {
    tell(5, "failure");
    expect(tell(5, "failure")).toBe("nothing new for #1\n");
    expect(tell(4, "success")).toBe("");
    expect(issues()[0]?.state).toBe("OPEN");
    // A later attempt of the same run is newer.
    expect(tell(5, "success", [], { GITHUB_RUN_ATTEMPT: "2" })).toBe(
      "closed #1\n",
    );
    expect(tell(5, "failure")).toBe("nothing new for #1\n");
    expect(issues()[0]?.state).toBe("CLOSED");
  });

  const issue = (number: number, rest: Partial<Issue> = {}): Issue => ({
    number,
    label,
    title,
    state: "OPEN",
    body: "written by an earlier version",
    comments: [],
    ...rest,
  });

  test("an open issue without a table is taken over by a failure and left alone by a pass", () => {
    have([issue(1, { state: "CLOSED" }), issue(2)]);
    expect(tell(1, "passed")).toBe("");
    expect(issues()[1]?.state).toBe("OPEN");
    expect(tell(2, "failure")).toBe("updated #2\n");
    expect(tell(3, "success")).toBe("closed #2\n");
  });

  test("the daily vulnerability report with the same result twice adds no comment, only the count and the latest run", () => {
    // The step of images.yml as written, on an issue an earlier version opened.
    const { jobs } = Bun.YAML.parse(
      readFileSync(join(root, ".github/workflows/images.yml"), "utf8"),
    ) as { jobs: Record<string, { steps: { run?: string }[] }> };
    const step = jobs["vulnerability-report"]?.steps.at(-1)?.run ?? "exit 1";
    symlinkSync(join(root, ".github"), join(directory, ".github"));
    const daily = (runId: number, result: string) => {
      const { code, err } = script(
        ["bash", "-ec", `cd "${directory}"\n${step}`],
        {
          GITHUB_RUN_ATTEMPT: "1",
          GITHUB_RUN_ID: String(runId),
          RESULT: result,
        },
      );
      expect({ code, err }).toEqual({ code: 0, err: "" });
    };
    have([issue(1, { label: "ci-supply-chain", comments: ["an old one"] })]);
    daily(1, "failure");
    daily(2, "failure");
    expect(issues()).toHaveLength(1);
    expect(issues()[0]).toMatchObject({
      state: "OPEN",
      comments: ["an old one"],
    });
    expect(table(issues()[0])).toEqual([
      ["supply-chain", "**failing**", "2", "1", "2"],
    ]);
    daily(3, "success");
    expect(issues()[0]?.state).toBe("CLOSED");
  });

  test("a run that created its issue a moment too late hands its report to the older one", () => {
    // The other run's issue lands between this run's look and its create.
    const gh = readFileSync(join(directory, "gh"), "utf8");
    writeFileSync(
      join(directory, "gh"),
      gh.replace(
        "const number = issues.length + 1;",
        `if (issues.length === 0) issues.push(${JSON.stringify(issue(1))});\n  const number = issues.length + 1;`,
      ),
    );
    expect(tell(1, "failure")).toBe("closed duplicate #2\nupdated #1\n");
    expect(issues().map(({ state }) => state)).toEqual(["OPEN", "CLOSED"]);
    expect(table(issues()[0])).toHaveLength(1);
    // The duplicate is not the one a later failure reopens.
    tell(2, "success");
    expect(tell(3, "failure")).toBe("reopened #1\n");
  });

  test("with --by-title each title has its own issue, and a closed one stays closed", () => {
    const missing = (runId: number, commit: string) =>
      script(
        [
          report,
          "failed",
          "--by-title",
          label,
          commit,
          join(directory, "report.md"),
        ],
        { GITHUB_RUN_ID: String(runId), GITHUB_RUN_ATTEMPT: "1" },
      ).out;
    missing(1, "commit a");
    missing(1, "commit b");
    expect(issues().map((one) => one.title)).toEqual(["commit a", "commit b"]);
    expect(tell(2, "passed")).toBe("closed #2\nclosed #1\n");
    expect(missing(3, "commit a")).toBe("acknowledged #1\n");
    expect(issues()[0]?.state).toBe("CLOSED");
  });

  test("refuses a body file it cannot read, or missing arguments, before touching GitHub", () => {
    for (const args of [
      ["failure", label, title, "/nonexistent/body.md"],
      ["failure", label],
      ["passed"],
      [],
    ]) {
      const { code } = script([report, ...args], { FAKE_GH: "/nonexistent" });
      expect({ args, code }).toEqual({ args, code: 2 });
    }
  });
});

const runs = "https://github.com/octo/repo/actions/runs";
type Job = [conclusion: string, name: string, steps?: string[]];
/** The API's answers about one attempt of a run. */
const ended = (id: number, name: string, conclusion: string, jobs: Job[]) => ({
  [`repos/octo/repo/actions/runs/${id}/attempts/1/jobs`]: {
    jobs: jobs.map(([of, job, steps = []], n) => ({
      id: n,
      name: job,
      conclusion: of,
      started_at: "10:00",
      completed_at: "10:05",
      html_url: `${runs}/${id}/job/${n}`,
      steps: steps.map((step) => ({ name: step, conclusion: "success" })),
    })),
  },
  [`repos/octo/repo/actions/runs/${id}/attempts/1`]: {
    name,
    conclusion,
    head_sha: "abc123",
    html_url: `${runs}/${id}`,
  },
  "repos/octo/repo/commits/abc123/pulls": [{ number: 41 }],
  "repos/octo/repo/check-runs/": [],
});

describe("main-run-issue.sh", () => {
  const finish = (
    id: number,
    name: string,
    conclusion: string,
    jobs: Job[],
    more: Record<string, unknown> = {},
    event = "push",
  ) => {
    const { code, err } = script(
      [join(root, ".github/scripts/main-run-issue.sh"), String(id), "1"],
      { WORKFLOW: name, CONCLUSION: conclusion, EVENT: event },
      { ...ended(id, name, conclusion, jobs), ...more },
    );
    expect({ code, err }).toEqual({ code: 0, err: "" });
  };
  const now = () =>
    table(issues()[0]).map(([check, state]) => `${check}: ${state}`);

  test("a green run clears what it ran, and a red check of another run keeps the issue open", () => {
    finish(1, "CI", "failure", [
      ["failure", "integration (worker 1/2)"],
      ["success", "integration (worker 2/2)"],
      ["failure", "integration"],
      ["success", "static"],
    ]);
    finish(2, "Images", "failure", [["failure", "publish-main"]]);
    expect(now()).toEqual([
      "CI: integration: **failing**",
      "CI: integration (worker): **failing**",
      "Images: publish-main: **failing**",
    ]);
    finish(3, "Images", "success", [["success", "publish-main"]]);
    // This push did not plan the worker's tests: it says nothing about them.
    finish(4, "CI", "success", [
      ["skipped", "integration (worker 1/2)"],
      ["success", "integration"],
    ]);
    expect(now()).toEqual([
      "CI: integration: passed in 4",
      "CI: integration (worker): **failing**",
      "Images: publish-main: passed in 3",
    ]);
    expect(issues()[0]?.state).toBe("OPEN");
    finish(5, "CI", "success", [
      ["success", "integration (worker 1/2)"],
      ["success", "integration (worker 2/2)"],
    ]);
    expect(issues()[0]?.state).toBe("CLOSED");
    expect(issues()).toHaveLength(1);
    // Each look starts some dozens of processes.
  }, 30_000);

  test("what the reused pull request run passed clears too", () => {
    finish(1, "CI", "failure", [["failure", "integration (db 1/3)"]]);
    finish(
      2,
      "CI",
      "success",
      [
        ["success", "changes", [`Reused ${runs}/90`]],
        ["skipped", "integration-domain"],
      ],
      {
        "repos/octo/repo/actions/runs/90/jobs": {
          jobs: [
            { name: "integration (db 1/3)", conclusion: "success" },
            { name: "helm-chart", conclusion: "skipped" },
          ],
        },
      },
    );
    expect(issues()[0]?.state).toBe("CLOSED");
  });

  test("a run that failed with no job listed is a check by the workflow's name", () => {
    finish(1, "CI", "startup_failure", []);
    expect(now()).toEqual(["CI: **failing**"]);
    finish(2, "Images", "success", []);
    expect(issues()[0]?.state).toBe("OPEN");
    finish(3, "CI", "success", [["success", "changes"]]);
    expect(issues()[0]?.state).toBe("CLOSED");
  });

  test("a cancelled run with no failed job changes nothing it did not pass", () => {
    finish(1, "CI", "failure", [["failure", "static"]]);
    finish(2, "CI", "cancelled", [["cancelled", "static"]]);
    expect(now()).toEqual(["CI: static: **failing**"]);
  });

  test("the nightly NetworkPolicy run has an issue of its own", () => {
    finish(1, "CI", "failure", [["failure", "static"]]);
    const netpol = (id: number, conclusion: string) =>
      finish(
        id,
        "K8s NetworkPolicy",
        conclusion,
        [[conclusion, "netpol"]],
        {},
        "schedule",
      );
    netpol(2, "failure");
    netpol(3, "success");
    expect(issues().map((one) => [one.label, one.state])).toEqual([
      [label, "OPEN"],
      ["ci-k8s-netpol-failure", "CLOSED"],
    ]);
  });

  test("the other scheduled runs share one issue, apart from the push runs'", () => {
    const nightly = (id: number, workflow: string, conclusion: string) =>
      finish(id, workflow, conclusion, [[conclusion, "job"]], {}, "schedule");
    nightly(1, "property daily", "failure");
    nightly(2, "Package retention (dry run)", "failure");
    nightly(3, "property daily", "success");
    expect(issues().map((one) => [one.label, one.state])).toEqual([
      ["ci-scheduled-failure", "OPEN"],
    ]);
    nightly(4, "Package retention (dry run)", "success");
    expect(issues()[0]?.state).toBe("CLOSED");
  }, 30_000);
});

describe("upgrade-rehearsal-missing.sh", () => {
  /** What the nights of the last day came to, newest first. */
  const look = (
    id: number,
    ...nights: { id: number; status?: string; report?: string }[]
  ) =>
    script(
      [join(root, ".github/scripts/upgrade-rehearsal-missing.sh")],
      { GITHUB_RUN_ID: String(id), GITHUB_RUN_ATTEMPT: "1" },
      Object.assign(
        {
          "repos/octo/repo/actions/workflows/k8s-upgrade.yml/runs?event=schedule&branch=main&created=%3E%3D":
            {
              workflow_runs: nights.map(({ id, status = "completed" }) => ({
                id,
                status,
              })),
            },
        },
        ...nights.map(({ id, report }) => ({
          [`repos/octo/repo/actions/runs/${id}/jobs`]: {
            jobs: [
              { name: "compose upgrade from v0.1.0", conclusion: "failure" },
              ...(report ? [{ name: "report", conclusion: report }] : []),
            ],
          },
        })),
      ),
    );

  test("a night that never ran or never reported opens the issue, and the next that did closes it", () => {
    // It told its failure itself: nothing is missing.
    expect(look(11, { id: 1, report: "success" })).toMatchObject({ code: 0 });
    expect(issues()).toEqual([]);
    expect(look(12)).toMatchObject({ code: 0 });
    expect(issues()).toMatchObject([
      { state: "OPEN", label: "ci-k8s-upgrade-failure" },
    ]);
    look(13, { id: 2, status: "in_progress" });
    expect(table(issues()[0])).toEqual([
      ["a run every night", "**failing**", "1", "12", "12"],
    ]);
    look(14, { id: 2, report: "cancelled" });
    expect(table(issues()[0])).toEqual([
      ["a run every night", "**failing**", "2", "12", "14"],
    ]);
    look(15, { id: 3 }, { id: 2, report: "success" });
    expect(issues()).toMatchObject([{ state: "CLOSED" }]);
  }, 30_000);
});

describe("daily-suite-failures.sh", () => {
  type Daily = {
    id: number;
    conclusion: string | null;
    jobs?: Job[];
    actor?: string;
  };
  const look = (...daily: Daily[]) =>
    script(
      [join(root, ".github/scripts/daily-suite-failures.sh")],
      {},
      Object.assign(
        {
          "repos/octo/repo/actions/workflows/ci.yml/runs?event=workflow_dispatch&branch=main&created=%3E%3D":
            {
              workflow_runs: daily.map(
                ({ id, conclusion, actor = "github-actions[bot]" }) => ({
                  id,
                  run_attempt: 1,
                  status: conclusion === null ? "in_progress" : "completed",
                  conclusion,
                  html_url: `${runs}/${id}`,
                  actor: { login: actor },
                }),
              ),
            },
        },
        ...daily.map(({ id, conclusion, jobs }) =>
          conclusion && jobs ? ended(id, "CI", conclusion, jobs) : {},
        ),
      ),
    );

  test("each suite is a check: a red one keeps the issue open while the others pass", () => {
    const first: Daily[] = [
      {
        id: 11,
        conclusion: "failure",
        jobs: [
          ["failure", "e2e (scenario 2/3)"],
          ["success", "e2e (scenario 1/3)"],
          ["failure", "e2e"],
        ],
      },
      { id: 12, conclusion: "cancelled", jobs: [["cancelled", "k8s-smoke"]] },
      { id: 13, conclusion: "success", jobs: [["success", "otel-ingest"]] },
      { id: 14, conclusion: null },
      { id: 15, conclusion: "failure", actor: "someone" },
    ];
    expect(look(...first)).toMatchObject({ code: 0, err: "" });
    const failing = () =>
      table(issues()[0])
        .filter(([, now]) => now === "**failing**")
        .map(([check, , count]) => [check, count]);
    const both = [
      ["CI: k8s-smoke", "1"],
      ["CI: e2e", "1"],
      ["CI: e2e (scenario)", "1"],
    ];
    expect(failing()).toEqual(both);
    expect(issues()[0]?.body).toContain(
      "- failed: `e2e`; reproduce with `gh workflow run ci.yml --ref main -f only=e2e`",
    );
    // The same runs again: nothing is counted twice.
    look(...first);
    expect(failing()).toEqual(both);

    // The next day, still with the first day's runs in the window.
    const next: Daily = {
      id: 21,
      conclusion: "success",
      jobs: [
        ["success", "e2e (scenario 1/2)"],
        ["success", "e2e (scenario 2/2)"],
        ["success", "e2e"],
      ],
    };
    look(next, ...first);
    expect(failing()).toEqual([["CI: k8s-smoke", "1"]]);
    expect(issues()[0]?.state).toBe("OPEN");
    look(
      { id: 22, conclusion: "success", jobs: [["success", "k8s-smoke"]] },
      next,
      ...first,
    );
    expect(issues()).toHaveLength(1);
    expect(issues()[0]?.state).toBe("CLOSED");
    // Four looks at up to seven runs each start some hundred processes.
  }, 30_000);

  test("the body names the suite of each failed job, or says that none was", () => {
    const failed = () =>
      [...(issues()[0]?.body ?? "").matchAll(/^- failed: (.*)$/gm)].map(
        ([, line]) => line?.split("`")[1] ?? line,
      );
    look({ id: 1, conclusion: "startup_failure", jobs: [] });
    expect(failed()).toEqual(["no suite job listed; see the run below"]);
    const jobs = [
      "e2e (scenario 2/3)",
      "quickstart (docs/quickstart.md)",
      "workspace-quota",
      "web-snapshots",
      "web-e2e (phone)",
      "k8s-smoke-levels",
      "compose-scenes",
      "otel-ingest",
      "test-ops",
      "conformance (claude_agent_sdk)",
      "e2e-like x",
    ];
    look({
      id: 2,
      conclusion: "failure",
      jobs: jobs.map((job) => ["failure", job]),
    });
    expect(failed()).toEqual([
      "compose-scenes",
      "conformance",
      "e2e",
      "k8s-smoke",
      "otel-ingest",
      "quickstart",
      "test-ops",
      "web-e2e",
      "web-snapshots",
      "workspace-quota",
    ]);
  });

  test("a run that cannot be read fails the look, after the others are reported", () => {
    const { code } = look(
      { id: 8, conclusion: "failure", jobs: [["failure", "otel-ingest"]] },
      { id: 7, conclusion: "failure" },
    );
    expect(code).toBe(1);
    expect(issues()[0]?.body).toContain("/runs/8/attempts/1)");
  });
});
