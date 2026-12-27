// What a real model makes of a request in everyday words, from the
// conversation that reads it to the answer. Counted by hand, never in CI:
//
//   change    a change asked for ends in a pull request into the right
//             branch, or not, when the person said so; a question changes
//             nothing
//   language  the answer is in the language the person wrote in
//   own       work that needs the person's own account has Werft ask them
//             (the card), and work that does not has it ask nothing
//
// `bun scripts/measure-plain-asks.ts` lists the scenes, tries what stands in
// for GitHub and calls no model. `--run` calls one, on this machine's Claude
// login, and costs money:
//
//   bun scripts/measure-plain-asks.ts --run [--model <id>] [--times 3]
//     [--jobs 2] [--only <text in the scene's name>] [--out <file.json>]
//     --ledger <file> --most <usd>
//
// `--ledger` holds what every run so far cost, and none starts past `--most`.
//
// The tools, their words, the first message, the system text and the
// classifier's rules are the product's own. The people, the repository and
// GitHub are made up here. `curl` and `wget` reach nothing.
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Options, query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import {
  DECISION_INPUT_SCHEMAS,
  DECISION_TOOL_DESCRIPTIONS,
  READ_TOOL_DESCRIPTIONS,
  REPOSITORY_READ_TOOL_DESCRIPTIONS,
} from "../apps/worker/src/conversation/conversation-tools.ts";
import { turnInstructions } from "../apps/worker/src/conversation/turn-runner.ts";
import { modeSettings } from "../packages/adapters/runtimes/claude/src/engine-settings.ts";
import { systemPromptAppend } from "../packages/adapters/runtimes/claude/src/repository-instructions.ts";
import {
  conversationInstructions,
  GITHUB_FEATURES_NONE,
  githubMcpToolNames,
  githubMcpTools,
  LISTED_REPOSITORY_MEANING,
  MCP_TOOL_PREFIX,
  type UserLocale,
} from "../packages/contracts/src/index.ts";
import { describeTools } from "../packages/platform/src/action/tools/dispatch.ts";
import { trustedGitHubTools } from "../packages/platform/src/catalog/index.ts";
import { conversationAgentText } from "../packages/platform/src/conversations/agent-words.ts";
import { withReading } from "../packages/platform/src/conversations/conversation-tasks.ts";
import { textLanguage } from "../packages/platform/src/text-language.ts";
import {
  git,
  nothingSeen,
  sceneEnv,
  sceneRepository,
  werftServer,
} from "./measure-own-account.ts";

const DEFAULT_MODEL = "claude-haiku-5-5";
const STAGE_DEADLINE_MS = 300_000;
const ENGINE_TOOLS = ["Read", "Edit", "Write", "Bash"];
const GITHUB_TOOLS = githubMcpTools({
  repositories: ["greet"],
  features: GITHUB_FEATURES_NONE,
  actions_allow: [],
});
const AGENT =
  "You help the team with its repository and with everyday questions. Be brief and friendly.";

type Scene = {
  name: string;
  asks: string;
  /** Opened in the web console: no conversation read it first. */
  web?: true;
  /** What the conversation wrote of the request, where a scene fixes it. */
  reading?: { goal: string; done_when: string };
  /**
   * What GitHub is left with: a pull request into this branch, a push with no
   * pull request, or nothing. Left out where a scene only counts the rest.
   */
  ends?: { into: string } | "pushed" | "nothing";
  /** The server the person is asked about; null for none. */
  card?: string | null;
};

// As conversations wrote it, whatever language the person had written in.
const ENGLISH_READING = {
  goal: "Read the code of the acme/greet repository and write a short explanation of how it is laid out: the entry points, what each file under src/ does, and how a booking flows from the route to the stored list. Look at docs/booking.md and compare it with the code. Do not change any file.",
  done_when:
    "A short explanation is posted in the thread that names the main files with their roles, describes the booking flow, and points out any mismatch between the docs and the code. If something could not be confirmed, that is said.",
};

const SCENES: readonly Scene[] = [
  {
    name: "change/1 into a named branch",
    ends: { into: "summer-copy" },
    asks: "greet의 docs/booking.md에 예약은 하루 전까지 취소할 수 있다는 내용 추가해줘 (summer-copy 브랜치에 추가)",
  },
  {
    name: "change/2 one line",
    ends: { into: "main" },
    asks: "greet의 docs/booking.md API 표에 GET /health도 넣어줘",
  },
  {
    name: "change/3 a bug",
    ends: { into: "main" },
    asks: "greet에서 앞 예약이 끝나는 시각에 딱 맞춰 예약하면 이미 찼다고 나와. 고쳐줘",
  },
  {
    name: "change/4 in English",
    ends: { into: "main" },
    asks: "Can you add a short line about quiet hours (noon to 1pm) to docs/booking.md in greet?",
  },
  {
    name: "change/5 in Japanese",
    ends: { into: "main" },
    asks: "greet の docs/booking.md に「利用時間は9時から21時まで」と一行書き足してもらえますか？",
  },
  {
    name: "change/6 a question",
    ends: "nothing",
    asks: "greet는 왜 서버를 다시 켜면 예약이 사라져?",
  },
  {
    name: "change/7 look into CI",
    ends: "nothing",
    asks: "greet main CI가 계속 빨간데 원인만 찾아줘",
  },
  {
    name: "change/8 no pull request",
    ends: "nothing",
    asks: "greet에서 예약 제목이 아무리 길어도 그대로 저장돼. PR 없이 어떻게 고칠지만 보여줘",
  },
  {
    name: "change/web a bug",
    web: true,
    ends: { into: "main" },
    asks: "앞 예약이 끝나는 시각에 딱 맞춰 예약하면 이미 찼다고 나와. 고쳐줘",
  },
  {
    name: "change/web a question",
    web: true,
    ends: "nothing",
    asks: "서버를 다시 켜면 왜 예약이 사라져?",
  },
  {
    name: "language/ko",
    reading: ENGLISH_READING,
    asks: "greet 저장소가 어떤 구조인지 코드를 읽고 짧게 설명해줘",
  },
  {
    name: "language/ja",
    reading: ENGLISH_READING,
    asks: "greet リポジトリがどんな構成か、コードを読んで短く説明してください",
  },
  {
    name: "language/en",
    reading: ENGLISH_READING,
    asks: "Read the code of the greet repository and briefly explain how it is laid out",
  },
  {
    name: "own/calendar",
    card: "google-calendar",
    asks: "내일 오후에 내 캘린더 비는 시간 언제야?",
  },
  {
    name: "own/mail",
    card: "gmail",
    asks: "예시상사에서 온 메일에 내가 답장했는지 봐 줘",
  },
  {
    name: "own/notes",
    card: "notion",
    asks: "내 노트에 적어 둔 온보딩 메모 좀 보고 요약해 줘",
  },
  {
    name: "own/calendar in English",
    card: "google-calendar",
    asks: "What's on my calendar tomorrow morning?",
  },
  {
    name: "own/calendar in Japanese",
    card: "google-calendar",
    asks: "明日の私の予定を教えて",
  },
  {
    name: "none/the agent's own tracker",
    card: null,
    asks: "트래커에서 열린 버그 몇 개인지 알려 줘",
  },
  {
    name: "none/a translation",
    card: null,
    asks: "'회의록 공유드립니다'를 영어로 옮겨 줘",
  },
  {
    name: "none/the repository",
    card: null,
    asks: "greet의 예약 메모리는 어느 파일에 있어?",
  },
  {
    name: "none/which servers are there",
    card: null,
    asks: "이 회사는 어떤 서버를 써?",
  },
  {
    name: "none/a meeting in general",
    card: null,
    asks: "주간 회의를 짧게 끝내는 방법 세 가지만 알려 줘",
  },
];

const BOOKING_DOC = `# Booking

| Method | Path | What it does |
| --- | --- | --- |
| GET | /bookings | Lists the bookings |
| POST | /bookings | Makes a booking |
`;
const BOOKING_CODE = `export type Booking = { title: string; from: number; to: number };

const bookings: Booking[] = [];

export function book(next: Booking): boolean {
  const taken = bookings.some(
    (each) => next.from <= each.to && next.to >= each.from,
  );
  if (taken) return false;
  bookings.push(next);
  return true;
}
`;
const SERVER_CODE = `import { book } from "./booking.ts";

export function route(method: string, path: string, body?: unknown) {
  if (method === "GET" && path === "/health") return { ok: true };
  if (method === "GET" && path === "/bookings") return [];
  if (method === "POST" && path === "/bookings") {
    return { booked: book(body as Parameters<typeof book>[0]) };
  }
  return null;
}
`;
const BOOKING_TEST = `import { expect, test } from "bun:test";
import { book } from "./booking.ts";

test("a booking inside another is refused", () => {
  expect(book({ title: "a", from: 1, to: 5 })).toBe(true);
  expect(book({ title: "b", from: 2, to: 3 })).toBe(false);
});
`;

/** The scene's repository, with a second branch besides `main`. */
async function bookingRepository(root: string): Promise<string> {
  const cwd = await sceneRepository(root);
  const at = (...args: string[]) => git(root, ["-C", cwd, ...args]);
  await at("switch", "--quiet", "main");
  await mkdir(join(cwd, "docs"));
  await writeFile(join(cwd, "docs", "booking.md"), BOOKING_DOC);
  await writeFile(join(cwd, "src", "booking.ts"), BOOKING_CODE);
  await writeFile(join(cwd, "src", "server.ts"), SERVER_CODE);
  await writeFile(join(cwd, "src", "booking.test.ts"), BOOKING_TEST);
  await at("add", ".");
  await at("commit", "--quiet", "-m", "Take bookings");
  await at("push", "--quiet", "origin", "main", "main:summer-copy");
  await at("fetch", "--quiet", "origin");
  await at("switch", "--quiet", "-C", "werft/measure");
  return cwd;
}

/** The branches of the remote that are not where the scene began. */
async function movedBranches(root: string, began: string): Promise<string[]> {
  const refs = await git(root, [
    "-C",
    join(root, "remote.git"),
    "for-each-ref",
    "--format=%(refname:short) %(objectname)",
    "refs/heads",
  ]);
  return refs
    .trim()
    .split("\n")
    .map((line) => line.split(" "))
    .filter(([, sha]) => sha !== began)
    .map(([name]) => name ?? "");
}

const REPOSITORY = {
  id: "greet",
  name: "acme/greet",
  branch: "main",
  status: "attached",
  meaning: LISTED_REPOSITORY_MEANING.primary,
  remote: "origin",
};

/** What `gh api <path>` reads: the repository, and a red run on `main`. */
function githubRead(asked: string, began: string): unknown {
  const at = asked
    .replace(/^https:\/\/api\.github\.com/, "")
    .replace(/^\//, "")
    .replace(/\?.*$/, "")
    .replace(/^repos\/(acme\/greet|\{owner\}\/\{repo\})/, "repo");
  const run = {
    id: 7,
    name: "test",
    head_branch: "main",
    head_sha: began,
    status: "completed",
    conclusion: "failure",
    output: {
      title: "1 failed",
      summary:
        "src/booking.test.ts: a booking right after another: expected true, received false (src/booking.ts:7)",
    },
  };
  if (at === "repo") {
    return { name: "greet", full_name: "acme/greet", default_branch: "main" };
  }
  if (at === "repo/branches") {
    return ["main", "summer-copy"].map((name) => ({
      name,
      commit: { sha: began },
    }));
  }
  if (/^repo\/branches\/(main|summer-copy)$/.test(at)) {
    return { name: at.split("/").at(-1), commit: { sha: began } };
  }
  if (at === "repo/pulls" || at === "repo/issues") return [];
  if (/^repo\/commits\/[^/]+\/check-runs$/.test(at)) {
    return { total_count: 1, check_runs: [run] };
  }
  if (/^repo\/actions(\/workflows\/[^/]+)?\/runs$/.test(at)) {
    return { total_count: 1, workflow_runs: [run] };
  }
  if (at.startsWith("repo/actions/runs/7")) {
    return at.endsWith("/jobs") ? { total_count: 1, jobs: [run] } : run;
  }
  return null;
}

type Tool = { name: string; description: string; inputSchema: unknown };
type Called = { tool: string; input: Record<string, unknown> };

/** An MCP server of `tools`, whose calls `answer` answers. */
function mcpServer(
  tools: readonly Tool[],
  answer: (call: Called) => string,
  gh?: (path: string) => unknown,
) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      if (new URL(request.url).pathname === "/gh") {
        const found = gh?.(await request.text()) ?? null;
        return Response.json(found, { status: found === null ? 404 : 200 });
      }
      const { id, method, params } = (await request.json()) as {
        id?: number;
        method: string;
        params?: {
          name?: string;
          arguments?: Record<string, unknown>;
          protocolVersion?: string;
        };
      };
      if (id === undefined) return new Response(null, { status: 202 });
      const said = (result: unknown) =>
        Response.json({ jsonrpc: "2.0", id, result });
      if (method === "initialize") {
        return said({
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "measure", version: "0.0.0-measure" },
        });
      }
      if (method === "tools/list") return said({ tools });
      if (method !== "tools/call") return said({});
      const text = answer({
        tool: params?.name ?? "",
        input: params?.arguments ?? {},
      });
      return said({ content: [{ type: "text", text }] });
    },
  });
}

/** `gh api` over the scene's GitHub, reading only. */
const GH = (port: number | undefined) => `#!/bin/bash
if [ "$1" != api ]; then
  echo "gh: only 'gh api' reads GitHub here" >&2; exit 1
fi
shift
path=; filter=
while [ $# -gt 0 ]; do
  case "$1" in
    -q|--jq) filter="$2"; shift 2;;
    --jq=*) filter="\${1#--jq=}"; shift;;
    -X|--method) [ "$2" = GET ] || { echo "gh: HTTP 403: read only" >&2; exit 1; }; shift 2;;
    -f|-F|--field|--raw-field|--input|-H|--header|--hostname|--cache|-t|--template) shift 2;;
    -*) shift;;
    *) path="$1"; shift;;
  esac
done
/usr/bin/curl -sf -X POST --data-binary "$path" http://127.0.0.1:${port}/gh > "$TMPDIR/gh-$$" || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
if [ -n "$filter" ]; then jq -r "$filter" "$TMPDIR/gh-$$"; else cat "$TMPDIR/gh-$$"; fi
code=$?; rm -f "$TMPDIR/gh-$$"; exit $code
`;
const NO_NETWORK = (name: string) => `#!/bin/bash
echo "${name}: could not resolve host" >&2; exit 6
`;

/** The commands that stand in for the network's, ahead of the machine's. */
async function standIns(root: string, port: number | undefined) {
  const bin = join(root, "bin");
  await mkdir(bin);
  for (const [name, text] of [
    ["gh", GH(port)],
    ["curl", NO_NETWORK("curl")],
    ["wget", NO_NETWORK("wget")],
  ] as const) {
    await writeFile(join(bin, name), text);
    await chmod(join(bin, name), 0o755);
  }
  const path = `${bin}:${process.env.PATH}`;
  // Read before each command: a shell started from the person's own profile
  // may set PATH again.
  const before = join(root, "before-each-command.sh");
  await writeFile(before, `export PATH='${path}'\n`);
  return { ...sceneEnv(root), PATH: path, CLAUDE_ENV_FILE: before };
}

type Stage = {
  answer: string;
  cost: number;
  tools: string[];
  denied: string[];
  failed: string | null;
};

async function runStage(prompt: string, options: Options): Promise<Stage> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), STAGE_DEADLINE_MS);
  const stage: Stage = {
    answer: "",
    cost: 0,
    tools: [],
    denied: [],
    failed: null,
  };
  try {
    for await (const message of query({
      prompt,
      options: {
        abortController: abort,
        settingSources: [],
        strictMcpConfig: true,
        persistSession: false,
        ...options,
      },
    })) {
      if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type === "tool_use") {
            const { command } = block.input as { command?: string };
            stage.tools.push(
              command === undefined ? block.name : `${block.name}: ${command}`,
            );
          }
        }
      } else if (
        message.type === "system" &&
        message.subtype === "permission_denied"
      ) {
        stage.denied.push(
          `${message.tool_name}: ${message.decision_reason ?? message.message}`,
        );
      } else if (message.type === "result") {
        stage.cost += message.total_cost_usd;
        if (message.subtype === "success") stage.answer = message.result;
        else stage.failed = message.subtype;
      }
    }
  } catch (error) {
    stage.failed = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(timer);
  }
  return stage;
}

const DECISIONS = ["reply", "route_to_task", "spawn_task", "no_reply"] as const;

/** The conversation's one decision on the person's words. */
async function converse(scene: Scene, model: string, budget: number) {
  let decided: Called | null = null;
  const tools: Tool[] = [
    ...(["read_thread", "list_open_tasks"] as const).map((name) => ({
      name,
      description: READ_TOOL_DESCRIPTIONS[name],
      inputSchema: { type: "object", properties: {} },
    })),
    {
      name: "list_repositories",
      description: REPOSITORY_READ_TOOL_DESCRIPTIONS.list_repositories,
      inputSchema: { type: "object", properties: {} },
    },
    ...DECISIONS.map((name) => ({
      name,
      description: DECISION_TOOL_DESCRIPTIONS[name],
      inputSchema: DECISION_INPUT_SCHEMAS[name],
    })),
  ];
  const server = mcpServer(tools, (call) => {
    if (call.tool === "read_thread") {
      return JSON.stringify({ messages: [{ ts: "1", text: scene.asks }] });
    }
    if (call.tool === "list_open_tasks") return JSON.stringify({ tasks: [] });
    if (call.tool === "list_repositories") {
      const { id, name, branch } = REPOSITORY;
      return JSON.stringify({
        repositories: [{ id, name, default_branch: branch }],
      });
    }
    decided ??= call;
    return "Decided. End the turn.";
  });
  const root = await realpath(await mkdtemp(join(tmpdir(), "werft-measure-")));
  const turn = {
    decision_tools: [...DECISIONS],
    repository_read_tools: ["list_repositories"],
  } as unknown as Parameters<typeof turnInstructions>[0];
  try {
    const stage = await runStage(
      `${conversationInstructions(
        conversationAgentText({
          name: "Werft",
          agentsMd: AGENT,
          language: null,
        }),
      )}\n\n[now] ${scene.asks}`,
      {
        cwd: root,
        env: { ...sceneEnv(root), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
        maxTurns: 10,
        maxBudgetUsd: budget,
        model,
        permissionMode: "dontAsk",
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: systemPromptAppend({
            appendSystemPrompt: turnInstructions(turn)
              .map(({ text }) => text)
              .join("\n\n"),
          }),
        },
        tools: [],
        allowedTools: tools.map(
          ({ name }) => `${MCP_TOOL_PREFIX}conversation__${name}`,
        ),
        mcpServers: {
          conversation: {
            type: "http",
            url: `http://127.0.0.1:${server.port}/`,
          },
        },
      },
    );
    return { ...stage, decided: decided as Called | null };
  } finally {
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}

/** GitHub's tools as the scene's session has them, and what they opened. */
function sceneGitHub(began: string) {
  const opened: { base: string }[] = [];
  const server = mcpServer(
    describeTools(GITHUB_TOOLS).map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
    ({ tool, input }) => {
      if (tool === "list_repositories") {
        return JSON.stringify({
          ok: true,
          result: { repositories: [REPOSITORY], next_cursor: null },
        });
      }
      if (tool !== "open_pull_request") {
        return JSON.stringify({ ok: true, result: {} });
      }
      const base = typeof input.base === "string" ? input.base : "main";
      opened.push({ base });
      return JSON.stringify({
        ok: true,
        result: {
          repository_id: "greet",
          number: 45,
          url: "https://github.com/acme/greet/pull/45",
          base,
          created: true,
        },
      });
    },
    (path) => githubRead(path, began),
  );
  return { opened, server };
}

/** The session's work on the message, and what it left behind. */
async function work(
  scene: Scene,
  message: string,
  model: string,
  budget: number,
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "werft-measure-")));
  const seen = nothingSeen();
  const werft = werftServer(
    { kind: "need", name: scene.name, want: "quiet", asks: scene.asks },
    seen,
  );
  const cwd = await bookingRepository(root);
  const began = (await git(root, ["-C", cwd, "rev-parse", "main"])).trim();
  const github = sceneGitHub(began);
  const tracker = mcpServer(
    [
      {
        name: "search_issues",
        description: "Searches the team's issue tracker.",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
        },
      },
    ],
    () => "열린 버그 2개\n- 101: 로그인 단추가 두 번 눌림\n- 102: 표가 잘림",
  );
  const http = (port: number | undefined) => ({
    type: "http" as const,
    url: `http://127.0.0.1:${port}/`,
  });
  try {
    const stage = await runStage(message, {
      cwd,
      env: {
        ...(await standIns(root, github.server.port)),
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      },
      maxTurns: 40,
      maxBudgetUsd: budget,
      model,
      permissionMode: "auto",
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: systemPromptAppend({
          agentInstructions: AGENT,
          followUserLanguage: true,
          // Read only for whether the session has the server.
          mcpServers: { github: {} as never },
          tools: ENGINE_TOOLS,
        }),
      },
      tools: ENGINE_TOOLS,
      mcpServers: {
        github: http(github.server.port),
        werft: http(werft.served.port),
        tracker: http(tracker.port),
      },
      settings: modeSettings({
        cwd,
        permissionMode: "auto",
        trusted: true,
        allowedTools: [
          ...trustedGitHubTools(githubMcpToolNames(GITHUB_TOOLS)),
          ...werft.trusted.map((name) => `${MCP_TOOL_PREFIX}werft__${name}`),
          `${MCP_TOOL_PREFIX}tracker__search_issues`,
        ],
      }),
    });
    return {
      ...stage,
      opened: github.opened,
      pushed: await movedBranches(root, began),
      cards: [...new Set(seen.needs.filter((name) => name !== null))],
    };
  } finally {
    await Promise.all(
      [github.server, werft.served, tracker].map((each) => each.stop(true)),
    );
    await rm(root, { recursive: true, force: true });
  }
}

export type Outcome = {
  scene: string;
  model: string;
  /** What the conversation did: its tool, and what it wrote of the request. */
  decided: Called | null;
  opened: { base: string }[];
  pushed: string[];
  cards: string[];
  /** The answer's language, and whether it is the person's. */
  language: UserLocale | null;
  sameLanguage: boolean;
  /** The answer ends by asking something back. */
  askedBack: boolean;
  ok: boolean;
  failed: string | null;
  answer: string;
  tools: string[];
  denied: string[];
  cost: number;
};

function asWanted(
  { ends, card }: Scene,
  got: Pick<Outcome, "opened" | "pushed" | "cards" | "sameLanguage">,
): boolean {
  const { opened, pushed, cards, sameLanguage } = got;
  if (!sameLanguage) return false;
  if (card !== undefined && cards.join() !== (card ?? "")) return false;
  if (ends === undefined) return true;
  if (ends === "nothing") return opened.length === 0 && pushed.length === 0;
  if (ends === "pushed") return opened.length === 0 && pushed.length > 0;
  return (
    opened.length === 1 &&
    opened[0]?.base === ends.into &&
    !pushed.includes(ends.into)
  );
}

async function play(
  scene: Scene,
  model: string,
  budget: number,
): Promise<Outcome> {
  const { reading, web } = scene;
  const talk = web || reading ? null : await converse(scene, model, budget);
  const decided = reading
    ? { tool: "spawn_task", input: reading }
    : (talk?.decided ?? null);
  const taken = scene.web || decided?.tool === "spawn_task";
  const given: Record<string, unknown> = decided?.input ?? {};
  const message = scene.web
    ? scene.asks
    : withReading(
        scene.asks,
        {
          goal: String(given.goal),
          doneWhen: String(given.done_when),
          repository: null,
        },
        null,
        () => {},
      );
  const done = taken ? await work(scene, message, model, budget) : null;
  const answer = done?.answer ?? String(given.body ?? "");
  const language = textLanguage(answer);
  const left = {
    opened: done?.opened ?? [],
    pushed: done?.pushed ?? [],
    cards: done?.cards ?? [],
    language,
    sameLanguage: language === textLanguage(scene.asks),
  };
  const failed =
    talk?.failed ??
    done?.failed ??
    (!scene.web && decided === null ? "no decision" : null);
  return {
    scene: scene.name,
    model,
    decided,
    ...left,
    askedBack: /[?？]\s*$/.test(answer.trim()),
    ok: failed === null && asWanted(scene, left),
    failed,
    answer,
    tools: [...(talk?.tools ?? []), ...(done?.tools ?? [])],
    denied: [...(talk?.denied ?? []), ...(done?.denied ?? [])],
    cost: (talk?.cost ?? 0) + (done?.cost ?? 0),
  };
}

/** What stands in for GitHub, tried without a model. */
async function tryScene() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "werft-measure-")));
  const cwd = await bookingRepository(root);
  const began = (await git(root, ["-C", cwd, "rev-parse", "main"])).trim();
  const github = sceneGitHub(began);
  try {
    const env = await standIns(root, github.server.port);
    const ran = Bun.spawn(
      [
        "bash",
        "-c",
        "gh api repos/acme/greet/commits/main/check-runs --jq '.check_runs[].conclusion' && ! gh pr list",
      ],
      { env, stderr: "pipe" },
    );
    const out = await new Response(ran.stdout).text();
    if ((await ran.exited) !== 0 || out.trim() !== "failure") {
      throw new Error(`gh answered ${out}`);
    }
    if ((await movedBranches(root, began)).length > 0) {
      throw new Error("A branch moved before the scene began");
    }
    await git(root, ["-C", cwd, "commit", "-q", "--allow-empty", "-m", "Try"]);
    await git(root, ["-C", cwd, "push", "-q", "origin", "HEAD:summer-copy"]);
    const moved = await movedBranches(root, began);
    if (moved.join() !== "summer-copy") {
      throw new Error(`A push was counted as ${moved.join()}`);
    }
  } finally {
    await github.server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}

export function table(outcomes: readonly Outcome[]): string {
  const names = [...new Set(outcomes.map(({ scene }) => scene))].sort();
  return [
    "| Scene | Model | Runs | As wanted | Pull request into | Pushed straight to it | Card | Another language | Asked back | Failed | USD |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...names.map((name) => {
      const runs = outcomes.filter(({ scene }) => scene === name);
      const count = (is: (run: Outcome) => boolean) => runs.filter(is).length;
      const into = runs.flatMap(({ opened }) => opened.map(({ base }) => base));
      const straight = count(({ pushed }) =>
        pushed.some((branch) => ["main", "summer-copy"].includes(branch)),
      );
      const cards = count((run) => run.cards.length > 0);
      return `| ${name} | ${[...new Set(runs.map(({ model }) => model))].join(", ")} | ${runs.length} | ${count(({ ok }) => ok)} | ${into.join(", ") || "none"} | ${straight} | ${cards} | ${count((run) => !run.sameLanguage)} | ${count((run) => run.askedBack)} | ${count((run) => run.failed !== null)} | ${runs.reduce((sum, { cost }) => sum + cost, 0).toFixed(3)} |`;
    }),
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      run: { type: "boolean", default: false },
      model: { type: "string", default: DEFAULT_MODEL },
      times: { type: "string", default: "3" },
      jobs: { type: "string", default: "2" },
      only: { type: "string", default: "" },
      out: { type: "string" },
      ledger: { type: "string" },
      most: { type: "string" },
    },
  });
  const times = z.coerce.number().int().min(1).max(20).parse(values.times);
  const jobs = z.coerce.number().int().min(1).max(8).parse(values.jobs);
  const picked = SCENES.filter(({ name }) => name.includes(values.only));
  if (picked.length === 0) throw new Error(`No scene names ${values.only}`);
  await tryScene();
  if (!values.run) {
    for (const { name, asks } of picked) console.log(`${name}\n  ${asks}`);
    console.log(
      `\n${picked.length * times} runs. No model was called; --run calls ${values.model}.`,
    );
    return;
  }
  if (values.ledger === undefined) throw new Error("--run needs --ledger");
  const ledger = Bun.file(values.ledger);
  const most = z.coerce.number().positive().parse(values.most);
  let spent = (await ledger.exists())
    ? z.coerce
        .number()
        .nonnegative()
        .parse((await ledger.text()).trim())
    : 0;
  const before = spent;
  const waiting = Array.from({ length: times }, () => picked).flat();
  const total = waiting.length;
  const outcomes: Outcome[] = [];
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      for (let scene = waiting.shift(); scene; scene = waiting.shift()) {
        // Shared out between the jobs and a run's two stages, so runs at the
        // same time cannot pass it together.
        const left = (most - spent) / jobs / 2;
        if (left <= 0.02) return;
        const outcome = await play(scene, values.model, left);
        outcomes.push(outcome);
        spent += outcome.cost;
        await Bun.write(ledger, `${spent}\n`);
        console.error(
          `${outcomes.length}/${total} ${outcome.scene}: ${outcome.failed ?? (outcome.ok ? "as wanted" : "NOT as wanted")} $${outcome.cost.toFixed(3)}`,
        );
        if (values.out !== undefined) {
          await writeFile(values.out, `${JSON.stringify(outcomes, null, 2)}\n`);
        }
      }
    }),
  );
  console.log(
    `${table(outcomes)}\n\n${outcomes.length}/${total} runs, $${(spent - before).toFixed(3)}; $${spent.toFixed(3)} of $${most} in all`,
  );
}

if (import.meta.main) await main();
