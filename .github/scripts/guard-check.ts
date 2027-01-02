#!/usr/bin/env bun
// Which protective conditions a pull request wrote or changed without a test
// that would fail if one went missing. They are switched off in the checkout
// of a GitHub runner while the tests that come to them run again. It tells and
// never blocks (guard-check.yml, docs/ci/checks.md).
//
// usage:
//   guard-check.ts plan <base>                     the changed conditions, and `count=` and
//                                                  `matrix=` for the jobs that try them
//   guard-check.ts run <base> <shard>/<of> <out>   tries one shard's; writes what came of each
//   guard-check.ts report <base> <dir>             the summary and the notices

import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { moduleReader, testsByDistance } from "./guard-tests.ts";
import { findGuards, type Guard, isTarget, switched } from "./guards.ts";
import { suiteFiles } from "./test-files.ts";

const root = join(import.meta.dir, "../..");

/** One runner for this many conditions, and no more than MAX_SHARDS of them. */
const PER_SHARD = 15;
const MAX_SHARDS = 4;
/** Test files that came to a condition and passed without it: it is untested. */
const ENOUGH_TRIES = 4;
/** Test files looked at for one condition, nearest first. */
const ENOUGH_LOOKS = 30;
/** The same for a condition that one of them came to. */
const ENOUGH_ONCE_REACHED = 12;
/** Of those, the ones whose skipped or failing tests leave it undecided. */
const NEAREST = 5;
/** No run starts after this; a condition still open then is told as such. */
const MINUTES = 10;
/** As ci.yml's suite steps give a test that sets none. */
const TEST_MS = 15_000;
const FILE_MS = 120_000;

export type Verdict =
  /** A test failed without the condition. */
  | "caught"
  /** Tests came to it, and every one passed without it. */
  | "untested"
  /** No test that was looked at came to it. */
  | "unreached"
  | "timeout"
  /** The tests did not load, or PostgreSQL could not read the query. */
  | "broken"
  /** Its nearest tests fail or are skipped with the condition in place too. */
  | "unusable"
  /** The time was up first. */
  | "unfinished"
  /** This check failed. */
  | "tool";

export type Found = { file: string; line: number; verdict: Verdict };

/** One run of one test file. */
export type Run = {
  /** undefined when it was cut. */
  exit: number | undefined;
  junit: string;
  output: string;
  /** The ids of the conditions it came to (guards.ts `switched`). */
  seen: Set<string>;
  /** The tests that came to a condition, where no other code of the file did. */
  tests: Map<string, string[]>;
  ms: number;
};

const plain = (text: string) =>
  text.replace(
    /&(amp|lt|gt|quot|apos);/g,
    (_, name: string) =>
      ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[name] ?? "",
  );

/** The tests of a report that ran, as --test-name-pattern sees them. */
const testsOf = (junit: string) =>
  [
    ...junit.matchAll(
      /<testcase name="([^"]*)" classname="([^"]*)"[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/g,
    ),
  ]
    .filter(([, , , inside = ""]) => !inside.includes("<skipped"))
    .map(([, name = "", groups = "", inside = ""]) => ({
      // The innermost `describe` comes first.
      name: [...groups.split(" &gt; ").reverse(), name]
        .filter(Boolean)
        .map(plain)
        .join(" "),
      failed: inside.includes("<failure"),
    }));

/**
 * What a run wrote into GUARD_SEEN: the conditions, and which tests came to
 * each. guard-marks.ts marks the tests in the order the report lists them.
 */
export function readSeen(text: string, junit: string) {
  const names = testsOf(junit).map(({ name }) => name);
  const seen = new Set<string>();
  const came = new Map<string, Set<number>>();
  let count = 0;
  /** 0 outside every test: as the file loads, or in a beforeAll. */
  let at = 0;
  for (const line of text.split("\n")) {
    if (line === "test") at = ++count;
    else if (line === "between") at = 0;
    else if (line) {
      seen.add(line);
      came.set(line, (came.get(line) ?? new Set()).add(at));
    }
  }
  const tests = new Map<string, string[]>();
  if (count === names.length)
    for (const [id, ats] of came)
      if (!ats.has(0))
        tests.set(
          id,
          [...ats].map((n) => names[n - 1] ?? ""),
        );
  return { seen, tests };
}

type Try = "caught" | "passed" | "timeout" | "broken";

const SQL_BROKEN =
  /syntax error at or near|could not determine data type of parameter|must be type boolean/;

/**
 * What a run without condition `id` says. Only a test that ran and failed on
 * its own caught it: a cut run, a test past its time, a file that did not load
 * and a query PostgreSQL could not read say nothing about the tests.
 */
export function judge(run: Run, id: string): Try {
  if (run.exit === undefined) return "timeout";
  const failures = run.junit.match(/<failure\b[^>]*>/g) ?? [];
  // A schema built without its check is only ever "loaded".
  const came = run.seen.has(id) || run.seen.has(`${id} loaded`);
  if (failures.length === 0)
    return run.exit === 0 && came ? "passed" : "broken";
  if (SQL_BROKEN.test(run.junit + run.output)) return "broken";
  return failures.every((tag) => tag.includes('type="TimeoutError"'))
    ? "timeout"
    : "caught";
}

const failedIn = ({ junit }: Run) =>
  testsOf(junit).find(({ failed }) => failed)?.name;

/**
 * The conditions of `after` that `before` does not have: one that only moved,
 * between lines or files, keeps its function and its text.
 */
export function changedGuards(before: Guard[], after: Guard[]): Guard[] {
  const held = new Map<string, number>();
  for (const { key } of before) held.set(key, (held.get(key) ?? 0) + 1);
  return after.filter(({ key }) => {
    const left = held.get(key) ?? 0;
    held.set(key, left - 1);
    return left <= 0;
  });
}

/** Runs a test file, or `only` some of its tests, without the conditions `off`. */
export type RunTest = (
  test: string,
  how?: { off?: string[]; only?: string[] | undefined; limit?: number },
) => Promise<Run>;

type State = {
  id: string;
  /** The test files that may come to it, nearest first. */
  tests: string[];
  /** What each said without it; undefined while that is open. */
  tries: Map<string, Try | undefined>;
};

/**
 * Runs the test files nearest to each condition once with every condition in
 * place, which says which conditions each comes to, and those again without
 * them until one fails. Most files pass without most conditions, so a file
 * first runs without all it comes to: if it passes, it passed without each.
 * If not, the test that failed runs alone with half of them at a time, and only
 * a run without a single condition says that it was caught.
 */
export async function tryAll(
  conditions: { id: string; tests: string[] }[],
  runTest: RunTest,
  { ends, workers }: { ends: number; workers: number },
): Promise<Verdict[]> {
  const inPlace = new Map<string, Promise<Run>>();
  const howToRun = (test: string, ids: string[]) => {
    const look = looks.get(test);
    const came = ids.map((id) => look?.tests.get(id));
    return {
      limit: Math.min(FILE_MS, (look?.ms ?? 0) * 3 + 30_000),
      only: came.includes(undefined)
        ? undefined
        : [...new Set(came.flatMap((names) => names ?? []))],
    };
  };
  /**
   * What the run of some of a file's tests without condition `id` says. Alone
   * they may miss what an earlier test left, so a failure counts only when the
   * test that failed passes alone with the condition in place; otherwise the
   * whole file runs.
   */
  const decide = async (test: string, id: string, run: Run): Promise<Try> => {
    const result = judge(run, id);
    const { limit, only } = howToRun(test, [id]);
    if (!only || result === "passed" || result === "timeout") return result;
    const failed = failedIn(run);
    if (result === "caught" && failed) {
      const key = JSON.stringify([test, failed]);
      const alone =
        inPlace.get(key) ?? runTest(test, { only: [failed], limit });
      inPlace.set(key, alone);
      if (judge(await alone, id) === "passed") return result;
    }
    return judge(await runTest(test, { off: [id], limit }), id);
  };
  const states = conditions.map(
    ({ id, tests }): State => ({
      id,
      tests: tests.slice(0, ENOUGH_LOOKS),
      tries: new Map(),
    }),
  );
  /** Runs with every condition in place; undefined while one is under way. */
  const looks = new Map<string, Run | undefined>();
  const results = ({ tries }: State) => [...tries.values()];
  const settled = (state: State) =>
    results(state).includes("caught") ||
    results(state).filter((result) => result).length >= ENOUGH_TRIES;
  const toTry = (state: State) =>
    state.tests.find((test) => {
      const look = looks.get(test);
      return (
        look?.exit === 0 && look.seen.has(state.id) && !state.tries.has(test)
      );
    });
  const toLook = ({ id, tests }: State) => {
    const reached = tests.filter((test) => looks.get(test)?.seen.has(id));
    return reached.length < ENOUGH_TRIES
      ? tests
          .slice(0, reached.length > 0 ? ENOUGH_ONCE_REACHED : ENOUGH_LOOKS)
          .find((test) => !looks.has(test))
      : undefined;
  };

  /** What is left to try of a file; `failed` is the one test to run of it. */
  type Group = { test: string; group: State[]; failed?: string | undefined };
  const narrowed: Group[] = [];
  const rest: Group[] = [];
  /** Tests that passed alone without a condition, as `<id> <file> <test>`. */
  const cleared = new Set<string>();
  const tryGroup = async ({ test, group, failed }: Group) => {
    const off = group.map(({ id }) => id);
    const how = howToRun(test, off);
    const run = await runTest(test, {
      off,
      ...how,
      ...(failed ? { only: [failed] } : {}),
    });
    const [single] = group;
    const again = (group: State[]) => {
      const waiting = rest.find((one) => one.test === test);
      if (waiting) waiting.group.push(...group);
      else if (group.length > 0) rest.push({ test, group });
    };
    if (run.exit === 0) {
      // None of these fails that test: on to the others that come to them.
      if (failed) {
        for (const { id } of group) cleared.add(`${id} ${test} ${failed}`);
        again(group);
      } else
        for (const state of group)
          if (judge(run, state.id) === "passed" || group.length === 1)
            state.tries.set(test, judge(run, state.id));
          // The others kept the tests from coming to this one.
          else narrowed.push({ test, group: [state] });
    } else if (single && group.length === 1)
      single.tries.set(test, await decide(test, single.id, run));
    else {
      const first = failed ?? (how.only && failedIn(run)) ?? "";
      const suspects = group.filter(
        ({ id }) =>
          looks.get(test)?.tests.get(id)?.includes(first) &&
          !cleared.has(`${id} ${test} ${first}`),
      );
      // With none, the failure needs more than that test, or has no name.
      const split = suspects.length > 0 ? suspects : group;
      const half = Math.ceil(split.length / 2);
      for (const group of [split.slice(0, half), split.slice(half)])
        if (group.length > 0)
          narrowed.push({
            test,
            group,
            failed: suspects.length > 0 ? first : undefined,
          });
      again(group.filter((state) => !split.includes(state)));
    }
  };

  const next = (): (() => Promise<void>) | undefined => {
    for (;;) {
      const at = narrowed.shift() ?? rest.shift();
      if (!at) break;
      const group = at.group.filter((state) => !settled(state));
      if (group.length > 0) return () => tryGroup({ ...at, group });
    }
    const open = states
      .filter((state) => !settled(state) && state.tries.size < ENOUGH_TRIES)
      .sort((a, b) => a.tries.size - b.tries.size);
    const test = open.map(toTry).find((test) => test !== undefined);
    if (test) {
      const group = open.filter(
        ({ id, tests, tries }) =>
          tests.includes(test) &&
          looks.get(test)?.seen.has(id) &&
          !tries.has(test),
      );
      for (const { tries } of group) tries.set(test, undefined);
      return () => tryGroup({ test, group });
    }
    const look = open
      .map((state) => ({
        test: toLook(state),
        looked: state.tests.filter((test) => looks.has(test)).length,
      }))
      .filter(({ test }) => test !== undefined)
      .sort((a, b) => a.looked - b.looked)[0]?.test;
    if (!look) return undefined;
    looks.set(look, undefined);
    return async () => {
      looks.set(look, await runTest(look));
    };
  };

  let running = 0;
  const work = async () => {
    while (Date.now() < ends) {
      const step = next();
      if (step) {
        running++;
        await step();
        running--;
      } else if (running > 0) await Bun.sleep(100);
      else return;
    }
  };
  await Promise.all(Array.from({ length: workers }, work));

  return states.map((state) => {
    const tries = results(state);
    if (tries.includes("caught")) return "caught";
    if (
      !settled(state) &&
      (tries.includes(undefined) || toTry(state) || toLook(state))
    )
      return "unfinished";
    if (tries.includes("timeout")) return "timeout";
    if (tries.includes("broken")) return "broken";
    const undecided = state.tests.some((test, index) => {
      const look = looks.get(test);
      if (!look) return false;
      const came = look.seen.has(state.id);
      if (look.exit !== 0) return came || index < NEAREST;
      return (
        tries.length === 0 &&
        (look.seen.has(`${state.id} loaded`) ||
          (index < NEAREST && look.junit.includes("<skipped")))
      );
    });
    if (undecided) return "unusable";
    return tries.length > 0 ? "untested" : "unreached";
  });
}

/** A machine GitHub lends for one job and throws away after it. */
const onHostedRunner = () =>
  process.env.GITHUB_ACTIONS === "true" &&
  process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
  process.platform === "linux";

function git(...args: string[]): string {
  const { exitCode, stdout, stderr } = Bun.spawnSync(["git", ...args], {
    cwd: root,
  });
  if (exitCode !== 0) throw new Error(`git ${args[0]}: ${stderr}`);
  return stdout.toString();
}

/** The conditions HEAD has and `base` does not. */
function guardsSince(base: string): Guard[] {
  const before: Guard[] = [];
  const after: Guard[] = [];
  const names = git("diff", "--name-status", "--no-renames", base, "HEAD");
  for (const line of names.split("\n")) {
    const [status, path = ""] = line.split("\t");
    if (!isTarget(path)) continue;
    if (status !== "A")
      before.push(...findGuards(path, git("show", `${base}:${path}`)));
    if (status !== "D")
      after.push(...findGuards(path, git("show", `HEAD:${path}`)));
  }
  return changedGuards(before, after);
}

function plan(base: string) {
  const guards = guardsSince(base);
  const shards = Math.min(MAX_SHARDS, Math.ceil(guards.length / PER_SHARD));
  const matrix = Array.from(
    { length: shards },
    (_, index) => `${index + 1}/${shards}`,
  );
  for (const { file, line } of guards) console.log(`${file}:${line}`);
  const outputs = `count=${guards.length}\nmatrix=${JSON.stringify(matrix)}\n`;
  console.log(outputs);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, outputs);
}

const runTest: RunTest = async (test, { off, only, limit = FILE_MS } = {}) => {
  const name = join(process.env.RUNNER_TEMP ?? "", crypto.randomUUID());
  const started = Date.now();
  const child = Bun.spawn(
    [
      "bun",
      "test",
      `./${test}`,
      `--timeout=${TEST_MS}`,
      "--preload=./.github/scripts/guard-marks.ts",
      ...(off ? ["--bail"] : []),
      ...(only
        ? [
            `--test-name-pattern=^(${only.map((name) => name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|")})$`,
          ]
        : []),
      "--reporter=junit",
      `--reporter-outfile=${name}.xml`,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        GUARD_SEEN: `${name}.seen`,
        ...(off ? { GUARD_OFF: off.join() } : {}),
      },
      stdin: "ignore",
      // Nothing a test prints reaches this public log.
      stdout: "ignore",
      stderr: Bun.file(`${name}.err`),
      timeout: limit,
      killSignal: "SIGKILL",
    },
  );
  await child.exited;
  const [junit = "", output = "", seen = ""] = ["xml", "err", "seen"].map(
    (kind) => {
      const path = `${name}.${kind}`;
      if (!existsSync(path)) return "";
      const text = readFileSync(path, "utf8");
      rmSync(path);
      return text;
    },
  );
  return {
    exit: child.signalCode ? undefined : (child.exitCode ?? undefined),
    junit,
    output,
    ...readSeen(seen, junit),
    ms: Date.now() - started,
  };
};

async function run(base: string, shard: string, out: string) {
  const started = Date.now();
  const [index = 1, of = 1] = shard.split("/").map(Number);
  const all = guardsSince(base);
  // Neighbours stay together: the same tests come to them.
  const size = Math.ceil(all.length / of);
  const guards = all.slice((index - 1) * size, index * size);
  const ids = new Map(guards.map((guard, at) => [guard, String(at + 1)]));
  const files = [...new Set(guards.map(({ file }) => file))];
  const near = testsByDistance(suiteFiles(root), files, moduleReader(root));
  const changed = new Set(git("diff", "--name-only", base, "HEAD").split("\n"));
  const texts = new Map(
    [...new Set([...near.values()].flat().map(({ test }) => test))].map(
      (test) => [test, readFileSync(join(root, test), "utf8")],
    ),
  );

  const broken = new Set<string>();
  for (const file of files) {
    const text = switched(
      readFileSync(join(root, file), "utf8"),
      guards.filter((guard) => guard.file === file),
      (guard) => ids.get(guard) ?? "",
    );
    try {
      new Bun.Transpiler({
        loader: file.endsWith("x") ? "tsx" : "ts",
      }).transformSync(text);
      writeFileSync(join(root, file), text);
    } catch {
      broken.add(file);
    }
  }

  const tried = guards.filter(({ file }) => !broken.has(file));
  let runs = 0;
  const verdicts = await tryAll(
    tried.map((guard) => {
      // A test this change touched, and one that names the condition's
      // function, come before others as near.
      const place = guard.key.slice(0, guard.key.indexOf(":"));
      const rank = (test: string, distance: number) =>
        distance -
        (changed.has(test) ? 2 : 0) -
        (place.length > 3 && texts.get(test)?.includes(place) ? 2 : 0);
      return {
        id: ids.get(guard) ?? "",
        tests: (near.get(guard.file) ?? [])
          .map(({ test, distance }) => ({ test, at: rank(test, distance) }))
          .sort((a, b) => a.at - b.at)
          .map(({ test }) => test),
      };
    }),
    async (test, how) => {
      const result = await runTest(test, how);
      runs++;
      const { off, only } = how ?? {};
      console.log(
        `${Math.round(result.ms / 1000)}s ${test}: ${only ? `${only.length} tests` : "all"}, ${off ? `without ${off.join(" ")}, ${judge(result, off[0] ?? "")}` : result.exit === 0 ? "as it is" : "not usable"}`,
      );
      return result;
    },
    { ends: started + MINUTES * 60_000, workers: availableParallelism() },
  );
  const found = guards.map(
    (guard): Found => ({
      file: guard.file,
      line: guard.line,
      verdict: verdicts[tried.indexOf(guard)] ?? "tool",
    }),
  );
  writeFileSync(out, JSON.stringify(found));
  console.log(
    `${guards.length} conditions, ${runs} runs, ${Math.round((Date.now() - started) / 1000)}s`,
  );
}

const LABELS: Record<Verdict, string> = {
  caught: "테스트가 지키고 있습니다",
  untested: "이 조건에 테스트가 없습니다",
  unreached: "이 조건을 지나가는 테스트를 찾지 못했습니다",
  timeout: "확인하지 못했습니다: 시간 초과",
  broken: "확인하지 못했습니다: 테스트나 조회를 실행하지 못함",
  unusable: "확인하지 못했습니다: 관련 테스트가 건너뛰었거나 원래 실패함",
  unfinished: "확인하지 못했습니다: 정한 시간 안에 끝내지 못함",
  tool: "확인하지 못했습니다: 검사 도구의 실패",
};

/** How many of each, and the place of each that no test holds. */
export function summary(found: Found[]): string {
  const groups = (Object.keys(LABELS) as Verdict[])
    .map((verdict) => ({
      verdict,
      label: LABELS[verdict],
      places: found.filter((one) => one.verdict === verdict),
    }))
    .filter(({ places }) => places.length > 0);
  const lines =
    groups.length === 0
      ? ["바뀐 보호 조건이 없습니다."]
      : [
          "새로 쓰거나 바꾼 보호 조건마다의 결과입니다. 알려 주기만 하고 병합을 막지 않습니다.",
          "",
          "| 결과 | 수 |",
          "| --- | --- |",
          ...groups.map(
            ({ label, places }) => `| ${label} | ${places.length} |`,
          ),
          ...groups
            .filter(({ verdict }) => verdict !== "caught")
            .flatMap(({ label, places }) => [
              "",
              `### ${label}`,
              "",
              ...places.map(({ file, line }) => `- \`${file}:${line}\``),
            ]),
        ];
  return ["## 보호 조건의 테스트", "", ...lines, ""].join("\n");
}

function report(base: string, dir: string) {
  const results = existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".json"))
        .flatMap((name): Found[] =>
          JSON.parse(readFileSync(join(dir, name), "utf8")),
        )
    : [];
  // What a shard that broke was to try is told as not checked.
  const found = guardsSince(base).map(({ file, line }): Found => {
    const at = results.findIndex(
      (one) => one.file === file && one.line === line,
    );
    return (
      results.splice(at, at < 0 ? 0 : 1)[0] ?? { file, line, verdict: "tool" }
    );
  });
  const text = summary(found);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  for (const { file, line, verdict } of found)
    if (verdict === "untested" || verdict === "unreached")
      console.log(`::notice file=${file},line=${line}::${LABELS[verdict]}`);
}

if (import.meta.main) {
  const [command, base = "", ...rest] = process.argv.slice(2);
  const [first = "", second = ""] = rest;
  if (command === "run" && !onHostedRunner()) {
    console.error(
      "guard-check: conditions are switched off only on a GitHub-hosted runner; nothing was changed",
    );
    process.exit(2);
  }
  if (command === "plan" && base && rest.length === 0) plan(base);
  else if (command === "run" && rest.length === 2)
    await run(base, first, second);
  else if (command === "report" && rest.length === 1) report(base, first);
  else {
    console.error(
      "usage: guard-check.ts plan <base> | run <base> <shard>/<of> <out> | report <base> <dir>",
    );
    process.exit(2);
  }
}
