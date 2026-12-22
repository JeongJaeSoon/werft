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
  steps?: { run?: string; env?: Record<string, string> }[];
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
  "worker-compat.yml",
]);
const isRelease = (file: string, workflow: Workflow) =>
  RELEASE_BY_NAME.has(file) ||
  Object.values(workflow.on).some((trigger) => trigger?.tags !== undefined);

// Shared serial groups where only the latest run matters. GitHub keeps only the
// newest waiting run of a group, so a name belongs here only when a later run
// rebuilds the whole desired state and so covers a dropped one.
// A run off main skips its job but would still replace a pending main run in
// a plain shared group, so it gets a group of its own.
const LATEST_WINS: Record<string, string> = {
  "ci-image-mirror-${{ github.ref == 'refs/heads/main' && 'main' || github.run_id }}":
    "every main run mirrors the whole list as of its own commit",
  "release-latest":
    "every run marks the highest stable of all published releases Latest",
  "pages-${{ (startsWith(github.ref, 'refs/tags/v') || github.ref == 'refs/heads/main') && 'deploy' || github.run_id }}":
    "every run deploys the site its tags and manual runs call for, not its own ref",
};

// Serial groups of one release. Jobs share one only when they release the same
// commit or the same tag, so no release waits behind another and none can
// replace another's waiting job.
const PER_RELEASE: Record<string, string> = {
  "images-promote-${{ github.sha }}":
    "vX and sha-<12> are written for one commit; its tags promote one at a time",
  "images-release-${{ github.ref_name }}": "a pushed tag's own GitHub Release",
  "images-release-${{ needs.release-detect.outputs.tag }}":
    "the GitHub Release of the tag a main run releases",
};

const NAMED = [LATEST_WINS, PER_RELEASE].flatMap((list) => Object.keys(list));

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
          // A serial group is allowed only when named here, never cancelling.
          expect(named).toBe(true);
          expect(group["cancel-in-progress"]).toBe(false);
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
        "sdk-release.yml",
        "ui-release.yml",
        "worker-compat.yml",
      ]),
    );
  });
});

describe("images.yml release groups", () => {
  const images = workflows.find((w) => w.file === "images.yml");
  const jobs = images?.workflow.jobs ?? {};
  const inGroup = (name: string) =>
    Object.entries(jobs)
      .filter(([, job]) => job.concurrency?.group === name)
      .map(([job]) => job);
  const tagPush =
    "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')";

  test("a release waits only behind its own commit or tag", () => {
    const promote = "images-promote-${{ github.sha }}";
    expect(inGroup(promote)).toEqual(["promote", "promote-release"]);
    // github.ref_name is the tag only in a run a tag push started.
    expect(inGroup("images-release-${{ github.ref_name }}")).toEqual([
      "release",
    ]);
    expect(jobs.release?.if).toBe(tagPush);
    expect(
      inGroup("images-release-${{ needs.release-detect.outputs.tag }}"),
    ).toEqual(["release-publish"]);
    // No job is left in a group every release shares, but the Latest mark's.
    const literal = Object.entries(jobs)
      .filter(
        ([, job]) => job.concurrency && !job.concurrency.group.includes("{{"),
      )
      .map(([name]) => name);
    expect(literal).toEqual(["latest", "latest-release"]);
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
    for (const group of Object.keys(PER_RELEASE)) {
      for (const name of inGroup(group)) {
        const runs = (jobs[name]?.steps ?? []).map((step) => step.run ?? "");
        expect(runs.join("\n")).not.toContain("release-latest.sh");
      }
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
    Job & {
      needs?: string[];
      steps?: { uses?: string; with?: Record<string, string | number> }[];
    }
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
    expect(group(moved("fix: a"))).toBe("CI-push-main");
    expect(cancels(moved("fix: a"))).toBe("true");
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
    const manual = (allow_parallel: string) => ({
      workflow: "CI",
      event_name: "workflow_dispatch",
      ref: "refs/heads/main",
      sha,
      run_id: "99",
      event: { inputs: { only: "e2e", allow_parallel } },
    });
    expect(group(manual("false"))).toBe(
      `CI-workflow_dispatch-refs/heads/main-${sha}-e2e`,
    );
    expect(group(manual("true"))).toBe("CI-workflow_dispatch-99");
  });

  type Step = { if?: string; uses?: string; run?: string };
  const jobs = (ci?.jobs ?? {}) as Record<
    string,
    Job & { needs?: string | string[]; steps?: Step[] }
  >;
  const waits = (github: Record<string, unknown>, reused = "") => {
    const delay = jobs["main-push-delay"];
    expect(delay?.steps).toHaveLength(1);
    expect(delay?.steps?.[0]?.if).toBe(undefined);
    const needs = { changes: { outputs: { reused } } };
    return Boolean(evaluate(delay?.if ?? "", { github, needs }));
  };

  test("only a main push a newer push can cancel waits before its heavy jobs", () => {
    const single = push("fix: a (#5)");
    expect(cancels(single)).toBe("true");
    expect(waits(single)).toBe(true);
    const moved = { ...single, event: { ...single.event, commits: [] } };
    expect(waits(moved)).toBe(true);
    for (const messages of [
      ["chore(release): v0.6.1 (#2427)"],
      ["docs(changelog): v0.6.2 릴리스 절 (#2459)"],
      ["fix: a", "fix: b"],
    ]) {
      expect(cancels(push(...messages))).toBe("false");
      expect(waits(push(...messages))).toBe(false);
    }
    const pr = {
      event_name: "pull_request",
      ref: "refs/pull/12/merge",
      event: { pull_request: { number: 12 } },
    };
    expect(waits(pr)).toBe(false);
    const manual = {
      event_name: "workflow_dispatch",
      ref: "refs/heads/main",
      event: { inputs: { only: "all" } },
    };
    expect(waits(manual)).toBe(false);
    const branch = { ...single, ref: "refs/heads/other" };
    expect(waits(branch)).toBe(false);
  });

  test("a push that reuses its tree's PR run skips the delay", () => {
    const single = push("fix: a (#5)");
    const run = "https://github.com/o/r/actions/runs/1";
    expect(waits(single, run)).toBe(false);
    const checkPart = jobs["check-part"] as { if?: string } | undefined;
    expect(checkPart?.if).toContain("needs.changes.outputs.reused != ''");
    expect(jobs["check-part"]?.needs).toContain("main-push-delay");
  });

  test("a job behind the delay runs after its success or skip, never after a failure or cancellation", () => {
    const behindDelay = Object.entries(jobs)
      .filter(([, job]) => [job.needs ?? []].flat().includes("main-push-delay"))
      .map(([name]) => name);
    expect(behindDelay.sort()).toEqual(
      [
        "agent-sdk-compat",
        "check-part",
        "compose-scenes",
        "conformance",
        "docs",
        "e2e",
        "helm-chart",
        "integration-domain",
        "k8s-smoke",
        "otel-ingest",
        "quickstart",
        "sdk-pack-smoke",
        "ui-pack",
        "web-e2e",
        "web-snapshots",
        "workspace-quota",
      ].sort(),
    );
    const outputs = {
      tests: "true",
      product: "true",
      site: "true",
      ui_pack: "true",
      sdk_pack: "true",
      quickstart: "true",
      helm: "true",
      k8s: "true",
      conformance: "true",
      compose_scenes: "true",
      otel: "true",
      web_e2e: "true",
      reused: "",
      dropped: "",
    };
    // check-part runs for a web-only plan and workspace-quota for one with
    // docker, and agent-sdk-compat never on a pull request: each job gets
    // the plan and event that start it.
    const plans = ["pull_request", "push"].flatMap((event_name) =>
      ['["surface"]', '["docker","surface"]'].map((domains) => ({
        github: { event_name, ref: "refs/heads/main", event: {} },
        changes: { result: "success", outputs: { ...outputs, domains } },
      })),
    );
    const runs = (
      name: string,
      plan: (typeof plans)[number],
      delay: string,
      cancelled = false,
    ) =>
      Boolean(
        evaluate(jobs[name]?.if ?? "", {
          github: plan.github,
          needs: {
            changes: plan.changes,
            static: { result: "success" },
            "main-push-delay": { result: delay },
          },
          cancelled,
        }),
      );
    for (const name of behindDelay) {
      // With a status function in the condition, Actions adds no implicit
      // success(), so the condition read here is the whole rule.
      expect({ name, if: jobs[name]?.if }).toEqual({
        name,
        if: expect.stringContaining("!cancelled()"),
      });
      const plan = plans.find((p) => runs(name, p, "success"));
      expect({ name, planned: plan !== undefined }).toEqual({
        name,
        planned: true,
      });
      if (!plan) continue;
      expect({ name, skipped: runs(name, plan, "skipped") }).toEqual({
        name,
        skipped: true,
      });
      for (const delay of ["failure", "cancelled"]) {
        expect({ name, delay, runs: runs(name, plan, delay) }).toEqual({
          name,
          delay,
          runs: false,
        });
      }
      expect({ name, cancelled: runs(name, plan, "success", true) }).toEqual({
        name,
        cancelled: false,
      });
      // A failed plan skips the delay; its empty outputs start nothing.
      const failed = { ...plan, changes: { result: "failure", outputs: {} } };
      expect({ name, failedPlan: runs(name, failed, "skipped") }).toEqual({
        name,
        failedPlan: false,
      });
    }
  });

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
            changes: { result: "success", outputs: { ...outputs, ...plan } },
            "main-push-delay": { result: "success" },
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

  test("main-failure.yml reports a red CI or Images push run, and the nightly NetworkPolicy run, in an issue", () => {
    const report = workflows.find((w) => w.file === "main-failure.yml")
      ?.workflow.jobs.report;
    const runs = (event: string, name: string, conclusion: string) =>
      Boolean(
        evaluate(report?.if ?? "", {
          github: { event: { workflow_run: { event, name, conclusion } } },
        }),
      );
    for (const conclusion of [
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
    // A green run, another nightly workflow (it reports in an issue of its
    // own), a tag's run and a manual run are not read here.
    expect(runs("push", "CI", "success")).toBe(false);
    expect(runs("schedule", "K8s NetworkPolicy", "success")).toBe(false);
    expect(runs("schedule", "D2 gate", "failure")).toBe(false);
    expect(runs("schedule", "CI", "failure")).toBe(false);
    expect(runs("workflow_dispatch", "K8s NetworkPolicy", "failure")).toBe(
      false,
    );
    const trigger = (
      workflows.find((w) => w.file === "main-failure.yml")?.workflow as {
        on?: { workflow_run?: { workflows?: string[] } };
      }
    ).on?.workflow_run?.workflows;
    expect(trigger).toEqual(["CI", "Images", "K8s NetworkPolicy"]);
  });

  test("a job further behind the delay states its own condition, so a skipped delay cannot skip it", () => {
    // Without a status function Actions adds success(), which reads every
    // ancestor: a pull request's skipped delay would skip the job.
    const needsOf = (name: string) => [jobs[name]?.needs ?? []].flat();
    const behind = (name: string, seen = new Set<string>()): boolean =>
      needsOf(name).some(
        (need) =>
          need === "main-push-delay" ||
          (!seen.has(need) && (seen.add(need), behind(need, seen))),
      );
    const indirect = Object.keys(jobs)
      .filter((name) => behind(name))
      .filter((name) => !needsOf(name).includes("main-push-delay"));
    expect(indirect.sort()).toEqual(
      [
        "check",
        "e2e-gate",
        "integration",
        "pages",
        "quickstart-gate",
        "select-observe",
      ].sort(),
    );
    for (const name of indirect) {
      expect({ name, if: jobs[name]?.if }).toEqual({
        name,
        if: expect.stringMatching(/\b(always|cancelled)\(\)/),
      });
    }
    const pages = (docs: string, cancelled = false) =>
      Boolean(
        evaluate(jobs.pages?.if ?? "", {
          needs: { docs: { result: docs } },
          cancelled,
        }),
      );
    expect(pages("success")).toBe(true);
    for (const docs of ["skipped", "failure", "cancelled"]) {
      expect({ docs, runs: pages(docs) }).toEqual({ docs, runs: false });
    }
    expect(pages("success", true)).toBe(false);
  });

  test("the delay stays out of the baseline ratchet and the check verdict", () => {
    const ratchet = jobs["baseline-ratchet"] as
      | { if?: string; needs?: unknown }
      | undefined;
    // The ratchet runs only on pull requests, where the delay never sleeps,
    // and must not wait for it.
    expect(ratchet?.if).toBe("github.event_name == 'pull_request'");
    expect(ratchet?.needs).toBe(undefined);
    const check = jobs.check;
    expect(check?.needs).toContain("baseline-ratchet");
    expect(check?.needs).not.toContain("main-push-delay");
    const verdict = check?.steps?.find(
      (step) => (step as { id?: string }).id === "verdict",
    ) as { env?: Record<string, string>; run?: string } | undefined;
    expect(verdict?.env?.BASELINE).toBe(
      `\${{ needs.baseline-ratchet.result }}`,
    );
    expect(JSON.stringify(verdict)).not.toContain("main-push-delay");
  });

  test("every job that checks out code waits behind the delay, but the plan and static checks", () => {
    const needsOf = (name: string): string[] => {
      const needs = jobs[name]?.needs ?? [];
      return typeof needs === "string" ? [needs] : needs;
    };
    const behind = (name: string, seen = new Set<string>()): Set<string> => {
      for (const need of needsOf(name)) {
        if (seen.has(need)) continue;
        seen.add(need);
        behind(need, seen);
      }
      return seen;
    };
    // The delay reads the plan's reuse verdict, so it starts after the plan.
    expect(needsOf("main-push-delay")).toEqual(["changes"]);
    const prompt = new Set([
      "changes",
      "static",
      "baseline-ratchet",
      "docs-checks",
    ]);
    const checksOut = Object.entries(jobs)
      .filter(([, job]) =>
        (job.steps ?? []).some((step) =>
          step.uses?.startsWith("actions/checkout@"),
        ),
      )
      .map(([name]) => name);
    expect(checksOut).toEqual(expect.arrayContaining([...prompt, "e2e"]));
    for (const name of checksOut) {
      expect({ name, waits: behind(name).has("main-push-delay") }).toEqual({
        name,
        waits: !prompt.has(name),
      });
    }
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
