import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A concurrency group keeps one running and one pending run, and a newer run
// replaces the pending one even with cancel-in-progress: false. So a release,
// tag, publish or deploy run is safe from being dropped only if no later run
// of the same kind shares its group.

const dir = join(import.meta.dir, "..", ".github", "workflows");

type Concurrency = { group: string; "cancel-in-progress": boolean | string };
type Job = {
  concurrency?: Concurrency;
  if?: string;
  env?: Record<string, string>;
  steps?: {
    run?: string;
    uses?: string;
    env?: Record<string, string>;
    with?: Record<string, string | number>;
  }[];
};
type Workflow = {
  on: Record<string, { tags?: string[] } | null>;
  concurrency?: Concurrency;
  jobs: Record<string, Job>;
};

// GitHub runs both extensions, and only the files directly in the directory.
const workflowFiles = (from: string) =>
  readdirSync(from).filter((file) => /\.ya?ml$/.test(file));

const workflows = workflowFiles(dir).map((file) => ({
  file,
  workflow: Bun.YAML.parse(readFileSync(join(dir, file), "utf8")) as Workflow,
}));

const PR_ONLY_CANCEL = "${{ github.event_name == 'pull_request' }}";

// Workflows that publish, tag, release or deploy. A tag trigger or a
// workflow_call from a release chain also counts; the list names the rest.
const RELEASE_BY_NAME = new Set([
  "images.yml",
  "pages.yml",
  "ci-image-mirror.yml",
  "ci-kind-node.yml",
  "package-advisories.yml",
  "tool-versions.yml",
  "worker-compat.yml",
]);
const isRelease = (file: string, workflow: Workflow) =>
  RELEASE_BY_NAME.has(file) ||
  Object.values(workflow.on).some((trigger) => trigger?.tags !== undefined);

// Shared serial groups where only the latest run matters. GitHub keeps only the
// newest waiting run of a group, so a name belongs here only when a later run
// rebuilds the whole desired state and so covers a dropped one.
// A run off main skips its job but would still replace a pending main run in
// a plain shared group, so it gets a group of its own, or its pull request's.
const LATEST_WINS: Record<string, string> = {
  "ci-image-mirror-${{ github.ref == 'refs/heads/main' && 'main' || github.run_id }}":
    "every main run mirrors the whole list as of its own commit",
  "ci-kind-node-${{ github.event.pull_request.number || (github.ref == 'refs/heads/main' && 'main') || github.run_id }}":
    "every main run builds its own commit's image and pushes only an absent tag",
  "package-advisories-${{ github.event.pull_request.number || (github.ref == 'refs/heads/main' && 'main') || github.run_id }}":
    "every main run makes the whole list anew",
  "images-${{ github.event_name }}-${{ github.event.pull_request.number || (github.event_name == 'push' && !github.event.commits[1] && !contains(github.event.head_commit.message, 'release') && !contains(github.event.head_commit.message, 'changelog') && 'main') || github.run_id }}":
    "a main push's plan takes in what the dropped ones before it changed; release, scheduled and manual runs keep a group each (below)",
  "tool-versions-${{ github.event.pull_request.number || (github.ref == 'refs/heads/main' && 'main') || github.run_id }}":
    "every main run adds all that is new to the list published last",
  "release-latest":
    "every run marks the highest stable of all published releases Latest",
  "pages-${{ (startsWith(github.ref, 'refs/tags/v') || github.ref == 'refs/heads/main') && 'deploy' || github.run_id }}":
    "every run deploys the site its tags and manual runs call for, not its own ref",
};

const NAMED = Object.keys(LATEST_WINS);

const groupsOf = ({ file, workflow }: (typeof workflows)[number]) => [
  ...(workflow.concurrency ? [{ where: file, ...workflow.concurrency }] : []),
  ...Object.entries(workflow.jobs).flatMap(([name, job]) =>
    job.concurrency ? [{ where: `${file}#${name}`, ...job.concurrency }] : [],
  ),
];

describe("release concurrency groups", () => {
  for (const entry of workflows.filter((w) => isRelease(w.file, w.workflow))) {
    for (const group of groupsOf(entry)) {
      test(`${group.where} never cancels or replaces a release run`, () => {
        const literal = !group.group.includes("{{");
        const named = NAMED.includes(group.group);
        if (literal || named) {
          // A serial group is allowed only when named here, never cancelling
          // but for a pull request's own runs.
          expect(named).toBe(true);
          expect(group["cancel-in-progress"]).toBe(
            group.group.includes("pull_request.number")
              ? PR_ONLY_CANCEL
              : false,
          );
          return;
        }
        // A pull request run is grouped by its PR number so a newer push
        // cancels it; every other run is grouped by its own run id.
        const hasPr = "pull_request" in entry.workflow.on;
        const pr = String.raw`\$\{\{ github\.event\.pull_request\.number \|\| github\.run_id \}\}`;
        const own = String.raw`\$\{\{ github\.run_id \}\}`;
        const event = String.raw`(\$\{\{ github\.event_name \}\}-)?`;
        const shape = new RegExp(`^[a-z0-9-]+-${event}${hasPr ? pr : own}$`);
        expect(group.group).toMatch(shape);
        expect(group["cancel-in-progress"]).toBe(
          hasPr ? PR_ONLY_CANCEL : false,
        );
      });
    }
  }

  const shared = () =>
    workflows
      .filter((w) => isRelease(w.file, w.workflow))
      .flatMap(groupsOf)
      .map((g) => g.group);

  test("the lists do not overlap and have no stale names", () => {
    const used = new Set(shared());
    expect(new Set(NAMED).size).toBe(NAMED.length);
    for (const name of NAMED) expect(used.has(name)).toBe(true);
  });

  test("every release workflow is covered", () => {
    const covered = workflows.filter((w) => isRelease(w.file, w.workflow));
    expect(covered.map((w) => w.file)).toEqual(
      expect.arrayContaining([
        "images.yml",
        "pages.yml",
        "ui-release.yml",
        "worker-compat.yml",
      ]),
    );
  });
});

describe("images.yml release groups", () => {
  const images = workflows.find((w) => w.file === "images.yml");
  const jobs = images?.workflow.jobs ?? {};

  test("only a main push that carries no release commit can be replaced while it waits", () => {
    const run = (event_name: string, run_id: string, messages: string[]) =>
      interpolate(images?.workflow.concurrency?.group ?? "", {
        github: {
          event_name,
          run_id,
          event: {
            commits: messages.map((message) => ({ message })),
            head_commit: { message: messages.at(-1) ?? null },
          },
        },
      });
    expect(run("push", "1", ["fix: a (#5)"])).toBe("images-push-main");
    expect(run("push", "2", ["feat: b (#6)"])).toBe("images-push-main");
    for (const messages of [
      ["chore(release): v0.6.1 (#2427)"],
      ["docs(changelog): v0.6.2 (#2459)"],
      ["fix: a", "fix: b"],
    ]) {
      expect(run("push", "3", messages)).toBe("images-push-3");
    }
    expect(run("workflow_dispatch", "4", [])).toBe(
      "images-workflow_dispatch-4",
    );
    expect(run("schedule", "5", [])).toBe("images-schedule-5");
  });

  const inGroup = (name: string) =>
    Object.entries(jobs)
      .filter(([, job]) => job.concurrency?.group === name)
      .map(([job]) => job);

  test("no job of a release waits behind another release, but the Latest mark's", () => {
    // Two runs never publish one version: only one of them makes its tag.
    expect(
      Object.entries(jobs)
        .filter(([, job]) => job.concurrency)
        .map(([name]) => name),
    ).toEqual(["latest-release"]);
  });

  test("the shared group only marks Latest, from every release and no version of its own", () => {
    const script = ".github/scripts/release-latest.sh";
    for (const name of inGroup("release-latest")) {
      const job = jobs[name];
      // Nothing tells the job which release its run made.
      expect(job?.env).toBeUndefined();
      const runs = (job?.steps ?? []).filter((step) => step.run !== undefined);
      expect(runs.map((step) => step.run)).toEqual([script]);
      expect(Object.keys(runs[0]?.env ?? {}).sort()).toEqual([
        "GH_REPO",
        "GH_TOKEN",
      ]);
    }
    const text = readFileSync(
      join(dir, "..", "scripts", "release-latest.sh"),
      "utf8",
    );
    for (const own of ["GITHUB_REF", "GITHUB_SHA", "RELEASE_REF"]) {
      expect(text).not.toContain(own);
    }
    expect(text).toContain("release-versions.ts");
  });

  test("a release's own jobs leave the Latest mark alone", () => {
    for (const name of ["promote-release", "release-publish"]) {
      const runs = (jobs[name]?.steps ?? []).map((step) => step.run ?? "");
      expect(runs.join("\n")).not.toContain("release-latest.sh");
    }
    const publish = readFileSync(
      join(dir, "..", "scripts", "release-publish.sh"),
      "utf8",
    );
    // Every write that publishes says so; GitHub's default would take the mark.
    const publishes = publish
      .split("\n")
      .filter((line) => line.includes("draft=false") && line.includes("PATCH"));
    expect(publishes).toHaveLength(1);
    expect(publishes[0]).toContain("-f make_latest=false");
  });
});

describe("pages.yml deploys what the site should be, not the run's ref", () => {
  const pages = workflows.find((w) => w.file === "pages.yml")?.workflow;
  const jobs = (pages?.jobs ?? {}) as Record<
    string,
    Job & { needs?: string[] }
  >;
  const target = "${{ needs.target.outputs.sha }}";

  test("every job after `target` checks out the commit it picked", () => {
    const others = Object.entries(jobs).filter(([name]) => name !== "target");
    expect(others.map(([name]) => name)).toEqual(["docs", "deploy"]);
    for (const [, job] of others) {
      expect(job.needs).toContain("target");
      const checkouts = (job.steps ?? []).filter((step) =>
        step.uses?.startsWith("actions/checkout@"),
      );
      expect(checkouts).toHaveLength(1);
      expect(checkouts[0]?.with?.ref).toBe(target);
    }
  });

  test("nothing a run builds or deploys is chosen by its own ref or commit", () => {
    for (const [name, job] of Object.entries(jobs)) {
      if (name === "target") continue;
      for (const step of job.steps ?? []) {
        const text = JSON.stringify([step.run, step.env, step.with]);
        expect(text).not.toContain("GITHUB_SHA");
        expect(text).not.toContain("GITHUB_REF");
        expect(text).not.toContain("github.sha");
        expect(text).not.toContain("github.ref");
      }
    }
  });
});
/**
 * Evaluates the `${{ }}` parts of a workflow string the way GitHub Actions
 * expressions do, for the subset concurrency groups and job conditions use:
 * literals, property and index access, ! == != && || (which return an
 * operand), parentheses and contains/startsWith/format/fromJSON/cancelled.
 * Strings compare ignoring case; null, false, 0
 * and '' are falsy, and an array or object is truthy even when empty.
 */
function interpolate(text: string, context: Record<string, unknown>): string {
  return text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, source: string) =>
    String(evaluate(source, context) ?? ""),
  );
}

function evaluate(source: string, context: Record<string, unknown>): unknown {
  // A character no token starts with (`===`, say) is refused, as Actions does.
  const tokens: string[] = [];
  const pattern =
    /\s*('(?:[^']|'')*'|\d+|[A-Za-z_][\w-]*|==|!=|&&|\|\||[!().,[\]])/y;
  while (pattern.lastIndex < source.trimEnd().length) {
    const from = pattern.lastIndex;
    const match = pattern.exec(source);
    if (!match) throw new Error(`cannot read ${source.slice(from)}`);
    tokens.push(match[1] ?? "");
  }
  let at = 0;
  const peek = () => tokens[at];
  const take = (expected?: string) => {
    const token = tokens[at++];
    if (expected !== undefined && token !== expected)
      throw new Error(`expected ${expected}, got ${token} in ${source}`);
    return token;
  };
  const truthy = (v: unknown) =>
    !(v === null || v === undefined || v === false || v === 0 || v === "");
  const text = (v: unknown) =>
    v === null || v === undefined ? "" : typeof v === "object" ? "" : String(v);
  // Operands of different types compare as numbers: null and '' are both 0,
  // so a failed job's missing output equals ''.
  const number = (v: unknown) =>
    v === null || v === undefined
      ? 0
      : typeof v === "boolean"
        ? Number(v)
        : typeof v === "string"
          ? v.trim() === ""
            ? 0
            : Number(v)
          : typeof v === "number"
            ? v
            : Number.NaN;
  const same = (a: unknown, b: unknown) =>
    typeof a === "string" && typeof b === "string"
      ? a.toLowerCase() === b.toLowerCase()
      : (a ?? null) === (b ?? null) || number(a) === number(b);
  const functions: Record<string, (...args: unknown[]) => unknown> = {
    contains: (search, item) =>
      Array.isArray(search)
        ? search.some((e) => same(e, item))
        : text(search).toLowerCase().includes(text(item).toLowerCase()),
    startswith: (s, prefix) =>
      text(s).toLowerCase().startsWith(text(prefix).toLowerCase()),
    format: (f, ...args) =>
      text(f).replace(/\{(\d+)\}/g, (_, i: string) => text(args[Number(i)])),
    fromjson: (s) => JSON.parse(text(s)),
    // A job condition's status function: true once the run is cancelled.
    cancelled: () => context.cancelled === true,
  };
  const primary = (): unknown => {
    const token = take();
    if (token === "(") {
      const value = or();
      take(")");
      return value;
    }
    if (token === "!") return !truthy(primary());
    if (token?.startsWith("'")) return token.slice(1, -1).replaceAll("''", "'");
    if (/^\d+$/.test(token ?? "")) return Number(token);
    if (token === "true" || token === "false") return token === "true";
    if (token === "null") return null;
    if (peek() === "(") {
      take("(");
      const args: unknown[] = [];
      while (peek() !== ")") {
        args.push(or());
        if (peek() === ",") take(",");
      }
      take(")");
      const fn = functions[(token ?? "").toLowerCase()];
      if (!fn) throw new Error(`no function ${token}`);
      return skipping > 0 ? null : fn(...args);
    }
    let value: unknown = context[token ?? ""];
    for (;;) {
      if (peek() === ".") {
        take(".");
        const key = take() ?? "";
        value = (value as Record<string, unknown> | null)?.[key];
      } else if (peek() === "[") {
        take("[");
        const key = or();
        take("]");
        value = (value as Record<string, unknown> | null)?.[String(key)];
      } else return value ?? null;
    }
  };
  const compare = (): unknown => {
    let left = primary();
    while (peek() === "==" || peek() === "!=") {
      const op = take();
      const right = primary();
      left = op === "==" ? same(left, right) : !same(left, right);
    }
    return left;
  };
  // An operand that && or || does not reach is read but not evaluated, as
  // Actions short-circuits: fromJSON('') there is never called.
  let skipping = 0;
  const unreached = (read: () => unknown) => {
    skipping++;
    read();
    skipping--;
  };
  const and = (): unknown => {
    let left = compare();
    while (peek() === "&&") {
      take();
      if (truthy(left)) left = compare();
      else unreached(compare);
    }
    return left;
  };
  const or = (): unknown => {
    let left = and();
    while (peek() === "||") {
      take();
      if (truthy(left)) unreached(and);
      else left = and();
    }
    return left;
  };
  const value = or();
  if (at !== tokens.length)
    throw new Error(`unread ${tokens.slice(at)} in ${source}`);
  return value;
}

describe("every workflow a pull request starts", () => {
  // release-pr.yml starts on an edit of the release pull request's text, and
  // no push of a pull request starts it.
  const onPullRequest = workflows.filter(({ workflow }) => {
    if (!("pull_request" in workflow.on)) return false;
    const pr = workflow.on.pull_request as { types?: string[] } | null;
    return pr?.types?.includes("synchronize") ?? true;
  });
  /** The group and cancel-in-progress of one run of a workflow. */
  const run = (
    { workflow, file }: (typeof workflows)[number],
    github: Record<string, unknown>,
  ) => {
    const context = { github: { workflow: file, ...github } };
    return {
      group: interpolate(workflow.concurrency?.group ?? "", context),
      cancels: interpolate(
        String(workflow.concurrency?.["cancel-in-progress"]),
        context,
      ),
    };
  };
  const pull = (number: number, run_id: string) => ({
    event_name: "pull_request",
    ref: `refs/pull/${number}/merge`,
    sha: `sha-${run_id}`,
    run_id,
    event: { pull_request: { number } },
  });

  test.each(onPullRequest.map((entry) => [entry.file, entry] as const))(
    "%s: a newer push cancels the same pull request's run and no other",
    (_, entry) => {
      const older = run(entry, pull(12, "1"));
      expect(older).toEqual({
        group: expect.stringContaining("12"),
        cancels: "true",
      });
      expect(run(entry, pull(12, "2"))).toEqual(older);
      expect(run(entry, pull(13, "3")).group).not.toBe(older.group);
      if (!("push" in entry.workflow.on)) return;
      // A main push stays out of it, and never cancels the push before it.
      const push = (run_id: string) =>
        run(entry, {
          event_name: "push",
          ref: "refs/heads/main",
          sha: `sha-${run_id}`,
          run_id,
          event: { commits: [{}], head_commit: { message: "fix: a" } },
        });
      expect(push("4").group).not.toBe(older.group);
      expect(
        push("4").cancels === "false" || push("4").group !== push("5").group,
      ).toBe(true);
    },
  );

  test("no two of them share a pull request's group", () => {
    const groups = onPullRequest.map(
      (entry) => run(entry, pull(12, "1")).group,
    );
    expect(groups.length).toBeGreaterThan(0);
    expect(new Set(groups).size).toBe(groups.length);
  });
});

test("d2-gate.yml: a newer run replaces its branch's, and no run of main is cancelled", () => {
  const { concurrency } =
    workflows.find((w) => w.file === "d2-gate.yml")?.workflow ?? {};
  expect(concurrency?.["cancel-in-progress"]).toBe(true);
  const group = (ref: string, run_id: string) =>
    interpolate(concurrency?.group ?? "", { github: { ref, run_id } });
  expect(group("refs/heads/a", "1")).toBe(group("refs/heads/a", "2"));
  expect(group("refs/heads/a", "1")).not.toBe(group("refs/heads/b", "2"));
  expect(group("refs/heads/main", "1")).not.toBe(group("refs/heads/main", "2"));
});

describe("ci.yml main push group", () => {
  const ci = workflows.find((w) => w.file === "ci.yml")?.workflow;
  const sha = "5831371f23e0f3d92496ef3ce7f8860e6158bde9";
  /**
   * A push run's github context. Its event carries what a run on
   * JeongJaeSoon/werft-sandbox printed: commits and head_commit with
   * id, message and tree, and no added, modified or removed lists.
   */
  const push = (...messages: string[]) => {
    const commits = messages.map((message, i) => ({
      id: i === messages.length - 1 ? sha : `${i}`.repeat(40),
      message,
      distinct: true,
    }));
    return {
      workflow: "CI",
      event_name: "push",
      ref: "refs/heads/main",
      sha,
      run_id: "99",
      event: { commits, head_commit: commits.at(-1) ?? null },
    };
  };
  const group = (github: Record<string, unknown>) =>
    interpolate(ci?.concurrency?.group ?? "", { github });

  const cancels = (github: Record<string, unknown>) =>
    interpolate(String(ci?.concurrency?.["cancel-in-progress"]), { github });

  test("a push that may carry a release commit keeps a group of its own and is never cancelled", () => {
    // release-auto.sh ci waits for the ci.yml push run of the release commit
    // itself. A push of several commits may carry one before its head.
    for (const messages of [
      ["chore(release): v0.6.1 (#2427)"],
      ["docs(changelog): v0.6.2 릴리스 절 (#2459)"],
      ["[CI] Chore(Release): v1.0.0 (#3)"],
      ["fix: a", "fix: b"],
      ["fix: a", "chore(release): v0.7.0"],
    ]) {
      expect(group(push(...messages))).toBe(`CI-push-${sha}`);
      expect(cancels(push(...messages))).toBe("false");
    }
    // A push that lists no commit (main moved to one already pushed) is read
    // by its head commit, not by commits[0].
    const moved = (message: string) => {
      const github = push(message);
      return { ...github, event: { ...github.event, commits: [] } };
    };
    expect(group(moved("chore(release): v0.7.0 (#4)"))).toBe(`CI-push-${sha}`);
    expect(cancels(moved("chore(release): v0.7.0 (#4)"))).toBe("false");
    // Every other push shares main's group and cancels nothing either: the run
    // going there ends with a result, and only a waiting one is replaced.
    for (const github of [push("fix: a (#5)"), moved("fix: a")]) {
      expect(group(github)).toBe("CI-push-main");
      expect(cancels(github)).toBe("false");
    }
    const release = readFileSync(
      join(dir, "..", "scripts", "release-auto.sh"),
      "utf8",
    );
    expect(release).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
      "actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}",
    );
  });

  test("pull request and manual runs keep their groups", () => {
    // A main push cancels only within its own group, so it never reaches a
    // pull request's run; a newer push to the same pull request still does.
    const pr = {
      workflow: "CI",
      event_name: "pull_request",
      sha,
      event: { pull_request: { number: 12 } },
    };
    expect(group(pr)).toBe("CI-pull_request-12");
    expect(cancels(pr)).toBe("true");
    const manual = (allow_parallel: string, everything = "false") => ({
      workflow: "CI",
      event_name: "workflow_dispatch",
      ref: "refs/heads/main",
      sha,
      run_id: "99",
      event: { inputs: { only: "e2e", allow_parallel, everything } },
    });
    expect(group(manual("false"))).toBe(
      `CI-workflow_dispatch-refs/heads/main-${sha}-e2e`,
    );
    expect(group(manual("true"))).toBe("CI-workflow_dispatch-99");
    // The narrower run of the same commit does not cancel it.
    expect(group(manual("false", "true"))).not.toBe(group(manual("false")));
  });

  test("only a manual run of all jobs of a branch is planned as its pull request", () => {
    const steps = (
      ci?.jobs.changes as {
        steps?: { id?: string; env?: Record<string, string> }[];
      }
    ).steps;
    const expression = steps
      ?.find((step) => step.id === "plan")
      ?.env?.PLAN_BRANCH?.replace(/^\$\{\{|\}\}$/g, "");
    const branch = (ref: string, inputs: Record<string, string>) =>
      evaluate(expression ?? "", { github: { ref, event: { inputs } } });
    const all = { only: "all", everything: "false" };
    expect(branch("refs/heads/fix", all)).toBe(true);
    for (const [ref, inputs] of [
      ["refs/heads/main", all],
      ["refs/tags/v1.2.3", all],
      ["refs/heads/fix", { ...all, everything: "true" }],
      ["refs/heads/fix", { ...all, only: "e2e" }],
      ["refs/pull/1/merge", {}],
    ] as const)
      expect(branch(ref, inputs)).toBe(false);
  });

  type Step = { if?: string; uses?: string; run?: string };
  const jobs = (ci?.jobs ?? {}) as Record<
    string,
    Job & { needs?: string | string[]; steps?: Step[] }
  >;
  test("e2e, the guides and workspace-quota run for a release push or by dispatch, never on a pull request or a plain main push", () => {
    const outputs = {
      product: "true",
      quickstart: "true",
      domains: '["docker","surface"]',
      reused: "",
      conformance: "false",
    };
    const runs = (
      name: string,
      event_name: string,
      plan: Record<string, string> = {},
    ) =>
      Boolean(
        evaluate(jobs[name]?.if ?? "", {
          github: { event_name, ref: "refs/heads/main", event: {} },
          needs: {
            changes: {
              result: "success",
              outputs: { ...outputs, planned_as: event_name, ...plan },
            },
          },
        }),
      );
    const release = { conformance: "true" };
    for (const name of ["e2e", "quickstart", "workspace-quota"]) {
      for (const event of ["pull_request", "push"]) {
        expect({ name, event, runs: runs(name, event) }).toEqual({
          name,
          event,
          runs: false,
        });
      }
      expect({ name, release: runs(name, "push", release) }).toEqual({
        name,
        release: true,
      });
      expect({ name, dispatch: runs(name, "workflow_dispatch") }).toEqual({
        name,
        dispatch: true,
      });
      expect(
        runs(name, "workflow_dispatch", { planned_as: "pull_request" }),
      ).toBe(false);
      // A red suite fails its run: nothing lets it pass quietly.
      expect(
        (jobs[name] as { "continue-on-error"?: unknown })["continue-on-error"],
      ).toBe(undefined);
    }
    // Reuse leaves the plan's flags for these suites as they are.
    const planned = (ci?.jobs.changes as { outputs?: Record<string, string> })
      .outputs;
    for (const key of ["product", "quickstart", "domains"]) {
      expect(planned?.[key]).toBe(`\${{ steps.plan.outputs.${key} }}`);
    }
    // The release plan is read from a push or a dispatch only: a pull request
    // never plans conformance, so it never starts these suites.
    const plan = (
      ci?.jobs.changes as { steps?: { id?: string; run?: string }[] }
    ).steps?.find((step) => step.id === "conformance");
    expect(plan?.run).toContain("workflow_dispatch:all");
    expect(plan?.run).toContain("push:*)");
    expect(plan?.run).not.toContain("pull_request");
  });

  test("main-failure.yml reads each CI or Images push run, and the nightly NetworkPolicy run, into an issue", () => {
    const report = workflows.find((w) => w.file === "main-failure.yml")
      ?.workflow.jobs.report;
    const runs = (event: string, name: string, conclusion: string) =>
      Boolean(
        evaluate(report?.if ?? "", {
          github: { event: { workflow_run: { event, name, conclusion } } },
        }),
      );
    for (const conclusion of [
      "success",
      "failure",
      "timed_out",
      "startup_failure",
      "cancelled",
    ]) {
      expect({ conclusion, push: runs("push", "CI", conclusion) }).toEqual({
        conclusion,
        push: true,
      });
      expect({
        conclusion,
        netpol: runs("schedule", "K8s NetworkPolicy", conclusion),
      }).toEqual({ conclusion, netpol: true });
    }
    // Another nightly workflow (it reports in an issue of its own), a tag's
    // run and a manual run are not read here.
    expect(runs("schedule", "D2 gate", "failure")).toBe(false);
    expect(runs("schedule", "CI", "failure")).toBe(false);
    expect(runs("workflow_dispatch", "K8s NetworkPolicy", "failure")).toBe(
      false,
    );
  });

  // A scheduled run is watched by nobody, so its failure has to reach an issue:
  // by a job of its own, or through main-failure.yml.
  test("every scheduled workflow opens an issue when it fails", () => {
    const failure = workflows.find((w) => w.file === "main-failure.yml")
      ?.workflow as unknown as Workflow & {
      on: { workflow_run: { workflows: string[] } };
    };
    const read = (name: string) =>
      failure.on.workflow_run.workflows.includes(name) &&
      Boolean(
        evaluate(failure.jobs.report?.if ?? "", {
          github: {
            event: {
              workflow_run: {
                event: "schedule",
                name,
                conclusion: "failure",
              },
            },
          },
        }),
      );
    const silent = workflows.filter(
      ({ file, workflow }) =>
        "schedule" in workflow.on &&
        // It cannot read its own runs.
        file !== "main-failure.yml" &&
        // Its own job's result: a script that only reports what it found says
        // nothing when it dies.
        !/^(?!\s*#).*upsert-ci-issue\.sh "\$(RESULT|result)"/m.test(
          readFileSync(join(dir, file), "utf8"),
        ) &&
        !read((workflow as unknown as { name: string }).name),
    );
    expect(silent.map(({ file }) => file)).toEqual([]);
  });
});

// pull_request_target runs a pull request's workflow with the repository's
// token and secrets, so no workflow may be triggered by it.
const triggersOf = (text: string): string[] => {
  const on = (Bun.YAML.parse(text) as { on?: unknown }).on;
  if (typeof on === "string") return [on];
  if (Array.isArray(on)) return on.map(String);
  return on && typeof on === "object" ? Object.keys(on) : [];
};
const usesPullRequestTarget = (text: string) =>
  triggersOf(text).includes("pull_request_target");
const offendersIn = (from: string) =>
  workflowFiles(from).filter((file) =>
    usesPullRequestTarget(readFileSync(join(from, file), "utf8")),
  );
// Outside .github/workflows, so GitHub never runs these.
const fixtures = join(import.meta.dir, "fixtures", "workflows-pr-target");

describe("no workflow runs on pull_request_target", () => {
  test("the workflows directory is read, not an empty or wrong path", () => {
    expect(workflows.length).toBeGreaterThan(0);
    expect(workflows.map((w) => w.file)).toContain("ci.yml");
  });

  test("no workflow file lists it under `on`", () => {
    expect(offendersIn(dir)).toEqual([]);
  });

  test("a .yaml file is checked like a .yml one, and a clean file is not named", () => {
    expect(offendersIn(fixtures)).toEqual(["pull-request-target.yaml"]);
  });

  test("a subdirectory is not read, as GitHub does not run its files", () => {
    expect(workflowFiles(fixtures).sort()).toEqual([
      "clean.yml",
      "pull-request-target.yaml",
    ]);
  });

  test("the check refuses it in the string, list and map forms of `on`", () => {
    expect(usesPullRequestTarget("on: pull_request_target\njobs: {}\n")).toBe(
      true,
    );
    expect(
      usesPullRequestTarget("on: [push, pull_request_target]\njobs: {}\n"),
    ).toBe(true);
    expect(
      usesPullRequestTarget("on:\n  - push\n  - pull_request_target\n"),
    ).toBe(true);
    expect(
      usesPullRequestTarget(
        "on:\n  push:\n    branches: [main]\n  pull_request_target:\n    types: [opened]\n",
      ),
    ).toBe(true);
    expect(usesPullRequestTarget("on:\n  pull_request_target:\n")).toBe(true);
  });

  test("the check passes the triggers that look close", () => {
    expect(usesPullRequestTarget("on: pull_request\n")).toBe(false);
    expect(usesPullRequestTarget("on: [push, workflow_dispatch]\n")).toBe(
      false,
    );
    expect(
      usesPullRequestTarget("on:\n  pull_request:\n  workflow_run:\n"),
    ).toBe(false);
    // The name inside a job is not a trigger.
    expect(
      usesPullRequestTarget(
        "on: push\njobs:\n  a:\n    steps:\n      - run: echo pull_request_target\n",
      ),
    ).toBe(false);
  });
});
