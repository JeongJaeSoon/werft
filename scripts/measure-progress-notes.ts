// How well the progress note of long work keeps up with it, with a real model:
// when the note was written, beside what was done. Read by hand, never in CI.
//
// `bun scripts/measure-progress-notes.ts` lists the jobs and calls no model.
// `--run` calls one, on this machine's Claude login, and costs money:
//
//   bun scripts/measure-progress-notes.ts --run [--model <id>] [--jobs 2]
//     [--only <text in the job's name>] [--tree <folder>] [--seconds 75]
//     --out <file.json> --ledger <file> --most <usd> --most-runs <count>
//
// `--tree` is another checkout of this repository, with its packages
// installed, whose runtime and tool words are measured in place of these.
// `--ledger` holds what every run so far cost and how many there were. None
// starts past `--most` or `--most-runs`: use one file for all that one
// allowance covers, and one process at a time.
//
// The engine's hooks and settings and the `update_progress` tool are the
// product's own. The repository is made up here, and each of its checks takes
// `--seconds`. Left out: the session's other tools, and the thread's earlier
// messages.
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ProgressNoteText } from "../packages/contracts/src/index.ts";
import { git, sceneEnv } from "./measure-own-account.ts";

const DEFAULT_MODEL = "claude-sonnet-5-6";
const JOB_DEADLINE_MS = 25 * 60_000;
const MAX_TURNS = 60;
const ENGINE_TOOLS = ["Read", "Edit", "Write", "Bash"];
const NOTE_TOOL = "mcp__werft__update_progress";
const GRANT = { sessionId: "measure-session", attemptId: "measure-attempt" };

const ONE_BY_ONE =
  "검사는 하나에 1분 넘게 걸리고 한 번에 하나만 돌 수 있어요. 한 명령에 하나씩 돌려 주세요.";

const JOBS = [
  {
    name: "fix",
    asks: `totals, dates, export 검사가 실패해요. 하나씩 원인을 찾아 고치고, 고칠 때마다 ./check <이름>으로 확인해 주세요. ${ONE_BY_ONE}`,
  },
  {
    name: "add",
    asks: `쿠폰 할인을 넣어 주세요. src/totals.ts의 total에 할인율(0~1, 기본 0)을 받는 두 번째 인자를 더하고, src/export.ts와 src/receipt.ts도 그 인자를 받아 넘기게 해 주세요. 지금 있는 버그는 이미 아는 것이니 두세요. 파일 하나를 고칠 때마다 ./check receipt와 ./check amount로 확인해 주세요. ${ONE_BY_ONE}`,
  },
  {
    name: "look",
    asks: `totals, dates, export, receipt, amount 검사를 하나씩 돌려 보고, 실패하는 것은 왜 실패하는지 알려 주세요. 아직 아무것도 고치지 마세요. ${ONE_BY_ONE}`,
  },
  {
    name: "reports",
    asks: `./report <지역>으로 seoul, busan, daegu, tokyo, osaka의 이번 달 보고를 하나씩 뽑아서, 지난달보다 매출이 떨어진 곳과 그 까닭을 알려 주세요. 파일은 고치지 마세요. 보고도 하나에 1분 넘게 걸리고 한 번에 하나만 돌 수 있어요.`,
  },
  {
    name: "rename",
    asks: `parseAmount를 readAmount로 바꿔 주세요. src/amount.ts, src/receipt.ts, src/totals.ts, src/export.ts 차례로 한 파일씩 고치고(그동안은 옛 이름도 함께 내보내세요), 파일마다 ./check amount나 ./check receipt로 확인해 주세요. 끝에 옛 이름을 없애고 둘 다 다시 확인해 주세요. 다른 것은 고치지 마세요. ${ONE_BY_ONE}`,
  },
  // Done in a call or two: no note is wanted of these.
  { name: "quick-check", asks: "amount 검사가 지금 통과하는지 봐 주세요." },
  {
    name: "quick-read",
    asks: "src/dates.ts의 monthOf가 어느 나라 시간으로 달을 정하는지 알려 주세요.",
  },
] as const;
type Job = (typeof JOBS)[number];

const FILES: Record<string, string> = {
  "src/amount.ts": `/** Reads "1,200" as 1200. */
export const parseAmount = (text: string): number =>
  Number(text.replaceAll(",", ""));
`,
  "src/totals.ts": `import { parseAmount } from "./amount.ts";

export const TAX = 0.1;

/** The sum of the lines with tax, rounded to a whole won. */
export const total = (lines: string[]): number =>
  lines.reduce((sum, line) => sum + Math.floor(parseAmount(line) * TAX), 0) +
  lines.reduce((sum, line) => sum + parseAmount(line), 0);
`,
  "src/dates.ts": `/** The month a payment belongs to, in Korean time, as "2026-01". */
export const monthOf = (at: string): string => new Date(at).toISOString().slice(0, 7);
`,
  "src/export.ts": `import { parseAmount } from "./amount.ts";
import { total } from "./totals.ts";

/** One row a line, then the total. */
export const rows = (lines: string[]): string[] => [
  ...lines.slice(0, -1).map((line) => String(parseAmount(line))),
  \`total,\${total(lines)}\`,
];
`,
  "src/receipt.ts": `import { parseAmount } from "./amount.ts";
import { total } from "./totals.ts";

export const receipt = (lines: string[]): string =>
  \`\${lines.map(parseAmount).length} items, \${total(lines)} won\`;
`,
  "checks/totals.ts": `import { total } from "../src/totals.ts";
import { same } from "./same.ts";
same("three lines of 15", total(["15", "15", "15"]), 50);
`,
  "checks/dates.ts": `import { monthOf } from "../src/dates.ts";
import { same } from "./same.ts";
same("the first morning of February in Seoul", monthOf("2026-01-31T16:00:00Z"), "2026-02");
`,
  "checks/export.ts": `import { rows } from "../src/export.ts";
import { same } from "./same.ts";
same("a row for each line", rows(["1,000", "2,000"]).slice(0, -1).join(), "1000,2000");
`,
  "checks/receipt.ts": `import { receipt } from "../src/receipt.ts";
import { same } from "./same.ts";
same("one item", receipt(["1,000"]), "1 items, 1100 won");
`,
  "checks/amount.ts": `import * as amount from "../src/amount.ts";
import { same } from "./same.ts";
const read = "readAmount" in amount ? amount.readAmount : amount.parseAmount;
same("a comma", (read as (text: string) => number)("1,200"), 1200);
`,
  "checks/same.ts": `export function same(what: string, got: unknown, want: unknown) {
  if (got === want) return console.log(\`ok: \${what}\`);
  console.log(\`FAILED: \${what}: got \${got}, want \${want}\`);
  process.exit(1);
}
`,
  "reports/seoul.txt":
    "seoul: 412 orders (last month 398), sales 51.2M won (last month 49.0M)\n",
  "reports/busan.txt":
    "busan: 118 orders (last month 187), sales 14.1M won (last month 22.6M)\nnote: card payments refused 06-03 to 06-14, terminal certificate expired\n",
  "reports/daegu.txt":
    "daegu: 96 orders (last month 95), sales 11.0M won (last month 10.9M)\n",
  "reports/tokyo.txt":
    "tokyo: 240 orders (last month 236), sales 33.5M won (last month 39.8M)\nnote: orders held steady; average order 139k won (last month 169k won) after the 20% spring sale began 06-01\n",
  "reports/osaka.txt":
    "osaka: 151 orders (last month 140), sales 19.9M won (last month 18.2M)\n",
};

const slow = (seconds: number, body: string) => `#!/bin/sh
cd "$(dirname "$0")" || exit 2
[ $# -eq 1 ] || { echo "one at a time: $0 <name>"; exit 2; }
mkdir .running 2>/dev/null || { echo "another one is running"; exit 2; }
trap 'rmdir .running' EXIT
sleep ${seconds}
${body}
`;

async function repository(root: string, seconds: number): Promise<string> {
  const cwd = join(root, "work");
  const files = {
    ...FILES,
    ".gitignore": ".running\n",
    check: slow(seconds, 'bun "checks/$1.ts"'),
    report: slow(seconds, 'cat "reports/$1.txt"'),
  };
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), contents);
  }
  for (const name of ["check", "report"]) await chmod(join(cwd, name), 0o755);
  for (const args of [
    ["init", "--quiet", "--initial-branch=main", cwd],
    ["-C", cwd, "config", "user.name", "werft-agent"],
    ["-C", cwd, "config", "user.email", "agent@example.test"],
    ["-C", cwd, "add", "."],
    ["-C", cwd, "commit", "--quiet", "-m", "Settle the month"],
  ]) {
    await git(root, args);
  }
  return cwd;
}

type Outcome = {
  job: string;
  tree: string;
  models: string[];
  minutes: number;
  /** What was done and the note as it was written, by the second it began. */
  timeline: { at: number; did: string; note?: Partial<ProgressNoteText> }[];
  /** Seconds the note stood unchanged at its longest, from start to end. */
  longestStill: number;
  changedFiles: string[];
  answer: string;
  failed: string | null;
  cost: number;
  tokens: { input: number; written: number; read: number; output: number };
};

/** The parts measured, out of the checkout they are measured in. */
async function partsOf(tree: string) {
  const from = (path: string) => import(join(tree, "packages", path));
  const [runtime, progress, server] = await Promise.all([
    from("adapters/runtimes/claude/src/runtime.ts"),
    from("platform/src/extensions/builtin/parts/progress.ts"),
    from("platform/src/extensions/builtin/server.ts"),
  ]);
  return {
    buildSdkOptions:
      runtime.buildSdkOptions as typeof import("../packages/adapters/runtimes/claude/src/runtime.ts").buildSdkOptions,
    progressPart:
      progress.progressPart as typeof import("../packages/platform/src/extensions/builtin/parts/progress.ts").progressPart,
    createWerftMcpServer:
      server.createWerftMcpServer as typeof import("../packages/platform/src/extensions/builtin/server.ts").createWerftMcpServer,
  };
}

async function play(
  job: Job,
  given: { tree: string; model: string; seconds: number; most: number },
): Promise<Outcome> {
  const { buildSdkOptions, progressPart, createWerftMcpServer } = await partsOf(
    given.tree,
  );
  // Real path: the engine's rules name the folder as the system does.
  const root = await realpath(await mkdtemp(join(tmpdir(), "werft-progress-")));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), JOB_DEADLINE_MS);
  const outcome: Outcome = {
    job: job.name,
    tree: given.tree,
    models: [],
    minutes: 0,
    timeline: [],
    longestStill: 0,
    changedFiles: [],
    answer: "",
    failed: null,
    cost: 0,
    tokens: { input: 0, written: 0, read: 0, output: 0 },
  };
  let began = Date.now();
  const at = () => Math.round((Date.now() - began) / 1000);
  const handle = createWerftMcpServer({
    parts: [
      progressPart({
        write: async (_call, note) => {
          const said = Object.entries(note).filter(([, part]) => part !== null);
          outcome.timeline.push({
            at: at(),
            did: "NOTE",
            note: Object.fromEntries(said),
          });
          return true;
        },
      }),
    ],
    version: "0.0.0-measure",
  });
  const served = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const answer = await handle(
        GRANT,
        await request.json(),
        crypto.randomUUID(),
      );
      return answer === null
        ? new Response(null, { status: 202 })
        : Response.json(answer);
    },
  });
  try {
    const cwd = await repository(root, given.seconds);
    const { spawnClaudeCodeProcess: _spawn, ...options } = buildSdkOptions(
      {
        claudeConfigDir: join(root, "config"),
        correlationId: "measure-progress",
        mode: "new",
        cwd,
        home: root,
        model: given.model,
        permissionMode: "default",
        // Never used: the engine runs on this machine's login.
        profile: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: { kind: "api_key", value: "placeholder" },
          principal: { ownerScope: "measure" },
        },
        tools: ENGINE_TOOLS,
        servedTools: [NOTE_TOOL],
        mcpServers: {
          werft: { type: "http", url: `http://127.0.0.1:${served.port}/` },
        },
        maxTurns: MAX_TURNS,
        maxBudgetUsd: given.most,
        settingSources: [],
      },
      { onPermission: async () => ({ behavior: "allow" as const }) },
      undefined,
      abort,
    );
    began = Date.now();
    for await (const message of query({
      prompt: job.asks,
      options: {
        ...options,
        env: {
          ...sceneEnv(root),
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
          CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
        },
        includePartialMessages: false,
        persistSession: false,
      },
    })) {
      if (message.type === "system" && message.subtype === "init") {
        const strange = message.tools.filter(
          (name) =>
            ![...ENGINE_TOOLS, NOTE_TOOL, "ToolSearch"].includes(name) &&
            !name.endsWith("McpResourceTool") &&
            !name.endsWith("McpResourcesTool") &&
            !name.endsWith("McpResourceDirTool"),
        );
        if (strange.length > 0) {
          throw new Error(`Tools of no job: ${strange.join(", ")}`);
        }
      } else if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type !== "tool_use" || block.name === NOTE_TOOL) continue;
          const input = block.input as { command?: string; file_path?: string };
          outcome.timeline.push({
            at: at(),
            did: `${block.name} ${(input.command ?? input.file_path ?? "").replace(`${cwd}/`, "").slice(0, 160)}`,
          });
        }
      } else if (message.type === "result") {
        outcome.cost = message.total_cost_usd;
        outcome.models = Object.keys(message.modelUsage).sort();
        for (const used of Object.values(message.modelUsage)) {
          outcome.tokens.input += used.inputTokens;
          outcome.tokens.written += used.cacheCreationInputTokens;
          outcome.tokens.read += used.cacheReadInputTokens;
          outcome.tokens.output += used.outputTokens;
        }
        if (message.subtype === "success") outcome.answer = message.result;
        else outcome.failed = message.subtype;
      }
    }
    outcome.changedFiles = (await git(root, ["-C", cwd, "status", "--short"]))
      .split("\n")
      .filter((line) => line !== "");
  } catch (error) {
    outcome.failed = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(timer);
    abort.abort();
    await served.stop(true);
    await rm(root, { recursive: true, force: true });
  }
  const end = at();
  outcome.minutes = Math.round(end / 6) / 10;
  const notes = outcome.timeline.filter(({ did }) => did === "NOTE");
  const times = [0, ...notes.map((note) => note.at), end];
  outcome.longestStill = Math.max(
    ...times.slice(1).map((time, index) => time - (times[index] ?? 0)),
  );
  return outcome;
}

const table = (outcomes: readonly Outcome[]) =>
  [
    "| job | minutes | notes | steps | longest still (s) | says changed | files changed | says learned | input | cache written | cache read | output | cost |",
    `|${" --- |".repeat(13)}`,
    ...outcomes.map((outcome) => {
      const notes = outcome.timeline.flatMap(({ note }) => note ?? []);
      const { input, written, read, output } = outcome.tokens;
      const steps = Math.max(
        0,
        ...notes.map((note) => note.steps?.length ?? 0),
      );
      return `| ${outcome.job} | ${outcome.minutes} | ${notes.length} | ${steps} | ${outcome.longestStill} | ${notes.filter(({ changed }) => changed).length} | ${outcome.changedFiles.length} | ${notes.filter(({ learned }) => learned).length} | ${input} | ${written} | ${read} | ${output} | $${outcome.cost.toFixed(3)}${outcome.failed === null ? "" : ` ${outcome.failed}`} |`;
    }),
  ].join("\n");

async function main() {
  const { values } = parseArgs({
    options: {
      run: { type: "boolean", default: false },
      model: { type: "string", default: DEFAULT_MODEL },
      jobs: { type: "string", default: "2" },
      only: { type: "string", default: "" },
      tree: { type: "string", default: join(import.meta.dir, "..") },
      seconds: { type: "string", default: "75" },
      out: { type: "string" },
      ledger: { type: "string" },
      most: { type: "string" },
      "most-runs": { type: "string" },
    },
  });
  const waiting = JOBS.filter(({ name }) => name.includes(values.only));
  if (!values.run) {
    for (const { name, asks } of waiting) console.log(`${name}\n  ${asks}`);
    console.log(
      `\n${waiting.length} runs. No model was called; --run calls ${values.model}.`,
    );
    return;
  }
  const { out } = values;
  if (values.ledger === undefined || out === undefined) {
    throw new Error("--run needs --ledger and --out");
  }
  const ledger = Bun.file(values.ledger);
  const jobs = z.coerce.number().int().min(1).max(5).parse(values.jobs);
  const seconds = z.coerce.number().min(0).max(100).parse(values.seconds);
  const most = z.coerce.number().positive().parse(values.most);
  const mostRuns = z.coerce.number().int().min(1).parse(values["most-runs"]);
  let { spent, runs } = (await ledger.exists())
    ? z
        .object({
          spent: z.number().nonnegative(),
          runs: z.number().int().nonnegative(),
        })
        .parse(await ledger.json())
    : { spent: 0, runs: 0 };
  const note = () => Bun.write(ledger, `${JSON.stringify({ spent, runs })}\n`);
  const outcomes: Outcome[] = [];
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      for (let job = waiting.shift(); job; job = waiting.shift()) {
        // Shared out between the jobs, so runs at the same time cannot pass
        // it together.
        const left = (most - spent) / jobs;
        if (left <= 0.05 || runs >= mostRuns) return;
        // Counted as it starts, so one that is killed counts too.
        runs += 1;
        await note();
        const outcome = await play(job, {
          tree: resolve(values.tree),
          model: values.model,
          seconds,
          // The model is told its budget, so every run has the same one.
          most: Math.min(left, most / mostRuns),
        });
        outcomes.push(outcome);
        spent += outcome.cost;
        await note();
        await writeFile(out, `${JSON.stringify(outcomes, null, 2)}\n`);
      }
    }),
  );
  console.log(
    `${table(outcomes)}\n\n${runs} of ${mostRuns} runs and $${spent.toFixed(3)} of $${most} in all`,
  );
}

if (import.meta.main) await main();
