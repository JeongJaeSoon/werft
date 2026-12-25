import { afterAll, describe, expect, test } from "bun:test";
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

const root = join(import.meta.dir, "..");
const scripts = join(root, ".github/scripts");
const folder = "packages/db/migrations";

type Step = { id?: string; run?: string; if?: string; uses?: string };
type Job = {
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

describe("migration-order.sh", () => {
  const git = (cwd: string, ...args: string[]) => {
    const run = Bun.spawnSync(
      ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd },
    );
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return run.stdout.toString().trim();
  };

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
    const files = [...new Bun.Glob("*.sql").scanSync(join(work, folder))];
    expect(
      Object.fromEntries(
        files
          .sort()
          .map((file) => [
            file,
            readFileSync(join(work, folder, file), "utf8"),
          ]),
      ),
    ).toEqual({
      "0001_old.sql": "old",
      "0002_before.sql": "before the run",
      "0003_after.sql": "after the run",
      "2_pull.sql": "pull",
    });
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
 * same one from `<key> #2` when there is such a key, and fails on the rest.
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

describe("migration-recheck.sh", () => {
  const pull = (n: number, over: object = {}) => ({
    [`GET repos/o/r/pulls/${n}`]: {
      state: "open",
      base: { ref: "main" },
      head: { sha: `head${n}` },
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
