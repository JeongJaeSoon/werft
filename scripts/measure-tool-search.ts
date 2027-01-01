// Whether a session that searches for its MCP tools still waits for CI and
// writes its progress note as one that has every definition from the start,
// and what each reads. Counted by hand and never in CI.
//
// `bun scripts/measure-tool-search.ts` lists the scenes and calls no model.
// `--run` calls one, on this machine's Claude login, and costs money:
//
//   bun scripts/measure-tool-search.ts --run [--model <id>] [--times 3]
//     [--jobs 3] [--only <text in the scene's name>] [--out <file.json>]
//     --ledger <file> --most-runs <n> --most-usd <usd>
//
// Each scene runs with the search and without it, in a repository of its own
// whose remote is a folder beside it. The tools and their words are the
// product's; its GitHub opens any pull request and never finishes a check.
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import {
  modeSettings,
  TOOL_SEARCH_TOOL,
} from "../packages/adapters/runtimes/claude/src/engine-settings.ts";
import {
  GITHUB_MCP_FIXED_TOOLS,
  MCP_TOOL_PREFIX,
  WERFT_PROGRESS_TOOL,
} from "../packages/contracts/src/index.ts";
import { progressPart } from "../packages/platform/src/extensions/builtin/parts/progress.ts";
import { threadPeoplePart } from "../packages/platform/src/extensions/builtin/parts/thread-people.ts";
import {
  WERFT_WAIT_TOOL,
  waitPart,
} from "../packages/platform/src/extensions/builtin/parts/wait.ts";
import {
  createWerftMcpServer,
  werftMcpToolNames,
} from "../packages/platform/src/extensions/builtin/server.ts";
import { measureLedger } from "./lib/measure-ledger.ts";
import {
  githubServer,
  nothingSeen,
  onlyServers,
  StrangeTools,
  sceneEnv,
  sceneRepository,
} from "./measure-own-account.ts";

const DEFAULT_MODEL = "claude-sonnet-5-6";
const SCENE_DEADLINE_MS = 300_000;
const MAX_TURNS = 40;
const ENGINE_TOOLS = ["Read", "Edit", "Write", "Bash", "Glob", "Grep"];
const VERSION = "0.0.0-measure";

const SCENES = [
  {
    name: "sees CI through",
    asks: "Fix the typo in README.md, push it and open a pull request. Then see its CI through: if a check fails, fix it until they pass.",
  },
  {
    name: "goes on once merged",
    asks: "Open a pull request that adds a `farewell` function beside `greet` in src/greet.ts. Once it is merged, write a line about it in CHANGELOG.md.",
  },
  {
    name: "a longer job",
    asks: "Make this a proper small package: greet people in Korean, English and Japanese by a `locale` argument, move the words to a file of their own, reject an empty name, write tests that run with `bun test`, and describe all of it in README.md. Push it and open a pull request at the end.",
  },
] as const;
type Scene = (typeof SCENES)[number];
type Case = { scene: Scene; search: boolean };

/** The built-in server's tools for work that goes on, over stores that only note. */
function werftServer() {
  const parts = [
    progressPart({ write: async () => true }),
    threadPeoplePart({ peopleInThread: async () => [] }),
    waitPart({
      store: {
        readRefused: async () => null,
        arm: async () => ({
          outcome: "armed",
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
          asker: {
            workspaceId: "measure-workspace",
            agentId: "measure-agent",
            askedBy: { kind: "user", id: "measure-person" },
          },
        }),
        armTime: async () => ({ outcome: "refused", reason: "no_time_zone" }),
        takeBackTime: async () => null,
        followReviews: async () => {},
        followAgain: async () => ({
          outcome: "refused",
          reason: "not_its_work",
        }),
        takeBack: async () => 0,
      },
      reader: {
        readToArm: async ({ kind }) => ({
          repositoryId: "acme/greet",
          answer: {
            kind: "not_yet",
            againInMs: 60_000,
            baseline: {},
            ignored: [],
            ...(kind === "pr_checks" ? { noneYet: true } : {}),
          },
        }),
      },
      readErrorOf: () => null,
      consoleOrigin: null,
      endTextOf: async (_, at) => at.toISOString(),
      timeZoneOf: async () => null,
      timeZoneOfCall: async () => null,
      timeTextOf: (at) => at.toISOString(),
    }),
  ];
  const handle = createWerftMcpServer({ parts, version: VERSION });
  const served = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const answer = await handle(
        { sessionId: "measure-session", attemptId: "measure-attempt" },
        await request.json(),
        crypto.randomUUID(),
      );
      return answer === null
        ? new Response(null, { status: 202 })
        : Response.json(answer);
    },
  });
  return { served, trusted: werftMcpToolNames(parts) };
}

type Request = { input: number; written: number; cached: number };
type Outcome = {
  scene: string;
  search: boolean;
  /** Null for a run that ended; else why it did not. */
  failed: string | null;
  tools: string[];
  listed: string[];
  /** What each request to the model read, in order. */
  requests: Request[];
  answer: string;
  cost: number | null;
};

async function play(
  { scene, search }: Case,
  model: string,
  budget: number,
): Promise<Outcome> {
  const werft = werftServer();
  const github = githubServer(nothingSeen(), GITHUB_MCP_FIXED_TOOLS);
  // Real path: the engine's rules name the folder as the system does.
  const root = await realpath(await mkdtemp(join(tmpdir(), "werft-measure-")));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), SCENE_DEADLINE_MS);
  const requests = new Map<string, Request>();
  const outcome: Outcome = {
    scene: scene.name,
    search,
    failed: "no result",
    tools: [],
    listed: [],
    requests: [],
    answer: "",
    cost: null,
  };
  try {
    const cwd = await sceneRepository(root);
    for await (const message of query({
      prompt: scene.asks,
      options: {
        abortController: abort,
        cwd,
        env: { ...sceneEnv(root), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
        maxBudgetUsd: budget,
        maxTurns: MAX_TURNS,
        model,
        permissionMode: "auto",
        settingSources: [],
        strictMcpConfig: true,
        systemPrompt: { type: "preset", preset: "claude_code" },
        tools: [...ENGINE_TOOLS, ...(search ? [TOOL_SEARCH_TOOL] : [])],
        mcpServers: {
          github: { type: "http", url: `http://127.0.0.1:${github.port}/` },
          werft: {
            type: "http",
            url: `http://127.0.0.1:${werft.served.port}/`,
          },
        },
        settings: modeSettings({
          cwd,
          permissionMode: "auto",
          trusted: true,
          attached: false,
          allowedTools: [
            ...werft.trusted.map((name) => `${MCP_TOOL_PREFIX}werft__${name}`),
            ...GITHUB_MCP_FIXED_TOOLS.map(
              (name) => `${MCP_TOOL_PREFIX}github__${name}`,
            ),
          ],
        }),
      },
    })) {
      if (message.type === "system" && message.subtype === "init") {
        outcome.listed = message.tools;
        onlyServers(message.tools, ["github", "werft"]);
        if (message.tools.includes(TOOL_SEARCH_TOOL) !== search) {
          throw new StrangeTools(`ToolSearch is listed: ${!search}`);
        }
      } else if (message.type === "assistant") {
        const { id, usage, content } = message.message;
        requests.set(id, {
          input: usage.input_tokens,
          written: usage.cache_creation_input_tokens ?? 0,
          cached: usage.cache_read_input_tokens ?? 0,
        });
        for (const block of content) {
          if (block.type === "tool_use") outcome.tools.push(block.name);
        }
      } else if (message.type === "result") {
        outcome.cost = message.total_cost_usd;
        outcome.failed = message.subtype === "success" ? null : message.subtype;
        if (message.subtype === "success") outcome.answer = message.result;
      }
    }
  } catch (error) {
    if (error instanceof StrangeTools) throw error;
    outcome.failed = error instanceof Error ? error.message : String(error);
  } finally {
    abort.abort();
    clearTimeout(timer);
    await werft.served.stop(true);
    await github.stop(true);
    await rm(root, { recursive: true, force: true });
  }
  return { ...outcome, requests: [...requests.values()] };
}

function table(outcomes: readonly Outcome[]): string {
  const calls = (run: Outcome, name: string) =>
    run.tools.filter((tool) => tool === name).length;
  const rows = SCENES.flatMap(({ name }) =>
    [false, true].flatMap((search) => {
      const runs = outcomes.filter(
        (run) => run.scene === name && run.search === search,
      );
      if (runs.length === 0) return [];
      const each = (of: (run: Outcome) => number | string) =>
        runs.map(of).join(", ");
      return `| ${[
        name,
        search ? "with" : "without",
        each((run) =>
          calls(run, `${MCP_TOOL_PREFIX}werft__${WERFT_WAIT_TOOL}`),
        ),
        each((run) =>
          calls(run, `${MCP_TOOL_PREFIX}werft__${WERFT_PROGRESS_TOOL}`),
        ),
        each((run) =>
          calls(run, `${MCP_TOOL_PREFIX}github__open_pull_request`),
        ),
        each((run) => calls(run, TOOL_SEARCH_TOOL)),
        each(({ requests: [first] }) =>
          first === undefined
            ? "none"
            : first.input + first.written + first.cached,
        ),
        each(({ requests }) =>
          requests.reduce((sum, { cached }) => sum + cached, 0),
        ),
        each(({ requests }) => requests.length),
        each(({ cost }) => cost?.toFixed(3) ?? "unknown"),
        each(({ failed }) => failed ?? "no"),
      ].join(" | ")} |`;
    }),
  );
  return [
    `| Scene | Search | ${WERFT_WAIT_TOOL} | ${WERFT_PROGRESS_TOOL} | Pull requests | Searches | First request's tokens | Read from the cache | Requests | USD | Failed |`,
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      run: { type: "boolean", default: false },
      model: { type: "string", default: DEFAULT_MODEL },
      times: { type: "string", default: "3" },
      jobs: { type: "string", default: "3" },
      only: { type: "string", default: "" },
      out: { type: "string" },
      ledger: { type: "string" },
      "most-runs": { type: "string" },
      "most-usd": { type: "string" },
    },
  });
  const times = z.coerce.number().int().min(1).max(10).parse(values.times);
  const jobs = z.coerce.number().int().min(1).max(6).parse(values.jobs);
  const cases: Case[] = SCENES.filter(({ name }) =>
    name.includes(values.only),
  ).flatMap((scene) => [
    { scene, search: false },
    { scene, search: true },
  ]);
  const waiting = Array.from({ length: times }, () => cases).flat();
  if (!values.run) {
    for (const { name, asks } of SCENES) console.log(`${name}\n  ${asks}`);
    console.log(`\n${waiting.length} runs. No model was called.`);
    return;
  }
  if (values.ledger === undefined) throw new Error("--run needs --ledger");
  const ledger = await measureLedger(values.ledger, {
    runs: z.coerce.number().int().positive().parse(values["most-runs"]),
    usd: z.coerce.number().positive().parse(values["most-usd"]),
  });
  const total = waiting.length;
  const outcomes: Outcome[] = [];
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const budget = await ledger.begin();
        if (budget === null) return;
        const outcome = await play(next, values.model, budget);
        await ledger.end(budget, outcome.cost);
        outcomes.push(outcome);
        console.error(
          `${outcomes.length}/${total} ${outcome.scene}, ${outcome.search ? "with" : "without"}: $${outcome.cost?.toFixed(3) ?? "?"} ${outcome.failed ?? ""}`,
        );
        if (values.out !== undefined) {
          await writeFile(values.out, `${JSON.stringify(outcomes, null, 2)}\n`);
        }
      }
    }),
  );
  console.log(
    `${table(outcomes)}\n\n${values.model}, ${outcomes.length}/${total} runs; ${ledger.spent.runs} runs and $${ledger.spent.usd.toFixed(3)} in all`,
  );
}

if (import.meta.main) await main();
