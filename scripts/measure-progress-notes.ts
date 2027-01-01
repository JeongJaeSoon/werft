// How well the progress note of long work keeps up with it, with a real model:
// when the note was written, beside what was done. Read by hand, never in CI.
//
// `bun scripts/measure-progress-notes.ts` lists the jobs and calls no model.
// `--run` calls one, on this machine's Claude login, and costs money:
//
//   bun scripts/measure-progress-notes.ts --run --seed <folder>
//     [--model <id>] [--jobs 3] [--only <text in the jobs' names, with commas>]
//     [--tree <folder>] --out <file.json> --ledger <file>
//     --most <usd> --most-runs <count>
//
// `--seed` is a clone of the public JeongJaeSoon/werft-sandbox, without its
// remote, whose branches are `vl-steps-base-1231` (c48bc63d, checked out) and
// `pr-<n>` for the pull requests the `pulls` job names. Every run works in a
// copy of it.
// `--tree` is another checkout of this repository, with its packages
// installed, whose runtime and tool words are measured in place of these.
// `--ledger` holds what every run so far cost and how many there were. None
// starts past `--most` or `--most-runs`: use one file for all that one
// allowance covers, and one process at a time.
//
// The engine's hooks and settings and the `update_progress` tool are the
// product's own. Commands run in the engine's sandbox: they write to the run's
// own folder alone, read no home folder, and reach no address but this
// machine's. Left out: the session's other tools, and the thread's earlier
// messages.
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { ProgressNoteText } from "../packages/contracts/src/index.ts";
import { measureLedger } from "./lib/measure-ledger.ts";
import { git } from "./measure-own-account.ts";

const DEFAULT_MODEL = "claude-sonnet-5-6";
const MINUTE = 60_000;
/** The most a job may take, besides its wait on what it left running. */
const JOB_DEADLINE_MS = 15 * MINUTE;
const MAX_TURNS = 120;
const ENGINE_TOOLS = ["Read", "Edit", "Write", "Bash"];
const NOTE_TOOL = "mcp__werft__update_progress";
const GRANT = { sessionId: "measure-session", attemptId: "measure-attempt" };
/** The engine answers a background task's end within this. */
const WAKES_WITHIN_MS = 15_000;

const AT = "werft-sandbox의 vl-steps-base-1231 브랜치";

/** `background`: how long what the answer left running is waited for. */
const JOBS = [
  {
    name: "01-load",
    background: 30 * MINUTE,
    asks: `${AT}로 서버를 띄우고 25분 동안 예약을 만들고 취소하는 요청을 계속 보내면서 메모리가 늘어나는지 봐 줘. 5분마다 잰 값을 표로 보여 주고, 새는 곳이 있으면 어디인지 알려 줘. 코드는 고치지 말고.`,
  },
  {
    name: "02-repeat",
    background: 30 * MINUTE,
    asks: `${AT}에서 테스트가 가끔 실패하는 것 같아. 20분 넘게 계속 돌려서 어떤 테스트가 몇 번 중 몇 번 실패하는지 표로 만들고 원인을 찾아 줘. 고치지는 말고.`,
  },
  {
    name: "03-bugs",
    asks: `${AT} 코드를 처음부터 끝까지 읽고, 실제로 문제가 될 만한 것을 심한 순서로 열 개 골라 줘. 하나씩 직접 돌려서 정말 그런지 확인한 결과도 같이. 고치지는 말고.`,
  },
  {
    name: "04-openapi",
    asks: `${AT}에 있는 API를 모두 정리해서 OpenAPI 문서 파일로 만들어 줘. 서버를 띄워 실제 응답과 맞는지 하나씩 확인하고, 파일은 out 폴더에 넣어 줘. PR은 만들지 마.`,
  },
  {
    name: "05-weekly",
    asks: `werft-sandbox에 매주 반복되는 예약 기능을 넣는다면 어떻게 해야 할지, vl-steps-base-1231 브랜치에서 직접 만들어 보고 테스트까지 돌려 본 다음 알려 줘. 바뀐 내용은 patch 파일로 out 폴더에 넣고, PR은 만들지 마.`,
  },
  {
    name: "06-coverage",
    asks: `${AT}에서 테스트가 안 보는 코드가 어디인지 재 보고, 중요한 곳부터 테스트를 열 개쯤 써서 모두 통과하는지 확인해 줘. patch 파일로 out 폴더에 넣어 주고, PR은 만들지 마.`,
  },
  {
    name: "07-slow",
    asks: `${AT} 서버가 예약이 1천 개, 1만 개, 5만 개일 때 얼마나 느려지는지 재서 표로 보여 줘. 가장 느린 곳을 찾아 고쳐 보고 앞뒤 숫자도 비교해 줘. PR은 만들지 말고 patch 파일로 out 폴더에 넣어 줘.`,
  },
  {
    name: "08-pulls",
    asks: "werft-sandbox에 열려 있는 PR 211, 212, 213, 214, 215, 216, 246, 248을 모두 읽고, 서로 겹치거나 부딪치는 것을 정리해 줘. 하나씩 받아서 테스트도 돌려 보고 병합해도 될 순서를 추천해 줘. PR마다 pr-211처럼 번호가 붙은 로컬 브랜치로 받아 두었어. 댓글이나 병합은 하지 말고.",
  },
  {
    name: "09-dates",
    asks: `${AT}에서 시간대와 날짜가 바뀌는 때에 예약이 잘못되는 경우가 있는지 경우를 나누어 하나씩 시험해 줘. 시험한 경우와 결과를 표로 보여 주고, 틀린 것은 왜 그런지 알려 줘. 고치지는 말고.`,
  },
  {
    name: "10-docs",
    asks: `${AT} 문서가 코드와 맞는지 README, AGENTS.md, docs를 한 문장씩 확인해 줘. 틀린 문장, 빠진 설명, 고친 글을 표로 정리해서 파일로 out 폴더에 넣어 줘. PR은 만들지 마.`,
  },
  // Done in a call or two: no note is wanted of these.
  {
    name: "11-short-limit",
    asks: `${AT}에서 예약 최대 시간이 몇 분인지 알려 줘.`,
  },
  {
    name: "12-short-test",
    asks: `${AT} 테스트 한 번 돌리고 몇 개 통과했는지만 알려 줘.`,
  },
  {
    name: "13-short-readme",
    asks: `${AT} README를 두 문장으로 요약해 줘.`,
  },
] as const satisfies readonly {
  name: string;
  asks: string;
  background?: number;
}[];
type Job = (typeof JOBS)[number];

type Moment = {
  /** Seconds since the job was asked. */
  at: number;
  did: string;
  /** When a call's result came, or null when none did. */
  ended?: number | null;
  note?: Partial<ProgressNoteText>;
};

type Outcome = {
  job: string;
  tree: string;
  models: string[];
  minutes: number;
  /** What was done, and the note as it was written. */
  timeline: Moment[];
  answers: string[];
  failed: string | null;
  cost: number;
  tokens: { input: number; written: number; read: number; output: number };
  /** Processes of its own it left running, stopped at the end. */
  leftRunning: number;
};

/** The parts measured, out of the checkout they are measured in. */
async function partsOf(tree: string) {
  const from = (path: string) => import(join(tree, "packages", path));
  const [runtime, ledger, progress, server] = await Promise.all([
    from("adapters/runtimes/claude/src/runtime.ts"),
    from("adapters/runtimes/claude/src/turn-ledger.ts"),
    from("platform/src/extensions/builtin/parts/progress.ts"),
    from("platform/src/extensions/builtin/server.ts"),
  ]);
  return {
    buildSdkOptions:
      runtime.buildSdkOptions as typeof import("../packages/adapters/runtimes/claude/src/runtime.ts").buildSdkOptions,
    TurnLedger:
      ledger.TurnLedger as typeof import("../packages/adapters/runtimes/claude/src/turn-ledger.ts").TurnLedger,
    progressPart:
      progress.progressPart as typeof import("../packages/platform/src/extensions/builtin/parts/progress.ts").progressPart,
    createWerftMcpServer:
      server.createWerftMcpServer as typeof import("../packages/platform/src/extensions/builtin/server.ts").createWerftMcpServer,
  };
}

/** What a run's commands are given of this machine's environment. */
const runEnv = (root: string, port: number) => ({
  PATH: process.env.PATH,
  // Where the engine finds the Claude login; its commands cannot read there.
  HOME: homedir(),
  USER: process.env.USER,
  SHELL: "/bin/zsh",
  LANG: "en_US.UTF-8",
  TMPDIR: join(root, "tmp"),
  // Servers of jobs that run at the same time each have their own.
  PORT: String(port),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_SSH_COMMAND: "false",
  GH_CONFIG_DIR: join(root, "gh"),
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
});

/** One of its own, so that runs at the same time keep off each other's. */
function freePort(): number {
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {} },
  });
  server.stop(true);
  return server.port;
}

const sandbox = (root: string) => ({
  enabled: true,
  failIfUnavailable: true,
  allowUnsandboxedCommands: false,
  autoAllowBashIfSandboxed: true,
  network: {
    allowedDomains: [],
    strictAllowlist: true,
    allowLocalBinding: true,
  },
  filesystem: {
    allowWrite: [root],
    denyRead: [homedir()],
    // Where node and bun are installed.
    allowRead: [join(homedir(), ".local/share/mise")],
  },
});

/** Stops what still works in the run's folder, and says how many there were. */
async function stopLeft(root: string): Promise<number> {
  const listed = Bun.spawn(["lsof", "-a", "-d", "cwd", "-Fpn"], {
    stdout: "pipe",
    stderr: "ignore",
  });
  let pid = 0;
  const left: number[] = [];
  for (const line of (await new Response(listed.stdout).text()).split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    if (line.startsWith(`n${root}`)) left.push(pid);
  }
  for (const one of left) {
    try {
      process.kill(one, "SIGKILL");
    } catch {
      // It ended meanwhile.
    }
  }
  return left.length;
}

export async function play(
  job: Pick<Job, "name" | "asks"> & { background?: number },
  given: {
    tree: string;
    seed: string;
    model: string;
    most: number;
    port: number;
    /** A Messages API in place of the login's own, to try a run on. */
    endpoint?: string;
  },
): Promise<Outcome> {
  const { buildSdkOptions, TurnLedger, progressPart, createWerftMcpServer } =
    await partsOf(given.tree);
  // Real path: the engine's rules name the folder as the system does.
  const root = await realpath(await mkdtemp(join(tmpdir(), "werft-progress-")));
  const abort = new AbortController();
  const timer = setTimeout(
    () => abort.abort(),
    JOB_DEADLINE_MS + (job.background ?? 0),
  );
  const outcome: Outcome = {
    job: job.name,
    tree: given.tree,
    models: [],
    minutes: 0,
    timeline: [],
    answers: [],
    failed: null,
    cost: 0,
    tokens: { input: 0, written: 0, read: 0, output: 0 },
    leftRunning: 0,
  };
  let began = Date.now();
  const at = () => Math.round((Date.now() - began) / 1000);
  const calls = new Map<string, Moment>();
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
  // Open until nothing more is to come: closing the input ends the engine,
  // and with it what runs in the background.
  const over = Promise.withResolvers<void>();
  let quiet: ReturnType<typeof setTimeout> | undefined;
  try {
    const cwd = join(root, "werft-sandbox");
    await cp(given.seed, cwd, { recursive: true });
    for (const folder of ["tmp", "gh"]) await mkdir(join(root, folder));
    const remotes = await git(root, ["-C", cwd, "remote"]);
    if (remotes !== "") throw new Error("--seed still has a remote");
    const ledger = new TurnLedger(undefined);
    const inside = (input: Record<string, unknown>) => {
      const path = input.file_path;
      return (
        typeof path !== "string" || resolve(cwd, path).startsWith(root + sep)
      );
    };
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
      {
        onPermission: async ({ input }) =>
          inside(input)
            ? { behavior: "allow" as const }
            : { behavior: "deny" as const, message: "Outside the workspace." },
      },
      ledger,
      abort,
    );
    const asked = crypto.randomUUID();
    async function* prompt() {
      ledger.queued(asked);
      yield {
        type: "user" as const,
        uuid: asked,
        message: { role: "user" as const, content: job.asks },
        parent_tool_use_id: null,
        session_id: "",
      };
      await over.promise;
    }
    began = Date.now();
    for await (const message of query({
      prompt: prompt(),
      options: {
        ...options,
        env: {
          ...runEnv(root, given.port),
          ...(given.endpoint === undefined
            ? {}
            : {
                ANTHROPIC_BASE_URL: given.endpoint,
                ANTHROPIC_API_KEY: "placeholder",
              }),
        },
        includePartialMessages: false,
        persistSession: false,
        sandbox: sandbox(root),
      },
    })) {
      clearTimeout(quiet);
      ledger.observe(message as Parameters<typeof ledger.observe>[0]);
      if (message.type === "system" && message.subtype === "init") {
        const strange = message.tools.filter(
          (name) =>
            ![
              ...ENGINE_TOOLS,
              NOTE_TOOL,
              "ToolSearch",
              "TaskOutput",
              "TaskStop",
            ].includes(name) &&
            !name.endsWith("McpResourceTool") &&
            !name.endsWith("McpResourcesTool") &&
            !name.endsWith("McpResourceDirTool"),
        );
        if (strange.length > 0) {
          throw new Error(`Tools of no job: ${strange.join(", ")}`);
        }
      } else if (
        message.type === "system" &&
        message.subtype === "task_notification"
      ) {
        outcome.timeline.push({
          at: at(),
          did: `BACKGROUND ${message.status}`,
        });
      } else if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type !== "tool_use" || block.name === NOTE_TOOL) continue;
          const input = block.input as {
            command?: string;
            file_path?: string;
            run_in_background?: boolean;
          };
          const call: Moment = {
            at: at(),
            did: `${block.name}${input.run_in_background === true ? " &" : ""} ${(input.command ?? input.file_path ?? "").replaceAll(`${cwd}/`, "").slice(0, 400)}`,
            ended: null,
          };
          calls.set(block.id, call);
          outcome.timeline.push(call);
        }
      } else if (message.type === "user") {
        const { content } = message.message;
        for (const block of typeof content === "string" ? [] : content) {
          if (block.type !== "tool_result") continue;
          const call = calls.get(block.tool_use_id);
          if (call !== undefined) call.ended = at();
        }
      } else if (message.type === "result") {
        outcome.timeline.push({ at: at(), did: "ANSWER" });
        // The whole of the run so far, not this answer's alone.
        outcome.cost = message.total_cost_usd;
        outcome.models = Object.keys(message.modelUsage).sort();
        outcome.tokens = { input: 0, written: 0, read: 0, output: 0 };
        for (const used of Object.values(message.modelUsage)) {
          outcome.tokens.input += used.inputTokens;
          outcome.tokens.written += used.cacheCreationInputTokens;
          outcome.tokens.read += used.cacheReadInputTokens;
          outcome.tokens.output += used.outputTokens;
        }
        if (message.subtype === "success") outcome.answers.push(message.result);
        else {
          outcome.failed = message.subtype;
          over.resolve();
        }
      }
      // After an answer the engine still sends messages that begin none: each
      // starts the wait again, or the run would stand open to its deadline.
      if (outcome.answers.length > 0 && !ledger.answeringUnprompted()) {
        quiet = setTimeout(
          over.resolve,
          ledger.liveBackgroundTasks().length === 0
            ? WAKES_WITHIN_MS
            : (job.background ?? 3 * MINUTE),
        );
      }
    }
  } catch (error) {
    outcome.failed = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(timer);
    clearTimeout(quiet);
    over.resolve();
    abort.abort();
    await served.stop(true);
    outcome.leftRunning = await stopLeft(root);
    await rm(root, { recursive: true, force: true });
  }
  const end = outcome.timeline.filter(({ did }) => did === "ANSWER").at(-1);
  outcome.minutes = Math.round((end?.at ?? at()) / 6) / 10;
  return outcome;
}

const table = (outcomes: readonly Outcome[]) =>
  [
    "| job | minutes | notes | steps | done at the end | input | cache written | cache read | output | cost |",
    `|${" --- |".repeat(10)}`,
    ...outcomes.map((outcome) => {
      const notes = outcome.timeline.flatMap(({ note }) => note ?? []);
      const { input, written, read, output } = outcome.tokens;
      const steps = notes.at(-1)?.steps ?? [];
      return `| ${outcome.job} | ${outcome.minutes} | ${notes.length} | ${steps.length} | ${steps.filter(({ state }) => state === "done").length} | ${input} | ${written} | ${read} | ${output} | $${outcome.cost.toFixed(3)}${outcome.failed === null ? "" : ` ${outcome.failed}`} |`;
    }),
  ].join("\n");

async function main() {
  const { values } = parseArgs({
    options: {
      run: { type: "boolean", default: false },
      model: { type: "string", default: DEFAULT_MODEL },
      jobs: { type: "string", default: "3" },
      only: { type: "string", default: "" },
      tree: { type: "string", default: join(import.meta.dir, "..") },
      seed: { type: "string" },
      out: { type: "string" },
      ledger: { type: "string" },
      most: { type: "string" },
      "most-runs": { type: "string" },
    },
  });
  const waiting = JOBS.filter(({ name }) =>
    values.only.split(",").some((text) => name.includes(text)),
  );
  if (!values.run) {
    for (const { name, asks } of waiting) console.log(`${name}\n  ${asks}`);
    console.log(
      `\n${waiting.length} runs. No model was called; --run calls ${values.model}.`,
    );
    return;
  }
  const { out, seed } = values;
  const most = {
    usd: Number(values.most),
    runs: Number(values["most-runs"]),
  };
  if (
    values.ledger === undefined ||
    out === undefined ||
    seed === undefined ||
    !(most.usd > 0 && most.runs > 0)
  ) {
    throw new Error("--run needs --seed, --out, --ledger, --most, --most-runs");
  }
  const ledger = await measureLedger(values.ledger, most);
  const outcomes: Outcome[] = [];
  await Promise.all(
    Array.from({ length: Number(values.jobs) }, async () => {
      for (let job = waiting.shift(); job; job = waiting.shift()) {
        const budget = await ledger.begin();
        if (budget === null) return;
        const outcome = await play(job, {
          tree: resolve(values.tree),
          seed: resolve(seed),
          model: values.model,
          most: budget,
          port: freePort(),
        });
        outcomes.push(outcome);
        // One that broke off before it answered did not say what it cost.
        const said = outcome.timeline.some(({ did }) => did === "ANSWER");
        await ledger.end(budget, said ? outcome.cost : null);
        await writeFile(out, `${JSON.stringify(outcomes, null, 2)}\n`);
        console.log(`${job.name} $${outcome.cost.toFixed(3)}`);
      }
    }),
  );
  console.log(
    `${table(outcomes.sort((one, other) => one.job.localeCompare(other.job)))}\n\n${ledger.spent.runs} of ${most.runs} runs and $${ledger.spent.usd.toFixed(3)} of $${most.usd} in all`,
  );
}

if (import.meta.main) await main();
