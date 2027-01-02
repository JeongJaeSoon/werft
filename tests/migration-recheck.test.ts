import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A pull request's migrations are tested with the ones main has now, in a job
// GitHub runs again when main gets another. The job, what `check` asks after
// it, and the script that has it run again.

// Many scenes are a chain of git and shell processes.
setDefaultTimeout(30_000);

const root = join(import.meta.dir, "..");
const scripts = join(root, ".github/scripts");
const folder = "packages/db/migrations";

type Step = {
  id?: string;
  run?: string;
  if?: string;
  uses?: string;
  env?: Record<string, string>;
};
type Job = {
  if?: string;
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  needs?: string[];
  steps: Step[];
};
type Workflow = {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
};
const workflow = (file: string) =>
  Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows", file), "utf8"),
  ) as Workflow;

const made: string[] = [];
const directory = () => {
  const path = mkdtempSync(join(tmpdir(), "migration-recheck-"));
  made.push(path);
  return path;
};
afterAll(() => {
  for (const path of made) rmSync(path, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd },
  );
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
};

describe("migration-order.sh", () => {
  /**
   * The checkout a job of a pull request's run gets, also when it runs again:
   * the merge into the main of when the run started, two commits deep. Main
   * has moved on since.
   */
  function checkout(
    branchAdds: Record<string, string>,
    mainAdds: Record<string, string> = {},
  ) {
    const origin = directory();
    const add = (files: Record<string, string>) => {
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(join(origin, folder), { recursive: true });
        writeFileSync(join(origin, folder, name), text);
      }
      git(origin, "add", ".");
      git(origin, "commit", "-q", "--allow-empty", "-m", "change");
      return git(origin, "rev-parse", "HEAD");
    };
    git(origin, "init", "-q", "-b", "main");
    add({ "0001_old.sql": "old" });
    git(origin, "switch", "-q", "-c", "pull");
    const head = add(branchAdds);
    git(origin, "switch", "-q", "main");
    add({ "0002_before.sql": "before the run" });
    git(origin, "switch", "-q", "--detach");
    git(origin, "merge", "-q", "--no-ff", "-m", "merge", "pull");
    git(origin, "branch", "merge");
    git(origin, "switch", "-q", "main");
    const main = add({ "0003_after.sql": "after the run", ...mainAdds });
    const work = directory();
    git(
      work,
      "clone",
      "-q",
      "--depth=2",
      "--branch=merge",
      `file://${origin}`,
      ".",
    );
    return { origin, work, main, head };
  }

  function take(work: string) {
    const out = directory();
    const [output, env] = [join(out, "output"), join(out, "env")];
    writeFileSync(output, "");
    writeFileSync(env, "");
    const run = Bun.spawnSync(["bash", join(scripts, "migration-order.sh")], {
      cwd: work,
      env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_ENV: env },
    });
    return {
      exitCode: run.exitCode,
      output: readFileSync(output, "utf8"),
      env: readFileSync(env, "utf8"),
    };
  }

  test("merges the pull request's head into the main of now, every file of it", () => {
    const schema = "../schema.ts";
    const other = "../other.ts";
    const { origin, work, main, head } = checkout(
      { "2_pull.sql": "pull", [schema]: "the pull request's" },
      { [other]: "main's" },
    );
    const { exitCode, output, env } = take(work);

    expect(exitCode).toBe(0);
    expect(readFileSync(join(work, folder, schema), "utf8")).toBe(
      "the pull request's",
    );
    expect(readFileSync(join(work, folder, other), "utf8")).toBe("main's");
    for (const [file, text] of [
      ["0001_old.sql", "old"],
      ["0002_before.sql", "before the run"],
      ["0003_after.sql", "after the run"],
      ["2_pull.sql", "pull"],
    ] as const)
      expect(readFileSync(join(work, folder, file), "utf8")).toBe(text);
    expect(output).toBe(`main=${git(origin, "rev-parse", `main:${folder}`)}\n`);
    expect(env).toBe(
      `MIGRATION_ORDER_MAIN=${main}\nMIGRATION_ORDER_BRANCH=${head}\n`,
    );
  });

  test("has nothing to test for a pull request without a migration", () => {
    const { work } = checkout({});
    expect(take(work)).toEqual({ exitCode: 0, output: "", env: "" });
  });

  test("fails where main has come to conflict with the pull request", () => {
    const { work } = checkout(
      { "2_pull.sql": "pull", "../schema.ts": "the pull request's" },
      { "../schema.ts": "main's" },
    );
    expect(take(work).exitCode).toBe(1);
  });

  test("fails on a checkout that is not the two sides merged", () => {
    const { origin } = checkout({ "2_pull.sql": "pull" });
    expect(take(origin).exitCode).toBe(1);
  });
});

/**
 * A `gh` that answers from `answers` by method and path, a later call of the
 * same one from `<key> #2` when there is such a key, and fails on the rest. An
 * answer that is a string is GitHub's refusal.
 */
function withGh(answers: Record<string, unknown>) {
  const bin = directory();
  const log = join(bin, "calls");
  writeFileSync(log, "");
  writeFileSync(join(bin, "answers.json"), JSON.stringify(answers));
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env bash
shift
method=GET filter=. fields=
while [ $# -gt 0 ]; do
  case "$1" in
    --paginate) ;;
    -X) method=$2; shift ;;
    --jq) filter=$2; shift ;;
    -f) fields="$fields $2"; shift ;;
    *) key="$method $1" ;;
  esac
  shift
done
echo "$key$fields" >>"${log}"
again="$key #$(grep -cF "$key" "${log}")"
answer=$(jq -ce --arg key "$key" --arg again "$again" '.[$again] // .[$key]' "${bin}/answers.json") || exit 1
[[ $answer != \\"* ]] || { echo "gh: $answer (HTTP 403)" >&2; exit 1; }
jq -r "$filter" <<<"$answer"
`,
    { mode: 0o755 },
  );
  return {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      GH_REPO: "o/r",
      RUN_URL: "https://example.test/run",
      RECHECK_POLL_SECONDS: "0",
    },
    writes: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.startsWith("POST ")),
  };
}

describe("migration-merged.sh", () => {
  /** Main after a release: one migration before it, then a commit for each of `changes`. */
  function pushed(...changes: { pr: number; adds: string }[]) {
    const origin = directory();
    const commit = (file: string) => {
      mkdirSync(join(origin, folder), { recursive: true });
      writeFileSync(join(origin, file), file);
      git(origin, "add", ".");
      git(origin, "commit", "-q", "-m", file);
      return git(origin, "rev-parse", "HEAD");
    };
    git(origin, "init", "-q", "-b", "main");
    commit(`${folder}/1_old.sql`);
    writeFileSync(join(origin, "CHANGELOG.md"), "## v0.1.0\n");
    commit("release");
    git(origin, "tag", "-a", "v0.1.0", "-m", "v0.1.0");
    const release = git(origin, "rev-parse", "HEAD");
    const merged = changes.map(({ pr, adds }) => {
      git(origin, "switch", "-q", "--detach", release);
      const head = commit(adds);
      git(origin, "update-ref", `refs/pull/${pr}/head`, head);
      git(origin, "switch", "-q", "main");
      return { pr, head, commit: commit(adds) };
    });
    // No release, so the commits before it are still named.
    git(origin, "tag", "v9.9.9");
    const work = directory();
    git(work, "clone", "-q", "--depth=2", "--no-tags", `file://${origin}`, ".");
    return { release, merged, work };
  }
  type Merged = { pr: number; head: string; commit: string };
  const pullOf = ({ pr, head, commit }: Merged, over: object = {}) => ({
    [`GET repos/o/r/commits/${commit}/pulls`]: [
      {
        number: 99,
        merge_commit_sha: "other",
        base: { ref: "main" },
        head: {},
      },
      {
        number: pr,
        merge_commit_sha: commit,
        base: { ref: "main" },
        head: { sha: head },
        ...over,
      },
    ],
  });
  function name(work: string, answers: Record<string, unknown>) {
    const env = join(directory(), "env");
    writeFileSync(env, "");
    const { exitCode, stdout } = Bun.spawnSync(
      ["bash", join(scripts, "migration-merged.sh")],
      { cwd: work, env: { ...withGh(answers).env, GITHUB_ENV: env } },
    );
    return {
      exitCode,
      stdout: stdout.toString(),
      env: readFileSync(env, "utf8"),
    };
  }

  test("names every commit since the release that added a migration, whatever was pushed last", () => {
    const { release, merged, work } = pushed(
      { pr: 1, adds: `${folder}/2_first.sql` },
      { pr: 2, adds: `${folder}/3_second.sql` },
      { pr: 3, adds: "unrelated" },
    );
    const [first, second] = merged as [Merged, Merged];
    const { exitCode, env } = name(work, {
      ...pullOf(first),
      ...pullOf(second),
    });
    expect(exitCode).toBe(0);
    expect(env).toBe(
      `MIGRATION_ORDER_MAIN=${release}\nMIGRATION_ORDER_MERGED=${first.commit}:${first.head} ${second.commit}:${second.head}\n`,
    );
    // The test reads all three trees of each.
    for (const { commit, head } of [first, second])
      for (const at of [`${commit}^1`, commit, head])
        expect(
          git(work, "ls-tree", "--name-only", `${at}:${folder}`),
        ).toContain("1_old.sql");
  });

  test("names nothing when no migration came in since the release", () => {
    const { work } = pushed({ pr: 1, adds: "unrelated" });
    expect(name(work, {})).toMatchObject({ exitCode: 0, env: "" });
  });

  test("fails when a commit's pull request or its head cannot be read", () => {
    const { merged, work } = pushed({ pr: 1, adds: `${folder}/2_first.sql` });
    const [first] = merged as [Merged];
    for (const answers of [
      {},
      pullOf(first, { base: { ref: "feature" } }),
      pullOf(first, { head: { sha: "0".repeat(40) } }),
      pullOf(first, { number: 7 }),
    ]) {
      const { exitCode, env } = name(work, answers);
      expect(exitCode).not.toBe(0);
      expect(env).toBe("");
    }
  });
});

describe("migration-recheck.sh", () => {
  const pull = (n: number, over: object = {}) => ({
    [`GET repos/o/r/pulls/${n}`]: {
      state: "open",
      base: { ref: "main" },
      head: { sha: `head${n}` },
      mergeable: true,
      ...over,
    },
  });
  const files = (n: number, ...changed: [string, string][]) => ({
    [`GET repos/o/r/pulls/${n}/files?per_page=100`]: changed.map(
      ([status, filename]) => ({ status, filename }),
    ),
  });
  const adds = (n: number) => files(n, ["added", `${folder}/2_new.sql`]);
  const runKey = (n: number) =>
    `GET repos/o/r/actions/workflows/ci.yml/runs?event=pull_request&head_sha=head${n}&per_page=1`;
  const run = (n: number, status = "completed") => ({
    workflow_runs: [{ id: n * 10, status }],
  });
  const jobs = (n: number) => ({
    [`GET repos/o/r/actions/runs/${n * 10}/jobs?per_page=100`]: {
      jobs: [
        { id: 1, name: "check" },
        { id: n * 100, name: "migration-order" },
      ],
    },
  });
  const rerun = (n: number) => `POST repos/o/r/actions/jobs/${n * 100}/rerun`;
  const pending = (n: number) =>
    `POST repos/o/r/statuses/head${n} state=pending context=check`;
  /** An open pull request that adds a migration and whose CI is done. */
  const ready = (n: number) => ({
    ...pull(n),
    ...adds(n),
    ...jobs(n),
    [runKey(n)]: run(n),
    [rerun(n)]: {},
    [`POST repos/o/r/statuses/head${n}`]: {},
  });
  const open = (...numbers: number[]) => ({
    "GET repos/o/r/pulls?state=open&base=main&per_page=100": numbers.map(
      (number) => ({ number }),
    ),
  });
  function recheck(answers: Record<string, unknown>, ...args: string[]) {
    const { env, writes } = withGh(answers);
    const { exitCode, stdout } = Bun.spawnSync(
      ["bash", join(scripts, "migration-recheck.sh"), ...args],
      { env },
    );
    return { exitCode, stdout: stdout.toString(), writes: writes() };
  }

  test("runs the job again on each open pull request that adds a migration", () => {
    const { exitCode, writes } = recheck({
      ...open(1, 2, 3),
      ...ready(1),
      ...ready(2),
      ...files(2, ["added", "src/a.ts"], ["modified", `${folder}/1_old.sql`]),
      ...ready(3),
    });
    expect(exitCode).toBe(0);
    expect(writes).toEqual([rerun(1), rerun(3)]);
  });

  test("a new migration that GitHub shows as another file renamed is one too", () => {
    const { writes } = recheck({
      ...open(1, 2, 3),
      ...ready(1),
      ...files(1, ["renamed", `${folder}/2_new.sql`]),
      ...ready(2),
      ...files(2, ["copied", `${folder}/2_new.sql`]),
      ...ready(3),
      ...files(3, ["removed", `${folder}/2_new.sql`]),
    });
    expect(writes).toEqual([rerun(1), rerun(2)]);
  });

  test("--ready lets one merge only once it passed after main's last migration came in", () => {
    const last = "2027-01-01T00:00:00Z";
    const asked = (
      over: Record<string, unknown>,
      order: object = {},
      check: object = {},
    ) => {
      const { exitCode, writes } = recheck(
        {
          ...ready(1),
          "GET repos/o/r/commits?sha=main&path=packages/db/migrations&per_page=1":
            [{ commit: { committer: { date: last } } }],
          "GET repos/o/r/actions/runs/10/jobs?per_page=100": {
            jobs: [
              { name: "check", conclusion: "success", ...check },
              {
                name: "migration-order",
                conclusion: "success",
                started_at: "2027-01-01T00:00:01Z",
                ...order,
              },
            ],
          },
          ...over,
        },
        "--ready",
        "1",
      );
      expect(writes).toEqual([]);
      return exitCode;
    };
    expect(asked({})).toBe(0);
    expect(asked(files(1, ["added", "src/a.ts"]))).toBe(0);
    for (const [over, order, check] of [
      [{}, { started_at: last }],
      [{}, { conclusion: "failure" }],
      [{}, { conclusion: null }],
      [{}, {}, { conclusion: "failure" }],
      [{}, {}, { conclusion: null }],
      [pull(1, { state: "closed" })],
      [{ [runKey(1)]: { workflow_runs: [] } }],
      [{ "GET repos/o/r/actions/runs/10/jobs?per_page=100": undefined }],
      [
        {
          "GET repos/o/r/commits?sha=main&path=packages/db/migrations&per_page=1":
            [],
        },
      ],
    ] as [Record<string, unknown>, object?, object?][])
      expect([over, order, check, asked(over, order, check) === 0]).toEqual([
        over,
        order,
        check,
        false,
      ]);
    expect(recheck(ready(1), "--ready").exitCode).toBe(2);
  });

  test("takes only the pull request it is given", () => {
    const { exitCode, writes } = recheck({ ...open(1, 2), ...ready(2) }, "2");
    expect(exitCode).toBe(0);
    expect(writes).toEqual([rerun(2)]);
  });

  test("leaves one that cannot merge anyway: closed, into another branch, or without a run", () => {
    const { exitCode, writes } = recheck({
      ...open(1, 2, 3),
      ...ready(1),
      ...pull(1, { state: "closed" }),
      ...ready(2),
      ...pull(2, { base: { ref: "feature" } }),
      ...ready(3),
      [runKey(3)]: { workflow_runs: [] },
    });
    expect(exitCode).toBe(0);
    expect(writes).toEqual([]);
  });

  test("starts the others first and waits for a run still going", () => {
    const { exitCode, writes } = recheck({
      ...open(1, 2),
      ...ready(1),
      [runKey(1)]: run(1, "in_progress"),
      [`${runKey(1)} #3`]: run(1),
      ...ready(2),
    });
    expect(exitCode).toBe(0);
    expect(writes).toEqual([rerun(2), rerun(1)]);
  });

  test("runs nothing on one that conflicts with main, and leaves its head pending, its run going or not", () => {
    const { exitCode, writes } = recheck({
      ...open(1, 2, 3),
      ...ready(1),
      ...pull(1, { mergeable: false }),
      ...ready(2),
      ...pull(2, { mergeable: false }),
      [runKey(2)]: run(2, "in_progress"),
      ...ready(3),
    });
    expect(exitCode).toBe(0);
    expect(writes).toEqual([
      expect.stringContaining(pending(1)),
      expect.stringContaining(pending(2)),
      rerun(3),
    ]);
  });

  test("waits until GitHub knows whether one conflicts", () => {
    // The calls about 1: the pull request, its files, the pull request again.
    const known = (mergeable: boolean) => ({
      ...open(1),
      ...ready(1),
      ...pull(1, { mergeable: null }),
      ["GET repos/o/r/pulls/1 #6"]: { mergeable },
    });
    expect(recheck(known(true)).writes).toEqual([rerun(1)]);
    expect(recheck(known(false)).writes).toEqual([
      expect.stringContaining(pending(1)),
    ]);
  });

  test("comes back to one that another run of it had started, and leaves its head as it is", () => {
    const { exitCode, writes } = recheck({
      ...open(1),
      ...ready(1),
      [rerun(1)]: "The workflow run containing this job is already running",
      [`${rerun(1)} #2`]: {},
    });
    expect(exitCode).toBe(0);
    expect(writes).toEqual([rerun(1), rerun(1)]);
  });

  test("leaves a head pending when its job cannot be run again, and never writes a success", () => {
    const refused = Object.fromEntries(
      Object.entries(ready(1)).filter(([key]) => key !== rerun(1)),
    );
    const { exitCode, writes } = recheck({
      ...open(1, 2),
      ...refused,
      ...ready(2),
      "GET repos/o/r/actions/runs/20/jobs?per_page=100": { jobs: [] },
    });
    expect(exitCode).toBe(0);
    expect(writes).toEqual([
      rerun(1),
      expect.stringContaining(pending(1)),
      expect.stringContaining(pending(2)),
    ]);
    expect(
      readFileSync(join(scripts, "migration-recheck.sh"), "utf8"),
    ).not.toContain("state=success");
  });

  test("one that cannot be read fails the run, and the others still run again", () => {
    const { exitCode, writes } = recheck({
      ...open(1, 2, 3),
      ...ready(1),
      [`GET repos/o/r/pulls/1/files?per_page=100`]: undefined,
      ...ready(2),
      ...ready(3),
    });
    expect(exitCode).toBe(1);
    expect(writes).toEqual([rerun(2), rerun(3)]);
  });

  test("a list of pull requests that cannot be read fails", () => {
    expect(recheck({}).exitCode).not.toBe(0);
  });
});

describe("the workflows", () => {
  const ci = workflow("ci.yml");
  const recheck = workflow("migration-recheck.yml");

  test("`check` refuses a main that got a migration after the job", () => {
    const step = ci.jobs.check?.steps.find(({ id }) => id === "main-moved");
    expect(step?.if).toBe(
      "!cancelled() && needs.migration-order.outputs.main != ''",
    );
    const verdict = (answers: Record<string, unknown>) =>
      Bun.spawnSync(["bash", "-eo", "pipefail", "-c", step?.run ?? "exit 9"], {
        env: { ...withGh(answers).env, TESTED: "tree1" },
      }).exitCode;
    const listing = (sha: string) => ({
      "GET repos/o/r/contents/packages/db?ref=main": [
        { name: "src", sha: "tree1" },
        { name: "migrations", sha },
      ],
    });
    expect(verdict(listing("tree1"))).toBe(0);
    expect(verdict(listing("tree2"))).toBe(1);
    expect(verdict({})).not.toBe(0);
  });

  test("the job that runs a pull request's code may only read", () => {
    const job = ci.jobs["migration-order"];
    expect(ci.permissions).toEqual({ contents: "read" });
    expect(job?.permissions).toBeUndefined();
    expect(job?.outputs?.main).toBe("${{ steps.sides.outputs.main }}");
    expect(ci.jobs.check?.needs).toContain("migration-order");
  });

  test("the job runs on every pull request and every push to main, and nothing in it may fail unseen", () => {
    const job = ci.jobs["migration-order"];
    // `only` is set by a workflow that calls this one for some of its jobs; a
    // push of its own has no inputs.
    expect(job?.if).toBe(
      "github.event_name == 'pull_request' || github.event_name == 'push' && !inputs.only",
    );
    expect(job?.needs).toBeUndefined();
    const some = "env.MIGRATION_ORDER_MAIN != ''";
    expect(job?.steps.map(({ run, if: when }) => [when, run])).toEqual([
      [undefined, undefined],
      [
        "github.event_name == 'pull_request'",
        ".github/scripts/migration-order.sh",
      ],
      ["github.event_name == 'push'", ".github/scripts/migration-merged.sh"],
      // The registry mirror, then the services pulled through it.
      [some, undefined],
      [some, ".github/scripts/ci-services.sh start"],
      [some, undefined],
      [some, "scripts/bun-install.sh --frozen-lockfile"],
      [some, ".github/scripts/ci-services.sh wait"],
      [
        `${some} && !cancelled()`,
        ".github/scripts/assert-no-docker-hub-images.sh docker",
      ],
      [some, expect.stringContaining("bun test ")],
    ]);
    expect(JSON.stringify(job)).not.toContain("continue-on-error");
    // Only the push, whose code is main's, is given a token.
    expect(
      job?.steps.filter(({ env }) => env && "GH_TOKEN" in env),
    ).toHaveLength(1);
    expect(job?.steps[2]?.env).toHaveProperty("GH_TOKEN");
  });

  test("the job tests both orders, a release's rows and the merged schema.ts", () => {
    const tests = ci.jobs["migration-order"]?.steps.at(-1)?.run?.split(" ");
    expect(tests?.filter((word) => word.endsWith(".test.ts"))).toEqual([
      "packages/db/src/migration-order.integration.test.ts",
      "packages/db/src/migrations-on-release-data.integration.test.ts",
      "packages/db/src/schema-drift.integration.test.ts",
    ]);
  });

  test("the one that may start jobs runs on main and runs no pull request's code", () => {
    expect(Object.keys(recheck.on).sort()).toEqual([
      "push",
      "workflow_dispatch",
    ]);
    expect(recheck.on.push).toEqual({
      branches: ["main"],
      paths: [`${folder}/**`],
    });
    expect(recheck.permissions).toEqual({});
    const [checkout, ...rest] = recheck.jobs.recheck?.steps ?? [];
    expect(checkout?.uses).toStartWith("actions/checkout@");
    expect(checkout).not.toHaveProperty("with.ref");
    expect(rest.map(({ run }) => run)).toEqual([
      '.github/scripts/migration-recheck.sh "$PR"',
    ]);
  });
});
