import { describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scripts = join(import.meta.dir, "..", ".github", "scripts");

type Outcome = {
  /** What was given as --body-file, one after another. */
  bodies: string;
  calls: string[];
  exitCode: number;
  stderr: string;
  stdout: string;
};

/**
 * Runs a script with a fake `gh` first on PATH. The fake logs every invocation
 * to a file and answers from `replies`, keyed by the first words of the
 * invocation; an unmatched call exits 9 so a test never passes by accident.
 * A reply of `FAIL` makes that call fail the way an HTTP 502 does. A reply
 * starting `JSON:` is a response body: the call's own --jq runs on it with jq,
 * as gh does, instead of the reply being printed as it is.
 */
/** A reply per call, in order; the last one repeats. */
type Replies = Record<string, string | string[]>;

async function run(
  script: string,
  args: string[],
  replies: Replies,
  env: Record<string, string> = {},
): Promise<Outcome> {
  const directory = await mkdtemp(join(tmpdir(), "ci-issue-"));
  const log = join(directory, "calls.log");
  const bodyLog = join(directory, "bodies.md");
  const fakeGh = join(directory, "gh");
  const cases = Object.entries(replies)
    .map(([prefix, reply], index) => {
      const sequence = Array.isArray(reply) ? reply : [reply];
      const lines = sequence.map((line) => JSON.stringify(line)).join(" ");
      return `  "${prefix}"*) answer ${index} ${lines} ;;`;
    })
    .join("\n");
  await writeFile(
    fakeGh,
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${log}"
# answer <case-index> <reply>...: the n-th call of a case gets its n-th reply.
answer() {
  local counter="${directory}/count.$1"
  shift
  local n
  n=$(cat "$counter" 2>/dev/null || echo 0)
  echo $((n + 1)) >"$counter"
  [ "$n" -ge "$#" ] && n=$(($# - 1))
  shift "$n"
  if [ "$1" = FAIL ]; then
    echo "gh: Server Error (HTTP 502)" >&2
    exit 1
  fi
  if [[ $1 == JSON:* ]]; then
    printf '%s' "\${1#JSON:}" | jq -r "$filter"
    return
  fi
  printf '%b\\n' "$1"
}
filter=.
previous=
for arg in "$@"; do
  [ "$previous" != --jq ] || filter=$arg
  [ "$previous" != --body-file ] || cat "$arg" >>"${bodyLog}"
  previous=$arg
done
case "$*" in
${cases}
  *) echo "unexpected gh call: $*" >&2; exit 9 ;;
esac
`,
  );
  await chmod(fakeGh, 0o755);
  try {
    const process = Bun.spawn([join(scripts, script), ...args], {
      env: {
        ...Bun.env,
        GH_REPO: "octo/repo",
        // Scripts that ask a failed call again wait between attempts.
        GH_RETRY_DELAY: "0",
        ...env,
        PATH: `${directory}:${Bun.env.PATH}`,
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
      process.exited,
    ]);
    const calls = (await readFile(log, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean);
    const bodies = await readFile(bodyLog, "utf8").catch(() => "");
    return { bodies, calls, exitCode, stderr, stdout };
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

/**
 * A cancelled job's annotations as GitHub answers them, for the script's own
 * --jq to read: a timeout (job 143992045641) and a newer push's cancellation.
 */
const annotation = (message: string) => ({
  annotation_level: "failure",
  message,
  path: ".github",
  title: "",
});
const timedOutAnnotations = `JSON:${JSON.stringify([
  annotation("The job has exceeded the maximum execution time of 9m0s"),
  annotation("The operation was canceled."),
])}`;
const supersededAnnotations = `JSON:${JSON.stringify([
  annotation(
    "Canceling since a higher priority waiting request for CI-push-main exists",
  ),
  annotation("The operation was canceled."),
])}`;

async function bodyFile(): Promise<{
  path: string;
  dispose: () => Promise<void>;
}> {
  const directory = await mkdtemp(join(tmpdir(), "ci-issue-body-"));
  const path = join(directory, "body.md");
  await writeFile(path, "<!-- marker -->\nsomething broke\n");
  return {
    path,
    dispose: () => rm(directory, { force: true, recursive: true }),
  };
}

describe("upsert-ci-issue.sh", () => {
  test("creates the issue when none is open under the label", async () => {
    const body = await bodyFile();
    try {
      const outcome = await run(
        "upsert-ci-issue.sh",
        [
          "ci-agent-sdk-compat-failure",
          "CI: agent-sdk-compat failed (non-blocking job)",
          body.path,
        ],
        {
          "label create": "",
          "issue list": [
            "[]",
            '[{"number":12,"title":"CI: agent-sdk-compat failed (non-blocking job)"}]',
          ],
          "issue create": "https://github.com/octo/repo/issues/12",
        },
      );

      expect(outcome.exitCode).toBe(0);
      expect(outcome.stdout).toBe(
        "created https://github.com/octo/repo/issues/12\n",
      );
      expect(
        outcome.calls.some((call) => call.startsWith("issue comment")),
      ).toBe(false);
      const create = outcome.calls.find((call) =>
        call.startsWith("issue create"),
      );
      expect(create).toContain("--label ci-agent-sdk-compat-failure");
      expect(create).toContain(
        "--title CI: agent-sdk-compat failed (non-blocking job)",
      );
    } finally {
      await body.dispose();
    }
  });

  test("comments on the open issue instead of opening a second one", async () => {
    const body = await bodyFile();
    try {
      const outcome = await run(
        "upsert-ci-issue.sh",
        [
          "ci-agent-sdk-compat-failure",
          "CI: agent-sdk-compat failed (non-blocking job)",
          body.path,
        ],
        {
          "label create": "",
          "issue list":
            '[{"number":12,"title":"CI: agent-sdk-compat failed (non-blocking job)"}]',
          "issue comment 12": "",
        },
      );

      expect(outcome.exitCode).toBe(0);
      expect(outcome.stdout).toBe("updated #12\n");
      expect(
        outcome.calls.some((call) => call.startsWith("issue create")),
      ).toBe(false);
    } finally {
      await body.dispose();
    }
  });

  test("looks the open issue up through the list endpoint, filtered by label", async () => {
    const body = await bodyFile();
    try {
      const outcome = await run(
        "upsert-ci-issue.sh",
        ["ci-missing-push-run", "CI: main tip has no push run", body.path],
        {
          "label create": "",
          "issue list": [
            "[]",
            '[{"number":7,"title":"CI: main tip has no push run"}]',
          ],
          "issue create": "https://github.com/octo/repo/issues/7",
        },
      );

      const list = outcome.calls.find((call) => call.startsWith("issue list"));
      expect(list).toContain("--label ci-missing-push-run");
      expect(list).toContain("--state open");
      expect(list).not.toContain("--search");
      // A ceiling on what gh fetches; below the real count it hides titles.
      expect(list).toContain("--limit 1000");
    } finally {
      await body.dispose();
    }
  });

  test("closes its own issue as a duplicate when a concurrent run created one first", async () => {
    const body = await bodyFile();
    try {
      // Empty on the first look; #12 (the other run's) is the oldest open one
      // by the time this run's #13 has landed.
      const outcome = await run(
        "upsert-ci-issue.sh",
        [
          "ci-agent-sdk-compat-failure",
          "CI: agent-sdk-compat failed (non-blocking job)",
          body.path,
        ],
        {
          "label create": "",
          "issue list": [
            "[]",
            '[{"number":12,"title":"CI: agent-sdk-compat failed (non-blocking job)"}]',
          ],
          "issue create": "https://github.com/octo/repo/issues/13",
          "issue close 13": "",
          "issue comment 12": "",
        },
      );

      expect(outcome.exitCode).toBe(0);
      expect(outcome.stdout).toBe("updated #12 (closed duplicate #13)\n");
      expect(
        outcome.calls.filter((call) => call.startsWith("issue close 13")),
      ).toHaveLength(1);
      expect(
        outcome.calls.filter((call) => call.startsWith("issue comment 12")),
      ).toHaveLength(1);
    } finally {
      await body.dispose();
    }
  });

  const openList =
    "issue list --repo octo/repo --label ci-missing-push-run --state open";
  const closedList =
    "issue list --repo octo/repo --label ci-missing-push-run --state closed";

  test("with --by-title, a closed issue of the same title is an acknowledgement", async () => {
    const body = await bodyFile();
    try {
      const outcome = await run(
        "upsert-ci-issue.sh",
        [
          "--by-title",
          "ci-missing-push-run",
          "CI: main tip 70139eb has no push run",
          body.path,
        ],
        {
          "label create": "",
          [openList]: "[]",
          [closedList]:
            '[{"number":39,"title":"CI: main tip 70139eb has no push run"},{"number":40,"title":"CI: main tip 70139eb has no push run"},{"number":50,"title":"CI: main tip 1111111 has no push run"}]',
        },
      );

      expect(outcome.exitCode).toBe(0);
      expect(outcome.stdout).toBe("acknowledged #40\n");
      expect(
        outcome.calls.some((call) => call.startsWith("issue create")),
      ).toBe(false);
      // The title match happens in jq, on the JSON gh returned; gh itself
      // only lists by label and state.
      const closed = outcome.calls.find((call) => call.startsWith(closedList));
      expect(closed).toContain("--json number,title");
      expect(closed).not.toContain("--jq");
      // Both lookups fetch up to the same ceiling; a lower one hides titles.
      expect(closed).toContain("--limit 1000");
      const open = outcome.calls.find((call) => call.startsWith(openList));
      expect(open).toContain("--limit 1000");
    } finally {
      await body.dispose();
    }
  });

  test("with --by-title, no matching closed title still creates the issue", async () => {
    const body = await bodyFile();
    try {
      const outcome = await run(
        "upsert-ci-issue.sh",
        [
          "--by-title",
          "ci-missing-push-run",
          "CI: main tip abcdef0 has no push run",
          body.path,
        ],
        {
          "label create": "",
          [openList]: [
            "[]",
            '[{"number":41,"title":"CI: main tip abcdef0 has no push run"}]',
          ],
          // A closed issue for another commit must not count.
          [closedList]:
            '[{"number":50,"title":"CI: main tip 1111111 has no push run"}]',
          "issue create": "https://github.com/octo/repo/issues/41",
        },
      );

      expect(outcome.exitCode).toBe(0);
      expect(outcome.stdout).toBe(
        "created https://github.com/octo/repo/issues/41\n",
      );
    } finally {
      await body.dispose();
    }
  });

  test("with --by-title, an open issue for another commit is not appended to", async () => {
    const body = await bodyFile();
    try {
      const outcome = await run(
        "upsert-ci-issue.sh",
        [
          "--by-title",
          "ci-missing-push-run",
          "CI: main tip abcdef0 has no push run",
          body.path,
        ],
        {
          "label create": "",
          [openList]: [
            '[{"number":41,"title":"CI: main tip 1111111 has no push run"}]',
            '[{"number":41,"title":"CI: main tip 1111111 has no push run"},{"number":42,"title":"CI: main tip abcdef0 has no push run"}]',
          ],
          [closedList]: "[]",
          "issue create": "https://github.com/octo/repo/issues/42",
        },
      );

      expect(outcome.exitCode).toBe(0);
      expect(outcome.stdout).toBe(
        "created https://github.com/octo/repo/issues/42\n",
      );
      expect(
        outcome.calls.some((call) => call.startsWith("issue comment")),
      ).toBe(false);
      expect(outcome.calls.some((call) => call.startsWith("issue close"))).toBe(
        false,
      );
    } finally {
      await body.dispose();
    }
  });

  test("without --by-title, closed issues are never consulted", async () => {
    const body = await bodyFile();
    try {
      const outcome = await run(
        "upsert-ci-issue.sh",
        [
          "ci-agent-sdk-compat-failure",
          "CI: agent-sdk-compat failed (non-blocking job)",
          body.path,
        ],
        {
          "label create": "",
          "issue list": [
            "[]",
            '[{"number":12,"title":"CI: agent-sdk-compat failed (non-blocking job)"}]',
          ],
          "issue create": "https://github.com/octo/repo/issues/12",
        },
      );

      expect(
        outcome.calls.some((call) => call.includes("--state closed")),
      ).toBe(false);
    } finally {
      await body.dispose();
    }
  });

  test("refuses a missing body file before touching GitHub", async () => {
    const outcome = await run(
      "upsert-ci-issue.sh",
      ["ci-agent-sdk-compat-failure", "title", "/nonexistent/body.md"],
      {},
    );

    expect(outcome.exitCode).toBe(2);
    expect(outcome.calls).toEqual([]);
  });
});

describe("check-main-push-run.sh", () => {
  const oldCommit = (sha: string, parent = "") =>
    `${sha} 2026-09-22T14:27:16Z ${parent}`;
  const activity = "api repos/octo/repo/activity?ref=refs/heads/main";

  test("reports present when the commit has a push run of ci.yml", async () => {
    const outcome = await run("check-main-push-run.sh", ["10e58fb"], {
      "api repos/octo/repo/commits/10e58fb": oldCommit("10e58fb0000"),
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=10e58fb0000&per_page=1":
        "1 35688714425",
    });

    expect(outcome.exitCode).toBe(0);
    // The run id is what the agent-sdk-compat check reads next.
    expect(outcome.stdout).toBe("present 10e58fb 35688714425\n");
  });

  test("reports missing, with exit 1, when the commit was the tip and has no push run", async () => {
    const outcome = await run("check-main-push-run.sh", ["70139eb"], {
      "api repos/octo/repo/commits/70139eb": oldCommit(
        "70139eb0000",
        "10e58fb0000",
      ),
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=70139eb0000&per_page=1":
        "0 ",
      // The update that made it the tip was lost with its push event; the
      // next one left from it.
      [activity]: "pr_merge 70139eb0000 d6810ca0000",
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe("missing 70139eb\n");
  });

  test("reports coalesced, not missing, for a commit one push carried past the tip", async () => {
    const outcome = await run("check-main-push-run.sh", ["1583f5d"], {
      "api repos/octo/repo/commits/1583f5d": oldCommit(
        "1583f5d0000",
        "654a3380000",
      ),
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=1583f5d0000&per_page=1":
        "0 ",
      [activity]: [
        "pr_merge 95b0e7b0000 3c230800000\npr_merge 654a3380000 95b0e7b0000\npr_merge 760fd000000 654a3380000",
      ],
      "api repos/octo/repo/compare/1583f5d0000...95b0e7b0000": "ahead",
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe("coalesced 1583f5d 95b0e7b\n");
  });

  test("walks up through commits that were never the tip to the push that carried them", async () => {
    const outcome = await run("check-main-push-run.sh", [], {
      "api repos/octo/repo/commits?sha=main&since=": [
        [
          oldCommit("ccccccc333", "bbbbbbb222"),
          oldCommit("bbbbbbb222", "aaaaaaa111"),
        ].join("\\n"),
      ],
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=ccccccc333&per_page=1":
        "1 333",
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=bbbbbbb222&per_page=1":
        "0 ",
      // aaaaaaa111 is outside the window, so its parent is asked for.
      "api repos/octo/repo/commits/aaaaaaa111 --jq .parents": "9999999000",
      [activity]: "pr_merge 9999999000 ccccccc333",
      "api repos/octo/repo/compare/bbbbbbb222...ccccccc333": "ahead",
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe(
      "present ccccccc 333\ncoalesced bbbbbbb ccccccc\n",
    );
    // Activity is read once, and only because a run was missing.
    expect(
      outcome.calls.filter((call) => call.startsWith(activity)),
    ).toHaveLength(1);
  });

  test("an update from the parent that does not contain the commit does not cover it", async () => {
    // aaaaaaa111 was the tip twice: it moved on to 999, a force push brought
    // main back, and the update that made bbbbbbb222 the tip was lost.
    const outcome = await run("check-main-push-run.sh", ["bbbbbbb"], {
      "api repos/octo/repo/commits/bbbbbbb": oldCommit(
        "bbbbbbb222",
        "aaaaaaa111",
      ),
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=bbbbbbb222&per_page=1":
        "0 ",
      [activity]:
        "force_push 9999999000 aaaaaaa111\npr_merge aaaaaaa111 9999999000",
      "api repos/octo/repo/compare/bbbbbbb222...9999999000": "diverged",
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe("missing bbbbbbb\n");
  });

  test("a failed compare exits 2 rather than judging the commit", async () => {
    const outcome = await run("check-main-push-run.sh", ["bbbbbbb"], {
      "api repos/octo/repo/commits/bbbbbbb": oldCommit(
        "bbbbbbb222",
        "aaaaaaa111",
      ),
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=bbbbbbb222&per_page=1":
        "0 ",
      [activity]: "pr_merge aaaaaaa111 ccccccc333",
    });

    expect(outcome.exitCode).toBe(2);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain("the push that carried bbbbbbb");
  });

  test("a commit with no trace in the activity is missing", async () => {
    const outcome = await run("check-main-push-run.sh", ["bbbbbbb"], {
      "api repos/octo/repo/commits/bbbbbbb": oldCommit("bbbbbbb222"),
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=bbbbbbb222&per_page=1":
        "0 ",
      [activity]: "",
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe("missing bbbbbbb\n");
  });

  test("a failed activity lookup exits 2 rather than calling the commit missing", async () => {
    const outcome = await run("check-main-push-run.sh", ["bbbbbbb"], {
      "api repos/octo/repo/commits/bbbbbbb": oldCommit("bbbbbbb222"),
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=bbbbbbb222&per_page=1":
        "0 ",
    });

    expect(outcome.exitCode).toBe(2);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain("activity of main");
  });

  test("judges every main commit in the lookback window when no sha is given", async () => {
    const outcome = await run("check-main-push-run.sh", [], {
      "api repos/octo/repo/commits?sha=main&since=": [
        `${oldCommit("bbbbbbb222")}\\n${oldCommit("aaaaaaa111")}`,
      ],
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=bbbbbbb222&per_page=1":
        "1 222",
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=aaaaaaa111&per_page=1":
        "0 ",
      [activity]: "pr_merge aaaaaaa111 bbbbbbb222",
    });

    // The tip is fine; the commit under it lost its run and is still reported.
    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe("present bbbbbbb 222\nmissing aaaaaaa\n");
    const [window] = outcome.calls.filter((call) =>
      call.startsWith("api repos/octo/repo/commits?sha=main&since="),
    );
    expect(window).toMatch(
      /since=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z&per_page=100/,
    );
    expect(window).toContain("--paginate");
  });

  test("a failed lookup exits 2, distinct from missing, after the verdicts it did reach", async () => {
    // No reply is mapped for the second commit's runs query, so the fake gh
    // fails it the way a real API error would.
    const outcome = await run("check-main-push-run.sh", [], {
      "api repos/octo/repo/commits?sha=main&since=": [
        `${oldCommit("bbbbbbb222")}\\n${oldCommit("aaaaaaa111")}`,
      ],
      "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=bbbbbbb222&per_page=1":
        "1 222",
    });

    expect(outcome.exitCode).toBe(2);
    expect(outcome.stdout).toBe("present bbbbbbb 222\n");
    expect(outcome.stderr).toContain("GitHub API call failed");
  });

  test("an empty window is not an error", async () => {
    const outcome = await run("check-main-push-run.sh", [], {
      "api repos/octo/repo/commits?sha=main&since=": "",
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe("");
  });

  test("does not judge a commit younger than the grace period", async () => {
    const justNow = new Date().toISOString();
    const outcome = await run("check-main-push-run.sh", ["fresh"], {
      "api repos/octo/repo/commits/fresh": `fresh0000 ${justNow}`,
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe("too-recent fresh00\n");
    expect(outcome.calls.some((call) => call.includes("/actions/"))).toBe(
      false,
    );
  });

  test("a zero grace period judges a fresh commit", async () => {
    const justNow = new Date().toISOString();
    const outcome = await run(
      "check-main-push-run.sh",
      ["fresh"],
      {
        "api repos/octo/repo/commits/fresh": `fresh0000 ${justNow}`,
        "api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&head_sha=fresh0000&per_page=1":
          "0 ",
        [activity]: "pr_merge fresh0000 later0000",
      },
      { MIN_AGE_MINUTES: "0" },
    );

    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe("missing fresh00\n");
  });
});

describe("check-agent-sdk-compat-job.sh", () => {
  const created = "2026-09-22T04:55:23Z";
  const runUrl = "https://github.com/octo/repo/actions/runs/555";
  const runQuery = "api repos/octo/repo/actions/runs/555 --jq";
  const jobsQuery =
    "api repos/octo/repo/actions/runs/555/jobs?filter=all&per_page=30";
  const issuesQuery = `api repos/octo/repo/issues?labels=ci-agent-sdk-compat-failure&state=all&since=${created}&per_page=100`;
  const commentsQuery = `api repos/octo/repo/issues/comments?since=${created}&per_page=100`;
  const completedRun = `completed ${created} ${runUrl} abc1234def`;
  const issue = (number: number, body: string) =>
    JSON.stringify({
      body,
      number,
      url: `https://api.github.com/repos/octo/repo/issues/${number}`,
    });
  const comment = (number: number, body: string) =>
    JSON.stringify({
      body,
      issue_url: `https://api.github.com/repos/octo/repo/issues/${number}`,
    });

  const failed = (conclusion: string, issues: string, comments: string) => ({
    [runQuery]: completedRun,
    [jobsQuery]: `jobs 4\\nagent-sdk-compat 1 completed ${conclusion}`,
    [issuesQuery]: issues,
    [commentsQuery]: comments,
  });

  test("a timed-out job that no issue names is unreported", async () => {
    const outcome = await run(
      "check-agent-sdk-compat-job.sh",
      ["555"],
      failed(
        "timed_out",
        `[${issue(12, "[run 554](https://github.com/octo/repo/actions/runs/554)")}]`,
        "[]",
      ),
    );

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe(`unreported timed_out ${runUrl} abc1234def\n`);
    // Only what changed after the run began can name it; the list endpoints,
    // not search, and closed issues too.
    const jobs = outcome.calls.find((call) => call.startsWith(jobsQuery));
    expect(jobs).toContain("--paginate");
    expect(jobs).toContain('select(.name == "agent-sdk-compat")');
    expect(outcome.calls.some((call) => call.startsWith(issuesQuery))).toBe(
      true,
    );
    expect(outcome.calls.some((call) => call.startsWith(commentsQuery))).toBe(
      true,
    );
    expect(outcome.calls.some((call) => call.includes("search"))).toBe(false);
  });

  test("a failure the in-run step already opened an issue for is reported", async () => {
    const outcome = await run(
      "check-agent-sdk-compat-job.sh",
      ["555"],
      failed(
        "failure",
        `[${issue(12, `agent-sdk-compat failed ([run 555](${runUrl})).`)}]`,
        "[]",
      ),
    );

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe("reported failure\n");
  });

  test("a comment on a labelled issue, across pages, counts as reported", async () => {
    // Two pages of issues and of comments, printed back to back as gh
    // --paginate does; #13 may be closed, which acknowledges the run too.
    const outcome = await run(
      "check-agent-sdk-compat-job.sh",
      ["555"],
      failed(
        "cancelled",
        `[${issue(12, "older")}][${issue(13, "older still")}]`,
        `[${comment(12, "unrelated")}][${comment(13, `[run 555](${runUrl})`)}]`,
      ),
    );

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe("reported cancelled\n");
  });

  test("a comment naming the run on an unlabelled issue does not count", async () => {
    const outcome = await run(
      "check-agent-sdk-compat-job.sh",
      ["555"],
      failed("failure", `[${issue(12, "older")}]`, `[${comment(99, runUrl)}]`),
    );

    expect(outcome.stdout).toBe(`unreported failure ${runUrl} abc1234def\n`);
  });

  test("a longer run id that starts with this one does not count", async () => {
    const outcome = await run(
      "check-agent-sdk-compat-job.sh",
      ["555"],
      failed(
        "failure",
        `[${issue(12, "https://github.com/octo/repo/actions/runs/5551")}]`,
        "[]",
      ),
    );

    expect(outcome.stdout).toBe(`unreported failure ${runUrl} abc1234def\n`);
  });

  for (const conclusion of ["success", "skipped"]) {
    test(`a ${conclusion} job is ok without looking at issues`, async () => {
      const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
        [runQuery]: completedRun,
        [jobsQuery]: `jobs 4\\nagent-sdk-compat 1 completed ${conclusion}`,
      });

      expect(outcome.exitCode).toBe(0);
      expect(outcome.stdout).toBe(`ok ${conclusion}\n`);
    });
  }

  test("the newest attempt that ran the job is judged, across pages", async () => {
    // Attempt 3 reran only `integration`, so it has no agent-sdk-compat line;
    // attempt 1 failed and attempt 2 reran agent-sdk-compat and passed.
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: completedRun,
      [jobsQuery]:
        "jobs 5\\nagent-sdk-compat 2 completed success\\nagent-sdk-compat 1 completed failure\\njobs 4",
    });

    expect(outcome.stdout).toBe("ok success\n");
  });

  test("a rerun of some other job does not bury an earlier agent-sdk-compat failure", async () => {
    // Attempt 2 reran only `integration`; the latest-only view would have no
    // agent-sdk-compat job and call it absent.
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: completedRun,
      [jobsQuery]: "jobs 5\\nagent-sdk-compat 1 completed cancelled 91",
      [issuesQuery]: "[]",
      [commentsQuery]: "[]",
    });

    expect(outcome.stdout).toBe(`unreported cancelled ${runUrl} abc1234def\n`);
  });

  test("a 502 on the jobs listing is asked again before it counts", async () => {
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: completedRun,
      [jobsQuery]: ["FAIL", "jobs 4\\nagent-sdk-compat 1 completed success"],
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe("ok success\n");
    expect(
      outcome.calls.filter((call) => call.startsWith(jobsQuery)),
    ).toHaveLength(2);
  });

  test("a listing that keeps failing still ends the check with exit 2", async () => {
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: completedRun,
      [jobsQuery]: "FAIL",
    });

    expect(outcome.exitCode).toBe(2);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain("GitHub API call failed: runs/555/jobs");
    expect(
      outcome.calls.filter((call) => call.startsWith(jobsQuery)),
    ).toHaveLength(3);
  });

  test("a job still running is pending", async () => {
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: `in_progress ${created} ${runUrl} abc1234def`,
      [jobsQuery]: "jobs 4\\nagent-sdk-compat 1 in_progress null",
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe("pending in_progress\n");
  });

  test("a run whose other jobs ran but no agent-sdk-compat job predates the job", async () => {
    // Failed or not: a commit whose ci.yml had no agent-sdk-compat job gave no
    // harness signal to lose. Pages add up.
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: completedRun,
      [jobsQuery]: "jobs 0\\njobs 1",
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe("ok absent\n");
  });

  test("ci.yml still names the job agent-sdk-compat and links the run in its issue", async () => {
    // A rename would turn every run into `ok absent` without a word, and an
    // in-run issue without the run URL would be reported a second time.
    const workflow = await readFile(
      join(import.meta.dir, "..", ".github", "workflows", "ci.yml"),
      "utf8",
    );
    expect(workflow).toMatch(/^ {2}agent-sdk-compat:$/m);
    const job = workflow.slice(workflow.search(/^ {2}agent-sdk-compat:$/m));
    expect(job).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: workflow text
      "RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}",
    );
    // biome-ignore lint/suspicious/noTemplateCurlyInString: workflow text
    expect(job).toContain("[run ${GITHUB_RUN_ID}](${RUN_URL})");
  });

  test("a finished run with no jobs at all is a missing conclusion", async () => {
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: completedRun,
      [jobsQuery]: "jobs 0",
      [issuesQuery]: "[]",
      [commentsQuery]: "[]",
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe(`unreported missing ${runUrl} abc1234def\n`);
  });

  test("a run cancelled before any job started is superseded, not missing", async () => {
    // ci.yml's main group replaces a waiting push run with the newer one.
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: `${completedRun} cancelled`,
      [jobsQuery]: "jobs 0",
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe("ok superseded\n");
  });

  const updated = "2026-09-22T05:09:41Z";
  const newerQuery = `api repos/octo/repo/actions/workflows/ci.yml/runs?event=push&branch=main&created=${created}..${updated}&per_page=10 --jq`;
  const annotationsQuery =
    "api repos/octo/repo/check-runs/91/annotations?per_page=100";

  test("a job a newer push's run cut short is superseded", async () => {
    // The job was cancelled after a newer push's run had been created.
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: `${completedRun} cancelled ${updated}`,
      [jobsQuery]: "jobs 30\\nagent-sdk-compat 1 completed cancelled 91",
      [annotationsQuery]: supersededAnnotations,
      [newerQuery]: "1",
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe("ok superseded\n");
    const newer = outcome.calls.find((call) => call.startsWith(newerQuery));
    expect(newer).toContain("select(.id != 555)");
    const annotations = outcome.calls.find((call) =>
      call.startsWith(annotationsQuery),
    );
    expect(annotations).toContain("--paginate");
    expect(annotations).toContain("exceeded the maximum execution time");
  });

  test("a job cut short with no newer push run is judged as cancelled", async () => {
    // A person, not the main group.
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: `${completedRun} cancelled ${updated}`,
      [jobsQuery]: "jobs 30\\nagent-sdk-compat 1 completed cancelled 91",
      [annotationsQuery]: "",
      [newerQuery]: "0",
      [issuesQuery]: "[]",
      [commentsQuery]: "[]",
    });

    expect(outcome.stdout).toBe(`unreported cancelled ${runUrl} abc1234def\n`);
  });

  test("a job that timed out before a newer push cancelled its run is not superseded", async () => {
    // A job timeout ends `cancelled` as well (job 143992045641); its
    // annotation tells. Annotations that cannot be read count as a timeout.
    for (const annotations of [timedOutAnnotations, "FAIL"]) {
      const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
        [runQuery]: `${completedRun} cancelled ${updated}`,
        [jobsQuery]: "jobs 30\\nagent-sdk-compat 1 completed cancelled 91",
        [annotationsQuery]: annotations,
        [newerQuery]: "1",
        [issuesQuery]: "[]",
        [commentsQuery]: "[]",
      });

      expect(outcome.exitCode).toBe(0);
      expect(outcome.stdout).toBe(
        `unreported cancelled ${runUrl} abc1234def\n`,
      );
      expect(outcome.calls.some((call) => call.startsWith(newerQuery))).toBe(
        false,
      );
    }
  });

  test("a job that failed before its run was cancelled is still judged", async () => {
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: `${completedRun} cancelled ${updated}`,
      [jobsQuery]: "jobs 30\\nagent-sdk-compat 1 completed failure",
      [issuesQuery]: "[]",
      [commentsQuery]: "[]",
    });

    expect(outcome.stdout).toBe(`unreported failure ${runUrl} abc1234def\n`);
  });

  test("a run that failed to start is still a missing conclusion", async () => {
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: `${completedRun} startup_failure`,
      [jobsQuery]: "jobs 0",
      [issuesQuery]: "[]",
      [commentsQuery]: "[]",
    });

    expect(outcome.stdout).toBe(`unreported missing ${runUrl} abc1234def\n`);
  });

  test("an unfinished run without an agent-sdk-compat job yet is pending", async () => {
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: `queued ${created} ${runUrl} abc1234def`,
      [jobsQuery]: "jobs 0",
    });

    expect(outcome.stdout).toBe("pending queued\n");
  });

  test("a failed lookup exits 2 and prints no verdict", async () => {
    // No reply for the comments query: the fake fails it like an API error.
    const outcome = await run("check-agent-sdk-compat-job.sh", ["555"], {
      [runQuery]: completedRun,
      [jobsQuery]: "jobs 4\\nagent-sdk-compat 1 completed failure",
      [issuesQuery]: "[]",
    });

    expect(outcome.exitCode).toBe(2);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain("GitHub API call failed");
  });

  test("refuses a run id that is not a number before touching GitHub", async () => {
    const outcome = await run("check-agent-sdk-compat-job.sh", ["55a"], {});

    expect(outcome.exitCode).toBe(2);
    expect(outcome.calls).toEqual([]);
  });
});

describe("main-failure-body.sh", () => {
  const runUrl = "https://github.com/octo/repo/actions/runs/7";
  const runQuery = "api repos/octo/repo/actions/runs/7/attempts/2 --jq";
  const jobsQuery =
    "api repos/octo/repo/actions/runs/7/attempts/2/jobs?per_page=100";
  const pullsQuery = "api repos/octo/repo/commits/abc123/pulls";
  const attempt = `Images\\nfailure\\nabc123\\n${runUrl}`;
  /** A job as the script's --jq prints it: one tab-separated row. */
  const job = (
    conclusion: string,
    started: string,
    completed: string,
    name: string,
    id: number,
  ) =>
    [
      conclusion,
      `2026-12-06T${started}Z`,
      `2026-12-06T${completed}Z`,
      name,
      `${runUrl}/job/${id}`,
      id,
    ].join("\\t");
  const jobs = (...rows: string[]) => rows.join("\\n");
  /** Each cancelled job's annotations; no timeout among them. */
  const annotations = "api repos/octo/repo/check-runs/";

  test("names the attempt that failed, its commit, the pull request and the failed jobs", async () => {
    const outcome = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: attempt,
      [jobsQuery]: jobs(
        job("success", "10:00:00", "10:01:00", "plan", 1),
        job("failure", "10:01:00", "10:05:00", "publish-main", 2),
        job("cancelled", "10:01:00", "10:05:01", "build (worker, arm64)", 3),
        // A run that failed lists a failure after a cancelled job too, and
        // reads no annotations. GitHub documents `timed_out` for a job, though
        // this repository's timeouts have ended `cancelled`.
        job("timed_out", "10:06:00", "10:16:00", "promote-main", 4),
      ),
      [pullsQuery]: "#41",
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout.split("\n")).toEqual([
      "<!-- ci-main-failure -->",
      `\`Images\` ended \`failure\` on main @ \`abc123\` ([run 7, attempt 2](${runUrl}/attempts/2)).`,
      "",
      "Pull request of the commit: #41",
      "",
      "Failed jobs:",
      `- [publish-main](${runUrl}/job/2)`,
      `- [promote-main](${runUrl}/job/4)`,
      "",
      expect.stringContaining("Nothing is reverted."),
      "",
    ]);
    // Never the run by its id alone: after a rerun that is a later attempt,
    // and the fake answers no such call.
    expect(outcome.calls.map((call) => call.split(" ")[1])).toEqual([
      "repos/octo/repo/actions/runs/7/attempts/2",
      "repos/octo/repo/actions/runs/7/attempts/2/jobs?per_page=100",
      "repos/octo/repo/commits/abc123/pulls",
    ]);
    expect(outcome.calls.find((call) => call.startsWith(jobsQuery))).toContain(
      "--paginate",
    );
  });

  test("still reports when the jobs or the pull request cannot be read", async () => {
    const outcome = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: attempt,
      [jobsQuery]: "FAIL",
      [pullsQuery]: "FAIL",
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toContain(
      "Pull request of the commit: could not be read\n",
    );
    expect(outcome.stdout).toContain("Failed jobs:\n- could not be read\n");
  });

  test("a commit no pull request names and a run with no failed job say so", async () => {
    const outcome = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: attempt,
      [jobsQuery]: "",
      [pullsQuery]: "",
    });

    expect(outcome.stdout).toContain(
      "Pull request of the commit: none found\n",
    );
    expect(outcome.stdout).toContain("Failed jobs:\n- none listed;");
  });

  test("a cancelled run is reported only for a job that failed before it", async () => {
    // A run cancelled while its jobs went. Its
    // gates run `always()` and fail on the cancelled jobs they need, after
    // those ended (the shape of CI run 47641504861).
    const cancelled = `CI\\ncancelled\\nabc123\\n${runUrl}`;
    const gates = [
      job("failure", "11:01:56", "11:02:01", "quickstart", 20),
      job("failure", "11:02:22", "11:02:26", "e2e", 21),
      job("failure", "11:03:20", "11:03:23", "integration", 22),
      job("failure", "11:03:20", "11:03:24", "check", 23),
    ];
    const cut = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: cancelled,
      [jobsQuery]: jobs(
        job("success", "11:01:27", "11:01:37", "changes", 1),
        job("cancelled", "11:01:37", "11:01:39", "integration (db 1/3)", 2),
        job("cancelled", "11:01:37", "11:01:39", "e2e (scenario 1/3)", 3),
        job("cancelled", "11:01:39", "11:01:39", "agent-sdk-compat", 4),
        // Started the second the first cancellation ended: past it.
        job("failure", "11:01:39", "11:01:45", "e2e (gate)", 5),
        ...gates,
      ),
      [annotations]: "",
    });
    expect(cut.exitCode).toBe(3);
    expect(cut.stdout).toBe("");
    // Each cancelled job's annotations, every page: a timeout is one of them.
    const read = cut.calls.filter((call) => call.startsWith(annotations));
    expect(read.map((call) => call.split(" ")[1])).toEqual([
      "repos/octo/repo/check-runs/2/annotations?per_page=100",
      "repos/octo/repo/check-runs/3/annotations?per_page=100",
      "repos/octo/repo/check-runs/4/annotations?per_page=100",
    ]);
    expect(read[0]).toContain("--paginate");
    expect(read[0]).toContain("exceeded the maximum execution time");

    // A shard that failed before the cancellation: reported, the gates not.
    const failed = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: cancelled,
      [jobsQuery]: jobs(
        job("success", "11:00:00", "11:00:10", "changes", 1),
        job("failure", "11:00:10", "11:01:30", "integration (db 1/3)", 2),
        job("cancelled", "11:00:10", "11:01:39", "e2e (scenario 1/3)", 3),
        ...gates,
      ),
      [annotations]: "",
      [pullsQuery]: "#41",
    });
    expect(failed.exitCode).toBe(0);
    expect(failed.stdout).toContain("`CI` ended `cancelled` on main");
    expect(failed.stdout).toContain(
      `Failed jobs:\n- [integration (db 1/3)](${runUrl}/job/2)\n\n`,
    );

    const superseded = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: cancelled,
      [jobsQuery]: "",
    });
    expect(superseded.exitCode).toBe(3);
    expect(superseded.stdout).toBe("");

    // A job list that cannot be read may hide a failure: still reported.
    const unread = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: cancelled,
      [jobsQuery]: "FAIL",
      [pullsQuery]: "#41",
    });
    expect(unread.exitCode).toBe(0);
    expect(unread.stdout).toContain("Failed jobs:\n- could not be read\n");
  });

  test("a gate that failed on its own verdict before the cancellation is reported", async () => {
    // Every job it needs passed; the plan it was held to did not add up.
    const outcome = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: `CI\\ncancelled\\nabc123\\n${runUrl}`,
      [jobsQuery]: jobs(
        job("success", "11:00:00", "11:00:10", "e2e (scenario 1/3)", 1),
        job("failure", "11:00:20", "11:00:25", "e2e", 2),
        job("cancelled", "11:00:10", "11:04:00", "k8s-smoke", 3),
        // Counted from the first cancelled job, not the last.
        job("cancelled", "11:00:10", "11:06:00", "conformance (claude)", 5),
        job("failure", "11:04:20", "11:04:25", "check", 4),
      ),
      [annotations]: "",
      [pullsQuery]: "#41",
    });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toContain(
      `Failed jobs:\n- [e2e](${runUrl}/job/2)\n\n`,
    );
  });

  test("a job that timed out before a newer push cancelled the run is reported", async () => {
    // A job timeout ends `cancelled`, and only its check run's annotation
    // says so (job 143992045641 of CI run 47029912037). It is not where the
    // cancellation starts: the gates that failed after the real one still do
    // not count.
    const cancelled = `CI\\ncancelled\\nabc123\\n${runUrl}`;
    const rows = jobs(
      job("success", "03:44:30", "03:44:40", "changes", 1),
      job("cancelled", "03:44:45", "03:53:45", "check (static)", 10),
      job("cancelled", "03:44:45", "03:53:52", "integration (sessions)", 11),
      job("failure", "03:54:10", "03:54:14", "check", 12),
      job("failure", "03:54:10", "03:54:15", "integration", 13),
    );
    const reported = `Failed jobs:\n- [check (static)](${runUrl}/job/10)\n\n`;
    const outcome = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: cancelled,
      [jobsQuery]: rows,
      [`${annotations}10/`]: timedOutAnnotations,
      [`${annotations}11/`]: supersededAnnotations,
      [pullsQuery]: "#41",
    });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toContain(reported);
    // One lookup a job when it succeeds.
    expect(
      outcome.calls.filter((call) => call.startsWith(annotations)),
    ).toHaveLength(2);

    // A lookup that failed once is asked again.
    const retried = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: cancelled,
      [jobsQuery]: rows,
      [`${annotations}10/`]: ["FAIL", timedOutAnnotations],
      [`${annotations}11/`]: ["FAIL", supersededAnnotations],
      [pullsQuery]: "#41",
    });
    expect(retried.exitCode).toBe(0);
    expect(retried.stdout).toContain(reported);

    // Annotations that still cannot be read may hide a timeout: reported, and
    // said, so a person can tell such a job from a timeout.
    const unread = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: cancelled,
      [jobsQuery]: rows,
      [annotations]: "FAIL",
      [pullsQuery]: "#41",
    });
    expect(unread.exitCode).toBe(0);
    expect(unread.stdout).toContain(
      [
        "Failed jobs:",
        `- [check (static)](${runUrl}/job/10): annotation could not be read`,
        `- [integration (sessions)](${runUrl}/job/11): annotation could not be read`,
        "",
      ].join("\n"),
    );
    expect(
      unread.calls.filter((call) => call.startsWith(annotations)),
    ).toHaveLength(4);
  });

  test("an attempt that cannot be read fails instead of printing half a body", async () => {
    const outcome = await run("main-failure-body.sh", ["7", "2"], {
      [runQuery]: "FAIL",
    });

    expect(outcome.exitCode).not.toBe(0);
    expect(outcome.stdout).toBe("");
  });

  test("refuses to guess the attempt", async () => {
    const outcome = await run("main-failure-body.sh", ["7"], {});

    expect(outcome.exitCode).not.toBe(0);
    expect(outcome.calls).toEqual([]);
  });
});

describe("daily-suite-failures.sh", () => {
  const runs = "https://github.com/octo/repo/actions/runs";
  const runsQuery =
    "api repos/octo/repo/actions/workflows/ci.yml/runs?event=workflow_dispatch&branch=main&created=%3E%3D";
  const issuesQuery =
    "api repos/octo/repo/issues?labels=ci-conformance-daily-failure&state=all";
  const daily = (
    id: number,
    conclusion: string | null,
    { attempt = 1, actor = "github-actions[bot]" } = {},
  ) => ({
    id,
    run_attempt: attempt,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    html_url: `${runs}/${id}`,
    actor: { login: actor },
  });
  const listed = (...rows: ReturnType<typeof daily>[]) =>
    `JSON:${JSON.stringify({ workflow_runs: rows })}`;
  /** What main-failure-body.sh reads of a run with these jobs. */
  const ended = (
    id: number,
    attempt: number,
    conclusion: string,
    jobs: [conclusion: string, name: string][],
  ): Replies => ({
    [`api repos/octo/repo/actions/runs/${id}/attempts/${attempt} --jq`]: `CI\\n${conclusion}\\nabc123\\n${runs}/${id}`,
    [`api repos/octo/repo/actions/runs/${id}/attempts/${attempt}/jobs`]: jobs
      .map(([of, name], n) =>
        [of, "10:00", "10:05", name, `${runs}/${id}/job/${n}`, n].join("\\t"),
      )
      .join("\\n"),
  });
  const filing: Replies = {
    "label create": "",
    "issue list": '[{"number":5,"title":"CI: a daily suite failed on main"}]',
    "issue comment 5": "",
    "api repos/octo/repo/commits/abc123/pulls": "#41",
    "api repos/octo/repo/check-runs/": supersededAnnotations,
  };

  test("reports each finished run that did not pass, however it ended, and none twice", async () => {
    const outcome = await run("daily-suite-failures.sh", [], {
      [runsQuery]: listed(
        daily(16, "failure"),
        daily(15, "failure"),
        daily(14, "failure", { actor: "someone" }),
        daily(13, null),
        daily(12, "success"),
        daily(11, "startup_failure"),
        daily(10, "timed_out"),
        daily(9, "cancelled"),
        daily(8, "failure"),
        daily(7, "failure", { attempt: 2 }),
      ),
      // 15 is named in a body, 16 in a comment, and of 7 only attempt 1.
      [issuesQuery]: `JSON:${JSON.stringify([
        { number: 5, body: `([run 15, attempt 1](${runs}/15/attempts/1)).` },
        { number: 6, body: null },
      ])}`,
      "api repos/octo/repo/issues/5/comments": `JSON:${JSON.stringify([
        { body: `([run 7, attempt 1](${runs}/7/attempts/1)).` },
      ])}`,
      "api repos/octo/repo/issues/6/comments": `JSON:${JSON.stringify([
        { body: `([run 16, attempt 1](${runs}/16/attempts/1)).` },
      ])}`,
      ...ended(7, 2, "failure", [
        ["failure", "e2e (scenario 2/3)"],
        ["failure", "e2e"],
        ["failure", "quickstart (docs/quickstart.md)"],
        ["failure", "workspace-quota"],
        ["failure", "web-snapshots"],
        ["failure", "web-e2e"],
        ["failure", "k8s-smoke-levels"],
        ["failure", "compose-scenes"],
        ["failure", "otel-ingest"],
        ["failure", "test-ops"],
        ["failure", "conformance (claude_agent_sdk)"],
        ["failure", "e2e-like x"],
      ]),
      ...ended(8, 1, "failure", [["failure", "changes"]]),
      ...ended(9, 1, "cancelled", [["cancelled", "k8s-smoke"]]),
      ...ended(10, 1, "timed_out", [["timed_out", "k8s-smoke"]]),
      ...ended(11, 1, "startup_failure", []),
      ...filing,
    });

    expect(outcome.stderr).toBe("");
    expect(outcome.exitCode).toBe(0);
    const failed = (suite: string) =>
      `- failed: \`${suite}\`; reproduce with \`gh workflow run ci.yml --ref main -f only=${suite}\``;
    const none = "- failed: no suite job listed; see the run below";
    expect(
      outcome.bodies
        .split("<!-- ci-conformance-daily-failure -->\n")
        .slice(1)
        .map((report) => [
          report.match(/\/runs\/(\d+\/attempts\/\d+)\)/)?.[1],
          report.match(/ended `(\w+)`/)?.[1],
          report.split("\n").filter((line) => line.startsWith("- failed:")),
        ]),
    ).toEqual([
      [
        "7/attempts/2",
        "failure",
        [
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
        ].map(failed),
      ],
      ["8/attempts/1", "failure", [none]],
      ["9/attempts/1", "cancelled", [none]],
      ["10/attempts/1", "timed_out", [failed("k8s-smoke")]],
      ["11/attempts/1", "startup_failure", [none]],
    ]);
  });

  test("a run that cannot be read fails the check, after the others are reported", async () => {
    const outcome = await run("daily-suite-failures.sh", [], {
      [runsQuery]: listed(daily(8, "failure"), daily(7, "failure")),
      [issuesQuery]: "JSON:[]",
      "api repos/octo/repo/actions/runs/7/attempts/1 --jq": "FAIL",
      ...ended(8, 1, "failure", [["failure", "otel-ingest"]]),
      ...filing,
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.bodies).toContain("/runs/8/attempts/1)");
  });
});
